import { launch } from './browser.mjs';
import { uiChatComplete } from '../src/browser/uiChat.mjs';

const ANSWER = 'RISK_CONTROL_IS_AN_ALIYUN_SHIELD_THAT_BLOCKS_AUTOMATED_CLIENTS_BEFORE_THEY_REACH_THE_MODEL_OK';
const HTML = '<!doctype html><html><body><div id="log"></div><textarea></textarea><button aria-label="Send" id="b">send</button></body></html>';
const FIXTURE = new URL('./fixture.js', import.meta.url).pathname;

const countOf = (hay, needle) => hay.split(needle).length - 1;

const browser = await launch();

async function run(mode, seedHtml) {
  const page = await browser.newPage();
  await page.setContent(HTML.replace('<div id="log"></div>', '<div id="log">' + (seedHtml || '') + '</div>'));
  await page.addScriptTag({ path: FIXTURE });
  await page.evaluate((m, a) => { window.__mode = m; window.__answer = a; }, mode, ANSWER);
  const deltas = [];
  const r = await uiChatComplete(page, { model: 'qwen3.7-plus', messages: [{ role: 'user', content: 'q' }] }, (t) => { deltas.push(String(t)); }, { pollMs: 150, maxMs: 12000, quiet: 4, minRun: 1500, live: true });
  const text = r.success ? String(r.data.choices[0].message.content) : JSON.stringify(r);
  return {
    mode: mode,
    text: text,
    copies: countOf(text, ANSWER),
    deltas: deltas.length,
    rerender: (r.uiMeta && r.uiMeta.rerender) || 0,
    hasOld: text.indexOf('OLD_ANSWER') >= 0
  };
}

const cases = [];
cases.push(await run('grow', ''));
cases.push(await run('nested', ''));
cases.push(await run('newnode', '<div class="markdown">OLD_ANSWER</div>'));
cases.push(await run('rerender', ''));

for (const c of cases) {
  const line = c.mode
    + ' copies=' + c.copies
    + ' deltas=' + c.deltas
    + ' rerender=' + c.rerender
    + ' hasOld=' + c.hasOld
    + ' head=' + c.text.slice(0, 46);
  process.stdout.write(line + String.fromCharCode(10));
}
async function runStream(mode, seedHtml) {
  const page = await browser.newPage();
  await page.setContent(HTML.replace('<div id="log"></div>', '<div id="log">' + (seedHtml || '') + '</div>'));
  await page.addScriptTag({ path: FIXTURE });
  await page.evaluate((m, a) => {
    window.__mode = m;
    window.__answer = a;
    window.__deltas = [];
    window.__push = function (t) { window.__deltas.push(t); };
  }, mode, ANSWER);
  page.evaluateStream = async (fn, cfg, cb) => {
    const res = await page.evaluate(fn, cfg);
    const joined = await page.evaluate(() => window.__deltas.join('~'));
    for (const t of String(joined).split('~')) { if (t) { cb(t); } }
    return res;
  };
  const deltas = [];
  const r = await uiChatComplete(page, { model: 'm', messages: [{ role: 'user', content: 'q' }] }, (t) => { deltas.push(String(t)); }, { pollMs: 150, maxMs: 12000, quiet: 4, minRun: 1500, live: true });
  const merged = deltas.join('');
  return {
    mode: mode,
    streamed: deltas.length,
    mergedCopies: countOf(merged, ANSWER),
    mergedHasOld: merged.indexOf('OLD_ANSWER') >= 0,
    mergedLen: merged.length,
    finalCopies: r.success ? countOf(String(r.data.choices[0].message.content), ANSWER) : -1
  };
}

const stream = [];
stream.push(await runStream('grow', ''));
stream.push(await runStream('newnode', '<div class="markdown">OLD_ANSWER</div>'));
stream.push(await runStream('stale', ''));
stream.push(await runStream('reuse', '<div class="markdown">' + ANSWER + '</div>'));
stream.push(await runStream('rerender', ''));

for (const s of stream) {
  const line2 = 'stream:' + s.mode
    + ' push_count=' + s.streamed
    + ' merged_copies=' + s.mergedCopies
    + ' merged_hasOld=' + s.mergedHasOld
    + ' merged_len=' + s.mergedLen
    + ' final_copies=' + s.finalCopies;
  process.stdout.write(line2 + String.fromCharCode(10));
}
await browser.close();
process.stdout.write('DONE' + String.fromCharCode(10));
