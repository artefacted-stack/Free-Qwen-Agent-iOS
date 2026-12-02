import fs from 'node:fs';
import path from 'node:path';

function boundaryOf(contentType) {
    const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ''));
    if (!match) return null;
    return (match[1] || match[2] || '').trim();
}

function readAll(req, limit, onDone, onError) {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
        if (settled) return;
        total += chunk.length;
        if (total > limit) {
            settled = true;
            const error = new Error('Файл слишком большой');
            error.code = 'LIMIT_FILE_SIZE';
            error.status = 413;
            onError(error);
            req.destroy();
            return;
        }
        chunks.push(chunk);
    });
    req.on('end', () => {
        if (settled) return;
        settled = true;
        onDone(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
        if (settled) return;
        settled = true;
        onError(error);
    });
    req.on('aborted', () => {
        if (settled) return;
        settled = true;
        onError(new Error('Загрузка прервана'));
    });
}

function parseDisposition(line) {
    const out = {};
    const parts = String(line).split(';');
    for (const part of parts) {
        const [rawKey, ...rawValue] = part.split('=');
        const key = rawKey.trim().toLowerCase();
        if (!key) continue;
        let value = rawValue.join('=').trim();
        if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\"/g, '"');
        out[key] = value;
    }
    return out;
}

function parseParts(buffer, boundary) {
    const parts = [];
    const delimiter = Buffer.from('--' + boundary);
    let cursor = buffer.indexOf(delimiter);
    while (cursor !== -1) {
        const start = cursor + delimiter.length;
        const isFinal = buffer.slice(start, start + 2).toString() === '--';
        if (isFinal) break;
        const bodyStart = buffer.indexOf(Buffer.from('\r\n\r\n'), start);
        if (bodyStart === -1) break;
        const headerText = buffer.slice(start + 2, bodyStart).toString('utf8');
        const nextDelimiter = buffer.indexOf(delimiter, bodyStart);
        if (nextDelimiter === -1) break;
        let body = buffer.slice(bodyStart + 4, nextDelimiter);
        if (body.length >= 2 && body[body.length - 2] === 13 && body[body.length - 1] === 10) {
            body = body.slice(0, body.length - 2);
        }
        const headers = {};
        for (const line of headerText.split('\r\n')) {
            const sep = line.indexOf(':');
            if (sep < 0) continue;
            headers[line.slice(0, sep).trim().toLowerCase()] = line.slice(sep + 1).trim();
        }
        parts.push({ headers, body });
        cursor = nextDelimiter;
    }
    return parts;
}

function diskStorage(options) {
    return { kind: 'disk', destination: options.destination, filename: options.filename };
}

function memoryStorage() {
    return { kind: 'memory' };
}

function resolveDestination(storage, req, file, callback) {
    if (storage && typeof storage.destination === 'function') {
        storage.destination(req, file, (error, dir) => {
            if (error) callback(error);
            else callback(null, dir || process.cwd());
        });
        return;
    }
    callback(null, process.cwd());
}

function resolveFilename(storage, req, file, callback) {
    if (storage && typeof storage.filename === 'function') {
        storage.filename(req, file, (error, name) => {
            if (error) callback(error);
            else callback(null, name || file.originalname);
        });
        return;
    }
    callback(null, file.originalname);
}

function multer(options) {
    const settings = options || {};
    const storage = settings.storage || memoryStorage();
    const limit = settings.limits && settings.limits.fileSize ? settings.limits.fileSize : Infinity;

    const handle = (fieldName) => (req, res, next) => {
        const type = String(req.headers['content-type'] || '');
        if (!/^multipart\/form-data/i.test(type)) {
            next();
            return;
        }
        const boundary = boundaryOf(type);
        if (!boundary) {
            next(new Error('Некорректный multipart-запрос'));
            return;
        }
        readAll(req, limit, (buffer) => {
            let file = null;
            const fields = {};
            try {
                for (const part of parseParts(buffer, boundary)) {
                    const disposition = parseDisposition(part.headers['content-disposition'] || '');
                    if (!disposition.name) continue;
                    const original = disposition.filename === undefined ? null : path.basename(String(disposition.filename));
                    if (original === null) {
                        fields[disposition.name] = part.body.toString('utf8');
                        continue;
                    }
                    if (fieldName && disposition.name !== fieldName) continue;
                    if (file) continue;
                    file = {
                        fieldname: disposition.name,
                        originalname: original,
                        encoding: '7bit',
                        mimetype: part.headers['content-type'] || 'application/octet-stream',
                        size: part.body.length,
                        buffer: part.body
                    };
                }
                if (!file) {
                    req.body = Object.assign({}, req.body || {}, fields);
                    next();
                    return;
                }
                if (storage.kind === 'memory') {
                    req.body = Object.assign({}, req.body || {}, fields);
                    req.file = file;
                    next();
                    return;
                }
                resolveDestination(storage, req, file, (destError, dir) => {
                    if (destError) {
                        next(destError);
                        return;
                    }
                    resolveFilename(storage, req, file, (nameError, name) => {
                        if (nameError) {
                            next(nameError);
                            return;
                        }
                        const target = path.join(dir, name);
                        try {
                            fs.writeFileSync(target, file.buffer);
                        } catch (error) {
                            next(error);
                            return;
                        }
                        delete file.buffer;
                        file.destination = dir;
                        file.filename = name;
                        file.path = target;
                        req.body = Object.assign({}, req.body || {}, fields);
                        req.file = file;
                        next();
                    });
                });
            } catch (error) {
                next(error);
            }
        }, next);
    };

    return {
        single: (fieldName) => handle(fieldName),
        array: (fieldName) => handle(fieldName),
        none: () => handle(''),
        any: () => handle('')
    };
}

multer.diskStorage = diskStorage;
multer.memoryStorage = memoryStorage;

export default multer;
