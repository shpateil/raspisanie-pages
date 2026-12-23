/* Печатный бланк. Строится на сервере из документа, в DOM попадает только
   таблица: никакой шапки с названием школы (требование владельца — «пусто:
   только таблица, как на стендовой таблице»), никаких панелей и оверлеев.
   Блоки идут по сменам: у каждой свои классы в колонках, свои уроки в строках
   и своя вертикальная подпись «первая/вторая смена» слева. */
(function () {
  /* Общие расчёты листа живут в sheet-common.js: один файл на экран и печать.
     Раньше здесь лежали копии, и они успели разойтись с app.js. */
  var SH = window.raspSheet;
  if (!SH) throw new Error('sheet-common.js не загружен');

  var DAYS = SH.DAYS;
  var SHIFTS = SH.SHIFTS;
  var BANDS = SH.BANDS;
  var SHIFT_NAMES = SH.SHIFT_NAMES;
  var BAND_NAMES = SH.BAND_NAMES;
  var blockName = SH.blockName;
  var compareClasses = SH.compareClasses;
  var esc = SH.esc;
  var hhmm = SH.hhmm;

  /* Подпись полосы считает дату по часовому поясу школы (meta.tz): иначе у
     человека в другом поясе или после полуночи число съезжало на день.
     Сама функция лежит в sheet-common.js, здесь только прокидываем пояс. */
  function dayLabel(dayN) {
    var tz = '';
    try { tz = (window.raspPrintMeta && window.raspPrintMeta.tz) || ''; } catch (e) {}
    return SH.dayLabel(dayN, tz);
  }

  /* Учителя в бланке нет: владелец убрал их из приложения. Накладки на
     печати не считаются: список накладок раньше собирался функцией audit,
     но её никто не вызывал, и она была удалена вместе с findBusy. Проверка
     занятости живёт в редакторе (app.js, busyFind) и там же показывается. */

  /* в субботу и воскресенье занятия идут по первой смене */
  function activeShift(shift, day) {
    return SH.activeShift(shift, day);
  }

  var bandOf = SH.bandOf;
  var isWide = SH.isWide;
  var shiftOf = SH.shiftOf;

  function paint() {
    var host = document.getElementById('sheet');
    // встраивание в предпросмотр: без панели печати и без прокрутки
    if (new URLSearchParams(window.location.search).get('embed') === '1') {
      document.body.classList.add('embed');
    }
    fetch('/api/doc', { credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 401) { window.location.replace('/login'); throw new Error('нет сессии'); }
        return r.json();
      })
      .then(function (data) { render(host, data.doc); })
      .catch(function () { host.innerHTML = '<p>не удалось загрузить расписание</p>'; });
  }

  function render(host, doc) {
    var day = parseInt(new URLSearchParams(window.location.search).get('day') || '1', 10);
    // подпись полосы считает дату по поясу школы. без этой переменной она
    // бралась из пояса браузера и на бумаге расходилась с экраном
    try { window.raspPrintMeta = { tz: (doc.meta && doc.meta.tz) || '' }; } catch (e) {}
    var classes = (doc.classes || []).slice().sort(compareClasses);

    var idx = {};
    (doc.lessons || []).forEach(function (l) {
      idx[l.classId + '|' + l.day + '|' + l.gridId] = l;
    });

    if (!classes.length) {
      host.innerHTML = '<p>классы не заполнены</p>';
      return;
    }

    var d = DAYS[day - 1] || DAYS[0];
    /* Полоса = смена + ряд, ровно как в редакторе. Раньше здесь считалось
       только по смене, и 17 классов первой смены попадали в одну таблицу. */
    var blocks = [];
    var standardClasses = classes.filter(function (c) {
      return shiftOf(c) === 1 && bandOf(c) === 1;
    });
    var standardUnits = standardClasses.reduce(function (n, c) { return n + (isWide(c) ? 2 : 1); }, 0);
    var standardUnit = (277 - 8 - 8 - 11 - 8 - 15) / standardUnits;
    /* СУББОТА — отдельная раскладка: 8, 9, 10 и 11 классы, всё с 8:00,
       в ДВУХ полосах поровну. Повторяет правило редактора (app.js, renderGrid):
       одна полоса из двенадцати колонок читалась монолитом. */
    if (day === 6) {
      var satClasses = classes.filter(function (c) {
        var g = Number(c.grade);
        return g === 8 || g === 9 || g === 10 || g === 11;
      });
      var satRows = (doc.grid || []).filter(function (g) {
        return shiftOf(g) === 1 && bandOf(g) === 1;
      }).sort(function (a, b) { return a.order - b.order; });
      if (satClasses.length && satRows.length) {
        /* 8 и 9 классы в первую полосу, 10 и 11 — во вторую, так просил
           владелец. Повторяет правило редактора (app.js, renderGrid).
           Классы 10-11 занимают по две колонки, поэтому в общей полосе
           с девятыми классами они были бы вдвое шире остальных. */
        var groupA = satClasses.filter(function (c) { return Number(c.grade) <= 9; });
        var groupB = satClasses.filter(function (c) { return Number(c.grade) >= 10; });
        if (!groupA.length || !groupB.length) {
          var half = Math.ceil(satClasses.length / 2);
          groupA = satClasses.slice(0, half);
          groupB = satClasses.slice(half);
        }
        if (groupA.length) blocks.push({ shift: 1, band: 1, classes: groupA, rows: satRows, unit: standardUnit });
        if (groupB.length) blocks.push({ shift: 1, band: 2, classes: groupB, rows: satRows, unit: standardUnit });
      }
    } else {
      SHIFTS.forEach(function (shift) {
        if (shift !== activeShift(shift, day)) return;
        BANDS.forEach(function (band) {
          var cs = classes.filter(function (c) {
            return shiftOf(c) === shift && bandOf(c) === band;
          });
          var rows = (doc.grid || []).filter(function (g) {
            return shiftOf(g) === shift && bandOf(g) === band;
          }).sort(function (a, b) { return a.order - b.order; });
          if (cs.length && rows.length) {
            blocks.push({ shift: shift, band: band, classes: cs, rows: rows });
          }
        });
      });
    }

    if (!blocks.length) {
      host.innerHTML = '<p>для выбранной смены нет ни классов, ни звонков</p>';
      return;
    }

    var showRooms = !(doc.meta && doc.meta.autogen && doc.meta.autogen.showRooms === false);
    var html = blocks.map(function (b) { return blockHtml(b, idx, day, showRooms); }).join('');
    // день недели одной строкой внизу: сверху шапки быть не должно
    html += '<div class="sheet-foot"><span>' + esc(d.name) + '</span><span></span></div>';
    host.innerHTML = html;

    /* Размеры листа печати. Совпадают с print.css: 277x196мм — то, что
       реально доступно на A4 альбомной при полях по умолчанию. Лист
       меньше полной бумаги намеренно: так он помещается при ЛЮБЫХ полях
       в диалоге печати и не режется по краям. Поля 6 сверху, 5 снизу,
       8 по бокам, подвал 7. */
    var SHEET_W = 277, SHEET_H = 196;
    /* Подвал в css это 7mm высотой, но текст в нём 7.5pt с выравниванием
       по низу, и фактически он занимает чуть больше. Считаем 8мм, иначе
       полосы на него наезжали, а в pdf подвала не было вовсе. */
    var FOOT_H = 8;
    /* Зазор между полосами 1мм, а не 2. Строка не сжимается ниже своего
       содержимого (предмет 9.5pt + кабинет 7.5pt дают 7.33мм), и при
       зазоре 2мм полосы уходили на подвал. Шрифты уменьшать нельзя —
       ради них всё и делалось. */
    var GAP = blocks.length > 1 ? 1 : 0;
    /* высота шапки полосы в css теперь 6мм, и это надо учитывать здесь:
       при 7мм расчёт оставлял лишний миллиметр и полосы уезжали за лист */
    var THEAD_H = 6;
    var BORDER_H = 0.42 * 2;
    /* поля совпадают с paper.css: 8 по бокам и сверху, 4 снизу */
    var PAD_T = 8, PAD_B = 4, PAD_L = 8, PAD_R = 8;
    /* на листе всегда считаем три полосы, даже если в дне их две
       (суббота). иначе строки субботы растягивались на всю высоту и были
       вдвое выше будничных, а владелец просил одинаковую плотность */
    var BAND_SLOTS = 3;
    function computeBlockH(gap) {
      var usable = SHEET_H - PAD_T - PAD_B - FOOT_H;
      return (usable - gap * (BAND_SLOTS - 1)) / BAND_SLOTS - THEAD_H - BORDER_H;
    }
    var gap = GAP;
    var blockH = computeBlockH(gap);

    /* Ширины полностью повторяют редактор (app.js, blockHtml): три
       фиксированные колонки 11 + 8 + 15 = 34мм, остаток делится между
       колонками классов, а 10-11 занимает по две. Раньше в печати стояли
       другие фиксированные 6 + 14 + 9 = 29мм, из-за чего колонка была
       24.8мм против 24.3мм на экране, и скачанное отличалось от сайта. */
    var BAND_MM = SHEET_W - PAD_L - PAD_R;
    var FIXED = [11, 8, 15];   // смена, №, время

    function applyBlockH(h) {
      blocks.forEach(function (b) {
        var table = host.querySelector('.psched[data-shift="' + b.shift +
          '"][data-band="' + b.band + '"]');
        if (!table) return;
        table.style.setProperty('--rows', String(Math.max(1, b.rows.length)));
        table.style.setProperty('--block-h', h.toFixed(1) + 'mm');
      });
    }
    function layout() {
      blocks.forEach(function (b) {
        var table = host.querySelector('.psched[data-shift="' + b.shift +
          '"][data-band="' + b.band + '"]');
        if (!table) return;
        // на 10-11 приходится по две колонки (профиль и база)
        var units = b.classes.reduce(function (n, c) { return n + (isWide(c) ? 2 : 1); }, 0);
        var colW = b.unit || (BAND_MM - (FIXED[0] + FIXED[1] + FIXED[2])) / units;
        var tableWidth = FIXED[0] + FIXED[1] + FIXED[2] + colW * units;
        table.style.width = tableWidth.toFixed(2) + 'mm';
        var cols = table.querySelectorAll('col');
        for (var f = 0; f < 3; f++) {
          if (cols[f]) cols[f].style.width = FIXED[f] + 'mm';
        }
        for (var i = 3; i < cols.length; i++) {
          cols[i].style.width = colW.toFixed(2) + 'mm';
        }
      });
      applyBlockH(blockH);
    }
    layout();

    /* Доводка по факту. Высота tr задаётся, но таблица не сжимается ниже
       своего содержимого: если текст в ячейке не помещается в отведённые
       миллиметры, полоса вырастает и лист вылезает. Поэтому меряем нижнюю
       границу последней полосы и, если она ушла за предел, пересчитываем
       высоту строк.

       Предел считаем в миллиметрах от ВЕРХНЕЙ границы листа: полезная
       высота это SHEET_H минус поля и подвал. Раньше предел брался от
       getBoundingRect листа, который уже включал в себя поля, и полосы
       вылезали на подвал, а тот уезжал за низ. */
    var sheetRect = host.getBoundingClientRect();
    /* Запас 5мм, а не 3. Раскладка считает подвал как FOOT_H, но реально он
       чуть выше (строка 7.5pt + выравнивание по низу), и с запасом 3мм он
       выходил за предел содержимого на 3.2мм — в pdf подвала не было
       вовсе, а полосы налезали на него. */
    /* запас 2мм: доводка должна остановиться раньше, чем полоса дойдёт до
       подвала. при 5мм полоса наезжала на подвал, а при 0 уходила за лист */
    /* АВТОФИТ. height у строки браузер считает минимумом, поэтому
       подгонять строки недостаточно: если содержимое не влезает, растёт
       весь блок. Проверяем нижнюю границу подвала относительно внутреннего
       низа листа. Сравнение с низом последней таблицы было неверным: оно
       забывало про верхний padding и сжимало нормальные семь строк до 0.55. */
    var limit = sheetRect.bottom - PAD_B * PXMM;
    function contentBottom() {
      var foot = host.querySelector('.sheet-foot');
      if (foot) return foot.getBoundingClientRect().bottom;
      var ts = host.querySelectorAll('.psched');
      return ts.length ? ts[ts.length - 1].getBoundingClientRect().bottom : 0;
    }
    fitValue = 1;
    host.style.setProperty('--fit', '1');
    layout();
    for (var pass = 0; pass < 40; pass++) {
      var over = (contentBottom() - limit) / PXMM;
      if (over <= 0.2) break;
      fitValue = Math.max(0.55, fitValue - 0.02);
      host.style.setProperty('--fit', fitValue.toFixed(2));
      layout();
    }

    /* Пересчёт раскладки по требованию. Высота строк зависит от кеглей,
       а кегли у экрана и у бумаги разные. При загрузке страницы печати
       доводка выше считает под текущие правила — обычно экранные, и блоки
       получаются выше. Когда снимается картинка, кегли переключаются на
       печатные, и раскладку надо посчитать заново, иначе лист обрезан. */
    /* Ограничения высоты подписи смены здесь нет намеренно: любая попытка
       задать её из js обрезала текст ( millimeter → pixel давал почти ноль,
       а замер по раздутым строкам замыкал круг). Вместо этого высота
       строк в print.css задана так, что все семь строк помещаются, и
       подпись вертикального текста шириной в 100% ячейки всегда видна
       целиком. */

    /* тот же автофит, но с нуля: нужен когда снимается картинка и кегли
       переключаются на печатные, иначе лист окажется обрезан */
    window.printReflow = function () {
      var rect = host.getBoundingClientRect();
      var lim = rect.bottom - PAD_B * PXMM;
      fitValue = 1;
      host.style.setProperty('--fit', '1');
      layout();
      for (var pass = 0; pass < 40; pass++) {
        var ts = host.querySelectorAll('.psched');
        if (!ts.length) break;
        var foot = host.querySelector('.sheet-foot');
        var bottom = foot ? foot.getBoundingClientRect().bottom :
          ts[ts.length - 1].getBoundingClientRect().bottom;
        var o = (bottom - lim) / PXMM;
        if (o <= 0.2) break;
        fitValue = Math.max(0.55, fitValue - 0.02);
        host.style.setProperty('--fit', fitValue.toFixed(2));
        layout();
      }
    };
  }

  // миллиметры в пиксели браузера: 96dpi
  var PXMM = 96 / 25.4;
  // текущий коэффициент кегля листа, его крутит автофит
  var fitValue = 1;

  /* У 10-11 класс делится на группы, поэтому в клетке две колонки. но когда
     в обеих колонках стоит ОДИН И ТОТ ЖЕ предмет (классный час, математика,
     физкультура), на настоящем листе это одна широкая клетка. правило общее
     с экраном, поэтому берём его из sheet-common.js */
  var sameSubject = SH.sameSubject;

  function blockHtml(b, idx, day, showRooms) {
    var h = '<table class="psched" data-shift="' + b.shift + '" data-band="' + b.band + '"><colgroup>' +
      '<col><col><col>' +
      b.classes.map(function (c) {
        var one = '<col class="col-day">';
        return isWide(c) ? one + one : one;
      }).join('') +
      '</colgroup><thead><tr>' +
      '<th class="p-shift">смена</th><th class="p-num">№</th><th class="p-time">время</th>' +
      b.classes.map(function (c) {
        return '<th colspan="' + (isWide(c) ? 2 : 1) + '">' + esc(c.name) + '</th>';
      }).join('') +
      '</tr></thead><tbody>';

    b.rows.forEach(function (g, i) {
      h += '<tr>' +
        (i === 0
          ? '<td class="p-shift" rowspan="' + b.rows.length + '">' +
            '<span class="shift-name">' + dayLabel(day) + '</span></td>'
          : '') +
        '<td class="p-num">' + (i + 1) + '</td>' +
        '<td class="p-time">' + esc(hhmm(g.startMin)) + '<br>' + esc(hhmm(g.endMin)) + '</td>';
      b.classes.forEach(function (c) {
        var l = idx[c.id + '|' + day + '|' + g.id];
        /* один и тот же предмет у обеих групп класса: на листе это одна
           широкая клетка на две колонки, как в настоящем расписании.
           классный час, математика и прочее общее так и печатается */
        if (isWide(c) && sameSubject(l)) {
          var roomBoth = (l && l.room) || (l && l.room2) || '';
          h += '<td colspan="2" data-half="1" class="p-both"><div class="p-subject">' +
            esc(l.subject) + '</div>';
          if (showRooms && roomBoth) h += '<div class="p-room">' + esc(roomBoth) + '</div>';
          h += '</td>';
          return;
        }
        var halves = isWide(c) ? [l && l.subject, l && l.subject2] : [l && l.subject];
        var rooms = isWide(c) ? [l && l.room, l && l.room2] : [l && l.room];
        halves.forEach(function (subId, hi) {
          // data-half повторяет редактор: 1 — профильный предмет, 2 — базовой.
          // в печати он ничего не красит, но по нему видно, где какая половина,
          // и разметка не расходится с редактором
          var half = isWide(c) ? ' data-half="' + (hi + 1) + '"' : '';
          if (!subId) {
            // непустая ячейка: иначе строка схлопывается и сетка выглядит рваной
            h += '<td class="p-free"' + half + '>&nbsp;</td>';
            return;
          }
          h += '<td' + half + '><div class="p-subject">' + esc(subId) + '</div>';
          if (showRooms && rooms[hi]) h += '<div class="p-room">' + esc(rooms[hi]) + '</div>';
          h += '</td>';
        });
      });
      h += '</tr>';
    });
    return h + '</tbody></table>';
  }

  document.addEventListener('DOMContentLoaded', paint);
  if (document.readyState !== 'loading') paint();

})();