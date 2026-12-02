// Whole proxy against the mock WKWebView: real express server, real spawn of
// the mock CLI, OpenAI request in and out.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mockenv.mjs';

const NL = String.fromCharCode(10);
const w = (x) => process.stdout.write(x + NL);
let fails = 0;
const check = (name, cond, extra) => {
  w((cond ? 'ok   ' : 'FAIL ') + name + (extra ? ' ' + extra : ''));
  if (!cond) fails += 1;
};

const ANSWER = 'Прокси отвечает через страницу OpenMinis, без puppeteer и без обхода WAF.';
const mock = await startMock({ MOCK_MODE: 'grow', MOCK_ANSWER: ANSWER, MOCK_CHUNK_MS: '25', MOCK_CHUNK: '7' });

const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fq-session-'));
fs.writeFileSync(path.join(sessionDir, 'tokens.json'), JSON.stringify([{ id: 'mock', token: 'mock', invalid: false }]));

const port = 3299;
process.env.PORT = String(port);
process.env.HOST = '127.0.0.1';
process.env.SESSION_DIR = sessionDir;
process.env.SKIP_ACCOUNT_MENU = '1';
process.env.QWEN_UI_TRANSPORT = '1';
process.env.PAGE_POOL_SIZE = '1';
process.env.LOG_LEVEL = 'warn';

await import('../index.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitUp = async () => {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/api/models');
      if (r.ok) return true;
    } catch { /* not yet */ }
    await sleep(250);
  }
  return false;
};

const up = await waitUp();
check('server_booted', up);
if (up) {
  const models = await (await fetch('http://127.0.0.1:' + port + '/api/models')).json();
  check('models_listed', !!(models && (models.data || models.models)));

  const t0 = Date.now();
  const res = await fetch('http://127.0.0.1:' + port + '/api/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'qwen3.7-plus', messages: [{ role: 'user', content: 'привет' }] })
  });
  const body = await res.json();
  const text = body.choices && body.choices[0] && String(body.choices[0].message.content || '');
  check('chat_http_200', res.status === 200, 'status=' + res.status);
  check('chat_answer_exact', text === ANSWER, 'len=' + String(text || '').length + ' ms=' + (Date.now() - t0));
  check('chat_no_duplicate', text.split(ANSWER).length - 1 === 1);

  const streamRes = await fetch('http://127.0.0.1:' + port + '/api/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'qwen3.7-plus', stream: true, messages: [{ role: 'user', content: 'стрим' }] })
  });
  const raw = (await streamRes.text()) || '';
  let joined = '';
  for (const line of raw.split(NL)) {
    const t = line.trim();
    if (t.indexOf('data:') !== 0) continue;
    const j = t.slice(5).trim();
    if (!j || j === '[DONE]') continue;
    try {
      const o = JSON.parse(j);
      const d = o.choices && o.choices[0] && o.choices[0].delta;
      if (d && d.content) joined += d.content;
    } catch { /* ignore */ }
  }
  check('stream_answer_exact', joined === ANSWER, 'len=' + joined.length);
}

// tool calling through the native path: fresh mock in native_tools mode
const toolsMock = await startMock({ MOCK_MODE: 'native_tools', MOCK_ANSWER: 'ignored', MOCK_CHUNK_MS: '20' });
if (up) {
  const toolRes = await fetch('http://127.0.0.1:' + port + '/api/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen3.7-plus',
      tools: [{ type: 'function', function: { name: 'get_weather', description: 'weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }],
      messages: [{ role: 'user', content: 'погода в Берлине?' }]
    })
  });
  const body = await toolRes.json();
  const choice = (body.choices && body.choices[0]) || {};
  const msg = choice.message || {};
  const calls = msg.tool_calls || [];
  check('tool_http_200', toolRes.status === 200, 'status=' + toolRes.status);
  check('tool_calls_present', calls.length === 1, 'calls=' + calls.length);
  check('tool_name_ok', calls[0] && calls[0].function && calls[0].function.name === 'get_weather');
  check('tool_args_ok', calls[0] && calls[0].function && calls[0].function.arguments === '{"city":"Berlin"}');
  check('tool_content_null', msg.content === null, 'content=' + JSON.stringify(String(msg.content).slice(0, 40)));
  check('tool_finish_reason', choice.finish_reason === 'tool_calls', 'finish=' + choice.finish_reason);
}
toolsMock.stop();
mock.stop();
w(fails ? 'FAILURES=' + fails : 'DONE');
process.exit(fails ? 1 : 0);
