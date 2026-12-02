import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { initBrowser, shutdownBrowser, waitForLogin } from '../browser/browser.js';
import { loadTokens, saveTokens, markValid, removeToken } from '../api/tokenManager.js';
import { loadAuthToken } from '../browser/session.js';
import { logInfo, logError, logWarn } from '../logger/index.js';
import { prompt } from './prompt.js';
import { formatForgetMeAiWatermark } from './branding.js';
import { SESSION_DIR, ACCOUNTS_DIR } from '../config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function ensureAccountDir(id) {
    const accountDir = path.resolve(__dirname, '..', '..', SESSION_DIR, ACCOUNTS_DIR, id);
    if (!fs.existsSync(accountDir)) fs.mkdirSync(accountDir, { recursive: true });
    return accountDir;
}

export async function addAccountInteractive() {
    logInfo('======================================================');
    logInfo('Добавление нового аккаунта Qwen');
    logInfo(formatForgetMeAiWatermark());
    logInfo('Открой в OpenMinis браузер, перейди на https://chat.qwen.ai и войди в аккаунт.');
    logInfo('Вкладку прокси не открывает и не перезагружает — он только читает токен из твоей вкладки.');
    logInfo('Как войдёшь, вернись в терминал: жду до 10 минут, токен подхватится сам.');
    logInfo('======================================================');

    const ok = await initBrowser({ announce: false });
    if (!ok) {
        logError('Не удалось запустить браузер: minis-browser-use не отвечает.');
        return null;
    }

    let token = await waitForLogin(600000);

    if (!token) {
        token = loadAuthToken();
        if (token) logInfo('Токен получен из сохранённого файла.');
    }

    if (!token) {
        logError('Токен не появился за 10 минут. Открой chat.qwen.ai в браузере OpenMinis, войди и повтори: npm run login');
        await shutdownBrowser();
        return null;
    }

    await shutdownBrowser();

    const id = 'acc_' + Date.now();
    ensureAccountDir(id);
    fs.writeFileSync(path.resolve(__dirname, '..', '..', SESSION_DIR, ACCOUNTS_DIR, id, 'token.txt'), token, 'utf8');

    const list = loadTokens();
    list.push({ id, token, resetAt: null });
    saveTokens(list);

    logInfo(`Аккаунт '${id}' добавлен. Всего аккаунтов: ${list.length}`);
    logInfo('======================================================');
    return id;
}

export async function interactiveAccountMenu() {
    while (true) {
        console.log('\n=== Меню управления аккаунтами ===');
        console.log(formatForgetMeAiWatermark());
        console.log('1 - Добавить новый аккаунт');
        console.log('2 - Завершить');
        const choice = await prompt('Ваш выбор (1/2): ');
        if (choice === '1') await addAccountInteractive();
        else if (choice === '2') break;
        else console.log('Неверный выбор.');
    }
}

export async function reloginAccountInteractive() {
    const tokens = loadTokens();
    const invalids = tokens.filter(t => t.invalid);
    if (!invalids.length) {
        console.log('Нет аккаунтов, требующих повторного входа.');
        await prompt('Нажмите ENTER чтобы вернуться в меню...');
        return;
    }

    console.log('\nАккаунты с истекшим токеном:');
    invalids.forEach((t, idx) => console.log(`${idx + 1} - ${t.id}`));
    const choice = await prompt('Выберите номер аккаунта для повторного входа: ');
    const num = parseInt(choice, 10);
    if (isNaN(num) || num < 1 || num > invalids.length) {
        console.log('Неверный выбор.');
        return;
    }
    const account = invalids[num - 1];

    logInfo(`Повторная авторизация для ${account.id}`);
    logInfo(formatForgetMeAiWatermark());
    logInfo('Открой chat.qwen.ai в браузере OpenMinis и войди — жду до 10 минут, вкладку не трогаю.');
    const ok = await initBrowser({ announce: false });
    if (!ok) { logError('Не удалось запустить браузер.'); return; }

    const token = await waitForLogin(600000);
    await shutdownBrowser();

    if (!token) { logError('Токен не получен: войдите в Qwen во вкладке OpenMinis и повторите.'); return; }

    markValid(account.id, token);
    fs.writeFileSync(path.resolve(__dirname, '..', '..', SESSION_DIR, ACCOUNTS_DIR, account.id, 'token.txt'), token, 'utf8');
    logInfo(`Токен обновлён для ${account.id}`);
}

export async function removeAccountInteractive() {
    const tokens = loadTokens();
    if (!tokens.length) {
        console.log('Нет сохранённых аккаунтов.');
        await prompt('ENTER чтобы вернуться...');
        return;
    }

    console.log('\nДоступные аккаунты:');
    tokens.forEach((t, idx) => console.log(`${idx + 1} - ${t.id}`));
    const choice = await prompt('Номер аккаунта, который нужно удалить (или ENTER для отмены): ');
    if (!choice) return;
    const num = parseInt(choice, 10);
    if (isNaN(num) || num < 1 || num > tokens.length) {
        console.log('Неверный выбор.');
        await prompt('ENTER чтобы вернуться...');
        return;
    }

    const acc = tokens[num - 1];
    const confirm = await prompt(`Точно удалить ${acc.id}? (y/N): `);
    if (confirm.toLowerCase() !== 'y') return;

    removeToken(acc.id);
    const dir = path.resolve(__dirname, '..', '..', SESSION_DIR, ACCOUNTS_DIR, acc.id);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });

    logInfo(`Аккаунт ${acc.id} удалён.`);
    await prompt('ENTER чтобы вернуться...');
}
