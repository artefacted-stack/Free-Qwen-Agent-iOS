// Minimal DOM good enough for the page scripts: query by class fragment,
// attribute and tag, textContent, events, textarea value accessor.
const NL = String.fromCharCode(10);

class MiniNode {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.className = '';
    this.attrs = {};
    this.childNodes = [];
    this.listeners = {};
    this._text = '';
    this.parentNode = null;
  }
  get children() { return this.childNodes; }
  get textContent() {
    if (this.childNodes.length) return this.childNodes.map((c) => c.textContent).join('');
    return this._text;
  }
  set textContent(v) {
    this.childNodes = [];
    this._text = String(v == null ? '' : v);
  }
  appendChild(node) {
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i >= 0) { this.childNodes.splice(i, 1); node.parentNode = null; }
    return node;
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] == null ? null : this.attrs[name]; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener(type, fn) {
    const list = this.listeners[type] || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(evt) {
    const type = evt && evt.type;
    const list = (this.listeners[type] || []).slice();
    evt.target = evt.target || this;
    for (const fn of list) fn(evt);
    const bubble = evt && evt.bubbles && this.parentNode;
    if (bubble) this.parentNode.dispatchEvent(evt);
    return true;
  }
  click() { this.dispatchEvent({ type: 'click', bubbles: true }); }
  focus() {}
  matches(sel) { return matchOne(this, sel); }
  querySelector(sel) {
    const found = findAll(this, sel);
    return found.length ? found[0] : null;
  }
  querySelectorAll(sel) { return findAll(this, sel); }
}

class MiniTextArea extends MiniNode {
  constructor() {
    super('textarea');
    this._value = '';
  }
  get value() { return this._value; }
  set value(v) { this._value = String(v == null ? '' : v); }
}

function selectors(sel) {
  const parts = [];
  const classFrag = sel.match(/\[\s*class\s*\*=\s*["']([^"']+)["']\s*\]/);
  const attrEq = sel.match(/\[\s*([\w-]+)\s*=\s*["']([^"']+)["']\s*\]/);
  const cls = sel.match(/^\.([\w-]+)$/);
  const tag = sel.match(/^([a-zA-Z][\w-]*)$/);
  return {
    classFrag: classFrag ? classFrag[1] : '',
    attr: attrEq ? { name: attrEq[1], value: attrEq[2] } : null,
    cls: cls ? cls[1] : '',
    tag: tag ? tag[1].toLowerCase() : ''
  };
}

function matchOne(node, sel) {
  const s = selectors(sel);
  if (s.classFrag && String(node.className || '').indexOf(s.classFrag) < 0) return false;
  if (s.attr && String(node.attrs[s.attr.name] || '') !== s.attr.value) return false;
  if (s.cls) {
    const classes = String(node.className || '').split(/\s+/);
    if (classes.indexOf(s.cls) < 0) return false;
  }
  if (s.tag && node.tagName.toLowerCase() !== s.tag) return false;
  return true;
}

function findAll(root, sel) {
  const out = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (matchOne(child, sel)) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

export function createEnvironment() {
  const root = new MiniNode('html');
  const body = new MiniNode('body');
  root.appendChild(body);
  const document = {
    documentElement: root,
    body,
    querySelector: (sel) => findAll(root, sel)[0] || null,
    querySelectorAll: (sel) => findAll(root, sel),
    createElement: (tag) => (String(tag).toLowerCase() === 'textarea' ? new MiniTextArea() : new MiniNode(tag)),
    addEventListener: () => {},
    listeners: {}
  };
  const window = {
    document,
    location: { href: 'about:blank' },
    HTMLTextAreaElement: MiniTextArea,
    Event: class MiniEvent {
      constructor(type, init) { this.type = type; this.bubbles = !!(init && init.bubbles); }
    },
    console
  };
  window.window = window;
  return { window, document, root, body, MiniNode, MiniTextArea };
}

// ── scenario: computes page state from wall-clock time ──────────────────────

export function buildChatPage(env, scenario, now) {
  const { body, MiniNode, MiniTextArea } = env;
  body.childNodes = [];
  const area = new MiniTextArea();
  const button = new MiniNode('button');
  button.setAttribute('aria-label', 'Send');
  button.className = 'send-button';
  area.appendChild(new MiniNode('span'));
  body.appendChild(area);
  body.appendChild(button);

  const state = scenario || {};
  const elapsed = state.startedAt ? Math.max(0, now - state.startedAt) : -1;
  const chunkMs = Number(state.chunkMs || 120);
  const chunk = Number(state.chunk || 8);
  const mode = state.mode || 'grow';
  const answer = String(state.answer || 'MOCK_ANSWER');
  const oldAnswer = String(state.old || 'MOCK_OLD_ANSWER');
  const steps = elapsed < 0 ? 0 : Math.floor(elapsed / chunkMs);

  const addNode = (text, cls) => {
    const outer = new MiniNode('div');
    outer.className = cls || 'custom-qwen-markdown';
    const inner = new MiniNode('div');
    inner.className = 'qwen-markdown qwen-markdown-loose';
    const para = new MiniNode('div');
    para.className = 'qwen-markdown-paragraph';
    const txt = new MiniNode('div');
    txt.className = 'qwen-markdown-text';
    const node = new MiniNode('div');
    node.className = 'qwen-markdown-text-node';
    node.textContent = text;
    txt.appendChild(node);
    para.appendChild(txt);
    inner.appendChild(para);
    outer.appendChild(inner);
    body.appendChild(outer);
    return node;
  };

  if (elapsed >= 0) {
    if (mode === 'rewrite') {
      if (elapsed < 900) addNode(oldAnswer);
      else addNode(answer.slice(0, Math.min(answer.length, steps * chunk)));
    } else if (mode === 'newnode') {
      if (elapsed >= 400) addNode(answer.slice(0, Math.min(answer.length, (steps - 3) * chunk)));
    } else if (mode === 'native') {
      // no DOM answer on the native path
    } else if (mode === 'tooljson' || mode === 'grow' || mode === 'slow') {
      addNode(answer.slice(0, Math.min(answer.length, steps * chunk)));
    }
  }
  return { area, button };
}
