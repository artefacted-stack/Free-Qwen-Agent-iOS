// Login against a real (mock) app: the proxy must NOT open or navigate a tab.
// It only looks for Qwen tabs and reads the session from whichever one has it.

import { startMock } from './mockenv.mjs';

const NL = String.fromCharCode(10);
const w = (x) => process.stdout.write(x + NL);
let fails = 0;
const check = (name, cond, extra) => {
    w((cond ? 'ok   ' : 'FAIL ') + name + (extra ? ' ' + extra : ''));
    if (!cond) fails += 1;
};

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.' + 'mock-device-token'.repeat(3);
const mock = await startMock({ MOCK_COLD_START: '1', MOCK_TOKEN: TOKEN });
const browser = await import('../src/browser/browser.js?t=' + Date.now());
const minis = await import('../src/browser/minis.mjs?t=' + Date.now() + 'b');

try {
    check('cold_start_no_tabs', minis.tabs().length === 0, 'tabs=' + minis.tabs().length);
    check('no_qwen_session_when_empty', browser.findQwenSession() === null);
    check('no_qwen_tabs_when_empty', browser.qwenTabs().length === 0);

    // initBrowser must not create anything and must not throw.
    let threw = null;
    try {
        const ok = await browser.initBrowser();
        check('initBrowser_returns_true', ok === true, 'ok=' + ok);
    } catch (error) {
        threw = error;
    }
    check('initBrowser_does_not_throw', threw === null, threw ? String(threw.message).slice(0, 60) : '');
    check('initBrowser_opens_no_tab', minis.tabs().length === 0, 'tabs=' + minis.tabs().length);

    // A tab on the wrong site must be ignored, not driven.
    minis.newTab('https://example.com/');
    check('non_qwen_tab_ignored', browser.findQwenSession() === null, 'tabs=' + minis.tabs().length);

    // The user opens Qwen themselves; the proxy picks the session up from it.
    minis.newTab('https://chat.qwen.ai/');
    const qwen = browser.qwenTabs();
    check('qwen_tab_found', qwen.length === 1, JSON.stringify(qwen).slice(0, 60));
    check('tabs_parsed_from_text', minis.parseTabs('Open tabs:' + NL + '  Tab 2: Qwen \u2014 https://chat.qwen.ai/c/1 *')[0].id === 2);
    check('tabs_parse_empty_reply', minis.parseTabs('No tabs open.').length === 0);
    check('tabs_parse_agent_tag', minis.parseTabs('  Tab 1: x \u2014 https://example.com/ [agent deadbeef]')[0].url === 'https://example.com/');

    const session = browser.findQwenSession();
    check('session_found_in_tab', !!(session && session.token), session ? 'where=' + session.where : 'none');
    check('session_token_matches', !!session && session.token === TOKEN, 'len=' + String(session && session.token).length);

    const token = await browser.waitForLogin(8000);
    check('waitForLogin_returns_token', token === TOKEN, 'len=' + String(token || '').length);

    // Losing the session must time out instead of hanging forever.
    minis.evalJs('localStorage.removeItem("token"); return "cleared";', { timeoutMs: 10000 });
    const missing = await browser.waitForLogin(3000);
    check('waitForLogin_times_out', missing === null, 'got=' + String(missing).slice(0, 20));
} finally {
    mock.stop();
}

w(fails === 0 ? 'DONE' : 'FAILED ' + fails);
process.exit(fails === 0 ? 0 : 1);
