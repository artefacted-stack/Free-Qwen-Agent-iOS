// The device showed "Не удалось создать чат: TypeError: Load failed" — WebKit
// aborts a fetch that starts while the tab is still navigating. The proxy must
// survive that: wait for a loaded page and retry the call once.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mockenv.mjs';

const NL = String.fromCharCode(10);
const w = (x) => process.stdout.write(x + NL);
let fails = 0;
const check = (name, cond, extra) => {
    w((cond ? 'ok   ' : 'FAIL ') + name + (extra ? ' ' + extra : ''));
    if (!cond) fails += 1;
};

const ANSWER = 'Ответ после повтора запроса на странице.';
// One failure per endpoint: POST /chats/new and POST /chat/completions each
// throw once, exactly like a fetch racing a navigation.
const mock = await startMock({ MOCK_MODE: 'grow', MOCK_ANSWER: ANSWER, MOCK_CHUNK_MS: '15', MOCK_CHUNK: '9', MOCK_LOAD_FAILS: '1' });

const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fq-loadfail-'));
fs.writeFileSync(path.join(sessionDir, 'tokens.json'), JSON.stringify([{ id: 'mock', token: 'mock', invalid: false }]));

const port = 3311;
process.env.PORT = String(port);
process.env.HOST = '127.0.0.1';
process.env.SESSION_DIR = sessionDir;
process.env.SKIP_ACCOUNT_MENU = '1';
process.env.QWEN_UI_TRANSPORT = '1';
process.env.PAGE_POOL_SIZE = '1';
process.env.LOG_LEVEL = 'warn';

await import('../index.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitUp = async () => {
    for (let i = 0; i < 100; i++) {
        try {
            const r = await fetch('http://127.0.0.1:' + port + '/api/models');
            if (r.ok) return true;
        } catch { /* not yet */ }
        await sleep(250);
    }
    return false;
};

try {
    check('server_up', await waitUp());

    const response = await fetch('http://127.0.0.1:' + port + '/api/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'qwen-native', messages: [{ role: 'user', content: 'привет' }] })
    });
    const body = (await response.text()) || '';
    check('chat_http_200_despite_load_failed', response.status === 200, 'status=' + response.status);

    let content = '';
    try {
        const parsed = JSON.parse(body);
        content = String((parsed.choices && parsed.choices[0] && parsed.choices[0].message && parsed.choices[0].message.content) || '');
    } catch { /* keep the raw body */ }
    check('answer_after_retry', content.trim() === ANSWER, 'len=' + content.length);
    check('no_error_leaked', body.indexOf('TypeError') < 0, body.slice(0, 80));
} finally {
    mock.stop();
}

w(fails === 0 ? 'DONE' : 'FAILED ' + fails);
process.exit(fails === 0 ? 0 : 1);
