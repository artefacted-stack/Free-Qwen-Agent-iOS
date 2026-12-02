import http from 'node:http';
import fs from 'node:fs';

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.txt': 'text/plain; charset=utf-8'
};

const METHODS = ['get', 'post', 'put', 'delete', 'patch', 'all', 'options', 'head'];

function splitUrl(rawUrl) {
    const value = typeof rawUrl === 'string' ? rawUrl : '/';
    const cut = value.indexOf('?');
    const pathname = cut < 0 ? value : value.slice(0, cut);
    const search = cut < 0 ? '' : value.slice(cut + 1);
    return { pathname: pathname || '/', search };
}

function normalize(pathname) {
    if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1) || '/';
    return pathname || '/';
}

function segments(pathname) {
    return normalize(pathname).split('/');
}

function paramsMatch(pattern, pathname) {
    if (pattern === '/' || pattern === '') return normalize(pathname) === '/' ? {} : null;
    const want = segments(pattern);
    const have = segments(pathname);
    if (want.length !== have.length) return null;
    const params = {};
    for (let i = 0; i < want.length; i++) {
        const w = want[i];
        if (w.charCodeAt(0) === 58) {
            params[w.slice(1)] = decode(have[i]);
        } else if (w !== have[i]) {
            return null;
        }
    }
    return params;
}

function prefixMatch(pattern, pathname) {
    if (pattern === '/' || pattern === '') return { params: {}, rest: pathname };
    const norm = normalize(pathname);
    const base = normalize(pattern);
    if (norm === base) return { params: {}, rest: '/' };
    if (norm.startsWith(base + '/')) return { params: {}, rest: norm.slice(base.length) || '/' };
    return null;
}

function decode(value) {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function parseQuery(search) {
    const out = {};
    if (!search) return out;
    const params = new URLSearchParams(search);
    for (const [key, value] of params) {
        if (Object.prototype.hasOwnProperty.call(out, key)) {
            const current = out[key];
            out[key] = Array.isArray(current) ? current.concat(value) : [current, value];
        } else {
            out[key] = value;
        }
    }
    return out;
}

function toBytes(limit) {
    if (typeof limit === 'number') return limit;
    if (typeof limit === 'string') {
        const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i.exec(limit.trim());
        if (match) {
            const units = { b: 1, kb: 1024, mb: 1024 * 1024, gb: 1024 * 1024 * 1024 };
            return Math.floor(Number(match[1]) * (units[(match[2] || 'b').toLowerCase()] || 1));
        }
    }
    return Infinity;
}

function httpError(message, status) {
    const error = new Error(message);
    error.status = status;
    error.statusCode = status;
    return error;
}

function readBody(req, limit, onDone, onError) {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
        if (settled) return;
        total += chunk.length;
        if (total > limit) {
            settled = true;
            onError(httpError('request entity too large', 413));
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
        onError(httpError('request aborted', 400));
    });
}

function decorate(req, res) {
    if (!req.query) {
        Object.defineProperty(req, 'query', { configurable: true, get: () => parseQuery(splitUrl(req.url).search) });
    }
    if (!req.params) req.params = {};
    if (req.originalUrl === undefined) req.originalUrl = req.url;
    if (req.ip === undefined) req.ip = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : 'unknown';
    req.get = (name) => {
        const key = String(name).toLowerCase();
        if (key === 'referer' || key === 'referrer') return req.headers.referer || req.headers.referrer || '';
        return req.headers[key];
    };
    Object.defineProperty(req, 'path', { configurable: true, get: () => splitUrl(req.url).pathname });

    res.status = (code) => {
        res.statusCode = Number(code) || 200;
        return res;
    };
    res.set = (name, value) => {
        if (Array.isArray(value)) res.setHeader(name, value);
        else res.setHeader(name, String(value));
        return res;
    };
    res.header = (name, value) => (value === undefined ? res.getHeader(name) : res.set(name, value));
    res.append = (name, value) => {
        const current = res.getHeader(name);
        if (current === undefined) res.setHeader(name, String(value));
        else res.setHeader(name, String(current) + ', ' + String(value));
        return res;
    };
    res.type = (value) => {
        const text = String(value);
        res.setHeader('Content-Type', text.includes('/') ? text : MIME['.' + text] || text);
        return res;
    };
    res.send = (payload) => {
        if (res.writableEnded) return res;
        if (payload === undefined || payload === null) {
            res.end();
            return res;
        }
        let buffer;
        if (Buffer.isBuffer(payload)) {
            buffer = payload;
            if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/octet-stream');
        } else if (typeof payload === 'object') {
            return res.json(payload);
        } else {
            buffer = Buffer.from(String(payload), 'utf8');
            if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'text/html; charset=utf-8');
        }
        if (!res.getHeader('Content-Length')) res.setHeader('Content-Length', String(buffer.length));
        res.end(buffer);
        return res;
    };
    res.json = (payload) => {
        if (res.writableEnded) return res;
        const body = Buffer.from(JSON.stringify(payload === undefined ? null : payload), 'utf8');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(body.length));
        res.end(body);
        return res;
    };
    res.sendStatus = (code) => {
        res.status(code);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(String(code));
        return res;
    };
    res.sendFile = (filePath) => {
        let body;
        try {
            body = fs.readFileSync(filePath);
        } catch (error) {
            res.status(404).json({ error: 'Файл не найден' });
            return res;
        }
        const dot = String(filePath).lastIndexOf('.');
        const type = dot < 0 ? 'application/octet-stream' : MIME[String(filePath).slice(dot).toLowerCase()] || 'application/octet-stream';
        res.setHeader('Content-Type', type);
        res.setHeader('Content-Length', String(body.length));
        res.end(body);
        return res;
    };
}

function makeLayer(kind, method, pattern, handlers) {
    const isArrayPattern = Array.isArray(pattern);
    return {
        kind,
        method: String(method || '').toUpperCase(),
        patterns: isArrayPattern ? pattern : [pattern],
        handlers: handlers.flat().filter((fn) => typeof fn === 'function')
    };
}

function router() {
    const stack = [];

    const register = (kind, method, args) => {
        let pattern = '/';
        const rest = [];
        for (const item of args) {
            if (typeof item === 'string' || Array.isArray(item) || item instanceof RegExp) {
                if (!rest.length && pattern === '/') pattern = item;
                else rest.push(item);
            } else {
                rest.push(item);
            }
        }
        const handlers = rest.filter((fn) => typeof fn === 'function');
        if (handlers.length) stack.push(makeLayer(kind, method, pattern, handlers));
        return api;
    };

    const dispatch = (req, res, out) => {
        let index = 0;
        let error = null;

        const step = (err) => {
            if (err) error = err;
            if (index >= stack.length) {
                out(error);
                return;
            }
            const layer = stack[index++];
            const parsedUrl = splitUrl(req.url);
            const currentPath = parsedUrl.pathname;
            let params = null;
            let restUrl = null;

            if (layer.kind === 'use') {
                for (const pattern of layer.patterns) {
                    if (pattern instanceof RegExp) {
                        if (pattern.test(currentPath)) {
                            params = {};
                            restUrl = currentPath;
                            break;
                        }
                        continue;
                    }
                    const hit = prefixMatch(pattern, currentPath);
                    if (hit) {
                        params = hit.params;
                        restUrl = hit.rest;
                        break;
                    }
                }
                if (!params) {
                    step();
                    return;
                }
            } else {
                if (layer.method !== 'ALL' && layer.method !== req.method.toUpperCase()) {
                    step();
                    return;
                }
                for (const pattern of layer.patterns) {
                    if (pattern instanceof RegExp) {
                        const match = pattern.exec(currentPath);
                        if (match) {
                            params = { 0: match[0] };
                            break;
                        }
                        continue;
                    }
                    const hit = paramsMatch(pattern, currentPath);
                    if (hit) {
                        params = hit;
                        break;
                    }
                }
                if (!params) {
                    step();
                    return;
                }
            }

            const handlers = layer.handlers;
            let cursor = 0;

            const runNext = (handlerError) => {
                if (handlerError) error = handlerError;
                if (cursor >= handlers.length) {
                    step(error);
                    return;
                }
                const handler = handlers[cursor++];
                const isErrorHandler = handler.length === 4;
                if (error && !isErrorHandler) {
                    runNext();
                    return;
                }
                if (!error && isErrorHandler) {
                    runNext();
                    return;
                }

                if (layer.kind === 'use') {
                    req.params = params;
                    const savedUrl = req.url;
                    if (restUrl !== null && restUrl !== currentPath) req.url = parsedUrl.search ? restUrl + '?' + parsedUrl.search : restUrl;
                    const restore = () => {
                        req.url = savedUrl;
                    };
                    try {
                        if (error) handler(error, req, res, (nextError) => {
                            restore();
                            runNext(nextError);
                        });
                        else if (handler.handle && typeof handler.handle === 'function') {
                            handler.handle(req, res, (nextError) => {
                                restore();
                                runNext(nextError);
                            });
                        } else handler(req, res, (nextError) => {
                            runNext(nextError);
                        });
                    } catch (caught) {
                        restore();
                        runNext(caught);
                    }
                    return;
                }

                req.params = params;
                try {
                    handler(req, res, (nextError) => runNext(nextError));
                } catch (caught) {
                    runNext(caught);
                }
            };

            runNext();
        };

        step();
    };

    const api = (req, res, next) => dispatch(req, res, next || ((err) => { if (err) throw err; }));

    api.handle = dispatch;
    api.use = (...args) => register('use', '', args);
    api.all = (...args) => register('route', 'ALL', args);
    for (const method of METHODS) {
        if (method === 'all') continue;
        api[method] = (...args) => register('route', method, args);
    }
    return api;
}

function createApp() {
    const app = router();

    app.handleRequest = (req, res) => {
        decorate(req, res);
        app.handle(req, res, (err) => {
            if (!err) return;
            if (!res.headersSent) {
                res.status(500).json({ error: 'Внутренняя ошибка сервера' });
                return;
            }
            try {
                res.end();
            } catch {
                process.emitWarning(String(err && err.message ? err.message : err));
            }
        });
    };
    app.listen = (port, host, callback) => {
        const server = http.createServer((req, res) => app.handleRequest(req, res));
        server.keepAliveTimeout = 65000;
        server.requestTimeout = 0;
        server.headersTimeout = 66000;
        const args = [port];
        if (host) args.push(host);
        if (typeof callback === 'function') args.push(callback);
        return server.listen(...args);
    };
    return app;
}

function json(options) {
    const limit = toBytes(options && options.limit);
    return function jsonMiddleware(req, res, next) {
        const method = String(req.method || '').toUpperCase();
        if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
            req.body = req.body || {};
            next();
            return;
        }
        const type = String(req.headers['content-type'] || '');
        if (!/^application\/(?:[\w.+-]*\+)?json/i.test(type)) {
            next();
            return;
        }
        readBody(req, limit, (buffer) => {
            if (!buffer.length) {
                req.body = {};
                next();
                return;
            }
            try {
                const parsed = JSON.parse(buffer.toString('utf8'));
                req.body = parsed && typeof parsed === 'object' ? parsed : {};
                next();
            } catch (error) {
                error.status = 400;
                error.body = buffer;
                next(error);
            }
        }, next);
    };
}

function urlencoded(options) {
    const limit = toBytes(options && options.limit);
    return function urlencodedMiddleware(req, res, next) {
        const method = String(req.method || '').toUpperCase();
        if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
            req.body = req.body || {};
            next();
            return;
        }
        const type = String(req.headers['content-type'] || '');
        if (!/^application\/x-www-form-urlencoded/i.test(type)) {
            next();
            return;
        }
        readBody(req, limit, (buffer) => {
            req.body = parseQuery(buffer.toString('utf8'));
            next();
        }, next);
    };
}

export default Object.assign(createApp, { Router: router, json, urlencoded, raw: () => ((req, res, next) => next()) });
