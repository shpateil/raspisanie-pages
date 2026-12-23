/* рабочий экран: дни, сетка, панель ячейки, меню, модальные окна. */
(function () {
  var S = window.raspStore;

  /* Общие расчёты листа живут в sheet-common.js: один файл на экран и печать.
     Раньше здесь лежали копии, и они успели разойтись с print.js. */
  var SH = window.raspSheet;
  if (!SH) throw new Error('sheet-common.js не загружен');

  var DAYS = SH.DAYS;
  var SHIFTS = SH.SHIFTS;
  var BANDS = SH.BANDS;
  var SHIFT_NAMES = SH.SHIFT_NAMES;
  var BAND_NAMES = SH.BAND_NAMES;
  var compareClasses = SH.compareClasses;

  /* Учителя снова в приложении: владелец вернул их и добавил автосоставление.
     Поле в панели выбирает учителя из справочника, в уроке лежит teacherId,
     а teacher хранит имя текстом — чтобы печать и выгрузка не зависели от
     целостности справочника. Проверка занятости учителя мягкая: конфликт
     показывается подсказкой, но сохранению и печати не мешает. */
  var USE_TEACHERS = true;

  var state = {
    day: 1,
    sel: null,          // {day, gridId, classId, half}
    editing: null,      // то, что сейчас в панели
    dragFrom: null,
  };

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    school: $('school'), year: $('year'), days: $('days'), sched: $('sched'),
    empty: $('empty'), emptyGo: $('empty-go'), wrap: $('grid-wrap'),
    side: $('side'), sideTitle: $('side-title'), sideBody: $('side-body'),
    sideClose: $('side-close'), sideApply: $('side-apply'), sideDel: $('side-del'),
    scrim: $('scrim'), menu: $('menu'), menuState: $('menu-state'),
    modal: $('modal'), modalBox: $('modal-box'), modalTitle: $('modal-title'),
    modalBody: $('modal-body'), modalFoot: $('modal-foot'), modalClose: $('modal-close'),
    toast: $('toast'), fileInput: $('file-input'),
    undo: $('b-undo'), redo: $('b-redo'), save: $('b-save'),
    refresh: $('b-refresh'), exportBtn: $('b-export'), menuBtn: $('b-menu'),
    logout: $('b-logout'),
  };

  var esc = SH.esc;

  var toastTimer = null;
  function toast(text) {
    el.toast.textContent = text;
    el.toast.classList.add('on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('on'); }, 2600);
  }

  function paintIcons() {
    if (window.lucide) lucide.createIcons();
  }

  // ------------------------------------------------------------- дни
  function todayIndex(days) {
    // сегодня считаем по часовому поясу школы, а не по времени вкладки
    var tz = (S.doc && S.doc.meta && S.doc.meta.tz) || '';
    var wd;
    try {
      wd = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz || undefined }).format(new Date());
    } catch (e) { wd = new Intl.DateTimeFormat('en-US', { weekday: 'short' }).format(new Date()); }
    var map = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
    return map[wd] || 0;
  }

  function renderDays() {
    var days = S.doc.meta.days || [1, 2, 3, 4, 5];
    var t = todayIndex(days);
    el.days.innerHTML = days.map(function (n) {
      var d = DAYS[n - 1];
      return '<button class="daybtn' + (n === state.day ? ' on' : '') + (n === t ? ' today' : '') +
        '" type="button" data-day="' + n + '">' +
        '<span class="dname">' + esc(d.short) + '</span>' +
        '<span class="ddate">' + esc(d.name) + '</span></button>';
    }).join('');
    el.days.querySelectorAll('.daybtn').forEach(function (b) {
      b.addEventListener('click', function () {
        state.day = parseInt(b.dataset.day, 10);
        closeSide();
        renderDays();
        renderGrid();
      });
    });
  }

  /* Горизонтальная сетка: уроки идут вниз, классы стоят рядом в колонках,
     слева узкая колонка с названием смены и колонка времени. Всё время
     выставляется руками в справочнике звонков. */
  function renderGrid() {
    var doc = S.doc;
    var allClasses = (doc.classes || []).slice().sort(compareClasses);
    var grid = doc.grid || [];

    if (!allClasses.length) {
      el.sched.hidden = true;
      el.empty.hidden = false;
      return;
    }
    el.empty.hidden = true;
    el.sched.hidden = false;

    var blocks = [];
    var standardClasses = allClasses.filter(function (c) {
      return shiftOf(c) === 1 && bandOf(c) === 1;
    });
    var standardUnits = standardClasses.reduce(function (n, c) { return n + (isWide(c) ? 2 : 1); }, 0);
    /* ширина колонки считается от реальных размеров листа на экране:
       297мм минус поля по 10 с каждой стороны минус рамка листа 3px.
       раньше здесь стояла формула печатного листа (277-8-8), и суббота
       получалась уже будней на 13мм */
    var standardUnit = (297 - 20 - 2 * 3 * 25.4 / 96 - 11 - 8 - 15) / standardUnits;
    /* СУББОТА — отдельная раскладка: 8, 9, 10 и 11 классы, всё с 8:00.
       Раньше здесь действовало общее правило «в выходные только первая
       смена», и на субботу попадали 5, 7, 10 и 11 классы. Время берём
       из первого ряда первой смены — там как раз 8:00. */
    if (state.day === 6) {
      var satClasses = allClasses.filter(function (c) {
        var g = Number(c.grade);
        return g === 8 || g === 9 || g === 10 || g === 11;
      });
      var satRows = grid.filter(function (g) {
        return g && shiftOf(g) === 1 && bandOf(g) === 1;
      }).sort(function (a, b) { return a.order - b.order; });
      if (satClasses.length && satRows.length) {
        /* 8 и 9 классы идут в первую полосу, 10 и 11 — во вторую, так
           просил владелец. Классы 10-11 занимают по две колонки (профиль
           и база), поэтому в общей полосе с девятыми классами они были бы
           вдвое шире остальных, а в своей полосе получают нормальную
           ширину. Фолбэк на деление поровну — если бы вдруг не нашлось
           ни младших, ни старших. */
        var groupA = satClasses.filter(function (c) { return Number(c.grade) <= 9; });
        var groupB = satClasses.filter(function (c) { return Number(c.grade) >= 10; });
        if (!groupA.length || !groupB.length) {
          var half = Math.ceil(satClasses.length / 2);
          groupA = satClasses.slice(0, half);
          groupB = satClasses.slice(half);
        }
        /* обе субботние полосы используют одну ширину базовой колонки.
           раньше каждая полоса делила лист только между своими классами,
           поэтому 8-9 растягивались шире 10-11 */
        if (groupA.length) blocks.push({ shift: 1, band: 1, classes: groupA, rows: satRows, unit: standardUnit });
        if (groupB.length) blocks.push({ shift: 1, band: 2, classes: groupB, rows: satRows, unit: standardUnit });
      }
    } else {
      SHIFTS.forEach(function (shift) {
        if (shift !== SH.activeShift(shift, state.day)) return;
        BANDS.forEach(function (band) {
          var classes = allClasses.filter(function (c) {
            return shiftOf(c) === shift && bandOf(c) === band;
          });
          var rows = grid.filter(function (g) {
            return g && shiftOf(g) === shift && bandOf(g) === band;
          }).sort(function (a, b) { return a.order - b.order; });
          if (classes.length && rows.length) {
            blocks.push({ shift: shift, band: band, classes: classes, rows: rows });
          }
        });
      });
    }

    if (!blocks.length) {
      el.sched.hidden = false;
      el.sched.innerHTML = '';
      el.empty.hidden = false;
      return;
    }

    /* Высота строки считается от ЛИСТА 210мм, поэтому экран совпадает с печатью
       до миллиметра. Расклад: лист 210 = рамка + поля 8 + 6 + полосы + зазоры.
       Рамки тоже занимают место, и их надо вычесть: лист задан в border-box,
       поэтому его рамка и поля съедают высоту. когда рамки не учитывали,
       три полосы вылезали за лист на 1.6мм и низ обрезался. */
    /* поля те же, что в css: 10мм по кругу */
    var SHEET_H = 210, PAD_T = 10, PAD_B = 10;
    var gapMm = blocks.length > 1 ? 1 : 0;
    // рамки заданы в css в пикселях, а считаем в миллиметрах
    var PX = 25.4 / 96;
    // 6мм это высота шапки из css. при border-collapse: separate к ней
    // добавляется её нижняя линия в 1px, поэтому берём 6мм + 1px
    var headMm = 6 + PX;
    var sheetBorderMm = 3 * PX;        // рамка листа, сверху и снизу
    var bandBorderMm = 2 * PX;         // рамка полосы, сверху и снизу
    var usable = SHEET_H - PAD_T - PAD_B - sheetBorderMm * 2;
    var rowsMax = b0(blocks);
    /* Суббота занимает меньше полос, чем будни (2 против 3), и строки
       растягивались на всю высоту листа: 11.7мм против 7мм в буднях.
       Владелец просил одинаковую плотность на все дни, поэтому бюджет
       высоты всегда считаем как для трёх полос, а лишнее место внизу
       субботы просто остаётся пустым. */
    var bandCount = 3;
    // высота блока = строки + шапка + рамка. распределяем полезную высоту
    var blockTotal = (usable - gapMm * (bandCount - 1)) / bandCount;
    var rowMm = (blockTotal - headMm - bandBorderMm * 2) / rowsMax;

    var html = blocks.map(function (b) { return blockHtml(b, rowMm); }).join('');
    el.sched.innerHTML = html;
    el.sched.style.setProperty('--head-h', headMm + 'mm');
    el.sched.style.setProperty('--gap', gapMm + 'mm');
    /* Доводка высоты строк по факту. Формула считает в идеальных
       миллиметрах, но в реальности к полосе добавляются нижние линии
       ячеек. Меряем не scrollHeight — он у flex-контейнера с
       overflow:hidden считается по рамке и врёт, — а нижнюю границу
       последней полосы, и отдаём разницу в миллиметры на строку.
       Запас 3мм, как в печати: строки не сжимаются ниже своего содержимого,
       и рамка полосы съедает около миллиметра. */
    var PXmm = 96 / 25.4;
    for (var pass = 0; pass < 6; pass++) {
      var last = el.sched.lastElementChild;
      if (!last) break;
      var sr = el.sched.getBoundingClientRect();
      var padB = parseFloat(getComputedStyle(el.sched).paddingBottom) || 0;
      var borderB = parseFloat(getComputedStyle(el.sched).borderBottomWidth) || 0;
      var limit = sr.bottom - padB - borderB - 3 * PXmm;
      var over = last.getBoundingClientRect().bottom - limit;
      if (over <= 0.5) break;
      var next = Math.max(2, rowMm - over / PXmm / rowsMax);
      if (Math.abs(next - rowMm) < 0.005) break;
      rowMm = next;
      el.sched.querySelectorAll('.sched-block tbody tr').forEach(function (tr) {
        tr.style.height = rowMm.toFixed(2) + 'mm';
      });
    }
    wireCells();
    wireTimes();
    wireInlineNames();
  }

  /* 10-11 классы, общий предмет в обеих половинах и сравнение интервалов
     времени берём из sheet-common.js: у экрана и печати они обязаны совпадать */
  var isWide = SH.isWide;
  var sameSubject = SH.sameSubject;

  function b0(blocks) {
    var n = 1;
    blocks.forEach(function (b) { if (b.rows.length > n) n = b.rows.length; });
    return n;
  }

  /* Правый клик по клетке: очистить урок, заполнить весь урок, скопировать в буфер. */
  var ctx = { x: 0, y: 0, key: null };

  function cellBox(day, gridId, classId, half) {
    // половину держим вместе с клеткой: у 10-11 две половины в одной ячейке,
    // и копипаст без half писал базовую половину в профильную
    return { day: day, gridId: gridId, classId: classId, half: half === 2 ? 2 : 1 };
  }

  function showCellMenu(day, gridId, classId, half, x, y) {
    var m = document.getElementById('cellmenu');
    ctx.key = cellBox(day, gridId, classId, half);
    m.innerHTML = '<button type="button" data-a="clear"><i data-lucide="trash-2"></i>' +
      'очистить урок</button>' +
      '<button type="button" data-a="fill"><i data-lucide="check"></i>' +
      'заполнить весь урок</button>' +
      '<button type="button" data-a="copy"><i data-lucide="copy"></i>' +
      'скопировать урок</button>' +
      '<div class="menu-sep"></div>' +
      '<button type="button" data-a="paste"><i data-lucide="file-up"></i>' +
      'вставить из буфера</button>';
    m.classList.add('on');
    var w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
    m.style.top = Math.min(y, window.innerHeight - h - 8) + 'px';
    paintIcons();
  }

  function hideCellMenu() {
    var m = document.getElementById('cellmenu');
    if (m) m.classList.remove('on');
  }

  function rowClasses(day, gridId) {
    return (S.doc.classes || []).filter(function (c) {
      var g = null;
      S.doc.grid.forEach(function (x) { if (x.id === gridId) g = x; });
      return g && shiftOf(c) === shiftOf(g) && bandOf(c) === bandOf(g);
    });
  }

  var shiftOf = SH.shiftOf;
  var bandOf = SH.bandOf;
  var blockName = SH.blockName;

  /* Подпись полосы считает дату по часовому поясу школы (meta.tz) внутри
     текущей недели. Сама функция лежит в sheet-common.js, здесь только
     прокидываем пояс из документа. */
  function dayLabel(dayN) {
    var tz = (S.doc && S.doc.meta && S.doc.meta.tz) || '';
    return SH.dayLabel(dayN, tz);
  }

  function blockHtml(b, rowMm) {
    // полоса листа a4 альбомной = 277мм. минус подпись смены, номер и время.
    // ширина колонки класса считается от остатка, поэтому на экране колонки
    // ровно те же миллиметры, что на бумаге
    // 10-11 классы занимают две колонки: внутри профильный и базовый предмет
    /* 10-11 класс = две настоящие колонки (профиль и база). В colgroup им
       отдаём два <col>, в шапке colspan=2, в теле две <td>. Если сделать одну
       ячейку с двумя половинами внутри, число колонок в шапке и теле
       разойдётся и браузер перераспределит ширины как попало. */
    var units = b.classes.reduce(function (n, c) { return n + (isWide(c) ? 2 : 1); }, 0);
    /* Ширины считаются от ФАКТИЧЕСКОГО листа на экране, а не от константы
       печати. Раньше здесь стояло 277-8-8=261 при листе css 297мм с полями
       10мм: полоса не добирала 13мм и прилипала к левому краю, справа
       оставалась дыра. Теперь константы повторяют css (лист 297, поля 10,
       рамка листа 3px), таблица задана border-box, поэтому её width это
       ровно внутренняя ширина листа, полоса встаёт от края до края с
       одинаковыми отступами.

         SHEET_W  ширина листа (css)
         PAD      боковое поле листа (css)
         LB       рамка листа в мм (3px)

       Полоса = SHEET_W − 2*PAD − 2*LB, из неё уходят FIXED (смена, №,
       время), остаток делится на колонки классов, 10-11 занимает две. */
    var SHEET_W = 297, PAD = 10, LB = 3 * 25.4 / 96;
    /* рамка полосы 2px не входит в width таблицы (у table border-collapse:
       separate width задаёт только содержимое), поэтому её тоже вычитаем,
       иначе полоса вылезает за поле листа на 1мм */
    var BT = 2 * 25.4 / 96;
    var FIXED = [11, 8, 15];
    var BAND_MM = SHEET_W - PAD * 2 - LB * 2 - BT * 2;
    var unit = b.unit || (BAND_MM - (FIXED[0] + FIXED[1] + FIXED[2])) / units;
    /* будни делят всю ширину листа поровну, поэтому у них выходит ровно
       BAND_MM. суббота идёт с колонками стандартной ширины и таблица
       получается уже листа: пустое место остаётся справа, как просил
       владелец. растягивать 10-11 на весь лист нельзя. */
    var tableWidth = FIXED[0] + FIXED[1] + FIXED[2] + unit * units;
    var colgroup = '<colgroup>' +
      '<col style="width:' + FIXED[0] + 'mm"><col style="width:' + FIXED[1] + 'mm">' +
      '<col style="width:' + FIXED[2] + 'mm">' +
      b.classes.map(function (c) {
        var one = '<col style="width:' + unit.toFixed(2) + 'mm">';
        return isWide(c) ? one + one : one;
      }).join('') +
      '</colgroup>';

    var thead = '<thead><tr>' +
      '<th class="col-shift">' + esc(blockName(b)) + '</th>' +
      '<th class="col-num">№</th>' +
      '<th class="col-time">время</th>' +
      b.classes.map(function (c) {
        return '<th class="head-day" colspan="' + (isWide(c) ? 2 : 1) + '" ' +
          'title="двойной щелчок меняет название">' +
          '<span class="cname" data-name-class="' + esc(c.id) + '">' + esc(c.name) + '</span></th>';
      }).join('') +
      '</tr></thead>';

    var body = '<tbody>';
    b.rows.forEach(function (g, i) {
      body += '<tr style="height:' + rowMm.toFixed(2) + 'mm">' +
        (i === 0
          ? '<td class="col-shift first" rowspan="' + b.rows.length + '">' +
            '<span class="shift-name">' + dayLabel(state.day) + '</span></td>'
          : '') +
        '<td class="col-num">' + (i + 1) + '</td>' +
        '<td class="col-time" data-grid="' + esc(g.id) + '" title="изменить время урока">' +
        '<span class="tstart">' + esc(S.hhmm(g.startMin)) + '</span>' +
        '<span class="tend">' + esc(S.hhmm(g.endMin)) + '</span></td>';
      b.classes.forEach(function (c) {
        var l = S.lessonAt(state.day, g.id, c.id);
        var attrs = ' data-day="' + state.day + '" data-grid="' + esc(g.id) +
          '" data-class="' + esc(c.id) + '"';
        if (isWide(c)) {
          /* когда у обеих групп класса один и тот же предмет (классный час,
             математика, физкультура), это одна широкая клетка, как в
             настоящем расписании. две одинаковые рядом читались как ошибка */
          if (sameSubject(l)) {
            body += '<td' + attrs + ' colspan="2" data-half="1" data-both="1">' +
                    cellHtml(l, 1) + '</td>';
            return;
          }
          // две отдельные ячейки: слева профиль, справа база
          body += '<td' + attrs + ' data-half="1">' + cellHtml(l, 1) + '</td>' +
                  '<td' + attrs + ' data-half="2">' + cellHtml(l, 2) + '</td>';
        } else {
          body += '<td' + attrs + '>' + cellHtml(l) + '</td>';
        }
      });
      body += '</tr>';
    });
    body += '</tbody>';

    return '<table class="sched-block" style="width:' + tableWidth.toFixed(2) + 'mm" data-shift="' + b.shift + '" data-band="' + b.band + '">' +
      colgroup + thead + body + '</table>';
  }

  /* Любой текст правится прямо на месте: двойной щелчок по названию класса,
     предмета, кабинета или школы превращает его в поле ввода. Правка идёт
     через store.patchDoc, поэтому её можно отменить общей кнопкой. */
  function wireInlineNames() {
    el.sched.querySelectorAll('[data-name-class]').forEach(function (span) {
      span.addEventListener('dblclick', function () {
        inlineEdit(span, span.dataset.nameClass, 'classes', 'название класса');
      });
    });
  }

  function inlineEdit(span, id, kind, what) {
    if (span.querySelector('input')) return;
    var current = span.textContent;
    var input = document.createElement('input');
    input.type = 'text';
    input.value = current;
    input.className = 'inline-input';
    span.textContent = '';
    span.appendChild(input);
    input.focus();
    input.select();

    var done = false;
    function commit(save) {
      if (done) return;
      done = true;
      var value = input.value.trim();
      span.textContent = save && value && value !== current ? value : current;
      if (save && value && value !== current) {
        var next = S.clone(S.doc[kind]);
        next.forEach(function (item) {
          if (item.id === id) item.name = value;
        });
        var patch = {};
        patch[kind] = next;
        S.patchDoc(patch, 'изменено: ' + what);
        renderGrid();
        toast('название изменено');
      }
    }
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); commit(true); }
      if (ev.key === 'Escape') { ev.preventDefault(); commit(false); }
    });
    input.addEventListener('blur', function () { commit(true); });
  }

  window.raspRunCellAction = runCellAction;
  window.raspHideCellMenu = hideCellMenu;

  function roomsVisible() {
    var meta = S.doc && S.doc.meta && S.doc.meta.autogen;
    return !meta || meta.showRooms !== false;
  }

  function cellHtml(l, half) {
    // урока нет — пустая клетка. проверка обязательна: lessonAt возвращает
    // null для незаполненной ячейки, и без неё рендер всей сетки падал
    if (!l) return emptyCellHtml(half);
    // в ячейке предмет и кабинет, написанные вручную. половина 1 — профильный
    // предмет, половина 2 — базовый (только у 10-11 класов)
    var subj = (half === 2 ? l.subject2 : l.subject) || '';
    var room = (half === 2 ? l.room2 : l.room) || '';
    // урок без предмета и без кабинета считается пустой клеткой: такая запись
    // остаётся после очистки, и рисовать её как «—» неверно
    if (!subj && !room) return emptyCellHtml(half);

    var cls2 = 'cell' + (half ? ' half' : '');
    if (state.sel && state.sel.gridId === l.gridId && state.sel.classId === l.classId) cls2 += ' sel';
    // накладку видно сразу на листе, но она не мешает ни печати, ни выгрузке:
    // владелец просил помечать, а не запрещать
    var clash = cellBusy(l.day, l.gridId, l.classId);
    var title = '';
    if (clash) {
      cls2 += ' clash';
      title = ' title="' + esc('учитель или кабинет в это время заняты: ' +
        clash.className + ', урок ' + clash.order + ', ' + clash.subject) + '"';
    }
    var html = '<button class="' + cls2 + '" type="button" draggable="true"' + title + '>' +
      '<span class="csubj">' + esc(subj || '—') + '</span>';
    if (room && roomsVisible()) html += '<span class="cmeta">' + esc(room) + '</span>';
    return html + '</button>';
  }

  function emptyCellHtml(half) {
    return '<button class="cell empty' + (half ? ' half' : '') + '" type="button" title="поставить урок">' +
      '<span class="cph">+</span></button>';
  }

  /* Урок помнит и id учителя, и его имя текстом: id нужен связям и проверке
     накладки, а имя остаётся в уроке, чтобы печать и выгрузка работали
     даже если учителя убрали из справочника. */
  function openSide(day, gridId, classId, half) {
    half = half === 2 ? 2 : 1;
    state.sel = { day: day, gridId: gridId, classId: classId, half: half };
    var l = S.lessonAt(day, gridId, classId);
    var mem = cellMemory();
    var cur = half === 2
      ? { subject: (l && l.subject2) || mem.subject || '', room: (l && l.room2) || mem.room || '',
          teacher: (l && l.teacher2) || mem.teacher || '', teacherId: (l && l.teacherId2) || '',
          roomId: (l && l.roomId2) || '' }
      : { subject: (l && l.subject) || mem.subject || '', room: (l && l.room) || mem.room || '',
          teacher: (l && l.teacher) || mem.teacher || '', teacherId: (l && l.teacherId) || '',
          roomId: (l && l.roomId) || '' };
    // урок мог достаться из файла без id: тогда ищем учителя по имени
    if (!cur.teacherId && cur.teacher) cur.teacherId = teacherIdByName(cur.teacher);
    state.editing = cur;

    /* Номер урока — тот, что стоит в таблице, то есть внутри своей полосы.
       Раньше он считался по всему doc.grid, где лежат обе смены и оба ряда,
       и седьмому уроку первой полосы показывалось «урок 19», а первому
       уроку второй смены «урок 3». Полоса = смена + ряд, поэтому ищем
       только среди строк той же смены и того же ряда. */
    var g0 = null;
    S.doc.grid.forEach(function (x) { if (x.id === gridId) g0 = x; });
    var gpos = 1;
    if (g0) {
      var inBand = S.doc.grid.filter(function (x) {
        return shiftOf(x) === shiftOf(g0) && bandOf(x) === bandOf(g0);
      }).sort(function (a, b) { return a.order - b.order; });
      var at = inBand.findIndex(function (x) { return x.id === gridId; });
      gpos = at + 1;
    }
    var d = DAYS[day - 1];
    // cls не нужен здесь: sideHtml вычисляет название класса сам

    el.sideTitle.textContent = 'урок ' + gpos + ', ' + d.short;
    el.sideBody.innerHTML = sideHtml();
    el.side.classList.add('on');
    el.scrim.classList.add('on');
    var app = document.querySelector('.app');
    if (app) app.classList.add('side-open');
    paintIcons();
  }

  function closeSide() {
    el.side.classList.remove('on');
    el.scrim.classList.remove('on');
    var app = document.querySelector('.app');
    if (app) app.classList.remove('side-open');
    state.sel = null;
    state.editing = null;
  }

  /* Проверка занятости: кабинет (а при USE_TEACHERS и учитель) не может
     стоять в двух уроках, если их интервалы пересекаются. Раньше сравнение
     шло по номеру ряда, и два класса в одном ряду с одним кабинетом
     не замечались. Теперь сравниваем сами интервалы времени. */
  var overlaps = SH.overlaps;

  /* Занятость ищем по id, а не по названию: текст в уроках набирается
     вручную и со временем расходится («иванов» против «иванова а.п.»),
     а id однозначен. Сравниваем интервалы времени, потому что номер ряда
     у разных полос разный и по нему накладка не видна.

     Раньше на КАЖДУЮ клетку листа шёл перебор всех уроков, потом поиск
     строки сетки и поиск класса. На 790 уроках это давало десятки тысяч
     сравнений на один рендер. Теперь один раз на документ строятся два
     индекса: строки сетки по id и классы по id, плюс список уроков по
     (день, ресурс). Кэш сверяется со счётчиком правок стора. */
  var busyCache = null;
  var busyStamp = -1;

  function busyData() {
    if (busyCache && busyStamp === S.stamp) return busyCache;
    var gridById = {};
    (S.doc.grid || []).forEach(function (x) { gridById[x.id] = x; });
    var classById = {};
    (S.doc.classes || []).forEach(function (c) { classById[c.id] = c; });
    /* урок попадает в список ресурса, если у него заполнено хотя бы одно
       из двух полей этого ресурса (основное или второй половины) */
    var byRes = {};
    (S.doc.lessons || []).forEach(function (l) {
      ['roomId', 'teacherId'].forEach(function (f) {
        [l[f], l[f + '2']].forEach(function (v) {
          if (!v) return;
          var k = l.day + '|' + f + '|' + v;
          (byRes[k] || (byRes[k] = [])).push(l);
        });
      });
    });
    busyCache = { gridById: gridById, classById: classById, byRes: byRes };
    busyStamp = S.stamp;
    return busyCache;
  }

  function busyFind(day, gridId, classId, field, value) {
    if (!value) return null;
    var d = busyData();
    var g = d.gridById[gridId];
    if (!g) return null;
    /* половины урока лежат в двух наборах полей: без суффикса и с двойкой.
       при поиске по teacherId2 надо проверить и teacherId, и teacherId2,
       иначе вторая группа класса не конфликтует с первой группой чужого
       урока того же учителя, и накладка по базе не видна */
    var base = field.replace(/2$/, '');
    var list = d.byRes[day + '|' + base + '|' + value];
    if (!list) return null;
    var hit = null;
    for (var i = 0; i < list.length; i++) {
      var l = list[i];
      // пропускаем ту же самую клетку: правим её же, это не накладка
      if (l.gridId === gridId && l.classId === classId) continue;
      var other = d.gridById[l.gridId];
      if (!other || !overlaps(g, other)) continue;
      var who = (d.classById[l.classId] || {}).name || '';
      hit = { className: who, order: other.order, subject: l.subject || l.subject2 || '' };
      break;
    }
    return hit;
  }

  /* Подсказки в панели. Показываем кабинет и учителя по id, но текст в
     подсказке остаётся человеческим — учителя приятнее назвать по имени. */
  function busyNotes(day, gridId, classId, half, values) {
    var out = '';
    var fields = [['roomId', 'room', 'кабинет']];
    if (USE_TEACHERS) fields.push(['teacherId', 'teacher', 'учитель']);
    fields.forEach(function (p) {
      var id = values[p[0]];
      var label = values[p[1]];
      var hit = busyFind(day, gridId, classId, p[0], id);
      if (!hit) return;
      out += '<div class="side-note warn"><i data-lucide="triangle-alert"></i><span>' +
        p[2] + ' ' + esc(label || 'уже назначен') + ' в это время занят: ' +
        esc(hit.className) + ', урок ' + esc(String(hit.order)) + ', ' + esc(hit.subject) +
        '. сохранить можно</span></div>';
    });
    return out;
  }

  /* Проверка без панели: клетка помечается сама. Так конфликт видно
     сразу на листе, а не только после клика. */
  function cellBusy(day, gridId, classId) {
    var l = S.lessonAt(day, gridId, classId);
    if (!l) return null;
    var half2 = !!l.subject2;
    var out = null;
    if (USE_TEACHERS && l.teacherId) {
      out = busyFind(day, gridId, classId, 'teacherId', l.teacherId) ||
            (half2 ? busyFind(day, gridId, classId, 'teacherId2', l.teacherId2) : null);
    }
    if (!out && l.roomId) {
      out = busyFind(day, gridId, classId, 'roomId', l.roomId) ||
            (half2 ? busyFind(day, gridId, classId, 'roomId2', l.roomId2) : null);
    }
    return out;
  }

  function sideHtml() {
    var e = state.editing || {};
    var g = S.doc.grid.filter(function (x) { return x.id === state.sel.gridId; })[0] || {};
    var cls = '';
    S.doc.classes.forEach(function (c) { if (c.id === state.sel.classId) cls = c.name; });

    // 10-11: в клетке две половины, профильная и базовая
    var wide = false;
    S.doc.classes.forEach(function (x) { if (x.id === state.sel.classId) wide = isWide(x); });
    var halfName = state.sel.half === 2 ? 'базовый предмет'
      : (wide ? 'профильный предмет' : 'предмет');

    // подсказки: что уже писали в этой клетке и что встречалось в расписании
    var mem = cellMemory();
    var subjList = suggestList('subject', e.subject, mem.subject);
    var roomList = suggestList('room', e.room, mem.room);
    /* проверка идёт по id, а показываем текст: учителя называть приятнее,
     чем его идентификатор */
    var warn = busyNotes(state.sel.day, state.sel.gridId, state.sel.classId, state.sel.half,
      { roomId: e.roomId, room: e.room, teacherId: e.teacherId, teacher: e.teacher });

    var teacherField = USE_TEACHERS ? teacherFieldHtml(e) : '';

    var second = wide
      ? '<div class="side-note"><i data-lucide="info"></i><span>в клетке две половины: ' +
        'профильная и базовая. редактируется та, на которую нажали</span></div>'
      : '';

    return '<div class="sel-row"><span>' + esc(DAYS[state.sel.day - 1].name) + '</span>' +
      '<span>класс ' + esc(cls) + '</span>' +
      '<span>' + esc(S.hhmm(g.startMin)) + '–' + esc(S.hhmm(g.endMin)) + '</span></div>' +
      '<div class="field"><label for="f-subject">' + halfName + '</label>' +
      '<input id="f-subject" type="text" list="dl-subject" autocomplete="off" ' +
      'placeholder="напишите предмет" value="' + esc(e.subject || '') + '">' +
      '<datalist id="dl-subject">' + subjList + '</datalist></div>' +
      teacherField +
      '<div class="field"><label for="f-room">кабинет</label>' +
      '<input id="f-room" type="text" list="dl-room" autocomplete="off" ' +
      'placeholder="напишите кабинет" value="' + esc(e.room || '') + '">' +
      '<datalist id="dl-room">' + roomList + '</datalist></div>' +
      second + warn;
  }

  /* Память последних значений по КАЖДОЙ клетке. Ключ: день|сетка|класс|половина.
     Хранится вместе с документом, поэтому переживает и другое устройство. */
  function cellKey() {
    var s = state.sel;
    return s.day + '|' + s.gridId + '|' + s.classId + '|' + (s.half || 1);
  }

  function cellMemory() {
    var m = (S.doc.meta && S.doc.meta.cellMem) || {};
    return m[cellKey()] || {};
  }

  function rememberCell(values) {
    var meta = Object.assign({}, S.doc.meta);
    var mem = Object.assign({}, meta.cellMem || {});
    mem[cellKey()] = values;
    meta.cellMem = mem;
    S.patchDoc({ meta: meta }, 'запомнено для клетки');
  }

  /* подсказки: сначала что писали в этой клетке, потом все значения из расписания */
  function suggestList(field, current, memValue) {
    var seen = {};
    var out = '';
    var vals = [];
    if (memValue) vals.push(memValue);
    S.doc.lessons.forEach(function (l) {
      [l[field], l[field + '2']].forEach(function (v) {
        if (v && !seen[v]) { seen[v] = 1; vals.push(v); }
      });
    });
    (S.doc.subjects || []).forEach(function (x) {
      if (field === 'subject' && x.name && !seen[x.name]) { seen[x.name] = 1; vals.push(x.name); }
    });
    (S.doc.rooms || []).forEach(function (x) {
      if (field === 'room' && x.name && !seen[x.name]) { seen[x.name] = 1; vals.push(x.name); }
    });
    vals.slice(0, 40).forEach(function (v) {
      if (v !== current) out += '<option value="' + esc(v) + '"></option>';
    });
    return out;
  }

  /* Учитель выбирается из справочника, а не пишется свободным текстом:
     автосоставлению и проверке накладки нужен однозначный teacherId.
     Список сужается до учителей выбранного предмета — так меньше промахов,
     но учителя без профильной записи в справочнике тоже видны, иначе
     предмет нельзя будет поставить вовсе. */
  function teacherFieldHtml(e) {
    var subjectId = subjectIdByName(e.subject);
    var list = (S.doc.teachers || []).slice();
    var bySubject = list.filter(function (t) {
      return (t.subjectIds || []).indexOf(subjectId) >= 0;
    });
    var rest = list.filter(function (t) { return bySubject.indexOf(t) < 0; });
    bySubject.sort(byName);
    rest.sort(byName);

    // map, а не forEach: forEach возвращаемое значение выбрасывает,
    // и в select попадала только первая опция
    function opt(t) {
      var busy = t.active === false ? ' (недоступен)' : '';
      return '<option value="' + esc(t.id) + '"' +
        (t.id === e.teacherId ? ' selected' : '') + '>' +
        esc(t.name || 'без имени') + busy + '</option>';
    }
    var opts = '<option value="">не назначен</option>' +
      bySubject.map(opt).join('') + rest.map(opt).join('');

    var cur = S.list('teachers').filter(function (t) { return t.id === e.teacherId; })[0];
    var hint = cur && cur.roomId ? roomName(cur.roomId) : '';
    return '<div class="field"><label for="f-teacher">учитель</label>' +
      '<select id="f-teacher">' + opts + '</select>' +
      (hint ? '<div class="side-note"><i data-lucide="info"></i><span>кабинет учителя: ' +
        esc(hint) + '. можно перебить вручную</span></div>' : '') +
      '</div>';
  }

  function byName(a, b) {
    return String(a.name || '').localeCompare(String(b.name || ''), 'ru');
  }

  function roomName(id) {
    var r = (S.doc.rooms || []).filter(function (x) { return x.id === id; })[0];
    return r ? r.name : '';
  }

  function roomNameToId(name) {
    if (!name) return '';
    var hit = (S.doc.rooms || []).filter(function (x) { return x.name === name; })[0];
    return hit ? hit.id : '';
  }

  /* Уроки хранят предмет текстом, но автоподбор и связи нуждаются в id.
     Ищем по точному имени, потом по короткому имени предмета. */
  function subjectIdByName(name) {
    if (!name) return '';
    var hit = (S.doc.subjects || []).filter(function (x) { return x.name === name; })[0];
    if (hit) return hit.id;
    var byShort = (S.doc.subjects || []).filter(function (x) { return x.short === name; })[0];
    return byShort ? byShort.id : '';
  }

  function teacherIdByName(name) {
    if (!name) return '';
    var hit = (S.doc.teachers || []).filter(function (x) { return x.name === name; })[0];
    return hit ? hit.id : '';
  }

  function applySide() {
    var subject = $('f-subject').value.trim();
    var room = $('f-room').value.trim();
    if (!subject) { toast('напишите предмет'); $('f-subject').focus(); return; }

    var after = { subject: subject, room: room };
    after.subjectId = subjectIdByName(subject);
    after.roomId = roomNameToId(room);

    if (USE_TEACHERS) {
      var tid = $('f-teacher') ? $('f-teacher').value : '';
      var t = (S.doc.teachers || []).filter(function (x) { return x.id === tid; })[0];
      after.teacherId = tid;
      after.teacher = t ? (t.name || '') : '';
      // кабинет учителя подставляем только в пустое поле: ручной выбор главнее
      if (!room && t && t.roomId) {
        after.room = roomName(t.roomId);
        after.roomId = t.roomId;
      }
    }
    rememberCell({ subject: subject, room: after.room, teacher: after.teacher || '' });
    // половина 2 (база у 10-11) пишется в отдельные поля того же урока
    if (state.sel.half === 2) {
      var ex = S.lessonAt(state.sel.day, state.sel.gridId, state.sel.classId) || {};
      after = Object.assign({}, after, {
        subject2: subject, room2: after.room, teacher2: after.teacher || '',
        subjectId2: after.subjectId, roomId2: after.roomId, teacherId2: after.teacherId || '',
        subject: ex.subject || '', room: ex.room || '', teacher: ex.teacher || '',
        subjectId: ex.subjectId || '', roomId: ex.roomId || '', teacherId: ex.teacherId || '',
      });
    }
    S.setLesson(state.sel.day, state.sel.gridId, state.sel.classId, after, subject, state.sel.half);
    closeSide();
  }

  function clearSide() {
    if (!state.sel) return;
    S.setLesson(state.sel.day, state.sel.gridId, state.sel.classId, null, 'очистка урока', state.sel.half);
    closeSide();
    toast('урок убран');
  }

  // -------------------------------------------------------------- события сетки
  /* Все обработчики вешаем в ОДНОМ проходе по клеткам. Раньше их было два
     отдельных forEach, и второй обращался к day/gridId/classId, объявленным
     внутри колбэка первого: это другая функция и другая область видимости,
     поэтому перенос урока перетаскиванием падал с ReferenceError и не
     работал вообще. */
  function wireCells() {
    el.sched.querySelectorAll('td[data-class]').forEach(function (td) {
      var day = parseInt(td.dataset.day, 10);
      var gridId = td.dataset.grid;
      var classId = td.dataset.class;
      var half = parseInt(td.dataset.half || '1', 10);

      td.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        showCellMenu(day, gridId, classId, half, ev.clientX, ev.clientY);
      });
      td.addEventListener('click', function () {
        if (td.dataset.dragging === '1') { td.dataset.dragging = '0'; return; }
        // data-half: 1 — профильный предмет, 2 — базовый (только у 10-11)
        openSide(day, gridId, classId, half);
      });

      var btn = td.querySelector('.cell');
      if (btn) {
        btn.addEventListener('dragstart', function (ev) {
          state.dragFrom = { day: day, gridId: gridId, classId: classId, half: half };
          try {
            ev.dataTransfer.setData('text/plain', JSON.stringify(state.dragFrom));
            ev.dataTransfer.effectAllowed = 'move';
          } catch (e) {}
          td.dataset.dragging = '1';
        });
        btn.addEventListener('dragend', clearDropMarks);
      }

      // подсветка места вставки
      td.addEventListener('dragover', function (ev) {
        if (!state.dragFrom) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = 'move';
        clearDropMarks();
        var b = td.querySelector('.cell');
        if (b) b.classList.add('drop');
      });
      td.addEventListener('dragleave', function () {
        var b = td.querySelector('.cell');
        if (b) b.classList.remove('drop');
      });
      td.addEventListener('drop', function (ev) {
        ev.preventDefault();
        clearDropMarks();
        if (!state.dragFrom) return;
        var from = state.dragFrom;
        state.dragFrom = null;
        if (from.day === day && from.gridId === gridId && from.classId === classId) return;
        // название берём из самого урока: subjectId в уроках нет, предмет
        // пишется текстом, и подпись переноса была всегда пустой
        var fl = S.lessonAt(from.day, from.gridId, from.classId) || {};
        var fromLabel = fl.subject || fl.subject2 || '';
        S.moveLesson(from, { day: day, gridId: gridId, classId: classId, half: half });
        toast('перенесено' + (fromLabel ? ': ' + fromLabel : ''));
      });
    });
  }

  function runCellAction(act) {
    if (!ctx.key) return;
    var k = ctx.key;
    hideCellMenu();
    // у 10-11 в одной ячейке две половины, и каждая копируется, вставляется
    // и очищается отдельно: иначе правка базовой попадала в профильную
    var half = k.half === 2 ? 2 : 1;
    // набор полей, относящихся к выбранной половине
    var fields = half === 2
      ? { subject: 'subject2', room: 'room2' }
      : { subject: 'subject', room: 'room' };
    if (act === 'clear') {
      /* Обнуляем поля ВЫБРАННОЙ половины, а не передаём null: удаление всей
         записи у 10-11 снесло бы обе половины разом, а у остальных классов
         оставляло урок-запись с пустыми полями, который cellHtml рисует как
         «—» вместо пустой клетки. */
      var blank = { subject: '', room: '', teacher: '' };
      blank[fields.subject] = '';
      blank[fields.room] = '';
      S.setLesson(k.day, k.gridId, k.classId, blank, 'очистка урока', k.half);
      toast('урок очищен');
      return;
    }
    if (act === 'copy') {
      var l = S.lessonAt(k.day, k.gridId, k.classId);
      if (!l) { toast('клетка пустая'); return; }
      window.raspClipboard = {
        subject: l[fields.subject] || '', room: l[fields.room] || '',
      };
      toast('урок скопирован');
      return;
    }
    if (act === 'paste') {
      var c = window.raspClipboard;
      if (!c) { toast('буфер пуст'); return; }
      var put = {};
      put[fields.subject] = c.subject;
      put[fields.room] = c.room;
      S.setLesson(k.day, k.gridId, k.classId, put, c.subject, k.half);
      toast('урок вставлен');
      return;
    }
    if (act === 'fill') {
      // взять урок из соседней строки того же урока: удобно, когда параллель одинаковая
      var rows = (S.doc.grid || []).filter(function (x) {
        return shiftOf(x) === shiftOf(gridOf(k.gridId)) && bandOf(x) === bandOf(gridOf(k.gridId));
      }).sort(function (a, b) { return a.order - b.order; });
      var idx = rows.findIndex(function (x) { return x.id === k.gridId; });
      /* у 10-11 на второй половине берём вторую половину соседа, иначе
         заполнение писало бы в профиль и затирало его */
      var second = k.half === 2;
      var subjKey = second ? 'subject2' : 'subject';
      var roomKey = second ? 'room2' : 'room';
      var sidKey = second ? 'subjectId2' : 'subjectId';
      var ridKey = second ? 'roomId2' : 'roomId';
      var found = null;
      for (var i = 0; i < rows.length && !found; i++) {
        if (i === idx) continue;
        for (var j = 0; j < rowClasses(k.day, k.gridId).length; j++) {
          var cc = rowClasses(k.day, k.gridId)[j];
          var probe = S.lessonAt(k.day, rows[i].id, cc.id);
          if (probe && probe[subjKey]) {
            // тянем и ссылки: без них в уроке останется subjectId прежнего
            // предмета и панель покажет чужого учителя
            found = { subject: probe[subjKey], room: probe[roomKey],
                      subjectId: probe[sidKey] || '', roomId: probe[ridKey] || '' };
            break;
          }
        }
      }
      if (!found) { toast('нечего взять, соседние уроки пустые'); return; }
      var put = {};
      if (second) {
        put.subject2 = found.subject;
        put.room2 = found.room;
        put.subjectId2 = found.subjectId;
        put.roomId2 = found.roomId;
      } else {
        put.subject = found.subject;
        put.room = found.room;
        put.subjectId = found.subjectId;
        put.roomId = found.roomId;
      }
      S.setLesson(k.day, k.gridId, k.classId, put, found.subject, k.half);
      toast('урок заполнен: ' + found.subject);
    }
  }

  function gridOf(id) {
    var g = null;
    (S.doc.grid || []).forEach(function (x) { if (x.id === id) g = x; });
    return g || {};
  }

  function clearDropMarks() {
    el.sched.querySelectorAll('.cell.drop').forEach(function (b) { b.classList.remove('drop'); });
  }

  /* клик по колонке времени: меняем интервал звонка, это меняет время у всех уроков строки */
  function wireTimes() {
    el.sched.querySelectorAll('td.col-time').forEach(function (td) {
      td.addEventListener('click', function () { openTimeEditor(td.dataset.grid); });
    });
  }

  function openTimeEditor(gridId) {
    var g = S.doc.grid.filter(function (x) { return x.id === gridId; })[0];
    if (!g) return;

    openModal('время урока ' + g.order, '<div class="field"><label for="t-start">начало</label>' +
      '<input id="t-start" type="time" value="' + S.hhmm(g.startMin) + '"></div>' +
      '<div class="field"><label for="t-end">окончание</label>' +
      '<input id="t-end" type="time" value="' + S.hhmm(g.endMin) + '"></div>' +
      '<div class="side-note"><i data-lucide="info"></i><span>изменение сдвигает время этого урока ' +
      'во всех классах. расписание и печать подстроятся сами</span></div>',
      [{ label: 'применить', primary: true, act: function () {
        var s = $('t-start').value, e2 = $('t-end').value;
        if (!s || !e2) { toast('заполните оба времени'); return false; }
        var sm = toMin(s), em = toMin(e2);
        if (em <= sm) { toast('окончание должно быть позже начала'); return false; }
        /* Сетку копируем ЗДЕСЬ, уже зная новое время. Раньше копия делалась
           до открытия окна и с обнулёнными startMin/endMin, а введённые
           значения в неё не попадали: сохранялось 00:00–00:00, в таблице
           печаталось 00:00, и проверка занятости по этой строке умирала,
           потому что интервал нулевой. */
        var newGrid = S.clone(S.doc.grid);
        var idx = newGrid.findIndex(function (x) { return x.id === gridId; });
        if (idx < 0) { toast('строка не найдена'); return false; }
        newGrid[idx] = Object.assign({}, newGrid[idx], { startMin: sm, endMin: em });
        S.patchDoc({ grid: newGrid }, 'время урока ' + g.order);
        closeModal();
        toast('время изменено');
        return true;
      } }, { label: 'отмена', act: closeModal }]);
  }

  function toMin(v) {
    var p = String(v).split(':');
    return parseInt(p[0], 10) * 60 + (parseInt(p[1], 10) || 0);
  }

  // -------------------------------------------------------------- модалки
  /* Слушатели на modalBody вешаем ОДИН раз на всё время работы, а обработчик
     текущего окна переустанавливает openDicts/openPlan/others. Иначе каждое
     открытие добавляло бы ещё один обработчик, и правка поля применялась бы
     дважды, трижды и так далее. */
  var modalHandlers = null;

  function setModalHandlers(handlers) {
    modalHandlers = handlers || null;
  }

  function wireModalOnce() {
    if (el.modalBody.dataset.wired === '1') return;
    el.modalBody.dataset.wired = '1';
    el.modalBody.addEventListener('change', function (ev) {
      if (modalHandlers && modalHandlers.change) modalHandlers.change(ev);
    });
    el.modalBody.addEventListener('click', function (ev) {
      if (modalHandlers && modalHandlers.click) modalHandlers.click(ev);
    });
    el.modalBody.addEventListener('input', function (ev) {
      if (modalHandlers && modalHandlers.input) modalHandlers.input(ev);
    });
  }

  var modalOnClose = null;

  function openModal(title, bodyHtml, buttons, opts) {
    el.modalTitle.textContent = title;
    el.modalBody.innerHTML = bodyHtml;
    el.modalFoot.innerHTML = '';
    (buttons || []).forEach(function (b) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn' + (b.primary ? ' btn-primary' : '');
      btn.textContent = b.label;
      btn.addEventListener('click', function () {
        if (b.act && b.act() === false) return;
      });
      el.modalFoot.appendChild(btn);
    });
    if (opts && opts.wide) el.modalBox.classList.add('wide');
    else el.modalBox.classList.remove('wide');
    el.modal.classList.add('on');
    setModalHandlers(opts && opts.handlers ? opts.handlers : null);
    wireModalOnce();
    paintIcons();
  }

  function closeModal() {
    el.modal.classList.remove('on');
    setModalHandlers(null);
    if (modalOnClose) { var f = modalOnClose; modalOnClose = null; f(); }
  }

  function confirmModal(title, message, onYes, yesLabel) {
    openModal(title, '<p style="margin:0">' + esc(message) + '</p>', [
      { label: yesLabel || 'подтвердить', primary: true, act: function () { onYes(); closeModal(); } },
      { label: 'отмена', act: closeModal },
    ]);
  }

  window.raspApp = {
    state: state, el: el, esc: esc, toast: toast, paintIcons: paintIcons,
    renderDays: renderDays, renderGrid: renderGrid, openModal: openModal, closeModal: closeModal,
    confirmModal: confirmModal, toMin: toMin, DAYS: DAYS,
    SHIFTS: SHIFTS, BANDS: BANDS, SHIFT_NAMES: SHIFT_NAMES, BAND_NAMES: BAND_NAMES,
    shiftOf: shiftOf, bandOf: bandOf, blockName: blockName,
    wireInlineNames: wireInlineNames,
    USE_TEACHERS: USE_TEACHERS, busyFind: busyFind, overlaps: overlaps,
  };

  // наружу для второго скрипта: панель ячейки живёт здесь
  window.raspApplySide = applySide;
  window.raspClearSide = clearSide;
  window.raspCloseSide = closeSide;
})();
