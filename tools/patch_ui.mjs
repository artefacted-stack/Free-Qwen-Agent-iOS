import fs from 'node:fs';

const NL = String.fromCharCode(10);
const repo = process.argv[2] || process.env.QWEN_REPO || (process.env.HOME + '/FreeQwenApi');
const p = repo + '/src/api/chat.js';
const m = repo + '/src/browser/uiChat.mjs';
const bkp = p + '.uibak';

console.log('repo=' + repo);
if (!fs.existsSync(p)) { console.log('TARGET_MISSING ' + p); process.exit(1); }
const src = fs.readFileSync(p, 'utf8');
const anchor = 'async function executeApiRequest(page, apiUrl, payload, token, onChunk = null) {';
const hits = src.split(anchor).length - 1;
console.log('module_present=' + fs.existsSync(m));
console.log('anchor_hits=' + hits);
if (src.indexOf('QWEN_UI_TRANSPORT') >= 0) { console.log('ALREADY_APPLIED'); process.exit(0); }
if (hits !== 1) { console.log('NOT_APPLIED_BAD_ANCHOR'); process.exit(1); }
if (!fs.existsSync(bkp)) { fs.writeFileSync(bkp, src); console.log('backup=' + bkp); }
const block = [
  "    if (process.env.QWEN_UI_TRANSPORT === '1') {",
  '        try {',
  "            const mod = await import('../browser/uiChat.mjs');",
  '            const ui = await mod.uiChatComplete(page, payload, onChunk);',
  '            if (ui && ui.success) {',
  "                logInfo('UI transport answered through page context');",
  '                return ui;',
  '            }',
  "            logWarn('UI transport no answer: ' + ((ui && ui.error) || 'unknown'));",
  '        } catch (e) {',
  "            logWarn('UI transport unavailable: ' + ((e && e.message) || e));",
  '        }',
  '    }'
].join(NL);
const out = src.replace(anchor, anchor + NL + block);
fs.writeFileSync(p, out);
console.log('APPLIED bytes=' + out.length);
