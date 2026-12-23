/* оффлайн-снимок расписания для github pages.
   документ вшит в doc.json, сеть не нужна, любые правки блокируются. */
(function () {
  var realFetch = window.fetch ? window.fetch.bind(window) : null;

  function jsonResponse(data, status) {
    var body = JSON.stringify(data);
    if (realFetch) {
      return Promise.resolve(new Response(body, {
        status: status || 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    }
    return Promise.resolve({
      ok: (status || 200) < 400, status: status || 200,
      json: function () { return Promise.resolve(data); },
      text: function () { return Promise.resolve(body); },
    });
  }

  var docPromise = null;
  function loadDoc() {
    if (!docPromise) {
      docPromise = realFetch('doc.json', { cache: 'no-store' })
        .then(function (r) { return r.json(); });
    }
    return docPromise;
  }

  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var method = (init && init.method) || 'GET';

    if (url.indexOf('/api/doc') >= 0 || url === 'doc.json') {
      if (method === 'POST') {
        return jsonResponse({ error: 'это архивная копия, правки отключены' }, 403);
      }
      return loadDoc().then(function (d) { return jsonResponse(d, 200); });
    }
    if (url.indexOf('/api/versions') >= 0) return jsonResponse({ versions: [] }, 200);
    if (url.indexOf('/export.xlsx') >= 0) return jsonResponse({ error: 'недоступно' }, 404);
    if (url.indexOf('/api/logout') >= 0) return jsonResponse({ ok: true }, 200);
    if (url.indexOf('/api/me') >= 0) return jsonResponse({ user: { login: 'guest', role: 'viewer' } }, 200);
    return realFetch ? realFetch(input, init) : Promise.reject(new Error('no fetch'));
  };

  function toast(text) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(window.__roToast);
    window.__roToast = setTimeout(function () { t.classList.remove('on'); }, 2400);
  }

  function wire() {
    var ro = ['b-undo', 'b-redo', 'b-refresh', 'b-save', 'b-export', 'b-logout'];
    ro.forEach(function (id) {
      var b = document.getElementById(id);
      if (b) { b.disabled = true; b.style.display = 'none'; }
    });
    var s = document.getElementById('side-apply');
    if (s) s.disabled = true;
    var sd = document.getElementById('side-del');
    if (sd) sd.disabled = true;
    var emptyGo = document.getElementById('empty-go');
    if (emptyGo) emptyGo.style.display = 'none';

    /* редактирование клеток выключено: перехватываем клики до обработчиков app.js */
    var sched = document.getElementById('sched');
    if (sched) {
      ['click', 'contextmenu', 'dragstart', 'drop'].forEach(function (ev) {
        sched.addEventListener(ev, function (e) {
          e.preventDefault();
          e.stopPropagation();
        }, true);
      });
    }

    /* в меню оставляем только смену темы */
    var menu = document.getElementById('menu');
    if (menu) {
      menu.addEventListener('click', function (e) {
        var b = e.target.closest('[data-act]');
        if (!b) return;
        var act = b.dataset.act;
        if (act === 'theme') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        menu.classList.remove('on');
        var mb = document.getElementById('b-menu');
        if (mb) mb.classList.remove('on');
        toast('это архивная копия, редактирование отключено');
      }, true);
    }

    var fileInput = document.getElementById('file-input');
    if (fileInput) fileInput.remove();
  }

  document.addEventListener('DOMContentLoaded', wire);
})();
