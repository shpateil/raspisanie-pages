/* переключатель темы. применяем к documentElement и body, и на pageshow,
   иначе после возврата по кнопке «назад» тема остаётся старой до перезагрузки. */
(function () {
  var KEY = 'rasp-theme';

  function read() {
    try {
      var v = localStorage.getItem(KEY);
      if (v === 'light' || v === 'dark') return v;
    } catch (e) {}
    return null;
  }

  function apply(theme) {
    var root = document.documentElement;
    root.setAttribute('data-theme', theme);
    if (document.body) document.body.setAttribute('data-theme', theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0F1215' : '#F4F5F7');
  }

  window.raspTheme = {
    get: function () {
      return read() || 'light';
    },
    toggle: function () {
      var next = (read() || 'light') === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch (e) {}
      apply(next);
      return next;
    },
    init: function () {
      apply(read() || 'light');
      window.addEventListener('pageshow', function () { apply(read() || 'light'); });
      window.addEventListener('DOMContentLoaded', function () { apply(read() || 'light'); });
    },
  };

  apply(read() || 'light');
})();
