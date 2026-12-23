/* продолжение app.js: меню, справочники, версии, экспорт, инициализация */
(function () {
  var A = window.raspApp;
  var S = window.raspStore;
  var el = A.el, esc = A.esc, toast = A.toast;

  // ------------------------------------------------------ сохранение/статус
  function paintStatus() {
    var b = el.undo, r = el.redo, s = el.save;
    b.disabled = !S.canUndo;
    r.disabled = !S.canRedo;
    b.title = S.canUndo ? 'отменить: ' + S.undoLabel : 'отменить';
    r.title = S.canRedo ? 'вернуть: ' + S.redoLabel : 'вернуть';
    s.classList.toggle('dirty', S.dirty);

    var txt;
    if (S.saving) txt = 'сохраняем';
    else if (S.dirty) txt = 'есть несохранённые правки';
    else if (S.conflict) txt = 'загружена версия с другого устройства';
    else txt = 'сохранено';
    el.menuState.textContent = txt;
    s.title = S.dirty ? 'сохранить' : 'всё сохранено';
    s.disabled = !S.dirty;
  }

  // ---------------------------------------------------------- справочники
  /* Справочник учителей лежит в кете, но включается флагом USE_TEACHERS в
     app.js: владелец убрал учителей из приложения, а код на будущее нужен.
     Поставь USE_TEACHERS = true — и появятся вкладка «учителя», поле в панели
     урока, проверка «учитель не может вести два урока в одно время» и
     колонка учителя в печати. */
  var DICTS = [
    { key: 'classes', title: 'классы', fields: [
      { name: 'name', label: 'название', w: '' },
      { name: 'grade', label: 'номер класса', w: 'w-num', type: 'number' },
      { name: 'shift', label: 'смена', w: 'w-num', type: 'number' },
      /* Ряд (band). Полоса = смена + ряд: у первой смены два ряда, в нижнем
         живут 10-11, которым нужно место под профиль и базу. Раньше поля не
         было вовсе, и нижний ряд нельзя было заполнить ни одним классом —
         блок 10-11 просто не собирался. */
      { name: 'band', label: 'ряд', w: 'w-num', type: 'number' },
    ] },
    { key: 'subjects', title: 'предметы', fields: [
      { name: 'name', label: 'название', w: '' },
      { name: 'grade', label: 'параллель', w: 'w-num', type: 'number' },
    ] },
    { key: 'rooms', title: 'кабинеты', fields: [
      { name: 'name', label: 'название или номер', w: '' },
    ] },
  ];
  /* Справочник учителей. У учителя не один предмет, а несколько, поэтому
     поле предметов сделано списком с множественным выбором. Кабинетов
     тоже может быть несколько: основной и запасные, автоподбор берёт
     первый свободный из всех.
     active=false означает «учителя нет на месте»: автосоставление его не
     назначает, но уроки в расписании остаются. */
  var DICT_TEACHERS = {
    key: 'teachers', title: 'учителя', fields: [
      { name: 'name', label: 'фамилия и инициалы', w: '' },
      { name: 'subjectIds', label: 'предметы', w: 'w-subjects', type: 'multi', ref: 'subjects' },
      { name: 'roomId', label: 'кабинет', w: 'w-sel', type: 'ref', ref: 'rooms' },
      { name: 'extraRoomIds', label: 'запасные кабинеты', w: 'w-subjects', type: 'multi', ref: 'rooms' },
      { name: 'maxPerDay', label: 'уроков в день', w: 'w-num', type: 'number' },
      { name: 'active', label: 'доступен', w: 'w-num', type: 'check' },
    ],
  };
  // справочник учителей показан только при включённом флаге
  function allDicts() {
    return A.USE_TEACHERS ? DICTS.concat([DICT_TEACHERS]) : DICTS;
  }

  function dictsHtml() {
    var list = allDicts();
    var out = '<div class="tabs" id="dict-tabs">';
    list.forEach(function (d, i) {
      out += '<button class="tab' + (i === 0 ? ' on' : '') + '" type="button" data-tab="' + d.key + '">' +
        esc(d.title) + ' <span style="color:var(--text-2)">(' + (S.doc[d.key] || []).length + ')</span></button>';
    });
    out += '<button class="tab" type="button" data-tab="grid1">звонки. 1 смена</button>';
    out += '<button class="tab" type="button" data-tab="grid2">звонки. 2 смена</button>';
    out += '</div>';

    list.forEach(function (d, i) {
      out += '<div class="tab-body' + (i === 0 ? ' on' : '') + '" data-body="' + d.key + '">';
      out += '<div class="dl-head">';
      d.fields.forEach(function (f) { out += '<span class="' + (f.w || '') + '">' + esc(f.label) + '</span>'; });
      out += '<span style="width:44px"></span></div>';
      out += '<div class="dl" data-list="' + d.key + '">';
      (S.doc[d.key] || []).forEach(function (item) {
        out += dictRow(d, item);
      });
      out += '</div>';
      out += '<button class="btn" type="button" data-add="' + d.key + '">' +
        '<i data-lucide="plus"></i>добавить ' + esc(d.title.slice(0, -1)) + '</button>';
      out += '</div>';
    });

    // сетка звонков. у каждой смены своя нумерация и своё время
    [1, 2].forEach(function (shift) {
      var rows = S.doc.grid.filter(function (g) { return A.shiftOf(g) === shift; })
        .sort(function (a, b) { return a.order - b.order; });
      out += '<div class="tab-body" data-body="grid' + shift + '">' +
        '<h3 class="dict-h">звонки. ' + esc(A.SHIFT_NAMES[shift]) + '</h3>' +
        '<div class="dl-head"><span class="w-num">№</span><span>начало</span><span>окончание</span>' +
        '<span style="width:44px"></span></div><div class="dl" data-list="grid' + shift + '">';
      rows.forEach(function (g, i) {
        out += '<div class="dl-row" data-grid-row="' + esc(g.id) + '">' +
          '<span class="w-num" style="text-align:center;color:var(--text-2)">' + (i + 1) + '</span>' +
          '<input type="time" value="' + S.hhmm(g.startMin) + '" data-gs="' + esc(g.id) + '" aria-label="начало">' +
          '<input type="time" value="' + S.hhmm(g.endMin) + '" data-ge="' + esc(g.id) + '" aria-label="окончание">' +
          '<button class="iconbtn" type="button" data-delgrid="' + esc(g.id) + '" title="убрать урок" ' +
          'aria-label="убрать урок"><i data-lucide="trash-2"></i></button></div>';
      });
      out += '</div><div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button class="btn" type="button" data-gridadd="' + shift + '"><i data-lucide="plus"></i>добавить урок</button>' +
        '<button class="btn" type="button" data-preset="' + shift + '"><i data-lucide="clock"></i>шаблоны</button>' +
        '</div></div>';
    });
    return out;
  }

  /* Строка справочника. Кроме обычного input бывают выпадающий список
     (одна ссылка), список с множественным выбором (сколько угодно ссылок)
     и флажок. Все три пишутся в тот же массив документа патчем, поэтому
     отмена работает через общий механизм команд. */
  function dictRow(d, item) {
    var h = '<div class="dl-row" data-item="' + esc(item.id) + '">';
    d.fields.forEach(function (f) {
      h += dictField(d, f, item);
    });
    h += '<button class="iconbtn" type="button" data-del="' + d.key + '" data-id="' + esc(item.id) +
      '" title="удалить" aria-label="удалить"><i data-lucide="trash-2"></i></button></div>';
    return h;
  }

  // выбранные ссылки показываем списком с крестиком: щёлчок по названию
  // убирает связь, это привычнее чем искать элемент в выпадающем списке
  function dictField(d, f, item) {
    var attrs = ' data-kind="' + d.key + '" data-id="' + esc(item.id) + '"';
    var name = esc(f.label);
    if (f.type === 'ref') {
      return '<select class="' + (f.w || '') + '" data-f="' + f.name + '"' + attrs + ' aria-label="' + name + '">' +
        refOptions(f.ref, item[f.name], false) + '</select>';
    }
    if (f.type === 'multi') {
      var picked = (item[f.name] || []).map(function (id) {
        return '<button class="chip" type="button" data-drop="' + esc(id) + '" data-dropfield="' +
          esc(f.name) + '"' + attrs + ' title="убрать">' + esc(refName(f.ref, id)) + '</button>';
      }).join('');
      return '<span class="' + (f.w || '') + ' multi">' + picked +
        '<select data-multi="' + f.name + '"' + attrs + ' aria-label="' + name + ' (добавить)">' +
        '<option value="">добавить...</option>' + refOptions(f.ref, '', true, item[f.name] || []) +
        '</select></span>';
    }
    if (f.type === 'check') {
      return '<label class="' + (f.w || '') + ' check"><input type="checkbox" data-f="' + f.name + '"' +
        attrs + (item[f.name] === false ? '' : ' checked') + ' aria-label="' + name + '">' +
        '<span>' + esc(item[f.name] === false ? 'нет' : 'да') + '</span></label>';
    }
    var v = item[f.name];
    return '<input class="' + (f.w || '') + '" data-f="' + f.name + '"' + attrs +
      ' type="' + (f.type === 'number' ? 'number' : 'text') + '" ' +
      'value="' + esc(v == null ? '' : v) + '" placeholder="' + name + '" aria-label="' + name + '">';
  }

  function refName(key, id) {
    var hit = (S.doc[key] || []).filter(function (x) { return x.id === id; })[0];
    return hit ? (hit.name || hit.short || '') : '';
  }

  function refOptions(key, selected, withEmpty, exclude) {
    var skip = exclude || [];
    var out = '';
    if (withEmpty) out += '<option value="">не выбран</option>';
    else out += '<option value=""' + (selected ? '' : ' selected') + '>не выбран</option>';
    (S.doc[key] || []).forEach(function (x) {
      if (skip.indexOf(x.id) >= 0) return;
      var label = x.name || x.short || '';
      out += '<option value="' + esc(x.id) + '"' +
        (x.id === selected ? ' selected' : '') + '>' + esc(label) + '</option>';
    });
    return out;
  }

  /* Значение поля по его типу. Флажок шлёт true/false, а не строку, и
     пустое число должно стать нулём, а не null: иначе автоподбор сложит
     null с числом и получит NaN в количестве часов. */
  function dictFieldValue(t) {
    if (t.type === 'checkbox') return t.checked;
    if (t.type === 'number') return t.value === '' ? 0 : Number(t.value);
    return t.value;
  }

  /* Убрать одну ссылку из множественного списка учителя: лишний предмет
     или запасной кабинет удаляются по одному, остальное не трогаем. */
  function dictDropLink(kind, id, field, value) {
    var next = S.clone(S.doc[kind]);
    var item = next.filter(function (x) { return x.id === id; })[0];
    if (!item) return;
    item[field] = (item[field] || []).filter(function (v) { return v !== value; });
    var patch = {};
    patch[kind] = next;
    S.patchDoc(patch, 'убрано из списка');
    openDicts();
  }

  function openDicts() {
    A.openModal('справочники и сетка звонков', dictsHtml(), [
      { label: 'готово', primary: true, act: function () { closeDicts(); } },
    ], { wide: true, handlers: dictHandlers() });
    wireTabs();
  }

  function closeDicts() {
    A.closeModal();
    A.renderDays();
    A.renderGrid();
  }

  function dictHandlers() {
    return {
      // правка полей: собираем весь список в патч, одна команда = одно отменяемое действие
      change: function (ev) {
        var t = ev.target;
        // добавление ссылки в множественный список: предметов у учителя
        // может быть несколько, а хранить их одним полем нельзя
        if (t.dataset.multi) {
          var id2 = t.dataset.multi, kid = t.dataset.id, kind2 = t.dataset.kind;
          if (!t.value) return;
          var next2 = S.clone(S.doc[kind2]);
          var item2 = next2.filter(function (x) { return x.id === kid; })[0];
          if (!item2) return;
          var arr = (item2[id2] || []).slice();
          if (arr.indexOf(t.value) < 0) arr.push(t.value);
          item2[id2] = arr;
          var patch2 = {};
          patch2[kind2] = next2;
          S.patchDoc(patch2, 'добавлено в список');
          openDicts();
          return;
        }
        if (t.dataset.f) {
          var kind = t.dataset.kind, id = t.dataset.id, f = t.dataset.f;
          var next = S.clone(S.doc[kind]);
          var found = false;
          next.forEach(function (item) {
            if (item.id !== id) return;
            item[f] = dictFieldValue(t);
            found = true;
          });
          if (!found) return;
          var patch = {};
          patch[kind] = next;
          S.patchDoc(patch, 'изменение справочника');
          return;
        }
        if (t.dataset.gs || t.dataset.ge) {
          var gid = t.dataset.gs || t.dataset.ge;
          var isStart = !!t.dataset.gs;
          var nextGrid = S.clone(S.doc.grid);
          var val = A.toMin(t.value);
          var g = nextGrid.filter(function (x) { return x.id === gid; })[0];
          if (!g) return;
          var newStart = isStart ? val : g.startMin;
          var newEnd = isStart ? g.endMin : val;
          if (newEnd <= newStart) { toast('окончание должно быть позже начала'); A.renderGrid(); return; }
          g.startMin = newStart;
          g.endMin = newEnd;
          S.patchDoc({ grid: nextGrid }, 'время урока ' + g.order);
        }
      },
      click: function (ev) {
        var t = ev.target.closest('[data-add],[data-del],[data-delgrid],[data-gridadd],[data-preset],[data-drop]');
        if (!t) return;
        var self = this;

        if (t.dataset.drop) {
          dictDropLink(t.dataset.kind, t.dataset.id, t.dataset.dropfield, t.dataset.drop);
          return;
        }

        if (t.dataset.add) {
          var d = allDicts().filter(function (x) { return x.key === t.dataset.add; })[0];
          if (!d) return;
          var next = S.clone(S.doc[d.key]);
          var item = { id: S.newId(d.key.charAt(0)) };
          // новая запись сразу получает значения по типу поля, иначе список
          // предметов будет null и автоподбор упадёт на проверке массива
          d.fields.forEach(function (f) {
            if (f.type === 'number') item[f.name] = 0;
            else if (f.type === 'check') item[f.name] = true;
            else if (f.type === 'multi' || f.type === 'ref') item[f.name] = f.type === 'multi' ? [] : '';
            else item[f.name] = '';
          });
          next.push(item);
          var patch = {};
          patch[d.key] = next;
          S.patchDoc(patch, 'добавлен ' + d.title.slice(0, -1));
          openDicts();
          return;
        }

        if (t.dataset.del) {
          var key = t.dataset.del, did = t.dataset.id;
          var name = S.nameOf(key, did) || 'запись';
          // у класса, предмета и кабинета есть уроки, которые на них ссылаются.
          // если их не убрать, проверка документа перестанет проходить и
          // ЛЮБОЕ последующее сохранение будет падать
          if (key === 'teachers') {
            // урок не удаляем: терять расписание из-за снятого учителя нельзя.
            // обнуляем только ссылку, имя в уроке остаётся и печатится как было
            A.confirmModal('удалить учителя',
              'удалить «' + name + '»? уроки останутся, но без назначенного учителя',
              function () {
                var lessons = S.doc.lessons.map(function (l) {
                  if (l.teacherId !== did && l.teacherId2 !== did) return l;
                  var c = S.clone(l);
                  if (c.teacherId === did) c.teacherId = '';
                  if (c.teacherId2 === did) c.teacherId2 = '';
                  return c;
                });
                var patch = { teachers: S.list('teachers').filter(function (x) { return x.id !== did; }) };
                if (lessons.some(function (l, i) { return l !== S.doc.lessons[i]; })) patch.lessons = lessons;
                S.patchDoc(patch, 'удалён учитель: ' + name);
                openDicts();
              }, 'удалить');
            return;
          }

          var refField = key === 'classes' ? 'classId' : (key === 'subjects' ? 'subjectId' : 'roomId');
          var touched = S.doc.lessons.filter(function (l) { return l[refField] === did; }).length;
          A.confirmModal('удалить запись',
            'удалить «' + name + '»' + (touched ? ' вместе с уроками (' + touched + ' шт.)' : '') + '?',
            function () {
              var patch = {};
              patch[key] = S.clone(S.doc[key]).filter(function (x) { return x.id !== did; });
              if (key === 'classes' || key === 'subjects') {
                // ключа может не быть в старом импорте или черновике,
                // без страховки окно справочников падало с TypeError
                patch.curriculum = (S.doc.curriculum || []).filter(function (c) {
                  return c[key === 'classes' ? 'classId' : 'subjectId'] !== did;
                });
              }
              if (touched) {
                patch.lessons = S.doc.lessons.filter(function (l) { return l[refField] !== did; });
              }
              S.patchDoc(patch, 'удалено: ' + name);
              openDicts();
            }, 'удалить');
          return;
        }

        if (t.dataset.delgrid) {
          var gid2 = t.dataset.delgrid;
          var g2 = S.doc.grid.filter(function (x) { return x.id === gid2; })[0];
          A.confirmModal('убрать урок из сетки',
            'урок ' + (g2 ? g2.order : '') + ' исчезнет из сетки. уроки в нём будут сняты',
            function () {
              var ng = S.clone(S.doc.grid).filter(function (x) { return x.id !== gid2; });
              var nl = S.doc.lessons.filter(function (l) { return l.gridId !== gid2; });
              S.patchDoc({ grid: ng, lessons: nl }, 'убран урок из сетки');
              openDicts();
            }, 'убрать');
          return;
        }

        if (t.dataset.gridadd) {
          var addShift = parseInt(t.dataset.gridadd, 10) || 1;
          var gg = S.clone(S.doc.grid);
          // больше семи уроков в полосе не добавляем: владелец просил максимум 7
          if (gg.filter(function (x) { return A.shiftOf(x) === addShift; }).length >= 7) {
            toast('больше 7 уроков в смене нельзя');
            return;
          }
          var last = gg.filter(function (x) { return A.shiftOf(x) === addShift; })
            .sort(function (a, b) { return b.order - a.order; })[0];
          var start = last ? last.endMin + 10 : 470;
          gg.push({ id: 'g' + addShift + '_' + S.newId(''), shift: addShift,
                    order: (last ? last.order : 0) + 1, startMin: start, endMin: start + 45 });
          S.patchDoc({ grid: gg }, 'добавлен урок в сетку');
          openDicts();
          return;
        }

        if (t.dataset.preset) openPresets(parseInt(t.dataset.preset, 10) || 1);
      },
    };
  }

  function wireTabs() {
    var body = el.modalBody;
    body.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () {
        body.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('on'); });
        body.querySelectorAll('.tab-body').forEach(function (x) { x.classList.remove('on'); });
        t.classList.add('on');
        var key = t.dataset.tab || t.dataset.pc;
        var b = body.querySelector('.tab-body[data-body="' + key + '"]') ||
                body.querySelector('.tab-body[data-pb="' + key + '"]');
        if (b) b.classList.add('on');
      });
    });
  }

/* ---------------------------------------------------- автосоставление
     Окно собирает учебный план (сколько уроков у предмета в неделю) и правила
     размещения, а потом запускает генератор и показывает отчёт по расписанию.
     Генератор лежит в отдельном файле autogen.js: он работает по всему
     документу и не должен зависеть от того, что нарисовано на экране. */
  /* Настройки лежат в документе, а не в localStorage: окно может открыться
     на другом устройстве, и тогда настройки должны быть те же.
     Всё, что собирает autogenOpts, - копия. Правка идёт только через
     patchDoc: мутация doc до патча не попала бы ни в историю, ни в отмену,
     и автосейв увёл бы на сервер состояние, которого никто не видал. */
  var GRADES = [5, 6, 7, 8, 9, 10, 11];
  var REPORT_PLACEHOLDER = '<span class="gen-note">отчёт по новой неделе появится здесь после пересборки</span>';

  /* активная вкладка и параллель живут между открытиями окна: перерисовка
     панели плана не должна возвращать вид на первую вкладку и на 5 класс */
  var agState = { grade: null, tab: 'plan' };

  /* целое из значения. дробь, пустая строка и любой не-числовой мусор в
     документ не пишутся: поле возвращает прошлое значение. иначе в плане
     остаётся NaN, который молча ломает расчёт уроков */
  function intOr(v, def, min, max) {
    var n = Math.round(Number(v));
    if (!isFinite(n)) return def;
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function readIntField(t, prev, min, max) {
    var raw = String(t.value == null ? '' : t.value).trim();
    if (raw === '' || !/^\d+$/.test(raw)) { t.value = String(prev); return null; }
    var n = parseInt(raw, 10);
    if (!isFinite(n)) { t.value = String(prev); return null; }
    if (n < min) { n = min; t.value = String(n); }
    if (n > max) { n = max; t.value = String(n); }
    return n;
  }

  function autogenOpts() {
    var d = (S.doc.meta && S.doc.meta.autogen) || {};
    var out = {
      maxPerDay: intOr(d.maxPerDay, 7, 1, 12),
      classHourDay: intOr(d.classHourDay, 1, 1, 7),
      classHourLesson: intOr(d.classHourLesson, 1, 1, 12),
      spread: d.spread !== false,
      useRooms: d.useRooms !== false,
      showRooms: d.showRooms !== false,
      plans: {},
      basePlans: {}
    };
    // сохранённые часы приводим к целым: в документе могли остаться мусорные
    // значения, и они тянулись дальше в генератор как есть
    var saved = (d.plans && typeof d.plans === 'object') ? d.plans : {};
    Object.keys(saved).forEach(function (g) {
      var row = saved[g];
      if (!row || typeof row !== 'object') return;
      var clean = {};
      Object.keys(row).forEach(function (sid) {
        clean[sid] = intOr(row[sid], 0, 0, 20);
      });
      out.plans[g] = clean;
    });
    var savedBase = (d.basePlans && typeof d.basePlans === 'object') ? d.basePlans : {};
    Object.keys(savedBase).forEach(function (g) {
      var row = savedBase[g];
      if (!row || typeof row !== 'object') return;
      var clean = {};
      Object.keys(row).forEach(function (sid) {
        clean[sid] = intOr(row[sid], 0, 0, 20);
      });
      out.basePlans[g] = clean;
    });
    // предварительные значения берём из weeklyHours предмета: это примерный
    // ориентир, а не норматив, поэтому он только подставляется в пустые поля
    S.list('subjects').forEach(function (s) {
      var grade = String(Number(s.grade) || '');
      if (!grade) return;
      if (!out.plans[grade]) out.plans[grade] = {};
      if (out.plans[grade][s.id] == null) out.plans[grade][s.id] = intOr(s.weeklyHours, 0, 0, 20);
    });
    return out;
  }

  function setAutogenOpts(o) {
    var meta = Object.assign({}, S.doc.meta, { autogen: o });
    S.patchDoc({ meta: meta }, 'настройки автосоставления');
  }

  function openAutogen() {
    A.openModal('автосоставление и учебный план', autogenHtml(), [
      { label: 'очистить выбранный день', act: clearDayChanges },
      { label: 'очистить всю неделю', act: clearWeekChanges },
      { label: 'закрыть', primary: true, act: function () { A.closeModal(); } },
      { label: 'пересобрать неделю', act: function () {
        askAutogen({
          text: 'пересобрать всю неделю заново? текущие уроки будут заменены результатом автосоставления',
          yes: 'пересобрать', run: runAutogen
        });
      } },
    ], { wide: true, handlers: autogenHandlers() });
    wireAutogenTabs();
  }

  function autogenHtml() {
    var o = autogenOpts();
    if (GRADES.indexOf(agState.grade) < 0) agState.grade = GRADES[0];
    var out = '<div class="gen-tabs" id="gen-tabs">' +
      '<button class="tab' + (agState.tab === 'plan' ? ' on' : '') + '" type="button" data-tab="plan">учебный план</button>' +
      '<button class="tab' + (agState.tab === 'opts' ? ' on' : '') + '" type="button" data-tab="opts">правила</button>' +
      '</div>';
    out += '<div class="tab-body' + (agState.tab === 'plan' ? ' on' : '') + '" data-body="plan">' + planHtml(agState.grade, o) + '</div>';
    out += '<div class="tab-body' + (agState.tab === 'opts' ? ' on' : '') + '" data-body="opts">' + autogenOptsHtml(o) + '</div>';
    out += '<div class="autogen-status" id="gen-report">' + REPORT_PLACEHOLDER + '</div>';
    return out;
  }

  function planHtml(selectedGrade, o) {
    var plans = (o && o.plans && o.plans[String(selectedGrade)]) || {};
    var subjects = S.list('subjects').filter(function (s) {
      return Number(s.grade) === Number(selectedGrade);
    }).sort(function (a, b) {
      return String(a.name || '').localeCompare(String(b.name || ''), 'ru');
    });
    var h = '<section class="plan-panel">' +
      '<div class="plan-intro"><div><h3>учебный план</h3>' +
      '<p>сколько уроков в неделю у каждого предмета. число одно на параллель, ' +
      'поэтому все её классы получают одинаковый набор предметов</p></div>' +
      '<div class="plan-controls"><button class="btn plan-toggle" type="button" data-plan-toggle aria-expanded="false">показать план</button>' +
      '<label class="grade-pick">параллель<select data-grade-pick aria-label="параллель">';
    GRADES.forEach(function (g) {
      h += '<option value="' + g + '"' + (Number(g) === Number(selectedGrade) ? ' selected' : '') + '>' + g + ' класс</option>';
    });
    h += '</select></label></div></div><div class="plan-collapsible" data-plan-body hidden>';
    if (!subjects.length) {
      h += '<div class="plan-empty">для этой параллели пока нет предметов. добавь предмет в справочнике и укажи ему эту параллель</div>';
    } else {
      h += '<div class="plan-list"><div class="plan-list-head"><span>предмет</span><span>уроков в неделю</span></div>';
      subjects.forEach(function (s) {
        var v = intOr(plans[s.id], 0, 0, 20);
        h += '<label class="plan-item"><span>' + esc(s.name || '') + '</span>' +
          '<input type="number" min="0" max="20" step="1" value="' + v + '"' +
          ' data-subject-hours="' + esc(s.id) + '" data-plan-grade="' + esc(String(selectedGrade)) + '"' +
          ' aria-label="' + esc(s.name || '') + ', уроков в неделю"></label>';
      });
      h += '</div>';
    }
    h += '<p class="gen-note">в поле целое от 0 до 20. ноль убирает предмет из плана параллели. ' +
      'в пустые поля подставлены часы из справочника предметов - это примерный ориентир для проверки, не норматив</p>';
    h += '</div>';
    return h + '</section>';
  }

  /* правила - ровные строки с одним полем на строку и короткой подписью.
     длинных списков тут нет намеренно: доступность учителей живёт в
     справочнике и дублировать её здесь нельзя, иначе два места начинают
     врать друг другу */
  function autogenOptsHtml(o) {
    var h = '<div class="rules-panel">';
    h += '<section class="rule-panel"><h3>правила размещения</h3>' +
      '<p>эти параметры применяются при полной пересборке недели</p>';
    h += ruleRow('number', 'maxPerDay', 'максимум уроков у класса за день',
      'больше этого в один день класс не получит', o.maxPerDay);
    h += ruleRow('number', 'classHourDay', 'классный час: день недели',
      '1 понедельник, 6 суббота. это слот ПЕРВОЙ параллели, остальные сдвигаются на день вперёд', o.classHourDay || 1, 1, 7);
    h += ruleRow('number', 'classHourLesson', 'классный час: номер урока',
      'номер строки для первой параллели, остальные сдвигаются на урок вперёд. внутри параллели у всех классов одно время', o.classHourLesson || 1);
    h += ruleRow('check', 'spread', 'разносить повторения по дням',
      'один и тот же предмет у класса не попадает в один день дважды', o.spread);
    h += ruleRow('check', 'useRooms', 'назначать кабинеты',
      'кабинет продолжает участвовать в автосоставлении', o.useRooms);
    h += ruleRow('check', 'showRooms', 'показывать кабинеты',
      'скрывает кабинеты на экране и при печати', o.showRooms);
    h += '</section>';
    h += '<section class="rule-panel"><h3>параллель</h3>' +
      '<p>параллель - это все классы с одним номером: 5а, 5б, 5в и так далее. ' +
      'количество уроков в неделю задаётся один раз на параллель, поэтому у всех её классов ' +
      'одинаковый набор предметов и одинаковая недельная нагрузка</p>' +
      '<p>в расписании классы одной параллели всё равно встают по-разному: уроки не наезжают ' +
      'друг на друга, а одинаковые предметы не попадают в одну строку - этим управляет правило ' +
      '«разносить повторения по дням»</p>' +
      '<p class="gen-note">доступность учителей здесь не настраивается: она одна, в справочнике учителей</p>' +
      '</section></div>';
    return h;
  }

  function ruleRow(type, opt, title, note, value, min, max) {
    var field;
    if (type === 'number') {
      field = '<input type="number" min="' + (min || 1) + '" max="' + (max || 12) + '" step="1" value="' + esc(String(intOr(value, min || 7, min || 1, max || 12))) +
        '" data-opt="' + opt + '" aria-label="' + esc(title) + '">';
    } else {
      field = '<input type="checkbox" data-opt="' + opt + '"' + (value ? ' checked' : '') +
        ' aria-label="' + esc(title) + '">';
    }
    return '<label class="rule-row"><span><b>' + esc(title) + '</b><small>' + esc(note) + '</small></span>' +
      field + '</label>';
  }

  function autogenHandlers() {
    return {
      change: function (ev) {
        var t = ev.target;
        if (t.hasAttribute && t.hasAttribute('data-grade-pick')) {
          var grade = intOr(t.value, 5, 5, 11);
          if (GRADES.indexOf(grade) < 0) grade = GRADES[0];
          agState.grade = grade;
          // перерисовываем только панель плана: вкладка, параллель и позиция
          // окна остаются, а фокус возвращаем на выбор параллели
          var body = el.modalBody.querySelector('[data-body="plan"]');
          if (body) body.innerHTML = planHtml(grade, autogenOpts());
          var pick = el.modalBody.querySelector('[data-grade-pick]');
          if (pick) pick.focus();
          return;
        }
        if (t.dataset && t.dataset.subjectHours) {
          var gradeKey = String(t.dataset.planGrade || '');
          var o = autogenOpts();
          var row = o.plans[gradeKey] || {};
          var prev = intOr(row[t.dataset.subjectHours], 0, 0, 20);
          var n = readIntField(t, prev, 0, 20);
          if (n === null) { toast('нужно целое число от 0 до 20'); return; }
          if (n === prev) return;
          row[t.dataset.subjectHours] = n;
          o.plans[gradeKey] = row;
          setAutogenOpts(o);
          return;
        }
        if (t.dataset && t.dataset.opt) {
          var oo = autogenOpts();
          var key = t.dataset.opt;
          if (t.type === 'checkbox') {
            if (oo[key] === t.checked) return;
            oo[key] = t.checked;
          } else {
            /* у каждого числового правила свой допустимый диапазон:
               день недели до 7, номер урока до 12, остальное 1..12.
               readIntField возвращает значение в границах или null */
            var lo = key === 'classHourDay' ? 1 : 1;
            var hi = key === 'classHourDay' ? 7 : 12;
            var was = intOr(oo[key], lo, lo, hi);
            var m = readIntField(t, was, lo, hi);
            if (m === null) { toast('нужно целое число от ' + lo + ' до ' + hi); return; }
            if (m === was) return;
            oo[key] = m;
          }
          setAutogenOpts(oo);
        }
      },
      // кнопки очистки висят в подвале модалки и зовут функции сами, здесь
      // ловим только кнопки подтверждения внутри окна
      click: function (ev) {
        if (!ev.target.closest) return;
        var toggle = ev.target.closest('[data-plan-toggle]');
        if (toggle) {
          var body = el.modalBody.querySelector('[data-plan-body]');
          if (body) {
            var open = body.hasAttribute('hidden');
            if (open) body.removeAttribute('hidden'); else body.setAttribute('hidden', '');
            toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            toggle.textContent = open ? 'скрыть план' : 'показать план';
          }
          return;
        }
        if (ev.target.closest('[data-yes]')) { runConfirm(); return; }
        if (ev.target.closest('[data-no]')) {
          pendingConfirm = null;
          resetReportSlot(REPORT_PLACEHOLDER);
        }
      },
    };
  }

  /* переключение вкладок автосоставления. вкладка запоминается, чтобы
     возврат в окно после очистки дня или проверки открывал тот же раздел */
  function wireAutogenTabs() {
    var body = el.modalBody;
    var box = body.querySelector('#gen-tabs');
    if (!box) return;
    box.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () {
        box.querySelectorAll('.tab').forEach(function (x) { x.classList.remove('on'); });
        body.querySelectorAll('.tab-body').forEach(function (x) { x.classList.remove('on'); });
        t.classList.add('on');
        var key = t.dataset.tab || 'plan';
        var b = body.querySelector('.tab-body[data-body="' + key + '"]');
        if (b) b.classList.add('on');
        agState.tab = key;
      });
    });
  }

  /* Подтверждение показываем внутри окна, а не через confirmModal из app.js:
     тот переписывает содержимое модалки, и после отмены автосоставление
     приходилось открывать заново руками. */
  function askAutogen(opts) {
    var host = el.modalBody.querySelector('#gen-report');
    if (!host) return;
    pendingConfirm = opts.run;
    host.innerHTML = '<div class="ask"><p class="ask-text">' + esc(opts.text) + '</p>' +
      '<div class="ask-bar">' +
      '<button class="btn" type="button" data-no>отмена</button>' +
      '<button class="btn btn-del" type="button" data-yes>' + esc(opts.yes) + '</button>' +
      '</div></div>';
    var first = host.querySelector('[data-no]');
    if (first) first.focus();
  }

  var pendingConfirm = null;

  function runConfirm() {
    var fn = pendingConfirm;
    pendingConfirm = null;
    if (fn) fn();
  }

  function resetReportSlot(html) {
    var host = el.modalBody.querySelector('#gen-report');
    if (host) host.innerHTML = html;
  }

  /* Отчёт считаем только по требованию: на большом расписании расчёт
     заметен, и молчаливая задержка при открытии окна читается как зависание.
     После генерации он считается сам - иначе результат остался бы за
     закрытым окном и его не видел бы никто. */
  function showAutogenReport(head) {
    var host = el.modalBody.querySelector('#gen-report');
    if (!host) return;
    var rep = window.RaspAuto ? window.RaspAuto.report(S.doc) : null;
    if (!rep || !rep.totals) {
      host.innerHTML = '<div class="rep"><div class="rep-sec"><h3>генератор не загрузился' +
        '<span class="cnt warn">проверка невозможна</span></h3></div></div>';
      return;
    }
    host.innerHTML = (head || '') + reportHtml(rep);
    A.paintIcons();
  }

  /* Отчёт приходит из генератора, где накладка названа своими полями:
       dayName, time, и списком затронутых классов classes. приводим к
       строкам для чтения. разметка повторяет то, что ждёт settings.css:
       заголовок секции это h3, а строка это подпись слева и число справа. */
  function repSec(title, count, cls) {
    return '<div class="rep-sec"><h3>' + esc(title) +
      (count == null ? '' : '<span class="cnt ' + (cls || '') + '">' + esc(String(count)) + '</span>') +
      '</h3>';
  }

  function repLine(label, num, cls) {
    return '<div class="rep-line' + (cls ? ' ' + cls : '') + '"><span class="lbl">' + label +
      '</span><span class="n">' + esc(String(num)) + '</span></div>';
  }

  function repPlain(label) {
    return '<div class="rep-line"><span class="lbl">' + label + '</span></div>';
  }

  function reportHtml(rep) {
    var t = rep.totals || {};
    var h = '<div class="rep">';

    h += repSec('итого');
    h += repLine('уроков в плане', t.planned == null ? 0 : t.planned);
    h += repLine('уроков стоит', t.actual == null ? 0 : t.actual);
    h += repLine('не хватает', t.missing == null ? 0 : t.missing, t.missing ? 'rep-warn' : 'dim');
    h += repLine('лишних', t.extra == null ? 0 : t.extra, t.extra ? 'rep-warn' : 'dim');
    h += '</div>';

    var short = rep.missing || [];
    h += repSec('недобор часов по плану', short.length, short.length ? 'warn' : 'ok');
    if (!short.length) {
      h += '<div class="rep-empty">недобора нет</div>';
    } else {
      short.slice(0, 60).forEach(function (r) {
        h += repLine(esc(r.className || '') + '. ' + esc(r.subjectName || ''), r.need == null ? 0 : r.need, 'rep-warn');
      });
      if (short.length > 60) h += repPlain('и ещё ' + esc(String(short.length - 60)));
    }
    h += '</div>';

    var over = rep.extra || [];
    if (over.length) {
      h += repSec('перебор часов', over.length, 'warn');
      over.slice(0, 20).forEach(function (r) {
        h += repLine(esc(r.className || '') + '. ' + esc(r.subjectName || ''), r.over == null ? 0 : r.over, 'rep-warn');
      });
      if (over.length > 20) h += repPlain('и ещё ' + esc(String(over.length - 20)));
      h += '</div>';
    }

    h += repSec('учитель в двух уроках', (rep.teacherConflicts || []).length,
      (rep.teacherConflicts || []).length ? 'warn' : 'ok');
    h += conflictLines(rep.teacherConflicts, function (c) {
      var names = (c.classes || []).map(function (x) { return x.className; });
      return esc(c.teacherName || 'без имени') + '. ' + esc(c.dayName) + ' ' + esc(c.time) +
        '. ' + esc(names.join(', ') || c.className || '');
    });
    h += '</div>';

    h += repSec('класс в двух уроках', (rep.classConflicts || []).length,
      (rep.classConflicts || []).length ? 'warn' : 'ok');
    h += conflictLines(rep.classConflicts, function (c) {
      return esc(c.className || '') + '. ' + esc(c.dayName) + ' ' + esc(c.time);
    });
    h += '</div>';

    h += repSec('кабинет в двух уроках', (rep.roomConflicts || []).length,
      (rep.roomConflicts || []).length ? 'warn' : 'ok');
    h += conflictLines(rep.roomConflicts, function (c) {
      var names = (c.classes || []).map(function (x) { return x.className; });
      return esc(c.roomName || 'без кабинета') + '. ' + esc(c.dayName) + ' ' + esc(c.time) +
        '. ' + esc(names.join(', ') || c.className || '');
    });
    h += '</div>';

    return h;
  }

  function conflictLines(list, fmt) {
    if (!list || !list.length) return '<div class="rep-empty">накладок нет</div>';
    var h = '';
    list.slice(0, 40).forEach(function (c) { h += repPlain(fmt(c)); });
    if (list.length > 40) h += repPlain('и ещё ' + esc(String(list.length - 40)));
    return h;
  }

  /* одно массовое действие = одна запись истории и одна перерисовка */
  function runAutogen() {
    if (!window.RaspAuto) { toast('генератор не загрузился'); return false; }
    var source = S.clone(S.doc);
    source.lessons = [];
    /* каждое нажатие это новый вариант недели: seed берём от времени,
       генератор перебирает несколько раскладок и ставит самую чистую */
    var o = autogenOpts();
    o.seed = (Date.now() ^ (Math.random() * 4294967295)) >>> 0;
    var plan = window.RaspAuto.plan(source, o);
    if (!plan || !plan.length) { toast('нечего ставить: план пустой'); return false; }
    var byCell = {};
    function cellKey(day, gridId, classId) { return day + '|' + gridId + '|' + classId; }
    function subjectFields(p, suffix) {
      var sid = suffix === '2' ? (p.subjectId2 || p.subjectId || '') : (p.subjectId || '');
      var rid = suffix === '2' ? (p.roomId2 || p.roomId || '') : (p.roomId || '');
      var tid = suffix === '2' ? (p.teacherId2 || p.teacherId || '') : (p.teacherId || '');
      var subj = S.list('subjects').filter(function (s) { return s.id === sid; })[0];
      var room = S.list('rooms').filter(function (r) { return r.id === rid; })[0];
      var tch = S.list('teachers').filter(function (t) { return t.id === tid; })[0];
      var out = {};
      out['subject' + suffix] = subj ? (subj.short || subj.name || '') : '';
      out['subjectId' + suffix] = sid;
      out['room' + suffix] = room ? room.name || '' : '';
      out['roomId' + suffix] = rid;
      out['teacher' + suffix] = tch ? tch.name || '' : '';
      out['teacherId' + suffix] = tid;
      return out;
    }
    plan.forEach(function (p) {
      var key = cellKey(p.day, p.gridId, p.classId);
      var item = byCell[key] || { day: p.day, gridId: p.gridId, classId: p.classId, after: {} };
      var second = Number(p.half) === 2 ? '2' : '';
      item.after = Object.assign(item.after, subjectFields(p, second));
      if (p.subjectId2) item.after = Object.assign(item.after, subjectFields({
        subjectId2: p.subjectId2, roomId2: p.roomId2, teacherId2: p.teacherId2
      }, '2'));
      byCell[key] = item;
    });
    /* одна запись на клетку. если сначала добавить очистку, а потом новую
       запись для той же клетки, bulkSet получит дубликаты и отмена вернёт
       только промежуточное состояние. сразу собираем конечный снимок */
    var rebuild = {};
    S.doc.lessons.forEach(function (l) {
      var key = cellKey(l.day, l.gridId, l.classId);
      if (!rebuild[key]) rebuild[key] = {
        day: l.day, gridId: l.gridId, classId: l.classId, after: null
      };
    });
    Object.keys(byCell).forEach(function (key) { rebuild[key] = byCell[key]; });
    var changes = Object.keys(rebuild).map(function (key) { return rebuild[key]; });
    if (!changes.length) { toast('неделя уже пуста'); return false; }
    S.bulkSet(changes, 'пересборка автосоставления');
    var resultCount = Object.keys(byCell).length;
    var log = window.RaspAuto.lastRun() || {};
    var unplaced = log.unplaced || [];
    A.renderDays();
    A.renderGrid();
    // окно остаётся открытым: результат и отчёт показываем в нём же, раньше
    // тут же закрывали модалку и всё написанное пропадало с экрана
    var head = '<div class="gen-result"><div class="rhead">готово</div>' +
      '<div class="gen-res ok"><span class="lbl">добавлено уроков</span><span class="n">' +
      esc(String(resultCount)) + '</span></div>' +
      '<div class="gen-res' + (unplaced.length ? ' warn' : ' dim') + '"><span class="lbl">не распределено</span><span class="n">' +
      esc(String(unplaced.length)) + '</span></div>';
    if (unplaced.length) {
      head += '<div class="gen-res dim"><span class="note">' +
        esc(unplaced.slice(0, 5).map(function (u) {
          return (u.className || '') + ' ' + (u.subjectName || '') + ' ' + (u.need || 0);
        }).join(', ')) + '</span></div>';
    }
    head += '</div>';
    showAutogenReport(head);
    toast('собрано клеток: ' + resultCount);
    return false;
  }

  /* очистка дня это отдельная массовая команда с одной отменой. пустую
     команду не пишем: она всё равно занимает шаг в истории и запускает
     сохранение, хотя менять нечего */
  function clearDayChanges() {
    var day = A.state.day;
    var d = A.DAYS[day - 1];
    var count = S.doc.lessons.filter(function (l) { return l.day === day; }).length;
    if (!count) { toast('за ' + (d ? d.name : 'этот день') + ' уроков нет'); return; }
    askAutogen({
      text: 'убрать все уроки за ' + (d ? d.name : 'этот день') + '? их ' + count +
        '. отмена кнопкой слева вернёт всё обратно',
      yes: 'очистить',
      run: function () {
        var changes = [];
        S.doc.lessons.forEach(function (l) {
          if (l.day !== day) return;
          changes.push({ day: day, gridId: l.gridId, classId: l.classId, after: null });
        });
        if (!changes.length) { toast('очищать нечего'); return; }
        S.bulkSet(changes, 'очистка дня');
        A.renderDays();
        A.renderGrid();
        toast('убрано уроков: ' + changes.length);
        showAutogenReport();
      },
    });
  }

  function clearWeekChanges() {
    var changes = S.doc.lessons.map(function (l) {
      return { day: l.day, gridId: l.gridId, classId: l.classId, after: null };
    });
    if (!changes.length) { toast('уроков в неделе нет, очищать нечего'); return; }
    askAutogen({
      text: 'убрать все уроки за все дни недели? их ' + changes.length +
        '. отмена кнопкой слева вернёт всё обратно',
      yes: 'очистить неделю',
      run: function () {
        S.bulkSet(changes, 'очистка недели');
        A.renderDays();
        A.renderGrid();
        toast('убрано уроков: ' + changes.length);
        showAutogenReport();
      },
    });
  }

  function openPresets(shift) {
    var presets = [
      { name: 'обычная. 45 мин, перемена 10', lesson: 45, gap: 10, start: 480 },
      { name: 'короткая. 40 мин, перемена 5', lesson: 40, gap: 5, start: 480 },
      { name: 'с длинной переменой на обед после 2 урока', lesson: 45, gap: 10, start: 480, lunchAfter: 2 },
      { name: 'пять коротких уроков. 35 мин, перемена 5', lesson: 35, gap: 5, start: 480, count: 5 },
    ];
    var h = '<p style="margin-top:0;color:var(--text-2)">сетка применяется ко всем дням. ' +
      'время уроков пересчитается, уроки останутся на своих номерах</p>';
    h += '<div class="dl">';
    presets.forEach(function (p, i) {
      h += '<button class="btn" type="button" data-preset-pick="' + i + '" ' +
        'style="justify-content:flex-start;width:100%">' + esc(p.name) + '</button>';
    });
    h += '</div>';
    A.openModal('шаблоны звонков. ' + A.SHIFT_NAMES[shift || 1], h,
      [{ label: 'отмена', act: A.closeModal }]);
    el.modalBody.querySelectorAll('[data-preset-pick]').forEach(function (b) {
      b.addEventListener('click', function () {
        var p = presets[parseInt(b.dataset.presetPick, 10)];
        var sh = shift || 1;
        /* Шаблон применяем к ОДНОЙ смене, не ко всем: полоса = смена + ряд,
           и подстановка сетки на все смены задевала ряды, где уроки есть.
           Старые строки этой смены и уроки на них переносим на новые строки
           по номеру урока: раньше id строк менялись, и уроки оставались со
           ссылками на несуществующие строки — любая правка после шаблона
           падала на сервере, и выйти из этого состояния было нельзя. */
        var oldRows = (S.doc.grid || []).filter(function (x) { return A.shiftOf(x) === sh; })
          .sort(function (a, b) { return a.order - b.order; });
        var oldByOrder = {};
        oldRows.forEach(function (x) { oldByOrder[x.order] = x.id; });

        var grid = [];
        var t = p.start;
        var count = p.count || 7;
        for (var i = 0; i < count; i++) {
          // id сохраняем прежним для того же номера урока: уроки останутся
          // привязаны к своим строкам, ничего не потеряется
          var num = i + 1;
          grid.push({ id: oldByOrder[num] || ('g' + sh + '_' + num),
                      shift: sh, band: 1, order: num,
                      startMin: t, endMin: t + p.lesson });
          t += p.lesson;
          if (p.lunchAfter && num === p.lunchAfter) t += 25; // обед
          t += p.gap;
        }
        // ряды этой смены сохраняем как есть, меняем только первый ряд
        var rest = (S.doc.grid || []).filter(function (x) { return A.shiftOf(x) !== sh; });
        S.patchDoc({ grid: rest.concat(grid) }, 'применён шаблон звонков');
        A.closeModal();
        openDicts();
        toast('сетка применена');
      });
    });
  }

  // ------------------------------------------------------------- версии
  function openVersions() {
    A.openModal('версии и откат',
      '<p style="margin-top:0;color:var(--text-2)">именованные копии текущего расписания. ' +
      'перед крупным изменением сохраните точку отката</p>' +
      '<div class="field"><label for="v-name">название версии</label>' +
      '<input id="v-name" type="text" maxlength="80" placeholder="например: перед сменой сетки звонков"></div>' +
      '<div id="v-list" style="margin-top:16px"><p style="color:var(--text-2)">загрузка</p></div>',
      [
        { label: 'сохранить версию', primary: true, act: function () {
          var name = document.getElementById('v-name').value.trim();
          if (!name) { toast('введите название'); return false; }
          return S.flush().then(function (ok) {
            return fetch('/api/versions', {
              method: 'POST', credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: name }),
            }).then(function (r) {
              if (!r.ok) { toast('не сохранилось'); return; }
              toast('версия сохранена');
              loadVersions();
            });
          });
        } },
        { label: 'закрыть', act: A.closeModal },
      ]);

    function loadVersions() {
      fetch('/api/versions', { credentials: 'same-origin' }).then(function (r) { return r.json(); })
        .then(function (data) {
          var list = document.getElementById('v-list');
          if (!data.versions || !data.versions.length) {
            list.innerHTML = '<p style="color:var(--text-2)">сохранённых версий пока нет</p>';
            return;
          }
          list.innerHTML = '<div class="dl">' + data.versions.map(function (v) {
            var d = String(v.created_at).slice(0, 16).replace('T', ' ');
            return '<div class="dl-row"><span style="flex:1 1 auto">' + esc(v.name) +
              '<br><span style="font-size:12px;color:var(--text-2)">' + esc(d) + ', версия ' + v.rev +
              '</span></span><button class="btn" type="button" data-restore="' + v.id +
              '">восстановить</button></div>';
          }).join('') + '</div>';

          list.querySelectorAll('[data-restore]').forEach(function (b) {
            b.addEventListener('click', function () {
              var id = b.dataset.restore;
              A.confirmModal('восстановить версию',
                'текущее расписание будет заменено на сохранённое. отмену можно сделать кнопкой отмены',
                function () {
                  fetch('/api/versions/' + id, { credentials: 'same-origin' })
                    .then(function (r) { return r.json(); })
                    .then(function (data) {
                      /* восстанавливаем весь снимок, а не только видимые
                         списки: настройки дней, учебный план, учителей и
                         замены тоже являются частью версии */
                      var saved = data.version.doc || {};
                      var patch = {};
                      ['schemaVersion', 'meta', 'grid', 'classes', 'subjects',
                        'rooms', 'teachers', 'curriculum', 'lessons',
                        'substitutions'].forEach(function (key) {
                        if (Object.prototype.hasOwnProperty.call(saved, key)) {
                          patch[key] = S.clone(saved[key]);
                        }
                      });
                      S.patchDoc(patch,
                        'восстановлена версия ' + data.version.name);
                      A.renderDays();
                      A.renderGrid();
                      toast('версия восстановлена');
                    });
                }, 'восстановить');
            });
          });
        });
    }
    loadVersions();
  }

  // ------------------------------------------------- школа и учебный год
  function openSchool() {
    var m = S.doc.meta;
    A.openModal('школа и учебный год',
      '<div class="field"><label for="m-school">наименование школы</label>' +
      '<input id="m-school" type="text" maxlength="200" value="' + esc(m.school) + '" ' +
      'placeholder="например: мбоу «средняя школа № 12»"></div>' +
      '<div class="field"><label for="m-year">учебный год</label>' +
      '<input id="m-year" type="text" maxlength="20" value="' + esc(m.schoolYear) + '"></div>' +
      '<div class="field"><label for="m-tz">часовой пояс (для «сегодня»)</label>' +
      '<input id="m-tz" type="text" value="' + esc(m.tz) + '" placeholder="Asia/Novokuznetsk"></div>' +
      '<div class="field"><label>дни недели</label><div style="display:flex;gap:8px;flex-wrap:wrap">' +
      A.DAYS.map(function (d) {
        var on = (m.days || []).indexOf(d.n) >= 0;
        return '<label style="display:flex;align-items:center;gap:6px;font-size:14px">' +
          '<input type="checkbox" data-day-pick="' + d.n + '"' + (on ? ' checked' : '') +
          ' style="width:18px;height:18px"> ' + esc(d.short) + '</label>';
      }).join('') + '</div></div>',
      [
        { label: 'сохранить', primary: true, act: function () {
          var days = [];
          el.modalBody.querySelectorAll('[data-day-pick]').forEach(function (c) {
            if (c.checked) days.push(Number(c.dataset.dayPick));
          });
          if (!days.length) { toast('нужен хотя бы один день'); return false; }
          var meta = Object.assign({}, S.doc.meta, {
            school: document.getElementById('m-school').value.trim(),
            schoolYear: document.getElementById('m-year').value.trim(),
            tz: document.getElementById('m-tz').value.trim() || 'Asia/Novokuznetsk',
            days: days,
          });
          S.patchDoc({ meta: meta }, 'данные школы');
          paintHeader();
          A.renderDays();
          A.closeModal();
          toast('сохранено');
          return true;
        } },
        { label: 'отмена', act: A.closeModal },
      ]);
  }

  // ------------------------------------------------------------------ экспорт
  /* Раньше окно выгрузки падало целиком: в нём было `S.state.day`, а в
     store.js нет поля state (состояние дня живёт в app.js как A.state).
     Из-за этого кнопка «выгрузить» не открывала ничего, и владелец писал,
     что ничего не скачивается. Здесь везде A.state.day.
     Кроме того файл теперь качается через blob: раньше xlsx уходил через
     window.location.href, и при ошибке ответа браузер молча показывал
     страницу вместо файла. */
  function saveBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function dayName() {
    var d = A.DAYS[A.state.day - 1];
    return d ? d.name : '';
  }

  function stamp() {
    return new Date().toISOString().slice(0, 10);
  }

  function downloadXlsx(btn) {
    btn.disabled = true;
    toast('готовим excel');
    fetch('/export.xlsx', { credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error('сервер ответил ' + r.status);
        return r.blob();
      })
      .then(function (blob) {
        saveBlob(blob, 'raspisanie-' + stamp() + '.xlsx');
        toast('excel сохранён');
      })
      .catch(function (e) {
        console.error(e);
        toast('не удалось сохранить excel');
      })
      .then(function () { btn.disabled = false; });
  }

  /* Перед любой выгрузкой сначала досылаем правки на сервер.
     /export.xlsx и /print читают документ из базы, а автосохранение
     отстаёт на 1200мс. Без этого «поставил урок и сразу скачал excel» —
     в файле урока не было: выгружалась серверная версия без последней
     правки. Теперь кнопка ждёт flush и только потом качает. */
  function openExport() {
    var classes = S.doc.classes.length;
    S.flush().then(function () {
      A.openModal('печать и выгрузка',
      '<p style="margin-top:0;color:var(--text-2)">день: ' + esc(dayName()) +
      '. в окне печати выберите a4, альбомная ориентация, поля «по умолчанию», ' +
      'масштаб 100%, включите фоновую графику</p>' +
      '<div class="xpick">' +
      '<button class="xrow" type="button" data-x="print">' +
      '<i data-lucide="printer"></i><span class="xt"><b>pdf</b>' +
      '<small>печать через браузер. в окне печати выберите «сохранить как pdf»</small></span></button>' +
      '<button class="xrow" type="button" data-x="png">' +
      '<i data-lucide="image"></i><span class="xt"><b>картинка png</b>' +
      '<small>весь лист одним изображением, 192 dpi</small></span></button>' +
      '<button class="xrow" type="button" data-x="xlsx">' +
      '<i data-lucide="file-spreadsheet"></i><span class="xt"><b>excel</b>' +
      '<small>лист на каждый класс плюс сводка по предметам</small></span></button>' +
      '<button class="xrow" type="button" data-x="json">' +
      '<i data-lucide="file-down"></i><span class="xt"><b>резервная копия</b>' +
      '<small>весь документ в json. это то, чем всё восстанавливается</small></span></button>' +
      '</div>' +
      (classes ? '' : '<p style="color:var(--text-2)">в excel будет пусто: сначала добавьте классы</p>'),
      [{ label: 'закрыть', act: A.closeModal }]);
      A.paintIcons();

      el.modalBody.querySelectorAll('[data-x]').forEach(function (b) {
        b.addEventListener('click', function () {
          var what = b.dataset.x;
          if (what === 'print') { A.closeModal(); goPrint(); return; }
          if (what === 'xlsx') { downloadXlsx(b); return; }
          if (what === 'json') { A.closeModal(); exportJson(); return; }
          if (what === 'png') { A.closeModal(); exportPng(); return; }
        });
      });
    });
  }

  function goPrint() {
    /* Открываем страницу листа. На ней виден весь лист в натуральную
       величину, по центру серого поля, и кнопка печати сверху: видно
       ровно то, что уйдёт на бумагу. Картинка скачивается оттуда же
       и совпадает с этим экраном, потому что стили листа одни. */
    var w = window.open('/print?day=' + A.state.day, '_blank');
    if (!w) { toast('разрешите всплывающие окна для печати'); return; }
    toast('открылось окно печати');
  }

  /* Картинка листа. Снимается с той же страницы /print, что и печать:
     стили листа лежат в paper.css и применяются всегда, поэтому картинка
     совпадает с печатью по построению. Раньше была отдельная страница
     /shot со своей копией стилей, и копии разошлись — картинка отличалась
     от печати и от экрана. */
  function exportPng() {
    if (!window.htmlToImage) { toast('не удалось загрузить библиотеку картинки'); return; }
    toast('готовим картинку');
    var frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    /* iframe по размеру листа 277x196мм: это 1047x741 пикселя при 96dpi.
       если сделать шире листа, страница получит горизонтальную прокрутку
       и снимок может обрезаться по краю */
    frame.style.cssText = 'position:fixed;left:0;top:0;width:1047px;height:741px;opacity:0;pointer-events:none;border:0;';
    frame.src = '/print?day=' + A.state.day + '&embed=1';
    document.body.appendChild(frame);

    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      var ready = false;
      try {
        ready = !!(frame.contentWindow && frame.contentWindow.printPng);
      } catch (e) { ready = false; }
      if (!ready) {
        if (tries > 100) {
          clearInterval(timer);
          frame.remove();
          toast('страница не догрузилась');
        }
        return;
      }
      clearInterval(timer);
      frame.contentWindow.printPng()
        .then(function (dataUrl) {
          frame.remove();
          saveBlob(dataUrlToBlob(dataUrl), 'raspisanie-' + daySlug() + '.png');
          toast('картинка сохранена');
        })
        .catch(function (e) {
          frame.remove();
          toast('не удалось сохранить картинку');
          console.error(e);
        });
    }, 250);
  }

  function daySlug() {
    var d = A.DAYS[A.state.day - 1];
    return d ? d.short : String(A.state.day);
  }

  function dataUrlToBlob(dataUrl) {
    var parts = String(dataUrl).split(',');
    var mime = (parts[0].match(/:(.*?);/) || [0, 'image/png'])[1];
    var bin = atob(parts[1] || '');
    var buf = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return new Blob([buf], { type: mime });
  }

  // ------------------------------------------------------- файл расписания
  function exportJson() {
    var data = JSON.stringify(S.doc, null, 2);
    var blob = new Blob([data], { type: 'application/json' });
    saveBlob(blob, 'raspisanie-backup-' + stamp() +
      '-v' + (S.doc.schemaVersion || 1) + '.json');
    toast('резервная копия сохранена');
  }

  function importJson(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var text = String(reader.result).replace(/^﻿/, '');
      var doc;
      try { doc = JSON.parse(text); }
      catch (e) { toast('файл не читается: битый json'); return; }
      if (!doc || typeof doc !== 'object' || !Array.isArray(doc.lessons)) {
        toast('в файле нет расписания: нет поля lessons');
        return;
      }
      A.confirmModal('загрузить файл расписания',
        'текущее расписание заменится содержимым файла. отмену можно сделать кнопкой отмены',
        function () {
          var next = S.clone(doc);
          next.schemaVersion = next.schemaVersion || 1;
          ['classes', 'subjects', 'rooms', 'grid', 'curriculum', 'lessons']
            .forEach(function (k) { if (!Array.isArray(next[k])) next[k] = []; });
          if (!next.meta) next.meta = {};
          if (!Array.isArray(next.meta.days) || !next.meta.days.length) next.meta.days = [1, 2, 3, 4, 5, 6];
          if (A.state.day < next.meta.days[0] || A.state.day > next.meta.days[next.meta.days.length - 1]) {
            A.state.day = next.meta.days[0];
          }
          S.patchDoc(next, 'загружен файл расписания');
          paintHeader();
          A.renderDays();
          A.renderGrid();
          toast('файл загружен');
        }, 'загрузить');
    };
    reader.onerror = function () { toast('не удалось прочитать файл'); };
    reader.readAsText(file, 'utf-8');
  }

  // ------------------------------------------------------------------ выход
  function logout() {
    A.confirmModal('выход', 'закрыть сеанс на этом устройстве?', function () {
      fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).then(function () {
        window.location.replace('/login');
      });
    }, 'выйти');
  }

  // ------------------------------------------------------------------ шапка
  function paintHeader() {
    var m = S.doc.meta;
    el.school.textContent = m.school || 'расписание учебных занятий';
    el.year.textContent = m.schoolYear || '';
    document.title = m.school
      ? m.school + '. расписание уроков'
      : 'расписание уроков';
  }

  // ------------------------------------------------------------------ меню
  function wireMenu() {
    el.menuBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var on = el.menu.classList.toggle('on');
      el.menuBtn.classList.toggle('on', on);
      paintStatus();
    });

    document.addEventListener('click', function (ev) {
      if (!el.menu.contains(ev.target)) {
        el.menu.classList.remove('on');
        el.menuBtn.classList.remove('on');
      }
    });

    el.menu.addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-act]');
      if (!b) return;
      el.menu.classList.remove('on');
      el.menuBtn.classList.remove('on');
      var act = b.dataset.act;
      if (act === 'dicts') openDicts();
      else if (act === 'autogen') openAutogen();
      else if (act === 'versions') openVersions();
      else if (act === 'school') openSchool();
      else if (act === 'import') el.fileInput.click();
      else if (act === 'exportjson') exportJson();
      else if (act === 'theme') { window.raspTheme.toggle(); }
      else if (act === 'logout') logout();
    });

    el.fileInput.addEventListener('change', function () {
      if (el.fileInput.files && el.fileInput.files[0]) importJson(el.fileInput.files[0]);
      el.fileInput.value = '';
    });
  }

  // ------------------------------------------------------------ инициализация
  function wire() {
    el.sideClose.addEventListener('click', closeSideNow);
    el.scrim.addEventListener('click', closeSideNow);
    el.sideApply.addEventListener('click', applyNow);
    el.sideDel.addEventListener('click', clearNow);
    el.modalClose.addEventListener('click', A.closeModal);
    el.modal.addEventListener('click', function (ev) { if (ev.target === el.modal) A.closeModal(); });
    el.emptyGo.addEventListener('click', openDicts);
    el.undo.addEventListener('click', function () {
      var c = S.undo();
      if (c) { A.renderGrid(); toast('отменено: ' + (c.label || 'изменение')); }
    });
    el.redo.addEventListener('click', function () {
      var c = S.redo();
      if (c) { A.renderGrid(); toast('возвращено: ' + (c.label || 'изменение')); }
    });
    el.save.addEventListener('click', function () {
      S.flush().then(function () { toast('сохранено'); });
    });
    el.refresh.addEventListener('click', function () {
      if (S.dirty) {
        A.confirmModal('загрузить с сервера',
          'есть несохранённые правки. они будут потеряны, если загрузить серверную версию',
          function () { S.load().then(function () { afterLoad(); toast('загружено с сервера'); }); },
          'загрузить');
        return;
      }
      S.load().then(function () { afterLoad(); toast('загружено с сервера'); });
    });
    el.exportBtn.addEventListener('click', openExport);
    el.logout.addEventListener('click', logout);

    // раз шторки на десктопе нет, закрываем панель кликом по пустому месту
    el.wrap.addEventListener('click', function (ev) {
      if (ev.target === el.wrap) closeSideNow();
    });

    // контекстное меню клетки
    var cm = document.getElementById('cellmenu');
    if (cm) {
      cm.addEventListener('click', function (ev) {
        var b = ev.target.closest('[data-a]');
        if (b) window.raspRunCellAction(b.dataset.a);
      });
    }
    document.addEventListener('click', function (ev) {
      if (cm && !cm.contains(ev.target)) window.raspHideCellMenu();
    });
    window.addEventListener('scroll', function () { window.raspHideCellMenu(); }, true);

    // Delete и Backspace снимают урок с выбранной клетки
    document.addEventListener('keydown', function (ev) {
      var tag = (ev.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if (ev.key === 'Delete' || ev.key === 'Backspace') {
        var sel = A.state.sel;
        if (!sel) return;
        ev.preventDefault();
        S.setLesson(sel.day, sel.gridId, sel.classId, null, 'удаление урока', sel.half);
        window.raspCloseSide();
        toast('урок удалён, отменить можно кнопкой слева');
      }
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        if (el.modal.classList.contains('on')) A.closeModal();
        else if (el.side.classList.contains('on')) closeSideNow();
        else if (el.menu.classList.contains('on')) { el.menu.classList.remove('on'); el.menuBtn.classList.remove('on'); }
        return;
      }
      var tag = (ev.target.tagName || '').toLowerCase();
      var typing = tag === 'input' || tag === 'select' || tag === 'textarea';
      if (typing) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        var c = ev.shiftKey ? S.redo() : S.undo();
        if (c) { A.renderGrid(); toast((ev.shiftKey ? 'возвращено: ' : 'отменено: ') + (c.label || 'изменение')); }
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        S.flush().then(function () { toast('сохранено'); });
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'p') {
        ev.preventDefault();
        goPrint();
      }
    });

    // страховка от потери правок при закрытии вкладки
    window.addEventListener('pagehide', function () { S.flush(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') S.flush();
    });
  }

  // функции панели живут в app.js, здесь только тонкие обёртки
  function applyNow() { window.raspApplySide(); }
  function clearNow() { window.raspClearSide(); }
  function closeSideNow() { window.raspCloseSide(); }

  function afterLoad() {
    if (A.state.day < S.doc.meta.days[0] || A.state.day > S.doc.meta.days[S.doc.meta.days.length - 1]) {
      A.state.day = S.doc.meta.days[0];
    }
    paintHeader();
    A.renderDays();
    A.renderGrid();
    paintStatus();
  }

  function boot() {
    S.on(function (what, payload) {
      if (what === 'saving' || what === 'saved' || what === 'dirty') paintStatus();
      if (what === 'savefailed') {
        // Текст ошибки раньше молча терялся: emit отдавал слушателю ссылку
        // на store, а не причину. Человек видел только «есть несохранённые
        // правки» и не понимал, почему сохранение не идёт.
        var why = typeof payload === 'string' ? payload : '';
        paintStatus();
        toast('не сохранено: ' + (why || 'ошибка сервера'));
      }
      if (what === 'change') { A.renderGrid(); paintStatus(); }
      if (what === 'dropped') {
        /* сервер выбросил уроки без места (ссылка на удалённый класс или
           строку сетки). только предупреждаем и перерисовываем: S.load()
           здесь сбросил бы несохранённые правки и историю отмены, а человек
           не понял бы, почему пропали его изменения */
        var lost = Number(payload) || 0;
        toast('сервер убрал уроков без места: ' + lost + ', правки сохранены');
        A.renderGrid();
        paintStatus();
      }
      if (what === 'conflict') {
        A.confirmModal('расписание изменилось на другом устройстве',
          'загружена более новая версия. ваши несохранённые правки отменены. ' +
          'если нужно оставить ваши, выберите «оставить мои»',
          function () {
            S.resolveConflictKeepMine().then(function (ok) {
              if (ok) { afterLoad(); toast('оставлены ваши правки'); }
              else { afterLoad(); toast('оставлена версия с другого устройства'); }
            });
          }, 'оставить мои');
        toast('загружена версия с другого устройства');
      }
    });

    wireMenu();
    wire();
    A.paintIcons();
    paintStatus();

    S.load().then(afterLoad).catch(function () {
      toast('не удалось загрузить расписание');
    });
  }

  window.raspApp.boot = boot;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
