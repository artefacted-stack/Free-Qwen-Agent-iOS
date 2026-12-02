// The contract with OpenMinis: envelope shape, quiet mode, error envelope,
// and the wedged-call behaviour from GH#245.
import { startMock } from './mockenv.mjs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'mock', 'minis-browser-use');
const NL = String.fromCharCode(10);
const w = (x) => process.stdout.write(x + NL);
let fails = 0;
const check = (name, cond, extra) => {
  w((cond ? 'ok   ' : 'FAIL ') + name + (extra ? ' ' + extra : ''));
  if (!cond) fails += 1;
};

const mock = await startMock({ MOCK_MODE: 'grow', MOCK_ANSWER: 'CONTRACT_OK', MOCK_CHUNK_MS: '20' });
const env = Object.assign({}, process.env, { MOCK_PORT: String(mock.port) });

const run = (args, extraEnv) => spawnSync(CLI, args, { encoding: 'utf8', env: Object.assign({}, env, extraEnv || {}) });

{
  const r = run(['--json', '{"action":"execute_js","script":"return JSON.stringify({v:1})"}']);
  const envl = JSON.parse(r.stdout);
  check('envelope_ok', envl.ok === true);
  check('envelope_tool', envl.tool === 'minis-browser-use');
  check('envelope_action', envl.action === 'execute_js');
  // The app stamps `  tab_id: N` onto every tab-contextual result; the raw CLI
  // envelope keeps it, the transport (src/browser/minis.mjs) strips it.
  check('envelope_data_text', envl.data && envl.data.text === '{"v":1}' + NL + '  tab_id: 0');
  check('exit_zero', r.status === 0);
}
{
  const r = run(['execute_js', '--script', 'return JSON.stringify({v:2})']);
  const envl = JSON.parse(r.stdout);
  check('subcommand_form', envl.ok === true && JSON.parse(envl.data.text.split(NL)[0]).v === 2);
}
{
  const r = run(['-q', '--json', '{"action":"get_page_info"}']);
  const data = JSON.parse(r.stdout);
  check('quiet_mode_data_only', data.ok === true && data.text !== undefined && data.tool === undefined);
}
{
  const r = run(['--json', '{"action":"execute_js","script":"throw new Error(\\"boom\\")"}']);
  const envl = JSON.parse(r.stdout);
  check('error_envelope', envl.ok === false && envl.error && envl.error.code);
  check('error_exit_nonzero', r.status !== 0);
}
{
  const r = run(['--json', 'not json']);
  const envl = JSON.parse(r.stdout);
  check('invalid_args', envl.ok === false && envl.error.code === 'INVALID_ARGS');
}
{
  const r = run(['--json', '{"action":"navigate","url":"https://chat.qwen.ai/"}']);
  const envl = JSON.parse(r.stdout);
  check('navigate_ok', envl.ok === true);
  const info = JSON.parse(run(['-q', '--json', '{"action":"get_page_info"}']).stdout);
  check('navigate_applied', String(info.text).indexOf('chat.qwen.ai') >= 0);
}
mock.stop();

// wedged call: the mock really hangs, the transport must bound it, not wait forever
const hung = await startMock({ MOCK_MODE: 'grow', MOCK_HANG_MS: '9000' });
process.env.MINIS_BROWSER_CLI = CLI;
process.env.MOCK_PORT = String(hung.port);
process.env.MINIS_CALL_TIMEOUT = '2500';
{
  const t0 = Date.now();
  const minis = await import('../src/browser/minis.mjs?h=' + Date.now());
  let code = '';
  try { minis.evalJs('return 1', { timeoutMs: 2500 }); } catch (e) { code = e.code; }
  const ms = Date.now() - t0;
  check('wedged_call_bounded', code === 'CLI_TIMEOUT' && ms < 12000, 'code=' + code + ' ms=' + ms);
}
hung.stop();

w(fails ? 'FAILURES=' + fails : 'DONE');
process.exit(fails ? 1 : 0);
