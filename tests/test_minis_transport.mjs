// End-to-end transport tests through the mock OpenMinis CLI: real spawn,
// real envelope parsing, real page scripts.
import { startMock, freshImport, minisModule } from './mockenv.mjs';

process.env.QWEN_UI_TRANSPORT = '1';
const NEW = 'Risk control (контроль рисков) — это комплекс стратегий и процедур, которые компания применяет для выявления и оценки угроз в своей деятельности.';
const OLD = 'Риск-контроль (risk control) — это процесс выявления и снижения вероятности неблагоприятных событий.';
const TOOLS_JSON = '```json\n{"tool_calls":[{"name":"get_weather","arguments":{"city":"Berlin"}}]}\n```';
const w = (x) => process.stdout.write(x + String.fromCharCode(10));
const count = (hay, needle) => hay.split(needle).length - 1;

async function once(mode, answer, opts = {}) {
  const mock = await startMock({ MOCK_MODE: mode, MOCK_ANSWER: answer, MOCK_CHUNK_MS: String(opts.chunkMs || 40), MOCK_CHUNK: String(opts.chunk || 6), MOCK_OLD: OLD });
  const chat = await freshImport();
  const minis = await minisModule();
  const page = minis.createPage({});
  try {
    const body = opts.body || { model: 'qwen3.7-plus', messages: [{ role: 'user', content: 'что такое risk control' }] };
    const deltas = [];
    const r = await chat.uiChatComplete(page, body, (t) => deltas.push(String(t)), Object.assign({ maxMs: 20000, quiet: 6, minRun: 400, pollMs: 200 }, opts.opts || {}));
    return { r, deltas, text: r.success ? String(r.data.choices[0].message.content) : '' };
  } finally {
    mock.stop();
  }
}

const cases = [];

{
  const { r, text } = await once('grow', NEW);
  cases.push('grow ok=' + r.success + ' len=' + text.length + ' exact=' + (text === NEW) + ' dup=' + count(text, NEW));
}
{
  const { r, text } = await once('newnode', NEW);
  cases.push('newnode ok=' + r.success + ' exact=' + (text === NEW) + ' dup=' + count(text, NEW));
}
{
  const { r, text } = await once('rewrite', NEW);
  cases.push('rewrite ok=' + r.success + ' len=' + text.length + ' exact=' + (text === NEW) + ' stale=' + (text.indexOf('риск-контроль') >= 0) + ' dup=' + count(text, NEW));
}
{
  const { r, text } = await once('grow', NEW, { opts: { live: true } });
  cases.push('live streamed=' + r.hasStreamedChunks + ' exact=' + (text === NEW) + ' dup=' + count(text, NEW));
}
{
  const { r, text } = await once('tooljson', TOOLS_JSON);
  const msg = r.success ? r.data.choices[0].message : {};
  cases.push('tooljson ok=' + r.success + ' content_is_json=' + (String(msg.content || '').indexOf('tool_calls') >= 0) + ' finish=' + (r.success ? r.data.choices[0].finish_reason : '-'));
}
{
  const body = {
    model: 'qwen3.7-plus',
    tools: [{ type: 'function', function: { name: 'get_weather', description: 'weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }],
    messages: [{ role: 'user', content: 'погода в Берлине?' }]
  };
  const { r } = await once('native_tools', 'ignored', { body });
  const msg = r.success ? r.data.choices[0].message : {};
  const calls = msg.tool_calls || [];
  cases.push('native_tools ok=' + r.success + ' calls=' + calls.length + ' name=' + (calls[0] && calls[0].function.name) + ' args=' + (calls[0] && calls[0].function.arguments) + ' content_null=' + (msg.content === null));
}
{
  const { r, text } = await once('native', NEW, { body: { model: 'qwen3.7-plus', system_message: 'TOOL CALLING ADAPTER ACTIVE: respond with tool_calls JSON', messages: [{ role: 'user', content: 'x' }] } });
  cases.push('native_stream_text ok=' + r.success + ' native=' + !!r.viaNative + ' exact=' + (text === NEW));
}

for (const c of cases) w(c);
w('DONE');
