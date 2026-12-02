(function () {
  function mk(cls) {
    var d = document.createElement('div');
    d.className = cls;
    return d;
  }
  function stream(node, text, step, done) {
    var i = 0;
    var iv = setInterval(function () {
      i = Math.min(text.length, i + step);
      node.textContent = text.slice(0, i);
      if (i >= text.length) {
        clearInterval(iv);
        if (done) { done(); }
      }
    }, 100);
  }
  document.getElementById('b').addEventListener('click', function () {
    var host = document.getElementById('log');
    var full = String(window.__answer);
    var mode = String(window.__mode);
    if (mode === 'grow') {
      var n = mk('markdown');
      host.appendChild(n);
      stream(n, full, 6, null);
    } else if (mode === 'nested') {
      var outer = mk('markdown-body');
      var inner = mk('markdown');
      outer.appendChild(inner);
      host.appendChild(outer);
      stream(inner, full, 6, null);
    } else if (mode === 'newnode') {
      var nn = mk('markdown');
      host.appendChild(nn);
      stream(nn, full, 6, null);
    } else if (mode === 'stale') {
      var oldNode = mk('markdown');
      oldNode.textContent = full;
      host.appendChild(oldNode);
      var staleNew = mk('markdown');
      host.appendChild(staleNew);
      stream(staleNew, full, 6, null);
    } else if (mode === 'reuse') {
      var existing = host.querySelectorAll('[class*="markdown"]');
      var reuseNode = existing.length ? existing[existing.length - 1] : null;
      if (!reuseNode) { reuseNode = mk('markdown'); host.appendChild(reuseNode); }
      reuseNode.textContent = '';
      stream(reuseNode, full, 6, null);
    } else if (mode === 'rewrite') {
      var old = mk('markdown');
      old.textContent = String(window.__old || '');
      host.appendChild(old);
      setTimeout(function () {
        var fresh = mk('markdown');
        host.removeChild(old);
        host.appendChild(fresh);
        stream(fresh, full, 40, null);
      }, 600);
    } else if (mode === 'rerender') {
      var a = mk('markdown');
      host.appendChild(a);
      var half = Math.floor(full.length * 0.6);
      var i = 0;
      var iv = setInterval(function () {
        i = Math.min(half, i + 6);
        a.textContent = full.slice(0, i);
        if (i >= half) {
          clearInterval(iv);
          var b = mk('markdown');
          host.removeChild(a);
          host.appendChild(b);
          stream(b, '.' + full, 40, null);
        }
      }, 100);
    }
  });
})();
