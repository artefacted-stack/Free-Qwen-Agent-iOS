// Zero-dependency HTTP layer: express-compatible subset + multipart upload.
// Guards the contract the proxy relies on after express/multer were removed.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from '../src/http/app.js';
import multer from '../src/http/multipart.js';

let failures = 0;
let checks = 0;
const ok = (name, condition, detail) => {
    checks++;
    if (condition) {
        console.log('ok   ' + name + (detail ? ' ' + detail : ''));
        return;
    }
    failures++;
    console.log('FAIL ' + name + (detail ? ' ' + detail : ''));
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fq-http-'));
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ limit: '1mb', extended: true }));
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') return res.sendStatus(200);
    next();
});

const storage = multer.diskStorage({
    destination(req, file, cb) { cb(null, dir); },
    filename(req, file, cb) { cb(null, 'up-' + file.originalname); }
});
const upload = multer({ storage, limits: { fileSize: 1024 * 1024 } });

const api = express.Router();
api.use((req, res, next) => {
    req.url = req.url.replace(/\/v[12](?=\/|$)/g, '').replace(/\/+/g, '/');
    next();
});
api.get('/models', (req, res) => res.json({ data: [{ id: 'qwen-native' }] }));
api.post('/echo', (req, res) => res.json({ body: req.body, query: req.query }));
api.get('/accounts/:id', (req, res) => res.json({ id: req.params.id, agent: req.get('user-agent') || '' }));
api.post('/accounts/:id/label', (req, res) => res.json({ id: req.params.id, label: req.body.label }));
api.post('/files/upload', upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'no file' });
    res.json({ name: req.file.originalname, size: req.file.size, onDisk: fs.existsSync(req.file.path) });
});
api.get('/boom', () => { throw new Error('kaboom'); });
api.post('/chat/completions', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.write('data: ' + JSON.stringify({ chunk: 1 }) + '\n\n');
    res.write('data: ' + JSON.stringify({ chunk: 2 }) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
});
app.use('/api', api);
app.get(['/', '/dashboard'], (req, res) => res.send('<html>dash</html>'));
app.use((req, res) => res.status(404).json({ error: 'nope' }));
app.use((err, req, res, next) => {
    const badJson = err instanceof SyntaxError && err.status === 400 && Object.prototype.hasOwnProperty.call(err, 'body');
    if (badJson) return res.status(400).json({ error: 'bad json' });
    res.status(500).json({ error: 'boom' });
});

const server = http.createServer((req, res) => app.handleRequest(req, res));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;

try {
    const models = await (await fetch(base + '/api/models')).json();
    ok('shim_get_json', models.data[0].id === 'qwen-native');

    const versioned = await (await fetch(base + '/api/v1/models')).json();
    ok('shim_mount_and_rewrite', versioned.data[0].id === 'qwen-native');

    const posted = await (await fetch(base + '/api/echo?x=1&y=two', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hello: 'world' })
    })).json();
    ok('shim_json_body', posted.body.hello === 'world');
    ok('shim_query', posted.query.x === '1' && posted.query.y === 'two');

    const urlenc = await (await fetch(base + '/api/echo', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'a=1&b=2'
    })).json();
    ok('shim_urlencoded', urlenc.body.a === '1' && urlenc.body.b === '2');

    const param = await (await fetch(base + '/api/accounts/acc_42', { headers: { 'user-agent': 'probe/1' } })).json();
    ok('shim_params', param.id === 'acc_42');
    ok('shim_req_get', param.agent === 'probe/1');

    const labelled = await (await fetch(base + '/api/accounts/acc_7/label', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'main' })
    })).json();
    ok('shim_param_body', labelled.id === 'acc_7' && labelled.label === 'main');

    const badJson = await fetch(base + '/api/echo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"broken":'
    });
    ok('shim_bad_json_400', badJson.status === 400, 'status=' + badJson.status);

    const boom = await fetch(base + '/api/boom');
    ok('shim_error_middleware', boom.status === 500, 'status=' + boom.status);

    const missing = await fetch(base + '/api/nothing-here');
    ok('shim_404', missing.status === 404);

    const options = await fetch(base + '/api/models', { method: 'OPTIONS' });
    const cors = options.headers.get('access-control-allow-origin');
    ok('shim_options_cors', options.status === 200 && cors === '*', 'cors=' + cors);

    const dash = await (await fetch(base + '/dashboard')).text();
    ok('shim_send_pages', dash.includes('dash'));

    const sse = await fetch(base + '/api/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] })
    });
    const sseText = (await sse.text()) || '';
    ok('shim_sse_type', (sse.headers.get('content-type') || '').includes('text/event-stream'));
    ok('shim_sse_body', sseText.includes('"chunk":2') && sseText.includes('[DONE]'));

    const boundary = '----fq' + crypto.randomBytes(6).toString('hex');
    const payload = Buffer.from('hello-upload-' + crypto.randomBytes(4).toString('hex'));
    const multipartBody = Buffer.concat([
        Buffer.from('--' + boundary + '\r\n'),
        Buffer.from('Content-Disposition: form-data; name="note"\r\n\r\n'),
        Buffer.from('caption\r\n'),
        Buffer.from('--' + boundary + '\r\n'),
        Buffer.from('Content-Disposition: form-data; name="file"; filename="pic.txt"\r\n'),
        Buffer.from('Content-Type: text/plain\r\n\r\n'),
        payload,
        Buffer.from('\r\n--' + boundary + '--\r\n')
    ]);
    const uploadRes = await fetch(base + '/api/files/upload', {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=' + boundary },
        body: multipartBody
    });
    const uploaded = await uploadRes.json();
    ok('multipart_status', uploadRes.status === 200, 'status=' + uploadRes.status);
    ok('multipart_meta', uploaded.name === 'pic.txt' && uploaded.size === payload.length, 'size=' + uploaded.size);
    ok('multipart_on_disk', uploaded.onDisk === true);
    const written = fs.readFileSync(path.join(dir, 'up-pic.txt'));
    ok('multipart_bytes', written.equals(payload), 'len=' + written.length);

    const noFile = await fetch(base + '/api/files/upload', {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=' + boundary },
        body: Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="note"\r\n\r\nx\r\n--' + boundary + '--\r\n')
    });
    ok('multipart_no_file_400', noFile.status === 400, 'status=' + noFile.status);
} finally {
    await new Promise((resolve) => server.close(resolve));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* sandbox fs */ }
}

console.log(failures === 0 ? 'DONE' : 'FAILED ' + failures + '/' + checks);
process.exit(failures === 0 ? 0 : 1);
