// Authentication against the OpenMinis WKWebView.
// There is no separate browser to log into: the user signs in inside the app,
// and this module only watches that tab for a usable token.
import { saveSession } from './session.js';
import { setAuthenticationStatus, getAuthenticationStatus, getBrowserContext, restartBrowserInHeadlessMode } from './browser.js';
import { extractAuthToken } from '../api/chat.js';
import { logInfo, logError, logWarn } from '../logger/index.js';
import { PAGE_TIMEOUT } from '../config.js';
import { evalJs, tabs as listOpenTabs } from './minis.mjs';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const PROBE = 'const t = (function(){ try { return localStorage.getItem("token"); } catch (e) { return null; } })();'
  + ' const a = document.querySelector("textarea");'
  + ' return JSON.stringify({token: t || "", input: !!a, url: location.href});';

// Read-only: nothing here navigates. A call on an empty pool would make the app
// create a tab, so the page is only touched when a tab already exists.
function readPage() {
  if (!listOpenTabs().length) return { token: '', input: false, url: '' };
  try {
    const r = evalJs(PROBE, { timeoutMs: 25000 });
    return r && typeof r === 'object' ? r : { token: '', input: false, url: '' };
  } catch {
    return { token: '', input: false, url: '' };
  }
}

async function waitForToken(ms) {
  const deadline = Date.now() + ms;
  let last = readPage();
  while (Date.now() < deadline) {
    if (last.token) return last;
    await delay(1200);
    last = readPage();
  }
  return last;
}

async function promptUser(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    const onData = (data) => {
      process.stdin.removeListener('data', onData);
      process.stdin.pause();
      resolve(String(data).trim());
    };
    process.stdin.resume();
    process.stdin.once('data', onData);
  });
}

export async function checkAuthentication() {
  try {
    if (getAuthenticationStatus()) return true;
    logInfo('Проверка авторизации через OpenMinis...');
    let state = readPage();
    if (!state.input && !state.token) state = await waitForToken(Math.min(PAGE_TIMEOUT, 20000));
    if (state.token) {
      logInfo('Авторизация обнаружена (токен в localStorage)');
      setAuthenticationStatus(true);
      try {
        await extractAuthToken(getBrowserContext(), true);
        await saveSession(getBrowserContext());
      } catch (e) { logWarn('Не удалось обновить сессию: ' + ((e && e.message) || e)); }
      return true;
    }
    logWarn('Токен не найден — открой chat.qwen.ai в браузере OpenMinis (в этом же чате) и войди');
    return false;
  } catch (e) {
    logError('Ошибка при проверке авторизации', e);
    setAuthenticationStatus(false);
    return false;
  }
}

export async function startManualAuthentication(context, skipRestart = false) {
  try {
    process.stdout.write([
      '------------------------------------------------------',
      '               НЕОБХОДИМА АВТОРИЗАЦИЯ',
      '------------------------------------------------------',
      '1. В OpenMinis открой браузер в этом чате',
      '2. Перейди на https://chat.qwen.ai и войди в аккаунт',
      '3. Вернись сюда и нажми ENTER',
      '------------------------------------------------------'
    ].join(String.fromCharCode(10)) + String.fromCharCode(10));
    await promptUser('После входа нажмите ENTER для продолжения...');

    const state = await waitForToken(Math.min(PAGE_TIMEOUT, 45000));
    if (state.token) {
      logInfo('Авторизация подтверждена.');
      setAuthenticationStatus(true);
      await saveSession(getBrowserContext());
      await extractAuthToken(getBrowserContext(), true);
      if (!skipRestart) await restartBrowserInHeadlessMode();
      return true;
    }
    logWarn('Авторизация не удалась: токен не появился.');
    setAuthenticationStatus(false);
    return false;
  } catch (e) {
    logError('Ошибка при ручной авторизации', e);
    setAuthenticationStatus(false);
    return false;
  }
}

export async function checkVerification() {
  if (!listOpenTabs().length) return false;
  try {
    const r = evalJs('return JSON.stringify({title: document.title});', { timeoutMs: 15000 });
    return !!(r && String(r.title || '').indexOf('Verification') >= 0);
  } catch {
    return false;
  }
}
