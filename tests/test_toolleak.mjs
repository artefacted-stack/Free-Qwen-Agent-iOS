import { launch } from './browser.mjs';
import { uiChatComplete } from '../src/browser/uiChat.mjs';

const w = (x) => process.stdout.write(x + String.fromCharCode(10));
const NL = String.fromCharCode(10);
const HTML = '<!doctype html><html><body><div id="log"></div><textarea></textarea><button aria-label="Send" id="b">send</button></body></html>';
const FIXTURE = new URL('./fixture.js', import.meta.url).pathname;
const TOOLS = [{ type: 'function', function: { name: 'get_weather', description: 'w', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }];
const JSON_ANSWER = '```json' + NL + '{"tool_calls":[{"name":"get_weather","arguments":{"city":"Berlin"}}]}' + NL + '```';
const PROSE = 'Сейчас в Берлине плюс двенадцать градусов.';

const browser = await launch();

async function run(answer) {
  const page = await browser.newPage();
  await page.setContent(HTML);
  await page.addScriptTag({ path: FIXTURE });
  await page.evaluate((a) => {
    window.__mode = 'grow';
    window.__answer = a;
    window.__deltas = [];
    window.__push = function (t) { window.__deltas.push(t); };
  }, answer);
  page.evaluateStream = async (fn, cfg, cb) => {
    const res = await page.evaluate(fn, cfg);
    const arr = await page.evaluate(() => window.__deltas);
    for (const t of arr) { cb(String(t)); }
    return res;
  };
  const seen = [];
  const r = await uiChatComplete(page, { model: 'm', stream: true, tools: TOOLS, messages: [{ role: 'user', content: 'погода?' }] }, (t) => seen.push(String(t)), { pollMs: 150, maxMs: 12000, quiet: 4, minRun: 2000 });
  const content = r.data ? r.data.choices[0].message.content : null;
  let parsedName = 'n/a';
  try { parsedName = JSON.parse(String(content)).tool_calls[0].name; } catch (e) { parsedName = 'not-json'; }
  return { streamed: r.hasStreamedChunks, onchunk: seen.length, head: String(content).slice(0, 40), parsedName: parsedName, len: String(content).length };
}

const toolCase = await run(JSON_ANSWER);
w('TOOLJSON streamed=' + toolCase.streamed + ' onchunk=' + toolCase.onchunk + ' parsed=' + toolCase.parsedName + ' len=' + toolCase.len);
w('TOOLJSON head=' + JSON.stringify(toolCase.head));

const proseCase = await run(PROSE);
w('PROSE streamed=' + proseCase.streamed + ' onchunk=' + proseCase.onchunk + ' len=' + proseCase.len + ' head=' + JSON.stringify(proseCase.head));

await browser.close();
w('DONE_LEAK');
