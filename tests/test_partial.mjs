import { launch } from './browser.mjs';
import { uiChatComplete } from '../src/browser/uiChat.mjs';

const w = (x) => process.stdout.write(x + String.fromCharCode(10));
const ANSWER = 'RISK_CONTROL_IS_AN_ALIYUN_SHIELD_THAT_BLOCKS_AUTOMATED_CLIENTS_BEFORE_THEY_REACH_THE_MODEL_OK';
const HTML = '<!doctype html><html><body><div id="log"></div><textarea></textarea><button aria-label="Send" id="b">send</button></body></html>';
const FIXTURE = new URL('./fixture.js', import.meta.url).pathname;

const browser = await launch();

async function run(dropMode) {
  const page = await browser.newPage();
  await page.setContent(HTML);
  await page.addScriptTag({ path: FIXTURE });
  await page.evaluate((a) => {
    window.__mode = 'grow';
    window.__answer = a;
    window.__deltas = [];
    window.__push = function (t) { window.__deltas.push(t); };
  }, ANSWER);
  page.evaluateStream = async (fn, cfg, cb) => {
    const res = await page.evaluate(fn, cfg);
    const arr = await page.evaluate(() => window.__deltas);
    const send = dropMode === 'tail_only' ? arr.slice(-1) : arr;
    for (const t of send) { cb(String(t)); }
    return res;
  };
  const seen = [];
  const r = await uiChatComplete(page, { model: 'm', stream: true, messages: [{ role: 'user', content: 'q' }] }, (t) => seen.push(String(t)), { pollMs: 150, maxMs: 12000, quiet: 4, minRun: 1500, live: true });
  const content = r.data ? String(r.data.choices[0].message.content) : 'NO_DATA';
  return {
    mode: dropMode,
    streamed: r.hasStreamedChunks,
    deltas: seen.length,
    forwarded_len: seen.join('').length,
    content_len: content.length,
    content_ok: content === ANSWER,
    content_copies: content.split(ANSWER).length - 1
  };
}

const full = await run('all');
const partial = await run('tail_only');
for (const r of [full, partial]) {
  w(r.mode + ' streamed=' + r.streamed + ' deltas=' + r.deltas + ' forwarded=' + r.forwarded_len + ' content_len=' + r.content_len + ' content_ok=' + r.content_ok);
}
const page2 = await browser.newPage();
await page2.setContent(HTML);
const r3 = await uiChatComplete(page2, { model: 'm', stream: true, tools: [{ type: 'function', function: { name: 'x' } }], messages: [{ role: 'user', content: 'q' }] }, null, { pollMs: 150, maxMs: 6000, armWait: 1200, sendTries: 2 });
w('native_bail native_error=' + ((r3.native_error) || 'none') + ' error=' + (r3.error || 'none'));
const page3 = await browser.newPage();
await page3.setContent(HTML);
await page3.addScriptTag({ path: FIXTURE });
await page3.evaluate((a) => {
  window.__mode = 'grow';
  window.__answer = a;
  window.__deltas = [];
  window.__push = function (t) { window.__deltas.push(t); };
}, ANSWER);
page3.evaluateStream = async (fn, cfg, cb) => {
  const res = await page3.evaluate(fn, cfg);
  const arr = await page3.evaluate(() => window.__deltas);
  for (const t of arr) { cb(String(t)); }
  return res;
};
const seen3 = [];
const r4 = await uiChatComplete(page3, { model: 'm', stream: true, messages: [{ role: 'user', content: 'q' }] }, (t) => seen3.push(String(t)), { pollMs: 150, maxMs: 12000, quiet: 4, minRun: 1500 });
w('LIVEOFF streamed=' + r4.hasStreamedChunks + ' deltas=' + seen3.length + ' content_ok=' + (String(r4.data.choices[0].message.content) === ANSWER));

await browser.close();
w('DONE_PARTIAL');
