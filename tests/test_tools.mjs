// composePrompt / tool protocol / tool-JSON detection — pure functions, no page.
import { composePrompt } from '../src/browser/uiChat.mjs';

const w = (x) => process.stdout.write(x + String.fromCharCode(10));
let fails = 0;
const check = (name, cond, extra) => {
  w((cond ? 'ok   ' : 'FAIL ') + name + (extra ? ' ' + extra : ''));
  if (!cond) fails += 1;
};

const tools = [{
  type: 'function',
  function: { name: 'get_weather', description: 'weather', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }
}];

const a = composePrompt({ tools, messages: [{ role: 'user', content: 'погода?' }] });
check('tools_protocol_present', a.indexOf('TOOLS AVAILABLE') >= 0);
check('tools_schema_in_prompt', a.indexOf('"get_weather"') >= 0);
check('tools_contract_json', a.indexOf('"tool_calls":[{"name"') >= 0);
check('user_text_kept', a.indexOf('погода?') >= 0);

const b = composePrompt({ system_message: 'TOOL CALLING ADAPTER ACTIVE: answer with tool_calls JSON', tools, messages: [{ role: 'user', content: 'x' }] });
check('adapter_prompt_not_duplicated', b.split('TOOLS AVAILABLE').length - 1 === 0);
check('adapter_system_kept', b.indexOf('ADAPTER ACTIVE') >= 0);

const c = composePrompt({ messages: [{ role: 'system', content: 'S' }, { role: 'user', content: [{ type: 'text', text: 'p1' }, { type: 'text', text: 'p2' }] }] });
check('system_first', c.indexOf('S') === 0);
check('array_parts_joined', c.indexOf('p1') >= 0 && c.indexOf('p2') > c.indexOf('p1'));

const d = composePrompt({ messages: [] });
check('empty_prompt', d === '');

const raw = '```json\n{"tool_calls":[{"name":"a","arguments":{}}]}\n```';
const e = composePrompt({ tools, system_message: raw, messages: [{ role: 'user', content: 'q' }] });
check('no_double_protocol', e.split('To call tools answer').length - 1 === 0);

w(fails ? 'FAILURES=' + fails : 'DONE');
process.exit(fails ? 1 : 0);
