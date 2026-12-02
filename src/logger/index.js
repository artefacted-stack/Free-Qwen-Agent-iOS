// Zero-dependency logger. On an iPhone inside the OpenMinis sandbox every
// imported package costs start-up time and RAM, so this replaces winston+morgan.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { LOG_LEVEL, LOG_MAX_SIZE, LOG_MAX_FILES, LOGS_DIR } from '../config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.resolve(__dirname, '..', '..', LOGS_DIR);
const NL = String.fromCharCode(10);

const LEVELS = { error: 0, warn: 1, info: 2, http: 3, debug: 4, raw: 5 };
const COLORS = { error: 31, warn: 33, info: 32, http: 36, debug: 34, raw: 35 };
const threshold = LEVELS[String(LOG_LEVEL || 'info')] ?? LEVELS.info;
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const toFile = /^(1|true|yes|on)$/i.test(String(process.env.LOG_TO_FILE || ''));

let streams = null;

function openStreams() {
  if (streams) return streams;
  try {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    streams = {
      combined: fs.createWriteStream(path.join(LOG_DIR, 'combined.log'), { flags: 'a' }),
      error: fs.createWriteStream(path.join(LOG_DIR, 'error.log'), { flags: 'a' }),
      http: fs.createWriteStream(path.join(LOG_DIR, 'http.log'), { flags: 'a' }),
      raw: fs.createWriteStream(path.join(LOG_DIR, 'raw-responses.log'), { flags: 'a' })
    };
    for (const stream of Object.values(streams)) stream.on('error', () => { void 0; });
  } catch {
    streams = false;
  }
  return streams || null;
}

function rotate(file) {
  try {
    const stat = fs.statSync(file);
    if (stat.size < LOG_MAX_SIZE) return;
    const keep = Math.max(1, LOG_MAX_FILES);
    fs.renameSync(file, file + '.' + Date.now());
    const dir = path.dirname(file);
    const base = path.basename(file);
    const old = fs.readdirSync(dir).filter((f) => f.startsWith(base + '.')).sort();
    for (const f of old.slice(0, Math.max(0, old.length - keep))) {
      try { fs.unlinkSync(path.join(dir, f)); } catch { void 0; }
    }
  } catch { void 0; }
}

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

function write(level, message) {
  if (LEVELS[level] == null || LEVELS[level] > threshold) return;
  const text = typeof message === 'string' ? message : String(message);
  const line = stamp() + ' [' + level + '] ' + text;

  if (useColor && typeof process.stdout.write === 'function') {
    process.stdout.write('\u001b[' + COLORS[level] + 'm' + line + '\u001b[0m' + NL);
  } else {
    process.stdout.write(line + NL);
  }

  if (!toFile) return;
  const s = openStreams();
  if (!s) return;
  rotate(path.join(LOG_DIR, 'combined.log'));
  s.combined.write(line + NL);
  if (level === 'error') s.error.write(line + NL);
  if (level === 'http') s.http.write(line + NL);
  if (level === 'raw') s.raw.write(line + NL);
}

export function logInfo(message) { write('info', message); }
export function logWarn(message) { write('warn', message); }
export function logDebug(message) { write('debug', message); }
export function logRaw(message) { write('raw', message); }
export function logHttp(message) { write('http', message); }

export function logError(message, error) {
  if (error) {
    write('error', String(message) + ': ' + (error.message || error));
    if (error.stack) write('error', error.stack);
  } else {
    write('error', message);
  }
}

// Drop-in for morgan's middleware contract: (req, res, next).
export function logHttpRequest(req, res, next) {
  if (LEVELS.http > threshold) return next();
  const started = process.hrtime.bigint();
  res.once('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const ip = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '-';
    write('http', ip + ' ' + req.method + ' ' + req.originalUrl + ' ' + res.statusCode + ' ' + (res.getHeader('content-length') || '-') + ' - ' + ms.toFixed(1) + ' ms');
  });
  next();
}

export default { logHttpRequest, logInfo, logError, logWarn, logDebug, logRaw, logHttp };
