import { composePrompt, uiChatComplete } from '../src/browser/uiChat.mjs';
import { launch } from './browser.mjs';

const w = (x) => process.stdout.write(x + String.fromCharCode(10));
const NL = String.fromCharCode(10);

const tools = [{
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'Current weather for a city',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
  }
}];

const withSys = composePrompt({
  model: 'qwen3.7-plus',
  system_message: 'You are a helpful agent.' + NL + NL + 'You are behind a proxy that converts your JSON into real OpenAI tool_calls.',
  tools: tools,
  messages: [{ role: 'user', content: 'what is the weather in Berlin?' }]
});

const withoutSys = composePrompt({
  messages: [{ role: 'user', content: 'what is the weather in Berlin?' }],
  tools: tools
});

const partsArray = composePrompt({ messages: [{ role: 'user', content: [{ type: 'text', text: 'p1' }, { type: 'text', text: 'p2' }] }] });

w('CASE_sys_starts=' + withSys.startsWith('You are a helpful agent.'));
w('CASE_sys_has_user=' + (withSys.indexOf('what is the weather in Berlin?') > 0));
w('CASE_sys_no_dup=' + (withSys.split('TOOLS AVAILABLE').length - 1));
w('CASE_plain_tools_has_protocol=' + (withoutSys.indexOf('"tool_calls"') > 0) + ' has_schema=' + (withoutSys.indexOf('get_weather') > 0));
w('CASE_parts_join=' + JSON.stringify(partsArray));

const ANSWER_JSON = '```json' + NL + '{"tool_calls":[{"name":"get_weather","arguments":{"city":"Berlin"}}]}' + NL + '```';
const HTML = '<!doctype html><html><body><div id="log"></div><textarea></textarea>'
  + '<button aria-label="Send" id="b">send</button>'
  + '<scr' + 'ipt>document.getElementById("b").addEventListener("click",function(){'
  + 'window.__typed=document.querySelector("textarea").value;'
  + 'var h=document.getElementById("log");var n=document.createElement("div");n.className="markdown";h.appendChild(n);'
  + 'n.textContent=' + JSON.stringify(ANSWER_JSON) + ';'
  + '});</scr' + 'ipt></body></html>';

const browser = await launch();
const page = await browser.newPage();
await page.setContent(HTML);
const res = await uiChatComplete(page, {
  model: 'qwen3.7-plus',
  system_message: 'You are a helpful agent.' + NL + NL + 'You are behind a proxy that converts your JSON into real OpenAI tool_calls.',
  tools: tools,
  messages: [{ role: 'user', content: 'what is the weather in Berlin?' }]
}, null, { pollMs: 150, maxMs: 4000, quiet: 3, minRun: 400 });
const typed = await page.evaluate(() => window.__typed);
w('PAGE_typed_has_system=' + (typed.indexOf('real OpenAI tool_calls') >= 0));
w('PAGE_typed_has_user=' + (typed.indexOf('what is the weather in Berlin?') >= 0));
w('RESULT_content=' + JSON.stringify(res.success ? res.data.choices[0].message.content : res));
const fence = String(res.data.choices[0].message.content).match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
w('FENCE_STRIPPED_OK=' + (!!fence));
await browser.close();
w('DONE');
