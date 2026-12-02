// Login against a real (mock) app: the proxy opens one Qwen tab itself, waits
// for the user to sign in, and reads the session from that tab. MINIS_AUTO_TAB=0
// keeps it completely hands-off.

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
    check('qwen_tabs_when_empty', browser.qwenTabs().length === 0);

    // Hands-off mode: nothing is created, boot does not throw.
    process.env.MINIS_AUTO_TAB = '0';
    let threw = null;
    try {
        const ok = await browser.initBrowser();
        check('initBrowser_returns_true', ok === true, 'ok=' + ok);
    } catch (error) {
        threw = error;
    }
    check('initBrowser_does_not_throw', threw === null, threw ? String(threw.message).slice(0, 60) : '');
    check('auto_tab_off_creates_nothing', minis.tabs().length === 0, 'tabs=' + minis.tabs().length);

    const idle = await browser.waitForLogin(2500);
    check('auto_tab_off_times_out', idle === null, 'got=' + String(idle).slice(0, 12));
    check('auto_tab_off_still_no_tabs', minis.tabs().length === 0, 'tabs=' + minis.tabs().length);

    // Default mode: the proxy opens the tab, then finds the session in it.
    process.env.MINIS_AUTO_TAB = '1';
    const token = await browser.waitForLogin(15000);
    check('waitForLogin_returns_token', token === TOKEN, 'len=' + String(token || '').length);

    const opened = minis.tabs();
    check('tab_opened_by_proxy', opened.length === 1, 'tabs=' + opened.length);
    check('opened_tab_is_qwen', /chat\.qwen\.ai/.test(String(opened[0] && opened[0].url)), String(opened[0] && opened[0].url));

    const state = browser.pageState();
    check('page_state_read', !!(state && /chat\.qwen\.ai/.test(state.url)), state ? state.url : 'none');
    check('page_state_sees_chat_input', !!(state && state.input), state ? 'input=' + state.input : 'none');

    // Exactly one tab: a second one would mean a second WebView and a second session.
    check('login_creates_single_tab', minis.tabs().length === 1, 'tabs=' + minis.tabs().length);

    // The app releases tabs when the process that used them exits. The next call
    // must re-open the single tab instead of failing the request.
    minis.action('close_tab', {});
    check('tabs_released', minis.tabs().length === 0, 'tabs=' + minis.tabs().length);
    const context = browser.getBrowserContext();
    const page = await context.newPage();
    const href = await page.evaluate(() => String(location.href));
    check('page_self_heals_after_release', String(href).includes('qwen.ai'), 'href=' + String(href).slice(0, 40));
    check('self_heal_creates_single_tab', minis.tabs().length === 1, 'tabs=' + minis.tabs().length);

    const session = browser.findQwenSession();
    check('session_pinned_after_login', !!(session && session.token === TOKEN), session ? 'where=' + session.where : 'none');

    // A tab on another site is ignored rather than driven.
    minis.newTab('https://example.com/');
    check('non_qwen_tab_ignored', browser.qwenTabs().length === 0, JSON.stringify(browser.qwenTabs()));

    // The reply shape the app uses for new_tab is parsed, not guessed.
    const openedAgain = minis.openTab('https://chat.qwen.ai/');
    check('open_tab_reply_parsed', openedAgain.id === 0, 'id=' + openedAgain.id);

    // The app appends `  tab_id: N` to execute_js output; a token must come out
    // clean or fetch rejects the Authorization header outright.
    const stamped = minis.evalJs('return localStorage.getItem("token");', { timeoutMs: 10000 });
    check('token_survives_tab_footer', stamped === TOKEN, 'len=' + String(stamped || '').length);
    check('footer_stripper', minis.stripTabFooter('{"a":1}' + NL + '  tab_id: 7') === '{"a":1}');

    check('tabs_parsed_from_text', minis.parseTabs('Open tabs:' + NL + '  Tab 2: Qwen \u2014 https://chat.qwen.ai/c/1 *')[0].id === 2);
    check('tabs_parse_empty_reply', minis.parseTabs('No tabs open.').length === 0);
    check('tabs_parse_agent_tag', minis.parseTabs('  Tab 1: x \u2014 https://example.com/ [agent deadbeef]')[0].url === 'https://example.com/');
} finally {
    mock.stop();
}

w(fails === 0 ? 'DONE' : 'FAILED ' + fails);
process.exit(fails === 0 ? 0 : 1);
