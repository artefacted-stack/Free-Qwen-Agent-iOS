// Login on a cold app: no browser tab yet, and every action that needs a
// WebView returns NSURLErrorCancelled (-999). That is what the device did on
// the first `npm run login`, so it must not throw and must end on a real tab.

import { startMock } from './mockenv.mjs';

const NL = String.fromCharCode(10);
const w = (x) => process.stdout.write(x + NL);
let fails = 0;
const check = (name, cond, extra) => {
    w((cond ? 'ok   ' : 'FAIL ') + name + (extra ? ' ' + extra : ''));
    if (!cond) fails += 1;
};

const mock = await startMock({ MOCK_COLD_START: '1', MOCK_TOKEN: 'token-' + 'x'.repeat(40) });
const browser = await import('../src/browser/browser.js?t=' + Date.now());
const minis = await import('../src/browser/minis.mjs?t=' + Date.now() + 'b');

try {
    check('cold_start_no_tabs', minis.tabs().length === 0, 'tabs=' + minis.tabs().length);

    let threw = null;
    try {
        const ok = await browser.initBrowser(true);
        check('initBrowser_returns_true', ok === true, 'ok=' + ok);
    } catch (error) {
        threw = error;
    }
    check('initBrowser_does_not_throw_on_cancel', threw === null, threw ? String(threw.message).slice(0, 60) : '');

    const afterOpen = minis.tabs();
    check('tab_opened_in_foreground', afterOpen.length === 1, 'tabs=' + afterOpen.length);
    check('tab_has_url', String(JSON.stringify(afterOpen)).includes('chat.qwen.ai'), JSON.stringify(afterOpen).slice(0, 60));

    const probe = minis.evalJs('const a = document.querySelector("textarea"); return JSON.stringify({ok: !!a, url: location.href});', { timeoutMs: 15000 });
    check('page_is_driveable_after_open', !!(probe && probe.ok), JSON.stringify(probe));

    const token = await browser.waitForLogin(20000);
    check('waitForLogin_finds_token', typeof token === 'string' && token.length > 20, 'len=' + String(token || '').length);

    minis.evalJs('localStorage.removeItem("token"); return "cleared";', { timeoutMs: 10000 });
    const missing = await browser.waitForLogin(2500);
    check('waitForLogin_times_out_without_token', missing === null, 'got=' + String(missing).slice(0, 20));
} finally {
    mock.stop();
}

w(fails === 0 ? 'DONE' : 'FAILED ' + fails);
process.exit(fails === 0 ? 0 : 1);
