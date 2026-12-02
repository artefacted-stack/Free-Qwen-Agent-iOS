import json
import time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

PAGE = """<!doctype html>
<html><body>
<div id="log"></div>
<textarea></textarea>
<button aria-label="Send">send</button>
<script>
document.querySelector('button').addEventListener('click', function () {
  var x = new XMLHttpRequest();
  x.open('POST', '/api/v2/services/a/chat/completions?chat_id=spa-thread', true);
  x.setRequestHeader('Content-Type', 'application/json');
  x.send(JSON.stringify({ messages: [{ role: 'user', content: 'SPA ORIGINAL BODY' }], stream: true, chat_id: 'spa-thread' }));
  x.onreadystatechange = function () {
    if (x.readyState === 4) { document.title = 'DONE'; }
  };
});
</script>
</body></html>"""

MODE = {'mode': 'tools'}


class H(BaseHTTPRequestHandler):
    def log_message(self, *args):
        return

    def do_GET(self):
        if self.path == '/mode/plain':
            MODE['mode'] = 'plain'
        if self.path == '/mode/punish':
            MODE['mode'] = 'punish'
        if self.path == '/mode/tools':
            MODE['mode'] = 'tools'
        body = PAGE.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0'))
        raw = self.rfile.read(n) if n else b''
        with open('/tmp/nc_seen.json', 'wb') as f:
            f.write(raw)
        mode = MODE['mode']
        self.send_response(200)
        if mode == 'punish':
            payload = json.dumps({"ret": ["FAIL_SYS_USER_VALIDATE", "RGV587_ERROR::SM"], "data": {"url": "x/_____tmd_____/punish"}}).encode()
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()

        def emit(obj):
            line = ('data: ' + json.dumps(obj) + '\n\n').encode('utf-8')
            self.wfile.write(('%x\r\n' % len(line)).encode() + line + b'\r\n')
            self.wfile.flush()

        if mode == 'tools':
            emit({"choices": [{"delta": {"content": "checking "}}]})
            time.sleep(0.15)
            emit({"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {"name": "get_weather"}}]}}]})
            time.sleep(0.15)
            emit({"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": '{"city":"Berlin"}'}}]}}]})
            time.sleep(0.15)
            emit({"choices": [{"delta": {}, "finish_reason": "tool_calls"}], "usage": {"total_tokens": 7}, "response.created": {"response_id": "resp_42"}})
        else:
            for t in ['Погода ', 'в Берлине ', '+12C.']:
                emit({"choices": [{"delta": {"content": t}}]})
                time.sleep(0.15)
            emit({"choices": [{"delta": {}, "finish_reason": "stop"}], "usage": {"total_tokens": 3}})
        done = b'data: [DONE]\n\n'
        self.wfile.write(('%x\r\n' % len(done)).encode() + done + b'\r\n')
        self.wfile.write(b'0\r\n\r\n')
        self.wfile.flush()


ThreadingHTTPServer(('127.0.0.1', 8098), H).serve_forever()
