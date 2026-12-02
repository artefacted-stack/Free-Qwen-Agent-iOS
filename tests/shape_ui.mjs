import { launch } from './browser.mjs';
import { uiChatComplete } from '../src/browser/uiChat.mjs';

const ANSWER = 'RISK_CONTROL_IS_AN_ALIYUN_SHIELD_THAT_BLOCKS_AUTOMATED_CLIENTS';
const HTML = '<!doctype html><html><body><div id="log"></div><textarea></textarea>'
  + '<button aria-label="Send" data-answer="' + ANSWER + '">send</button>'
  + '<scr' + 'ipt>document.querySelector("button").addEventListener("click",function(){'
  + 'var n=document.createElement("div");n.className="markdown";document.getElementById("log").appendChild(n);'
  + 'var f=this.getAttribute("data-answer"),i=0;'
  + 'var iv=setInterval(function(){i=Math.min(f.length,i+6);n.textContent=f.slice(0,i);if(i>=f.length){clearInterval(iv);}},100);'
  + '});</scr' + 'ipt></body></html>';

const browser = await launch();
const page = await browser.newPage();
await page.setContent(HTML);

const deltas = [];
const payload = { model: 'qwen3.7-plus', messages: [{ role: 'user', content: 'what is risk control' }] };
const r = await uiChatComplete(page, payload, (t) => { deltas.push(String(t)); });
process.stdout.write('RESULT ' + JSON.stringify(r) + String.fromCharCode(10));
process.stdout.write('DELTAS ' + deltas.length + String.fromCharCode(10));
process.stdout.write('CONTENT_OK ' + (r.data.choices[0].message.content === ANSWER) + String.fromCharCode(10));
process.stdout.write('FLAGS ' + r.hasStreamedChunks + '/' + r.isStreamingResult + '/' + r.viaUi + String.fromCharCode(10));

const bad = await uiChatComplete(page, { messages: [{ role: 'user', content: '' }] }, null);
process.stdout.write('EMPTY_PROMPT ' + JSON.stringify(bad) + String.fromCharCode(10));
await browser.close();
