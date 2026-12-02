import { launch } from './browser.mjs';
import { uiChatComplete } from '../src/browser/uiChat.mjs';

const OLD = 'Риск-контроль (risk control) — это процесс выявления, оценки и снижения вероятности неблагоприятных событий и их последствий для организации во всей своей деятельности.';
const NEW = 'Risk control (контроль рисков) — это комплекс стратегий, методов и процедур, которые компания применяет для выявления, оценки, предотвращения и минимизации потенциальных угроз и финансовых потерь в своей деятельности.';
const HTML = '<!doctype html><html><body><div id="log"></div><textarea></textarea><button aria-label="Send" id="b">send</button></body></html>';
const FIXTURE = new URL('./fixture.js', import.meta.url).pathname;
const w = (x) => process.stdout.write(x + String.fromCharCode(10));

const browser = await launch();

async function run(live) {
  const page = await browser.newPage();
  await page.setContent(HTML);
  await page.addScriptTag({ path: FIXTURE });
  await page.evaluate((a, o) => { window.__mode = 'rewrite'; window.__answer = a; window.__old = o; window.__deltas = []; window.__push = (t) => window.__deltas.push(t); }, NEW, OLD);
  page.evaluateStream = async (fn, cfg, cb) => {
    const res = await page.evaluate(fn, cfg);
    for (const t of await page.evaluate(() => window.__deltas)) cb(String(t));
    return res;
  };
  const seen = [];
  const opts = { pollMs: 150, maxMs: 14000, quiet: 4, minRun: 2000 };
  if (live) opts.live = true;
  const r = await uiChatComplete(page, { model: 'm', stream: true, messages: [{ role: 'user', content: 'q' }] }, (t) => seen.push(String(t)), opts);
  const text = String(r.data.choices[0].message.content);
  w('live=' + live + ' streamed=' + r.hasStreamedChunks
    + ' deltas=' + seen.length
    + ' content_len=' + text.length
    + ' exact=' + (text === NEW)
    + ' has_old=' + (text.indexOf('неблагоприятных') >= 0)
    + ' dup=' + (text.split(NEW).length - 1));
  await page.close();
}

await run(false);
await run(true);
await browser.close();
