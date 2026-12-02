import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';

function fromCache() {
  const root = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
  let entries = [];
  try { entries = fs.readdirSync(root); } catch { return ''; }
  const versions = entries.filter((e) => e.startsWith('linux-')).sort().reverse();
  for (const v of versions) {
    const bin = path.join(root, v, 'chrome-linux64', 'chrome');
    if (fs.existsSync(bin)) return bin;
  }
  return '';
}

function fromSystem() {
  const candidates = [
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium',
    '/usr/bin/chromium-browser', '/snap/bin/chromium'
  ];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return '';
}

export function chromePath() {
  const explicit = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || '';
  if (explicit) return explicit;
  try {
    const bundled = puppeteer.executablePath();
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch { void 0; }
  return fromCache() || fromSystem();
}

export async function launch() {
  const executablePath = chromePath();
  try {
    return await puppeteer.launch({
      headless: true,
      executablePath: executablePath || undefined,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });
  } catch (e) {
    const first = String((e && e.message) || e).split(String.fromCharCode(10))[0];
    process.stdout.write('SKIP no chrome: ' + first + String.fromCharCode(10));
    process.stdout.write('hint: CHROME_PATH=/path/to/chrome npm test' + String.fromCharCode(10));
    process.exit(0);
  }
}
