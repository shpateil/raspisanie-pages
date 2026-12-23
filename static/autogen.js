/* автосоставление расписания.
   файл только считает: на вход документ, на выход массив новых уроков, которые
   надо поставить в пустые клетки, и отчёт по состоянию до генерации.
   существующие уроки не трогает: план возвращает только добавление, поэтому
   его можно применить поверх документа без потерь. */

(function () {
  'use strict';

  /* словари предметов по смыслу. проверка идёт по куску названия, потому что
     предметы заводятся вручную и «математика», «алгебра», «матем» разные записи */
  var HARD_WORDS = ['математ', 'алгебр', 'геометр', 'физик', 'хим'];
  var EASY_WORDS = ['физкультур', 'физическ', 'информат', 'технолог', 'труд', 'ивт', 'обзр', 'изо', 'музык'];

  /* веса штрафа слота. домены с разной размерностью складывать нельзя,
     поэтому каждая составляющая приведена к «одному уроку в день у класса».

     hole - пустая строка между двумя занятыми в итоговой полосе. это ровно
     то окно, которое портит расписание, и оно недопустимо: ставь в такую
     строку - получишь дыру. idle - пустая строка выше самой верхней занятой.
     это не дыра, а неиспользованные места в начале полосы, штрафуем слабо,
     чтобы уроки лились сверху вниз, а не собирались внизу.

     hole и idle держим заметно ниже teacherBusy/roomBusy: настоящая накладка
     по учителю или кабинету не покупается никаким количеством дыр. кроме
     того bestSlot сначала ищет слот вообще без накладки и только если таких
     нет вообще выбирает конфликтный, поэтому штрафы это второй эшелон.

     idle по умолчанию равен dayLesson: столько же стоит лишний урок в дне,
     оба слагаемых одного порядка, иначе полоса либо забивается в конец,
     либо сваливается в один день */
  var W = {
    hole: 60,        // за каждую пустую строку между занятыми в полосе
    idle: 8,         // за каждую пустую строку выше верхней занятой
    repeat: 200,     // столько раз этот предмет уже стоит у класса в этот день
    dayLesson: 8,    // за каждый урок, уже стоящий у класса в этот день
    overload: 10,    // за каждый урок сверх среднего по классу за день
    hardEarly: 30,   // сложный предмет в начале полосы
    easyLate: 10,    // лёгкий предмет в конце полосы
    hardStreak: 45,  // сложный сразу за сложным
    halfMiss: 18,    // предмет не в своей половине у 10-11
    /* предмет, который уже стоял на этом же НОМЕРЕ урока в другой день.
       без этого слагаемого математика у класса встаёт первым уроком все пять
       дней: строки одинаковые, и жадный проход всегда берёт верхнюю. со
       слагаемым номер урока у одного предмета гуляет по неделе */
    repeatSlot: 16,
    teacherBusy: 300,// учитель уже занят в это время
    roomBusy: 300,   // кабинет уже занят в это время
    classBusy: 80,   // класс уже занят в это время
    noTeacher: 25,   // подходящего учителя не нашлось
    noRoom: 8,       // свободного кабинета не нашлось
    /* split предмет стоит один в строке: вторая колонка пуста, половина
       класса простаивает. само по себе это допустимо (бывает, что пары
       физически нет), но дорого. в середине дня дороже вдвое: простой
       пополам режет день, в начале или в конце он почти безвреден */
    loneSplit: 70,
    loneSplitMiddle: 90,
    /* штраф за совпадение внутри параллели. жёсткий запрет стоит в
       parallelSubjectBlocked: он режет свыше PARALLEL_LIMIT классов на
       строку. этот штраф разводит даже разрешённые два совпадения, чтобы
       они не собирались всегда у первых по списку классов */
    parallelShare: 26
  };

  /* старые имена весов из handoff: gap стал hole, easyEarly стал easyLate.
     принимаем и то и другое, чтобы старая настройка из документа не
     отключилась молча */
  var W_ALIAS = { gap: 'hole', easyEarly: 'easyLate' };

  var REPAIR_PASSES = 4;   // сколько раз проходим по непоставленному
  var REPAIR_MOVES = 400;  // сколько уроков суммарно можно перенести

  /* сколько раз раскладываем неделю заново. каждый заход идёт со своим зерном,
     поэтому раскладка каждый раз другая. берём заход с наименьшим числом
     нарушений, при равенстве - первый. чистый заход останавливает перебор */
  var ATTEMPTS = 6;

  /* сколько классов одной параллели могут получить ОДИН предмет в одну
     строку. требование владельца 14.11.2026: максимум два, остальным надо
     в другое время или в другой день. полностью запрещать нельзя: при пяти
     классах в параллели запрет рвёт полосу окнами */
  var PARALLEL_LIMIT = 2;

  /* классный час стоит у всей параллели в одно и то же время, поэтому
     правило «не больше двух на строку» на него не действует */
  var CLASS_HOUR_WORDS = ['кл.час', 'кл час', 'классный час', 'классный'];

  function hhmm(min) {
    if (typeof min !== 'number' || !isFinite(min)) return '';
    var h = Math.floor(min / 60), m = min % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function timeRange(row) {
    return hhmm(row.startMin) + '-' + hhmm(row.endMin);
  }

  function overlaps(a, b) {
    return a.startMin < b.endMin && b.startMin < a.endMin;
  }

  /* 10-11: в строке две половины, профильный и базовый предмет. обе половины
     идут одновременно (класс разбит на группы), поэтому строка не считается
     занятой, пока не заняты обе половины */
  function isWide(c) {
    return !!c && (Number(c.grade) === 10 || Number(c.grade) === 11);
  }

  /* лог последнего прогона: конфликты из-за нехватки мест и то, что
   поставить не удалось. хранится на уровне файла, потому что plan()
   возвращает только список уроков, а интерфейсу нужно и то, и другое */
  var lastLog = null;

  /* половины клетки, в которые может встать требование. у общего предмета
     10-11 обе колонки занимает одна запись (half 1 + subjectId2), поэтому
     спрос идёт только в первую. split предмет это одна колонка: любая */
  function demandHalves(cls, d) {
    if (!isWide(cls)) return [1];
    if (d && d.common) return [1];
    if (d && d.split) return [1, 2];
    if (d && (Number(d.half) === 1 || Number(d.half) === 2)) return [Number(d.half)];
    return [1, 2];
  }

  function text(s) {
    return String(s == null ? '' : s).trim().toLowerCase();
  }

  function matches(words, s) {
    var t = text(s);
    for (var i = 0; i < words.length; i++) if (t.indexOf(words[i]) >= 0) return true;
    return false;
  }

  /* классный час узнаём по тексту предмета: отдельного признака в справочнике
     нет, а заводится он руками как «кл.час», «классный час» и похоже.
     важность: этот предмет единственный, который обязан стоять у всей
     параллели в одном слоте, и генератор не должен его ни разносить, ни
     сдвигать */
  function isClassName(s) { return matches(CLASS_HOUR_WORDS, s); }

  /* в субботу по правилу приложения занятия только у 8-11 классов, в воскресенье
     только первая смена. субботняя раскладка рисуется в строках первого ряда
     первой смены, поэтому в эти дни полоса класса не та */
  function dayAllowed(cls, day) {
    if (day === 6) return cls.grade >= 8;
    return true;
  }

  function activeShift(cls, day) {
    return day >= 6 ? 1 : cls.shift;
  }

  function daysOf(doc, opts) {
    var list = (opts && opts.days) || (doc.meta && doc.meta.days) || [1, 2, 3, 4, 5];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (d >= 1 && d <= 7 && out.indexOf(d) < 0) out.push(d);
    }
    return out.length ? out : [1, 2, 3, 4, 5];
  }

  /* число из опций: сначала явная опция, потом сохранённое в документе,
     потом значение по умолчанию. границы обязательны, иначе в опциях
     окажется мусор и классный час уйдёт в несуществующий урок */
  function pickNum(v, doc, key, def, min, max) {
    var n = Number(v);
    if (!(n > 0)) {
      n = Number(((doc.meta && doc.meta.autogen) || {})[key]);
    }
    if (!(n > 0)) n = def;
    n = Math.round(n);
    if (n < min) n = min;
    if (n > max) n = max;
    return n;
  }

  /* псевдослучайное число для варианта расписания. без opts.seed порядок
     выбора детерминированный, и повторный запуск даёт тот же результат */
  function rng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /* ---------- сборка контекста: занятость, планы, требования ---------- */

  function buildCtx(doc, opts) {
    opts = opts || {};
    var ctx = {};
    ctx.w = {};
    for (var k in W) if (Object.prototype.hasOwnProperty.call(W, k)) ctx.w[k] = W[k];
    if (opts.weights) {
      for (var wk in opts.weights) {
        if (!Object.prototype.hasOwnProperty.call(opts.weights, wk)) continue;
        if (typeof opts.weights[wk] !== 'number') continue;
        ctx.w[W_ALIAS[wk] || wk] = opts.weights[wk];
      }
    }
    ctx.rand = (opts.seed === undefined || opts.seed === null) ? null : rng(opts.seed);
    ctx.jitter = typeof opts.jitter === 'number' ? opts.jitter : 0;
    ctx.autogen = {
      maxPerDay: Number(opts.maxPerDay) > 0 ? Number(opts.maxPerDay) : 7,
      spread: opts.spread !== false,
      useRooms: opts.useRooms !== false,
      /* классный час стоит у ВСЕЙ параллели в одном слоте: тот же день и тот
         же номер урока. иначе получается так, что 5А в понедельник, 5Б во
         вторник - а классный час это общее мероприятие параллели */
      classHourDay: pickNum(opts.classHourDay, doc, 'classHourDay', 1, 1, 7),
      classHourLesson: pickNum(opts.classHourLesson, doc, 'classHourLesson', 1, 1, 12),
      /* план живёт в meta.autogen.plans[parallel][subjectId]. если его нет
         (старый документ, окно ещё не открывали) - читаем прямо оттуда,
         иначе интерфейс и генератор смотрят в разные места */
      plans: (opts.plans && typeof opts.plans === 'object') ? opts.plans
        : ((doc.meta && doc.meta.autogen && doc.meta.autogen.plans &&
            typeof doc.meta.autogen.plans === 'object') ? doc.meta.autogen.plans : {}),
      /* у 10-11 класс делится на группы, поэтому в одной строке стоят
         ДВА предмета: профильный слева и базовый справа. часы базовой
         колонки живут отдельно, в basePlans, и строк не добавляют:
         строка одна, предметов в ней два, как на реальном листе */
      basePlans: (opts.basePlans && typeof opts.basePlans === 'object') ? opts.basePlans
        : ((doc.meta && doc.meta.autogen && doc.meta.autogen.basePlans &&
            typeof doc.meta.autogen.basePlans === 'object') ? doc.meta.autogen.basePlans : {})
    };
    var grid = doc.grid || [];
    var classes = doc.classes || [];
    var subjects = doc.subjects || [];
    var rooms = doc.rooms || [];
    var teachers = doc.teachers || [];
    var lessons = doc.lessons || [];

    ctx.days = daysOf(doc, opts);
    ctx.rowsById = {};
    ctx.strip = {};   // 'смена_ряд' -> строки по порядку
    ctx.byShift = {};
    ctx.rows = [];
    for (var i = 0; i < grid.length; i++) {
      var g = grid[i];
      if (!g || g.id == null) continue;
      var row = {
        id: g.id, shift: g.shift, band: g.band, order: g.order,
        startMin: g.startMin, endMin: g.endMin
      };
      ctx.rowsById[row.id] = row;
      ctx.rows.push(row);
      if (row.shift != null) {
        var kk = row.shift + '_' + row.band;
        if (!ctx.strip[kk]) ctx.strip[kk] = [];
        ctx.strip[kk].push(row);
        if (!ctx.byShift[row.shift]) ctx.byShift[row.shift] = [];
        ctx.byShift[row.shift].push(row);
      }
    }
    function sortOrder(a, b) { return (a.order || 0) - (b.order || 0); }
    for (var sk in ctx.strip) ctx.strip[sk].sort(sortOrder);
    for (var sh in ctx.byShift) ctx.byShift[sh].sort(sortOrder);
    // субботняя полоса: первый ряд первой смены, запасной вариант - вся первая смена
    ctx.satRows = ctx.strip['1_1'] || ctx.byShift[1] || [];
    if (!ctx.satRows.length) ctx.satRows = ctx.rows.slice().sort(sortOrder);

    ctx.clsById = {};
    ctx.classes = [];
    for (var c = 0; c < classes.length; c++) {
      var cl = classes[c];
      if (!cl || cl.id == null) continue;
      ctx.clsById[cl.id] = cl;
      ctx.classes.push(cl);
    }

    ctx.subjById = {};
    ctx.subjByName = {};
    for (var s = 0; s < subjects.length; s++) {
      var sb = subjects[s];
      if (!sb || sb.id == null) continue;
      ctx.subjById[sb.id] = sb;
      var tn = text(sb.name);
      if (tn && !ctx.subjByName[tn]) ctx.subjByName[tn] = sb;
      if (sb.short) {
        var ts = text(sb.short);
        if (ts && !ctx.subjByName[ts]) ctx.subjByName[ts] = sb;
      }
    }
    ctx.roomById = {};
    ctx.roomByName = {};
    for (var rm = 0; rm < rooms.length; rm++) {
      var rd = rooms[rm];
      if (!rd || rd.id == null) continue;
      ctx.roomById[rd.id] = rd;
      var rn = text(rd.name);
      if (rn && !ctx.roomByName[rn]) ctx.roomByName[rn] = rd;
    }

    /* занятость учителей и кабинетов: ключ день -> id -> интервалы.
       вместе с интервалом храним того, кто занял: снятие урока обязано
       убирать ровно его занятость. иначе у учителя, который в этой строке
       уже стоял ручным уроком, ремонт снимал чужую занятость и следующий
       урок вставал на него же, порождая накладку вместо её устранения */
    ctx.teacherBusy = {};
    ctx.roomBusy = {};
    ctx.teacherDay = {};
    ctx.teacherWeek = {};
    ctx.teachersBySubject = {};
    ctx.teachers = [];
    for (var t = 0; t < teachers.length; t++) {
      var tc = teachers[t];
      if (!tc || tc.id == null) continue;
      var teach = {
        id: tc.id, name: tc.name || '', roomId: tc.roomId || '',
        extra: [], maxPerDay: 0, active: tc.active !== false,
        subjectIds: []
      };
      var ex = tc.extraRoomIds || [];
      for (var e = 0; e < ex.length; e++) if (ex[e]) teach.extra.push(ex[e]);
      if (typeof tc.maxPerDay === 'number' && tc.maxPerDay > 0) teach.maxPerDay = tc.maxPerDay;
      var subs = tc.subjectIds || [];
      for (var si = 0; si < subs.length; si++) {
        if (subs[si] == null) continue;
        teach.subjectIds.push(subs[si]);
        if (!ctx.teachersBySubject[subs[si]]) ctx.teachersBySubject[subs[si]] = [];
        ctx.teachersBySubject[subs[si]].push(teach);
      }
      ctx.teachers.push(teach);
    }
    ctx.roomsOf = function (teach) {
      var out = [];
      if (teach.roomId) out.push(teach.roomId);
      for (var i = 0; i < teach.extra.length; i++) if (out.indexOf(teach.extra[i]) < 0) out.push(teach.extra[i]);
      return out;
    };

    /* в занятости лежат не сами строки, а обёртки {row, owner}. owner -
       урок, который занял интервал. снимать можно только по своему owner:
       на одну строку может претендовать и ручной урок того же учителя,
       и его нельзя вычистить вместе с нашим */
    function busyAdd(store, day, id, row, owner) {
      if (!id || !row) return;
      if (!store[day]) store[day] = {};
      if (!store[day][id]) store[day][id] = [];
      store[day][id].push({ row: row, owner: owner || null });
    }
    function busyHas(store, day, id, row) {
      var d = store[day];
      if (!d || !d[id] || !row) return false;
      var list = d[id];
      for (var i = 0; i < list.length; i++) if (overlaps(list[i].row, row)) return true;
      return false;
    }
    /* снять занятость. ремонт переносит уже поставленные уроки, поэтому
       освободить слот надо уметь, а не только занять. снимаем только
       интервалы, помеченные нашим owner: чужая занятость в той же строке
       остаётся и накладка после переноса честно видна в отчёте */
    function busyRemove(store, day, id, owner) {
      var d = store[day];
      if (!d || !d[id]) return;
      var list = d[id];
      for (var i = list.length - 1; i >= 0; i--) {
        if (owner === undefined || list[i].owner === owner) list.splice(i, 1);
      }
      if (!list.length) delete d[id];
    }
    ctx.busyAdd = busyAdd;
    ctx.busyHas = busyHas;
    ctx.busyRemove = busyRemove;

    function teacherCountAdd(day, id, delta) {
      if (!id) return;
      var step = delta === undefined ? 1 : delta;
      if (!ctx.teacherDay[day]) ctx.teacherDay[day] = {};
      var cur = (ctx.teacherDay[day][id] || 0) + step;
      ctx.teacherDay[day][id] = cur > 0 ? cur : 0;
      ctx.teacherWeek[id] = Math.max(0, (ctx.teacherWeek[id] || 0) + step);
    }
    ctx.teacherCountAdd = teacherCountAdd;
    ctx.teacherDayCount = function (day, id) {
      var d = ctx.teacherDay[day];
      return (d && d[id]) || 0;
    };
    ctx.teacherWeekCount = function (id) { return ctx.teacherWeek[id] || 0; };

    // занятость клеток: класс -> день -> строка -> {1: урок, 2: урок}
    ctx.occ = {};
    ctx.dayLessonCount = {};
    ctx.subjDayCount = {};
    /* один и тот же предмет не должен стоять сразу у ВСЕХ классов
       параллели: в реальной школе математика в это время есть почти у
       всех, это нормально. запрет на любое совпадение был физически
       невыполним - он запрещал строку целиком и рвал полосу дырами.
       поэтому запрещаем только полное совпадение: если предмет уже стоит
       у всех классов параллели кроме одного, последнему его не даём */
    ctx.parallelSubjectSlot = {};
    ctx.parallelSize = {};
    for (var pc = 0; pc < ctx.classes.length; pc++) {
      var pg = String(ctx.classes[pc].grade);
      ctx.parallelSize[pg] = (ctx.parallelSize[pg] || 0) + 1;
    }

    /* предмет это классный час. объявлено функцией, чтобы работало в
       parallelSubjectBlocked ниже: он вызывает её уже после сборки ctx */
    function isClassHour(subjectId) {
      return isClassName(subjName(subjectId));
    }
    ctx.isClassHour = isClassHour;

    function parallelSubjectKey(classId, day, gridId, subjectId) {
      var cls = ctx.clsById[classId];
      if (!cls || !subjectId) return '';
      return day + '|' + String(cls.grade) + '|' + gridId + '|' + subjectId;
    }
    /* сколько уроков этого предмета уже стоит у других классов
           параллели в этой строке. ноль - ещё никто не занимает */
        ctx.parallelSubjectCount = function (classId, day, gridId, subjectId) {
          var key = parallelSubjectKey(classId, day, gridId, subjectId);
          return key ? (ctx.parallelSubjectSlot[key] || 0) : 0;
        };

        /* предел совпадений внутри параллели. полностью запрещать нельзя:
       при пяти классах в параллели любой запрет рвёт полосу окнами, а окно
       в полосе хуже совпадения. поэтому разрешаем до PARALLEL_LIMIT классов
       получить один предмет в одной строке, остальных отправляем в другое
       время или в другой день.
       классный час это исключение: он ОБЯЗАН стоять у всей параллели в одном
       слоте, поэтому для него предел равен размеру параллели */
    ctx.parallelSubjectBlocked = function (classId, day, gridId, subjectId) {
      var key = parallelSubjectKey(classId, day, gridId, subjectId);
      if (!key) return false;
      var cls = ctx.clsById[classId];
      var size = ctx.parallelSize[String(cls.grade)] || 1;
      if (size < 2) return false;
      var limit = isClassHour(subjectId) ? size : PARALLEL_LIMIT;
      return (ctx.parallelSubjectSlot[key] || 0) >= limit;
    };
    ctx.parallelSubjectAdd = function (classId, day, gridId, subjectId, delta) {
      var key = parallelSubjectKey(classId, day, gridId, subjectId);
      if (!key) return;
      var next = (ctx.parallelSubjectSlot[key] || 0) + (delta === undefined ? 1 : delta);
      if (next > 0) ctx.parallelSubjectSlot[key] = next;
      else delete ctx.parallelSubjectSlot[key];
    };

    function cellOf(classId, day, gridId) {
      if (!ctx.occ[classId]) ctx.occ[classId] = {};
      if (!ctx.occ[classId][day]) ctx.occ[classId][day] = {};
      if (!ctx.occ[classId][day][gridId]) ctx.occ[classId][day][gridId] = { 1: null, 2: null };
      return ctx.occ[classId][day][gridId];
    }
    ctx.cellOf = cellOf;

    function rowBusy(classId, day, gridId) {
      var byDay = ctx.occ[classId] && ctx.occ[classId][day];
      var c = byDay && byDay[gridId];
      return !!(c && (c[1] || c[2]));
    }
    ctx.rowBusy = rowBusy;

    /* счётчики для штрафа: сколько уроков у класса в этот день и сколько раз
       в этот день уже стоял конкретный предмет */
    function addDayLesson(classId, day, n) {
      if (!ctx.dayLessonCount[classId]) ctx.dayLessonCount[classId] = {};
      var dc = ctx.dayLessonCount[classId];
      dc[day] = (dc[day] || 0) + n;
    }
    function addSubjDay(classId, day, key, n) {
      if (!key) return;
      var sdc = ctx.subjDayCount[classId] || (ctx.subjDayCount[classId] = {});
      if (!sdc[day]) sdc[day] = {};
      sdc[day][key] = (sdc[day][key] || 0) + n;
    }
    function subDay(classId, day, key) {
      var sdc = ctx.subjDayCount[classId];
      if (!sdc || !sdc[day]) return 0;
      return sdc[day][key] || 0;
    }
    ctx.addDayLesson = addDayLesson;
    ctx.addSubjDay = addSubjDay;
    ctx.subDay = subDay;

    /* на каком НОМЕРЕ урока предмет уже стоял у класса в другие дни.
       это и есть причина «позорного» расписания: полосы у всех дней
       одинаковые, и без этого счётчика один предмет липнет к одному номеру
       на всю неделю (математика первым уроком пять дней подряд).
       ключ класс|предмет -> {номер урока: сколько раз} */
    ctx.subjSlotUse = {};
    ctx.subjSlotInc = function (classId, subjectId, order, delta) {
      if (!subjectId) return;
      var bySubj = ctx.subjSlotUse[classId] || (ctx.subjSlotUse[classId] = {});
      var map = bySubj[subjectId] || (bySubj[subjectId] = {});
      var next = (map[order] || 0) + (delta === undefined ? 1 : delta);
      if (next > 0) map[order] = next; else delete map[order];
    };
    ctx.subjSlotUsed = function (classId, subjectId, order) {
      var bySubj = ctx.subjSlotUse[classId];
      if (!bySubj) return 0;
      var map = bySubj[subjectId];
      return (map && map[order]) || 0;
    };

    /* ключ предмета: сначала ссылка, потом название. у старых уроков в базе
       ссылки на предмет нет, только набранный текст.
       первая половина лежит в полях без суффикса (subject, subjectId),
       вторая в subject2 и subjectId2. половину приводим к числу: сравнение
       со строкой '2' прошло бы мимо и обе половины прочитали бы одно поле */
    function halfField(name, half) {
      return (Number(half) === 2 ? name + '2' : name);
    }
    function subjKey(l, half) {
      var id = l[halfField('subjectId', half)];
      if (id != null && id !== '' && ctx.subjById[id]) return id;
      var nm = text(l[halfField('subject', half)]);
      if (nm && ctx.subjByName[nm]) return ctx.subjByName[nm].id;
      return nm ? 'text:' + nm : '';
    }
    function roomKey(l, half) {
      var id = l[halfField('roomId', half)];
      if (id != null && id !== '' && ctx.roomById[id]) return id;
      var nm = text(l[halfField('room', half)]);
      if (nm && ctx.roomByName[nm]) return ctx.roomByName[nm].id;
      return nm ? 'text:' + nm : '';
    }
    ctx.subjKey = subjKey;
    ctx.roomKey = roomKey;

    function subjName(key) {
      if (!key) return '';
      if (ctx.subjById[key]) return ctx.subjById[key].name || '';
      return key.indexOf('text:') === 0 ? key.slice(5) : key;
    }
    ctx.subjName = subjName;

    /* имена для отчёта: день недели и кабинет по id. отчёт читает человек,
       а не генератор, поэтому нужны слова, а не идентификаторы.
       день ищем по номеру, а не по месту в списке рабочих дней */
    function dayNameOf(day) {
      var names = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
      return names[day - 1] || ('день ' + day);
    }
    function roomNameOf(id) {
      for (var i = 0; i < rooms.length; i++) {
        if (rooms[i] && rooms[i].id === id) return rooms[i].name || id;
      }
      return id;
    }
    function teacherNameOf(id) {
      for (var i = 0; i < teachers.length; i++) {
        if (teachers[i] && teachers[i].id === id) return teachers[i].name || id;
      }
      return id;
    }
    ctx.dayNameOf = dayNameOf;
    ctx.roomNameOf = roomNameOf;
    ctx.teacherNameOf = teacherNameOf;

    function subjIsHard(key) {
      return matches(HARD_WORDS, subjName(key));
    }
    function subjIsEasy(key) {
      return matches(EASY_WORDS, subjName(key));
    }
    ctx.subjIsHard = subjIsHard;
    ctx.subjIsEasy = subjIsEasy;

    /* кладём существующий урок в занятость. у 10-11 запись занимает сразу две
       половины, поэтому предмет, кабинет и учитель читаются и из полей без
       суффикса, и из полей с двойкой. отдельного поля half у такой записи
       может не быть, судить приходится по наличию subject2 */
    ctx.putExisting = function (l) {
      var row = ctx.rowsById[l.gridId];
      var cell = cellOf(l.classId, l.day, l.gridId);
      var second = hasSecondHalf(l);
      cell[1] = l;
      if (second || Number(l.half) === 2) cell[2] = l;
      var hours = 0;
      var h1 = subjKey(l, '1');
      if (h1) { addSubjDay(l.classId, l.day, h1, 1); hours = 1; }
      var h2 = second ? subjKey(l, '2') : '';
      if (h2 && h2 !== h1) { addSubjDay(l.classId, l.day, h2, 1); }
      addDayLesson(l.classId, l.day, hours || 1);
      if (l.teacherId) { busyAdd(ctx.teacherBusy, l.day, l.teacherId, row, l); teacherCountAdd(l.day, l.teacherId); }
      if (l.teacherId2 && l.teacherId2 !== l.teacherId) { busyAdd(ctx.teacherBusy, l.day, l.teacherId2, row, l); teacherCountAdd(l.day, l.teacherId2); }
      if (l.roomId) busyAdd(ctx.roomBusy, l.day, l.roomId, row, l);
      if (l.roomId2 && l.roomId2 !== l.roomId) busyAdd(ctx.roomBusy, l.day, l.roomId2, row, l);
      if (l.subjectId) ctx.parallelSubjectAdd(l.classId, l.day, l.gridId, l.subjectId);
      if (l.subjectId2 && l.subjectId2 !== l.subjectId) ctx.parallelSubjectAdd(l.classId, l.day, l.gridId, l.subjectId2);
      if (l.subject && !l.subjectId) ctx.parallelSubjectAdd(l.classId, l.day, l.gridId, ctx.subjKey(l, '1'));
      if (l.subject2 && !l.subjectId2) ctx.parallelSubjectAdd(l.classId, l.day, l.gridId, ctx.subjKey(l, '2'));
      /* ручной урок тоже участвует в счётчике номеров: если человек поставил
         математику первым уроком, генератор не должен долбить её туда же */
      if (row && (h1 || h2)) {
        if (h1) ctx.subjSlotInc(l.classId, h1, row.order || 0, 1);
        if (h2 && h2 !== h1) ctx.subjSlotInc(l.classId, h2, row.order || 0, 1);
      }
      // у старых уроков кабинет известен только текстом, без ссылки
      var rk = roomKey(l, '1');
      if (rk && rk.indexOf('text:') === 0) busyAdd(ctx.roomBusy, l.day, rk, row, l);
      var rk2 = second ? roomKey(l, '2') : '';
      if (rk2 && rk2.indexOf('text:') === 0) busyAdd(ctx.roomBusy, l.day, rk2, row, l);
    };

    // у записи есть вторая половина, если в полях с двойкой что-то стоит
    function hasSecondHalf(l) {
      return !!(l.subjectId2 || l.subject2 || l.roomId2 || l.room2);
    }

    for (var li = 0; li < lessons.length; li++) {
      var l2 = lessons[li];
      if (!l2 || l2.classId == null || l2.day == null || l2.gridId == null) continue;
      if (!ctx.rowsById[l2.gridId]) continue;
      if (!ctx.clsById[l2.classId]) continue;
      ctx.putExisting(l2);
    }

    // чем меньше строк у класса, тем ближе к «сначала заполняем верх»
    ctx.rowsForClass = function (cls, day) {
      if (day === 6) return ctx.satRows;
      var shift = activeShift(cls, day);
      if (cls.band != null) return ctx.strip[shift + '_' + cls.band] || ctx.byShift[shift] || ctx.satRows;
      return ctx.byShift[shift] || ctx.satRows;
    };
    /* номер параллели по возрастанию класса. по нему разводятся слоты
       классного часа: 5-е получают базовый слот из правил, каждая следующая
       параллель день и урок вперёд */
    ctx.gradeOrder = {};
    var gradeList = [];
    for (var gi = 0; gi < ctx.classes.length; gi++) {
      var gk = String(ctx.classes[gi].grade);
      if (gradeList.indexOf(gk) < 0) gradeList.push(gk);
    }
    gradeList.sort(function (a, b) { return Number(a) - Number(b); });
    for (var gj = 0; gj < gradeList.length; gj++) ctx.gradeOrder[gradeList[gj]] = gj;

    /* классный час: у каждой параллели СВОЙ слот. базовый день и номер урока
       владелец задаёт в правилах, его получает первая параллель, каждая
       следующая сдвигается на день и на урок вперёд. внутри параллели все
       классы стоят вместе: классный час это общее мероприятие параллели,
       но разные параллели в одно время стоять не должны */
    ctx.classHourCache = {};
    ctx.classHourSlotFor = function (cls) {
      var baseDay = Number(ctx.autogen.classHourDay) || 1;
      var baseLesson = Number(ctx.autogen.classHourLesson) || 1;
      if (!cls) return { day: baseDay, lesson: baseLesson };
      var grade = String(cls.grade);
      if (ctx.classHourCache[grade]) return ctx.classHourCache[grade];
      var days = ctx.allowedDays(cls);
      /* субботу под классный час не берём, если владелец сам её не выбрал:
         по умолчанию это будний слот, и день от него отсчитывается */
      var pool = [];
      for (var bi = 0; bi < days.length; bi++) {
        if (days[bi] === 6 && baseDay !== 6) continue;
        pool.push(days[bi]);
      }
      if (!pool.length) pool = days.slice();
      if (!pool.length) pool = [baseDay];
      var start = pool.indexOf(baseDay);
      if (start < 0) start = 0;
      var ordered = [];
      for (var pi = 0; pi < pool.length; pi++) ordered.push(pool[(start + pi) % pool.length]);
      /* номер урока не должен улететь за последнюю строку полосы класса */
      var rows = ctx.rowsForClass(cls, ordered[0]);
      var maxOrder = 1;
      for (var ri = 0; ri < rows.length; ri++) {
        var ord = Number(rows[ri].order) || 0;
        if (ord > maxOrder) maxOrder = ord;
      }
      var idx = ctx.gradeOrder[grade] || 0;
      /* номер урока гуляет не по всей полосе, а по первой половине: если
         загнать классный час в последнюю строку, а в этот день уроков меньше,
         над ним остаётся окно, и подтянуть его нельзя (слот закреплён).
         полоса из 1..4 даёт сдвиг между параллелями без дыр сверху */
      var band = maxOrder < 4 ? maxOrder : 4;
      var slot = {
        day: ordered[idx % ordered.length],
        lesson: ((baseLesson - 1 + idx) % band) + 1
      };
      ctx.classHourCache[grade] = slot;
      return slot;
    };
    ctx.allowedDays = function (cls) {
      var out = [];
      for (var i = 0; i < ctx.days.length; i++) if (dayAllowed(cls, ctx.days[i])) out.push(ctx.days[i]);
      return out;
    };
    ctx.earliness = function (cls, day, row) {
      var rows = ctx.rowsForClass(cls, day);
      if (rows.length < 2) return 0;
      var first = rows[0], last = rows[rows.length - 1];
      var span = (last.order || 0) - (first.order || 0);
      if (span <= 0) return 0;
      return ((last.order || 0) - (row.order || 0)) / span;
    };

    ctx.demands = buildDemands(doc, ctx);
    for (var di = 0; di < ctx.demands.length; di++) {
      var dd = ctx.demands[di];
      var cls2 = ctx.clsById[dd.classId];
      var allow = ctx.allowedDays(cls2);
      var total = 0;
      for (var oi = 0; oi < ctx.demands.length; oi++) {
        if (ctx.demands[oi].classId === dd.classId) total += ctx.demands[oi].left;
      }
      dd.avgDay = allow.length ? total / allow.length : 0;
      dd.rows = {};
    }
    return ctx;
  }

  /* требования: сколько уроков не хватает каждой паре (класс, предмет).
     источник плана - doc.curriculum. если по классу плана нет, берём
     weeklyHours из самого предмета по параллели: в базе предмет заведён
     вместе с часами, а curriculum может быть пустым.
     half в плане означает половину клетки у 10-11: 1 профиль, 2 база */
  /* только эти четыре предмета бывают профильными или базовыми. они идут
     на группу внутри класса и в клетке делят строку с другим предметом.
     всё остальное у 10-11 идёт всем классом и занимает обе колонки */
  function isSplitSubject(sb) {
    var n = text(sb && (sb.name || sb.short));
    return n.indexOf('биолог') >= 0 || n.indexOf('хим') >= 0 ||
      n.indexOf('обществ') >= 0 || n.indexOf('истор') >= 0;
  }

  /* уровень предмета у 10-11: ПР профиль, БЗ база, пусто - обычный.
     уровень это ПОДПИСЬ в клетке и признак «этот предмет на группу, а не на
     весь класс». колонку он не задаёт: колонка это просто левая/правая
     сторона клетки, в обеих могут стоять профильные предметы разных потоков.
     хранится в поле level предмета. старые базы помнят деление через half
     (1 профиль, 2 база), поэтому half работает запасным вариантом */
  function levelOfSubject(sb) {
    if (!sb) return '';
    var lv = text(sb.level);
    if (lv === 'pr' || lv === 'проф' || lv === 'профиль' || lv === 'п') return 'pr';
    if (lv === 'bz' || lv === 'баз' || lv === 'база' || lv === 'б') return 'bz';
    /* по названию: «биология ПР», «история баз» */
    var n = ' ' + text(sb.name || sb.short) + ' ';
    if (/\s(пр|проф|профиль)\s/.test(n)) return 'pr';
    if (/\s(бз|баз|база)\s/.test(n)) return 'bz';
    /* старый документ: деление жило в half */
    if (Number(sb.half) === 1 && isSplitSubject(sb)) return 'pr';
    if (Number(sb.half) === 2 && isSplitSubject(sb)) return 'bz';
    return '';
  }

  /* имя предмета без пометки уровня: по нему видно, что два предмета ведёт
     один учитель. профиль и базу одного предмета ставить в одну строку
     нельзя именно из-за учителя */
  function baseNameOf(sb) {
    if (!sb) return '';
    return text(sb.name || sb.short || '')
      .replace(/\s+(пр|проф|профиль|бз|баз|база|п|б)$/, '')
      .trim();
  }

  /* профиль и база одного предмета это РАЗНЫЕ УРОКИ в разных строках, а не
     одна клетка: ведёт их почти всегда один учитель, и поставить их рядом
     физически нельзя. поэтому split предмет всегда занимает ОДНУ колонку, а
     вторая колонка той же строки достаётся другому предмету другого учителя
     того же уровня: биология ПР слева, история ПР справа.
     общий предмет (математика, русский, физика, кл.час и прочее) идёт всему
     классу и занимает обе колонки одной широкой клеткой */
  function buildDemands(doc, ctx) {
    var pairs = [];
    var seen = {};
    function add(classId, subjectId, hours, mode) {
      if (classId == null || subjectId == null) return;
      if (!ctx.clsById[classId] || !ctx.subjById[subjectId]) return;
      var h = Math.floor(Number(hours));
      if (!(h > 0)) return;
      var cls0 = ctx.clsById[classId];
      var wide = isWide(cls0);
      var actualMode = wide ? (mode || 'common') : 'normal';
      var key = classId + '|' + subjectId + '|' + actualMode;
      if (seen[key]) { seen[key].plan += h; return; }
      var sb = ctx.subjById[subjectId];
      var rec = { classId: classId, subjectId: subjectId, key: key,
        plan: h, left: 0, mode: actualMode };
      if (wide && actualMode === 'common') rec.common = true;
      if (wide && (actualMode === 'profile' || actualMode === 'base')) {
        /* предмет идёт на группу внутри класса: одна колонка, нужна пара */
        rec.split = true;
        rec.level = actualMode === 'profile' ? 'pr' : 'bz';
        rec.baseName = baseNameOf(sb);
      }
      /* классный час ставится не свободным поиском, а в закреплённый слот
         параллели: день и номер урока одни на все её классы */
      if (isClassName(ctx.subjName(subjectId))) rec.classHour = true;
      seen[key] = rec;
      pairs.push(rec);
    }

    var planGrade = function (grade) {
      var g = ctx.autogen.plans[String(grade)];
      return (g && typeof g === 'object') ? g : null;
    };
    var baseGrade = function (grade) {
      var g = ctx.autogen.basePlans[String(grade)];
      return (g && typeof g === 'object') ? g : {};
    };
    for (var c = 0; c < ctx.classes.length; c++) {
      var cl = ctx.classes[c];
      var subs = doc.subjects || [];
      var pg = planGrade(cl.grade);
      var bg = baseGrade(cl.grade);
      for (var s = 0; s < subs.length; s++) {
        var sb = subs[s];
        if (!sb || sb.grade == null || cl.grade == null) continue;
        if (Number(sb.grade) !== Number(cl.grade)) continue;
        var configured = (pg && pg[sb.id] != null) ? Number(pg[sb.id]) : NaN;
        var hours = isNaN(configured) ? Number(sb.weeklyHours) : configured;
        if (!isWide(cl)) {
          if (hours > 0) add(cl.id, sb.id, hours, 'normal');
          continue;
        }
        /* у 10-11 общий предмет идёт всем классом, split только у четырёх
           предметов и только если у него есть уровень.
           профиль и база это ДВА предмета справочника со своими часами
           («химия ПР» и «химия БЗ»), поэтому часы берутся у каждого свои.
           старый документ помнил деление в basePlans по тому же id: такой
           случай поддерживаем, иначе часы базовой группы потерялись бы */
        if (!isSplitSubject(sb)) {
          if (hours > 0) add(cl.id, sb.id, hours, 'common');
          continue;
        }
        var lv = levelOfSubject(sb);
        if (!lv) {
          if (hours > 0) add(cl.id, sb.id, hours, 'common');
          continue;
        }
        var baseHours = bg[sb.id] == null ? 0 : Math.floor(Number(bg[sb.id]) || 0);
        if (hours > 0) add(cl.id, sb.id, hours, lv === 'bz' ? 'base' : 'profile');
        if (baseHours > 0 && lv === 'pr') add(cl.id, sb.id, baseHours, 'base');
      }
    }

    /* факт читаем по соответствующей половине. общая клетка считается один
       раз, split предмет отдельным счётчиком своего уровня */
    var fact = {};
    var lessons = doc.lessons || [];
    for (var li = 0; li < lessons.length; li++) {
      var l = lessons[li];
      if (!l || !ctx.rowsById[l.gridId] || !ctx.clsById[l.classId]) continue;
      var cls1 = ctx.clsById[l.classId];
      var first = ctx.subjKey(l, '1');
      var second = ctx.subjKey(l, '2');
      if (!isWide(cls1)) {
        if (first) fact[l.classId + '|' + first + '|normal'] =
          (fact[l.classId + '|' + first + '|normal'] || 0) + 1;
        continue;
      }
      /* у 10-11 режим берём из уровня предмета, а не из половины клетки:
         профильная биология может стоять и в правой колонке */
      function modeOf(sid) {
        var sb = ctx.subjById[sid];
        if (!sb || !isSplitSubject(sb)) return 'common';
        var lv = levelOfSubject(sb);
        if (lv === 'pr') return 'profile';
        if (lv === 'bz') return 'base';
        return 'common';
      }
      if (first) {
        var m1 = modeOf(first);
        fact[l.classId + '|' + first + '|' + m1] =
          (fact[l.classId + '|' + first + '|' + m1] || 0) + 1;
      }
      if (second) {
        var m2 = modeOf(second);
        if (m2 !== 'common') {
          fact[l.classId + '|' + second + '|' + m2] =
            (fact[l.classId + '|' + second + '|' + m2] || 0) + 1;
        }
      }
    }
    for (var p = 0; p < pairs.length; p++) {
      var rec = pairs[p];
      rec.fact = fact[rec.key] || 0;
      rec.left = Math.max(0, rec.plan - rec.fact);
    }
    return pairs;
  }

  /* ---------- слоты и штраф ---------- */

  function cellFree(ctx, d, slot) {
    var byDay = ctx.occ[d.classId] && ctx.occ[d.classId][slot.day];
    var c = byDay && byDay[slot.row.id];
    if (!c) return true;
    return !c[slot.half];
  }

  function classBusy(ctx, d, slot) {
    var byDay = ctx.occ[d.classId] && ctx.occ[d.classId][slot.day];
    var c = byDay && byDay[slot.row.id];
    if (!c) return false;
    if (isWide(ctx.clsById[d.classId])) return !!(c[1] && c[2]);
    return !!(c[1] || c[2]);
  }

  function freeSlots(ctx, d) {
    var cls = ctx.clsById[d.classId];
    if (!cls) return [];
    var halves = demandHalves(cls, d);
    var out = [];
    for (var di = 0; di < ctx.days.length; di++) {
      var day = ctx.days[di];
      if (!dayAllowed(cls, day)) continue;
      /* у классного часа слот закреплён за параллелью: один день и один номер
         урока на все её классы. иначе выходит 5А в понедельник, 5Б во вторник -
         а это одно общее мероприятие и оно обязано идти одновременно.
         у каждой параллели при этом свой слот: разные параллели в один урок
         не ставим, иначе весь классный час школы собирается в одну строку */
      var chSlot = d.classHour ? ctx.classHourSlotFor(cls) : null;
      if (chSlot && day !== chSlot.day) continue;
      var rows = ctx.rowsForClass(cls, day);
      for (var ri = 0; ri < rows.length; ri++) {
        if (chSlot && (rows[ri].order || 0) !== chSlot.lesson) continue;
        /* общий предмет идёт всему классу: клетка должна быть пуста целиком.
           split предмет занимает одну колонку, вторую займёт пара */
        if (isWide(cls) && d.common) {
          var existing = ctx.occ[d.classId] && ctx.occ[d.classId][day] &&
            ctx.occ[d.classId][day][rows[ri].id];
          if (existing && (existing[1] || existing[2])) continue;
        }
        for (var hi = 0; hi < halves.length; hi++) {
          var slot = { day: day, row: rows[ri], half: halves[hi] };
          if (!cellFree(ctx, d, slot)) continue;
          if (ctx.autogen.spread && ctx.parallelSubjectBlocked(d.classId, slot.day, slot.row.id, d.subjectId)) continue;
          /* split предмет не встаёт в клетку, где уже есть урок того же
             учителя или предмета с тем же названием: пара должна быть другим
             предметом, иначе это профиль и база одного предмета в одной
             строке, а их ведёт один учитель */
          if (d.split && !splitPairOk(ctx, d, slot)) continue;
          out.push(slot);
        }
      }
    }
    return out;
  }

  /* можно ли поставить split предмет в эту колонку, учитывая вторую половину
     той же строки. запрещено:
     - предмет с тем же базовым названием (биология ПР и биология БЗ рядом)
     - предмет того же учителя (он физически не может вести обе группы)
     - общий урок класса в этой строке (на него идут все, места для группы нет)
     разрешено: пустая вторая половина (её займёт пара) */
  function splitPairOk(ctx, d, slot) {
    var cls = ctx.clsById[d.classId];
    if (!isWide(cls)) return true;
    var byDay = ctx.occ[d.classId] && ctx.occ[d.classId][slot.day];
    var c = byDay && byDay[slot.row.id];
    if (!c) return true;
    var otherHalf = slot.half === 1 ? 2 : 1;
    var other = c[otherHalf];
    if (!other) return true;
    /* общий предмет занимает обе колонки, значит клетка не свободна */
    if (other.subjectId2 && other.subjectId2 === other.subjectId) return false;
    var sb = ctx.subjById[d.subjectId];
    var ob = ctx.subjById[other.subjectId];
    if (ob && !isSplitSubject(ob)) return false;
    if (sb && ob && baseNameOf(sb) && baseNameOf(sb) === baseNameOf(ob)) return false;
    /* уровень обязан совпадать: профильники и базовики это разные группы,
       в одной строке у них разные предметы, но уровень один. иначе выходит
       «химия ПР рядом с историей БЗ», а это разные половины класса на разных
       уровнях в одно время */
    if (d.level) {
      var otherLv = levelOfSubject(ob);
      if (otherLv && otherLv !== d.level) return false;
    }
    /* тот же учитель: ищем в справочнике, кто ведёт оба предмета */
    if (d.teacherId && other.teacherId && d.teacherId === other.teacherId) return false;
    return true;
  }

  function countFree(ctx, d) {
    var cls = ctx.clsById[d.classId];
    if (!cls) return 0;
    var halves = demandHalves(cls, d);
    var n = 0;
    for (var di = 0; di < ctx.days.length; di++) {
      var day = ctx.days[di];
      if (!dayAllowed(cls, day)) continue;
      /* как и в freeSlots: у классного часа один закреплённый слот на
         параллель. без этого MRV не видит дефицит и ставит кл.час в
         последнюю очередь, когда слот уже занят обычным предметом */
      var chSlot = d.classHour ? ctx.classHourSlotFor(cls) : null;
      if (chSlot && day !== chSlot.day) continue;
      var rows = ctx.rowsForClass(cls, day);
      for (var ri = 0; ri < rows.length; ri++) {
        if (chSlot && (rows[ri].order || 0) !== chSlot.lesson) continue;
        var byDay = ctx.occ[d.classId] && ctx.occ[d.classId][day];
        var c = byDay && byDay[rows[ri].id];
        if (!c) { n += halves.length; continue; }
        if (d.common) {
          if (!c[1] && !c[2]) n++;
          continue;
        }
        if (!c[1] && !c[2]) { n += halves.length; continue; }
        if (isWide(cls)) {
          for (var hi = 0; hi < halves.length; hi++) {
            if (c[halves[hi]]) continue;
            /* свободная колонка годится split предмету только если вторая
               половина ему подходит (другой предмет, другой учитель) */
            if (d.split && !splitPairOk(ctx, d, { day: day, row: rows[ri], half: halves[hi] })) continue;
            n++;
          }
        }
      }
    }
    return n;
  }

  /* что стоит выше слота в полосе класса в этот день. делим на две части:
     hole - пустые строки между верхней занятой и этим слотом: поставка
     здесь оставит окно, это брак;
     idle - пустые строки выше самой верхней занятой: там просто не начали
     ещё, это не окно и штрафовать надо слабо, иначе уроки слипаются
     в конце полосы вместо начала */
  function gapSplit(ctx, d, slot) {
    var cls = ctx.clsById[d.classId];
    var rows = ctx.rowsForClass(cls, slot.day);
    var pos = -1;
    for (var i = 0; i < rows.length; i++) if (rows[i].id === slot.row.id) { pos = i; break; }
    if (pos < 0) return { hole: 0, idle: 0 };
    var topBusy = -1;
    for (var j = 0; j < pos; j++) if (ctx.rowBusy(d.classId, slot.day, rows[j].id)) topBusy = j;
    if (topBusy < 0) return { hole: 0, idle: pos };
    return { hole: pos - topBusy - 1, idle: 0 };
  }

  /* сложный ли стоял в строке прямо перед этой */
  function hardBefore(ctx, d, slot) {
    var rows = ctx.rowsForClass(ctx.clsById[d.classId], slot.day);
    var pos = -1;
    for (var i = 0; i < rows.length; i++) if (rows[i].id === slot.row.id) { pos = i; break; }
    if (pos <= 0) return false;
    var byDay = ctx.occ[d.classId] && ctx.occ[d.classId][slot.day];
    var c = byDay && byDay[rows[pos - 1].id];
    if (!c) return false;
    var l = c[1] || c[2];
    if (!l) return false;
    return ctx.subjIsHard(ctx.subjKey(l, c[1] ? '1' : '2'));
  }

  function slotPenalty(ctx, d, slot, pick) {
    var w = ctx.w;
    var cls = ctx.clsById[d.classId];
    var p = 0;
    var sdc = ctx.subjDayCount[d.classId] && ctx.subjDayCount[d.classId][slot.day];
    /* жёсткий запрет только когда предмет уже у ВСЕХ классов
       параллели. мягкий штраф ниже разводит предметы по разным строкам,
       насколько позволяет сетка */
    if (ctx.autogen.spread && ctx.parallelSubjectBlocked(d.classId, slot.day, slot.row.id, d.subjectId)) return Infinity;
    if (ctx.autogen.spread && ctx.parallelSubjectCount(d.classId, slot.day, slot.row.id, d.subjectId)) {
      p += w.parallelShare;
    }
    /* предмет, уже стоящий у класса в этот день, лучше не повторять.
       слагаемое ровно одно: сколько раз предмет уже стоял в этот день,
       без случайной добавки, иначе штраф перестаёт быть объяснимым */
    if (ctx.autogen.spread && sdc && sdc[d.subjectId]) p += w.repeat * sdc[d.subjectId];
    /* тот же предмет на том же НОМЕРЕ урока в другой день. это главное
       слагаемое против «математика первым уроком всю неделю» */
    if (ctx.autogen.spread && !d.classHour) {
      p += w.repeatSlot * ctx.subjSlotUsed(d.classId, d.subjectId, slot.row.order || 0);
    }
    var have = (ctx.dayLessonCount[d.classId] && ctx.dayLessonCount[d.classId][slot.day]) || 0;
    if (have >= ctx.autogen.maxPerDay) return Infinity;
    p += w.dayLesson * have;
    var dev = have + 1 - (d.avgDay || 0);
    if (dev > 0) p += w.overload * dev;
    var early = ctx.earliness(cls, slot.day, slot.row);
    if (ctx.subjIsHard(d.subjectId)) {
      p += w.hardEarly * early;
      if (hardBefore(ctx, d, slot)) p += w.hardStreak;
    } else if (ctx.subjIsEasy(d.subjectId)) {
      /* лёгкий предмет в конце полосы: штрафуем за позднее место,
         а не за раннее. раннее ему не мешает */
      p += w.easyLate * (1 - early);
    }
    if (d.preferHalf && slot.half !== d.preferHalf) p += w.halfMiss;
    /* split предмет в одиночестве: вторая колонка пуста, значит половина
       класса простаивает. это окно внутри урока, оно хуже обычной дыры,
       потому что простой у человека посреди дня. если так и осталось -
       такой урок обязан стоять первым или последним, там простой не режет
       день пополам */
    if (d.split) {
      var lone = loneSplit(ctx, d, slot);
      if (lone) {
        p += w.loneSplit;
        var rowsOf = ctx.rowsForClass(cls, slot.day);
        var pos = -1;
        for (var q = 0; q < rowsOf.length; q++) if (rowsOf[q].id === slot.row.id) { pos = q; break; }
        var edge = (pos === 0 || pos === rowsOf.length - 1);
        if (!edge) p += w.loneSplitMiddle;
      }
    }
    var gs = gapSplit(ctx, d, slot);
    p += w.hole * gs.hole;
    p += w.idle * gs.idle;
    if (!pick) return p;
    if (classBusy(ctx, d, slot)) p += w.classBusy;
    if (pick.teacherBusy) p += w.teacherBusy;
    if (pick.roomBusy) p += w.roomBusy;
    if (!pick.teacherId) p += w.noTeacher;
    if (!pick.roomId) p += w.noRoom;
    return p;
  }

  /* стоит ли этот split урок один в клетке: вторая колонка той же строки
     пуста. тогда половина класса простаивает */
  function loneSplit(ctx, d, slot) {
    var cls = ctx.clsById[d.classId];
    if (!isWide(cls)) return false;
    var byDay = ctx.occ[d.classId] && ctx.occ[d.classId][slot.day];
    var c = byDay && byDay[slot.row.id];
    var otherHalf = slot.half === 1 ? 2 : 1;
    return !(c && c[otherHalf]);
  }

  /* ---------- учитель и кабинет ---------- */

  function pickTeacher(ctx, d, slot) {
    var cand = ctx.teachersBySubject[d.subjectId] || [];
    var free = [], busy = [];
    for (var i = 0; i < cand.length; i++) {
      var t = cand[i];
      /* снятый с занятий учитель не назначается новым урокам. его уроки
         в расписании остаются, но новые на него не ставим */
      if (!t.active) continue;
      if (t.maxPerDay && ctx.teacherDayCount(slot.day, t.id) >= t.maxPerDay) continue;
      if (ctx.busyHas(ctx.teacherBusy, slot.day, t.id, slot.row)) busy.push(t); else free.push(t);
    }
    /* свободный учитель всегда лучше занятого: накладку по учителю нельзя
       оправдать тем, что занятый стоит в более удобной строке */
    /* свободный кабинет из всего справочника. он нужен, когда у предмета
       нет учителя: раньше в этом случае кабинет не назначался вовсе,
       и расписание оставалось без кабинетов, хотя они в справочнике есть */
    function freeRoomAny(slot) {
      for (var rid in ctx.roomById) {
        if (!ctx.busyHas(ctx.roomBusy, slot.day, rid, slot.row)) return rid;
      }
      return '';
    }

    var pool = free.length ? free : busy;
    if (!pool.length) {
      return {
        teacherId: '',
        roomId: ctx.autogen.useRooms ? freeRoomAny(slot) : '',
        teacherBusy: false,
        roomBusy: false
      };
    }
    pool.sort(function (a, b) {
      var da = ctx.teacherDayCount(slot.day, a.id) - ctx.teacherDayCount(slot.day, b.id);
      if (da) return da;
      var wa = ctx.teacherWeekCount(a.id) - ctx.teacherWeekCount(b.id);
      if (wa) return wa;
      return String(a.id) < String(b.id) ? -1 : 1;
    });
    var teach = pool[0];
    var rooms = ctx.autogen.useRooms ? ctx.roomsOf(teach) : [];
    var roomId = '';
    for (var r = 0; r < rooms.length; r++) {
      if (!ctx.busyHas(ctx.roomBusy, slot.day, rooms[r], slot.row)) { roomId = rooms[r]; break; }
    }
    var roomBusy = false;
    if (!roomId && rooms.length) { roomId = rooms[0]; roomBusy = true; }
    /* кабинетов в школе сильно меньше, чем уроков в слоте, поэтому занятый
       кабинет штрафуем наравне с занятым учителем: иначе половина уроков
       встанет в один и тот же кабинет. в отчёт такая накладка попадает
       честным конфликтом, а не тихо списывается в «мягкое правило» */
    return {
      teacherId: teach.id,
      roomId: roomId,
      teacherBusy: ctx.busyHas(ctx.teacherBusy, slot.day, teach.id, slot.row),
      roomBusy: roomBusy
    };
  }

  /* лучший слот для урока. накладка по учителю или кабинету - это не
     мягкое предпочтение, а брак: учитель физически не может вести два
     урока. поэтому сначала ищем слот, где накладки нет вообще, и только
     если таких слотов не осталось выбираем конфликтный. так накладка
     никогда не покупается лишней дырой или повтором предмета: если
     без накладки поставить нельзя, это видно в отчёте как честная
     нехватка, а не прячется за сбалансированным штрафом */
  function bestSlot(ctx, d, slots) {
    var best = null, bestP = Infinity;
    var dirty = null, dirtyP = Infinity;
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i];
      var pick = pickTeacher(ctx, d, slot);
      var p = slotPenalty(ctx, d, slot, pick);
      if (ctx.rand && ctx.jitter) p += ctx.rand() * ctx.jitter;
      if (p >= Infinity) continue;
      if (pick.teacherBusy || pick.roomBusy) {
        if (p < dirtyP) { dirtyP = p; dirty = { slot: slot, pick: pick, penalty: p, clash: true }; }
        continue;
      }
      if (p < bestP) { bestP = p; best = { slot: slot, pick: pick, penalty: p, clash: false }; }
    }
    return best || dirty;
  }

  /* ---------- постановка ---------- */

  function put(ctx, d, slot, pick) {
    // накладку запоминаем на самом уроке: по ней ремонт понимает, что урок
    // стоит перенести в другое место
    var l = {
      classId: d.classId, day: slot.day, gridId: slot.row.id,
      subjectId: d.subjectId, roomId: pick.roomId, teacherId: pick.teacherId,
      half: slot.half,
      teacherBusy: !!pick.teacherBusy, roomBusy: !!pick.roomBusy
    };
    var cell = ctx.cellOf(d.classId, slot.day, slot.row.id);
    var rowWasBusy = !!(cell[1] || cell[2]);
    cell[slot.half] = l;
    if (d.common) {
      l.subjectId2 = l.subjectId;
      l.roomId2 = l.roomId;
      l.teacherId2 = l.teacherId;
      cell[2] = l;
    }
    if (!rowWasBusy) ctx.addDayLesson(d.classId, slot.day, 1);
    ctx.addSubjDay(d.classId, slot.day, d.subjectId, 1);
    ctx.parallelSubjectAdd(d.classId, slot.day, slot.row.id, d.subjectId);
    ctx.subjSlotInc(d.classId, d.subjectId, slot.row.order || 0, 1);
    if (pick.teacherId) {
      ctx.busyAdd(ctx.teacherBusy, slot.day, pick.teacherId, slot.row, l);
      ctx.teacherCountAdd(slot.day, pick.teacherId);
    }
    if (pick.roomId) ctx.busyAdd(ctx.roomBusy, slot.day, pick.roomId, slot.row, l);
    d.left--;
    return l;
  }

  /* снять свой урок: ремонт так освобождает слот другому уроку */
  function drop(ctx, l, d) {
    var cell = ctx.cellOf(l.classId, l.day, l.gridId);
    if (d && d.common) {
      cell[1] = null;
      cell[2] = null;
    } else {
      cell[l.half] = null;
    }
    if (!cell[1] && !cell[2]) ctx.addDayLesson(l.classId, l.day, -1);
    ctx.addSubjDay(l.classId, l.day, l.subjectId, -1);
    ctx.parallelSubjectAdd(l.classId, l.day, l.gridId, l.subjectId, -1);
    var rowOf = ctx.rowsById[l.gridId];
    ctx.subjSlotInc(l.classId, l.subjectId, (rowOf && rowOf.order) || 0, -1);
    /* снимаем только то, что заняли сами: в той же строке могут стоять
       чужие уроки того же учителя, их занятость остаётся */
    if (l.teacherId) {
      ctx.busyRemove(ctx.teacherBusy, l.day, l.teacherId, l);
      ctx.teacherCountAdd(l.day, l.teacherId, -1);
    }
    if (l.roomId) ctx.busyRemove(ctx.roomBusy, l.day, l.roomId, l);
    d.left++;
  }

  /* ---------- проход 1: жадный с mrv ---------- */

  function greedy(ctx, placed) {
    var demands = ctx.demands;
    var freeCount = demands.map(function (d) { return countFree(ctx, d); });
    var left = 0;
    var greedyGuard = 0;
    for (var i = 0; i < demands.length; i++) left += demands[i].left;
    while (left > 0) {
      if (++greedyGuard > 10000) break;
      var pickIdx = -1, pickCount = Infinity;
      for (var j = 0; j < demands.length; j++) {
        if (demands[j].left <= 0 || freeCount[j] <= 0) continue;
        if (freeCount[j] < pickCount) { pickCount = freeCount[j]; pickIdx = j; }
      }
      if (pickIdx < 0) break;
      var d = demands[pickIdx];
      var best = bestSlot(ctx, d, freeSlots(ctx, d));
      if (!best) { freeCount[pickIdx] = 0; continue; }
      var l = put(ctx, d, best.slot, best.pick);
      l.demand = d;
      l.penalty = best.penalty;
      placed.push(l);
      left--;
      // свободные слоты живут внутри класса, поэтому пересчитываем только его
      for (var k = 0; k < demands.length; k++) {
        if (demands[k].left > 0 && demands[k].classId === d.classId) freeCount[k] = countFree(ctx, demands[k]);
      }
    }
  }

  /* ---------- проход 2: ремонт переносом только своих уроков ---------- */

  /* две разные нехватки чинятся по-разному. первая - не хватает часов:
     предмет вообще некуда поставить, и тогда единственный выход сдвинуть
     свой же урок на освободившееся место. вторая - мест хватает, но урок
     встал в накладку: тут слот искать можно спокойно, просто берём первый
     свободный без накладки. уроки, которые были до генерации, не трогаем
     ни в одном из случаев */
  function repair(ctx, placed, log) {
    var moves = fixGaps(ctx, placed, log);
    moves += fixClashes(ctx, placed, log);
    return moves;
  }

  /* не хватает часов: сдвигаем свой урок, чтобы освободить место.
     сравниваем слоты по одному и тому же правилу: и исходный, и
     кандидатный считаем без учителя и кабинета. иначе сравнение нечестное:
     в новом слоте к штрафу за дыру добавляются штрафы за учителя, и
     нормальный перенос всегда выглядит ухудшением */
  function fixGaps(ctx, placed, log) {
    var moves = 0;
    var safety = 0;
    for (var pass = 0; pass < REPAIR_PASSES; pass++) {
      if (++safety > 40) return moves;
      var progress = false;
      for (var i = 0; i < ctx.demands.length; i++) {
        var d = ctx.demands[i];
        if (d.left <= 0) continue;
        if (moves >= REPAIR_MOVES) return moves;
        var slots = freeSlots(ctx, d);
        if (slots.length) {
          var best = bestSlot(ctx, d, slots);
          if (best) {
            var l = put(ctx, d, best.slot, best.pick);
            l.demand = d;
            l.penalty = best.penalty;
            placed.push(l);
            progress = true;
            continue;
          }
        }
        /* места нет: освобождаем слот, сдвинув свой же урок этого класса
           в этот же день. уроки до генерации не трогаем, поэтому список
           own состоит только из поставленных нами */
        var own = placed.filter(function (x) {
          return x.classId === d.classId && x.day === d.day && x.moved !== true &&
            !(x.demand && x.demand.classHour);
        });
        for (var oi = 0; oi < own.length && d.left > 0; oi++) {
          if (moves >= REPAIR_MOVES) return moves;
          var src = own[oi];
          var sd = src.demand;
          if (!sd) continue;
          var from = { day: src.day, row: ctx.rowsById[src.gridId], half: src.half };
          var fromPenalty = slotPenalty(ctx, sd, from, null);
          /* снимаем до поиска замены: пока урок стоит, его занятость
           мешает подобрать ему другое место */
          drop(ctx, src, sd);
          var keepIdx = placed.indexOf(src);
          if (keepIdx >= 0) placed.splice(keepIdx, 1);
          var cand = freeSlots(ctx, sd).filter(function (s) {
            return !(s.day === from.day && s.row.id === from.row.id && s.half === from.half);
          });
          var alt = null;
          for (var cs = 0; cs < cand.length; cs++) {
            var cp = slotPenalty(ctx, sd, cand[cs], null);
            if (!alt || cp < alt.penalty) alt = { slot: cand[cs], pick: pickTeacher(ctx, sd, cand[cs]), penalty: cp };
          }
          if (!alt || alt.penalty - fromPenalty >= 0) {
            /* улучшения нет: возвращаем урок на прежнее место, иначе он
               просто потеряется */
            var back = put(ctx, sd, from, { teacherId: src.teacherId, roomId: src.roomId,
              teacherBusy: src.teacherBusy, roomBusy: src.roomBusy });
            back.demand = sd;
            back.penalty = src.penalty;
            back.moved = true;
            placed.push(back);
            continue;
          }
          var moved = put(ctx, sd, alt.slot, alt.pick);
          moved.demand = sd;
          moved.penalty = alt.penalty;
          moved.moved = true;
          placed.push(moved);
          moves++;
          progress = true;
          log.relocated++;
          slots = freeSlots(ctx, d);
          if (!slots.length) break;
          var again = bestSlot(ctx, d, slots);
          if (!again) break;
          var l2 = put(ctx, d, again.slot, again.pick);
          l2.demand = d;
          l2.penalty = again.penalty;
          placed.push(l2);
          break;
        }
      }
      if (!progress) break;
    }
    return moves;
  }

  /* урок встал в накладку по учителю или кабинету. ищем для него другой
     свободный слот того же класса, где накладки не будет, и переносим.
     штраф нового места не важен: важно, чтобы накладка исчезла.
     перенос делаем в два шага - сначала снимаем урок, потом ищем место
     уже в свободной полосе: пока урок стоит, его же занятость запрещает
     искать для него замену */
  function fixClashes(ctx, placed, log) {
    var moves = 0;
    var safety = 0;
    for (var pass = 0; pass < REPAIR_PASSES; pass++) {
      if (++safety > 40) return moves;
      var progress = false;
      var candidates = placed.slice();
      for (var i = 0; i < candidates.length; i++) {
        if (moves >= REPAIR_MOVES) return moves;
        var src = candidates[i];
        if (!src.teacherBusy && !src.roomBusy) continue;
        var sd = src.demand;
        if (!sd) continue;
        var from = { day: src.day, row: ctx.rowsById[src.gridId], half: src.half };
        /* снимаем урок ДО поиска замены. пока он стоит, его собственная
           занятость запрещает подобрать ему место, и поиск всегда
           возвращает либо ту же клетку, либо накладку. а если замены
           нет и мы вернём урок через put, не сняв его, старая запись
           останется в списке и та же клетка получит два урока */
        drop(ctx, src, sd);
        var at = placed.indexOf(src);
        if (at >= 0) placed.splice(at, 1);
        var alt = null;
        var slots = freeSlots(ctx, sd);
        for (var s = 0; s < slots.length; s++) {
          if (slots[s].day === from.day && slots[s].row.id === from.row.id &&
              slots[s].half === from.half) continue;
          var pick = pickTeacher(ctx, sd, slots[s]);
          if (pick.teacherBusy || pick.roomBusy) continue;
          alt = { slot: slots[s], pick: pick, penalty: slotPenalty(ctx, sd, slots[s], pick) };
          break;
        }
        if (!alt) {
          /* замены без накладки нет: возвращаем урок на место. иначе мы
             тихо убрали бы урок из расписания, потеряли его в плане и
             наследили unplaced */
          var back = put(ctx, sd, from, { teacherId: src.teacherId, roomId: src.roomId,
            teacherBusy: src.teacherBusy, roomBusy: src.roomBusy });
          back.demand = sd;
          back.penalty = src.penalty;
          back.moved = true;
          placed.push(back);
          continue;
        }
        var moved = put(ctx, sd, alt.slot, alt.pick);
        moved.demand = sd;
        moved.penalty = alt.penalty;
        moved.moved = true;
        placed.push(moved);
        moves++;
        progress = true;
        log.relocated++;
        /* список поплыл: начинаем сначала, сдвинутый урок может освободить
           место другому, который тоже был в накладке */
        // следующий проход берёт свежий список, текущий снимок не повторяем
      }
      if (!progress) break;
    }
    return moves;
  }

  /* ---------- проход 2.5: сведение split уроков в пары ---------- */

  /* у 10-11 профильный и базовый предмет занимают по одной колонке. если
     оставить их поодиночке, половина класса простаивает: в клетке пусто, но
     урок идёт. поэтому одиночный split урок надо поставить второй колонкой к
     другому split уроку того же класса в той же строке.
     условия пары: другой предмет (не тот же самый и не его профиль/база),
     другой учитель, и хотя бы у одного из пары есть свободный слот.
     окно внутри урока закрывается только парой; если пары физически нет,
     урок остаётся один и обязан стоять первым или последним в дне */
  function pairSplits(ctx, placed, log) {
    var moves = 0;
    var guard = 0;
    for (var pass = 0; pass < REPAIR_PASSES; pass++) {
      var progress = false;
      for (var ci = 0; ci < ctx.classes.length; ci++) {
        var cls = ctx.classes[ci];
        if (!isWide(cls)) continue;
        if (++guard > 400) return moves;
        for (var di = 0; di < ctx.days.length; di++) {
          var day = ctx.days[di];
          if (!dayAllowed(cls, day)) continue;
          var rows = ctx.rowsForClass(cls, day);
          for (var ri = 0; ri < rows.length; ri++) {
            var cell = ctx.cellOf(cls.id, day, rows[ri].id);
            var h1 = cell[1], h2 = cell[2];
            if (!h1 && !h2) continue;
            if (h1 && h2) continue;             // пара уже стоит
            var lone = h1 || h2;
            var myHalf = h1 ? 1 : 2;
            if (!lone || !lone.demand || !lone.demand.split) continue;
            /* ищем второй split урок того же класса, который тоже один */
            var mate = findSplitMate(ctx, placed, cls, day, rows, ri, lone, myHalf);
            if (!mate) continue;
            /* ставим mate в свободную колонку этой строки */
            var emptyHalf = myHalf === 1 ? 2 : 1;
            var sd = mate.demand;
            var from = { day: mate.day, row: ctx.rowsById[mate.gridId], half: mate.half };
            drop(ctx, mate, sd);
            var at = placed.indexOf(mate);
            if (at >= 0) placed.splice(at, 1);
            var slot = { day: day, row: rows[ri], half: emptyHalf };
            var pick = pickTeacher(ctx, sd, slot);
            if (pick.teacherBusy || pick.roomBusy) {
              /* пара не встаёт без накладки: возвращаем как было */
              var back = put(ctx, sd, from, { teacherId: mate.teacherId, roomId: mate.roomId,
                teacherBusy: mate.teacherBusy, roomBusy: mate.roomBusy });
              back.demand = sd;
              back.penalty = mate.penalty;
              back.moved = true;
              placed.push(back);
              continue;
            }
            var paired = put(ctx, sd, slot, pick);
            paired.demand = sd;
            paired.penalty = slotPenalty(ctx, sd, slot, pick);
            paired.moved = true;
            placed.push(paired);
            moves++;
            progress = true;
            log.paired = (log.paired || 0) + 1;
            log.relocated++;
          }
        }
      }
      if (!progress) break;
    }
    return moves;
  }

  /* второй split урок того же класса, стоящий один в другой строке */
  function findSplitMate(ctx, placed, cls, day, rows, rowIdx, lone, myHalf) {
    var best = null;
    var loneBase = baseNameOf(ctx.subjById[lone.subjectId]);
    for (var i = 0; i < placed.length; i++) {
      var cand = placed[i];
      if (cand === lone) continue;
      if (cand.classId !== cls.id) continue;
      if (cand.day !== day) continue;
      if (cand.gridId === rows[rowIdx].id) continue;
      var sd = cand.demand;
      if (!sd || !sd.split) continue;
      /* второй урок тоже должен быть один: иначе у него уже есть пара */
      var c2 = ctx.occ[cls.id] && ctx.occ[cls.id][cand.day] && ctx.occ[cls.id][cand.day][cand.gridId];
      if (!c2) continue;
      var otherHalf = cand.half === 1 ? 2 : 1;
      if (c2[otherHalf]) continue;
      /* другой предмет: не тот же самый и не его профиль/база */
      if (cand.subjectId === lone.subjectId) continue;
      var candBase = baseNameOf(ctx.subjById[cand.subjectId]);
      if (loneBase && candBase && loneBase === candBase) continue;
      /* другой учитель */
      if (cand.teacherId && lone.teacherId && cand.teacherId === lone.teacherId) continue;
      /* у mate тоже должен быть подходящий уровень, но пары могут быть
         пр+пр и бз+бз: профильники и базовики это разные потоки и внутри
         потока свои предметы. смешивать пр и бз нельзя, это разные группы */
      if (sd.level && lone.demand.level && sd.level !== lone.demand.level) continue;
      /* расстояние по полосе: ближний лучше, но любой годится */
      if (!best) best = cand;
    }
    return best;
  }

  /* ---------- проход 2.7: полоса 10-11 ---------- */

  /* у 10-11 compact не работает (он пропускает широкие классы), поэтому
     в их полосе остаются дыры: пустая строка между занятыми. два прохода:
     1) подтянуть уроки вверх, чтобы между ними не было пустых строк;
     2) одиночные половины сдвинуть в первый или последний урок дня, там
        простой половины класса не режет день пополам.
     оба прохода двигают только свои уроки (у которых есть demand) */
  function wideCompact(ctx, placed, log) {
    var moves = 0;
    for (var ci = 0; ci < ctx.classes.length; ci++) {
      var cls = ctx.classes[ci];
      if (!isWide(cls)) continue;
      for (var di = 0; di < ctx.days.length; di++) {
        var day = ctx.days[di];
        if (!dayAllowed(cls, day)) continue;
        var rows = ctx.rowsForClass(cls, day);
        moves += pullUp(ctx, placed, log, cls, day, rows);
        moves += snapLoneEdges(ctx, placed, log, cls, day, rows);
      }
    }
    return moves;
  }

  /* подтянуть уроки вверх: пустая строка внутри полосы это окно.
     клетка поднимается целиком: если в строке стоит пара (обе половины),
     двигаются обе, иначе пара развалится и останется одинокая половина */
  function pullUp(ctx, placed, log, cls, day, rows) {
    var moves = 0;
    for (var ri = 0; ri < rows.length; ri++) {
      var cell = ctx.cellOf(cls.id, day, rows[ri].id);
      if (cell[1] || cell[2]) continue;
      /* нашли пустую строку. ищем ниже строку, которую можно поднять целиком */
      for (var rj = ri + 1; rj < rows.length; rj++) {
        var below = ctx.cellOf(cls.id, day, rows[rj].id);
        var list = [];
        if (below[1] && below[1].demand) list.push({ l: below[1], half: 1 });
        if (below[2] && below[2].demand && below[2] !== below[1]) list.push({ l: below[2], half: 2 });
        if (!list.length) continue;
        /* закреплённый слот (классный час) не подтягиваем: его место в полосе
           задано правилами параллели, и подъём ломает согласованность */
        if (list.some(function (x) { return x.l.demand.classHour; })) continue;
        /* проверяем занятость учителей и кабинетов в целевой строке ДО снятия */
        var blocked = false;
        for (var q = 0; q < list.length; q++) {
          var item = list[q];
          if (item.l.teacherId && ctx.busyHas(ctx.teacherBusy, day, item.l.teacherId, rows[ri])) blocked = true;
          if (item.l.roomId && ctx.busyHas(ctx.roomBusy, day, item.l.roomId, rows[ri])) blocked = true;
        }
        if (blocked) continue;
        /* целевая строка пуста целиком (проверено выше), поэтому ставим все */
        var saved = [];
        for (var q2 = 0; q2 < list.length; q2++) {
          var it = list[q2];
          saved.push({ d: it.l.demand, teacherId: it.l.teacherId, roomId: it.l.roomId,
            teacherBusy: it.l.teacherBusy, roomBusy: it.l.roomBusy, penalty: it.l.penalty,
            half: it.half });
          drop(ctx, it.l, it.l.demand);
          var at = placed.indexOf(it.l);
          if (at >= 0) placed.splice(at, 1);
        }
        for (var q3 = 0; q3 < saved.length; q3++) {
          var s = saved[q3];
          var slot = { day: day, row: rows[ri], half: s.half };
          var pick = { teacherId: s.teacherId, roomId: s.roomId,
            teacherBusy: s.teacherBusy, roomBusy: s.roomBusy };
          var up = put(ctx, s.d, slot, pick);
          up.demand = s.d;
          up.penalty = s.penalty;
          up.moved = true;
          placed.push(up);
        }
        moves++;
        log.relocated++;
        break;
      }
    }
    return moves;
  }

  /* одиночная половина в середине дня: её надо обменять местами с нижней
     занятой клеткой. просто сдвинуть вниз нельзя: низ после подтягивания
     свободен, и одиночка вернётся вниз, а на её месте останется дыра.
     обмен: одиночка уходит в последнюю занятую строку, а её содержимое
     поднимается на прежнее место одиночки. в краю дня простой половины
     класса безвреден, в середине он режет день пополам */
  function snapLoneEdges(ctx, placed, log, cls, day, rows) {
    var moves = 0;
    /* последняя занятая строка полосы */
    var lastBusy = -1;
    for (var r = 0; r < rows.length; r++) {
      var c0 = ctx.cellOf(cls.id, day, rows[r].id);
      if (c0[1] || c0[2]) lastBusy = r;
    }
    if (lastBusy <= 0) return 0;
    for (var ri = 1; ri < lastBusy; ri++) {
      var cell = ctx.cellOf(cls.id, day, rows[ri].id);
      if (!cell[1] && !cell[2]) continue;
      if (cell[1] && cell[2]) continue;         // пара, всё хорошо
      var lone = cell[1] || cell[2];
      if (!lone || !lone.demand || !lone.demand.split) continue;
      var half = cell[1] ? 1 : 2;
      if (ri === 0) continue;                   // уже первым уроком
      var bottom = ctx.cellOf(cls.id, day, rows[lastBusy].id);
      /* в нижней строке должна быть свободна та же половина */
      if (bottom[half]) continue;
      /* обмен: собираем, что стоит в нижней строке */
      var otherList = [];
      if (bottom[1]) otherList.push({ l: bottom[1], half: 1 });
      if (bottom[2]) otherList.push({ l: bottom[2], half: 2 });
      /* ручные уроки не трогаем */
      var allOwn = otherList.every(function (x) { return x.l.demand; }) && lone.demand;
      if (!allOwn) continue;
      /* проверяем занятость в обе стороны до снятия */
      var blocked = false;
      if (lone.teacherId && ctx.busyHas(ctx.teacherBusy, day, lone.teacherId, rows[lastBusy])) blocked = true;
      if (lone.roomId && ctx.busyHas(ctx.roomBusy, day, lone.roomId, rows[lastBusy])) blocked = true;
      for (var q = 0; q < otherList.length; q++) {
        var o = otherList[q].l;
        /* своя же занятость одиночки внизу сейчас считается занятой: при
           проверке её надо пропустить, поэтому проверяем только чужих */
        if (o.teacherId && o.teacherId !== lone.teacherId &&
            ctx.busyHas(ctx.teacherBusy, day, o.teacherId, rows[ri])) blocked = true;
        if (o.roomId && o.roomId !== lone.roomId &&
            ctx.busyHas(ctx.roomBusy, day, o.roomId, rows[ri])) blocked = true;
      }
      if (blocked) continue;
      /* снимаем обе стороны и ставим крест-накрест */
      var loneSave = { d: lone.demand, teacherId: lone.teacherId, roomId: lone.roomId,
        teacherBusy: lone.teacherBusy, roomBusy: lone.roomBusy, penalty: lone.penalty };
      var othersSave = otherList.map(function (x) {
        return { d: x.l.demand, teacherId: x.l.teacherId, roomId: x.l.roomId,
          teacherBusy: x.l.teacherBusy, roomBusy: x.l.roomBusy, penalty: x.l.penalty, half: x.half };
      });
      drop(ctx, lone, lone.demand);
      var atL = placed.indexOf(lone);
      if (atL >= 0) placed.splice(atL, 1);
      for (var q2 = 0; q2 < otherList.length; q2++) {
        drop(ctx, otherList[q2].l, otherList[q2].l.demand);
        var atO = placed.indexOf(otherList[q2].l);
        if (atO >= 0) placed.splice(atO, 1);
      }
      /* одиночка вниз */
      var moved = put(ctx, loneSave.d, { day: day, row: rows[lastBusy], half: half },
        { teacherId: loneSave.teacherId, roomId: loneSave.roomId,
          teacherBusy: loneSave.teacherBusy, roomBusy: loneSave.roomBusy });
      moved.demand = loneSave.d;
      moved.penalty = loneSave.penalty;
      moved.moved = true;
      placed.push(moved);
      /* то, что было внизу, наверх */
      for (var q3 = 0; q3 < othersSave.length; q3++) {
        var s = othersSave[q3];
        var up = put(ctx, s.d, { day: day, row: rows[ri], half: s.half },
          { teacherId: s.teacherId, roomId: s.roomId,
            teacherBusy: s.teacherBusy, roomBusy: s.roomBusy });
        up.demand = s.d;
        up.penalty = s.penalty;
        up.moved = true;
        placed.push(up);
      }
      moves++;
      log.relocated++;
      break;
    }
    return moves;
  }

  /* ---------- проход 3: уплотнение полосы ---------- */

  /* после раскладки в полосе могут остаться пустые строки между занятыми.
     причина в запрете «один предмет сразу у всей параллели»: строка
     выпадает из доступных слотов для одного предмета, и урок уходит
     ниже, оставляя дыру над собой. дыра никогда не нужна: сдвигаем
     уроки вверх, наружу не выходят. сначала пробуем сдвинуть верхний
     урок из нижней части на первую пустую строку, дальше по тому же
     принципу. если сдвиг нарушает запреты (учитель занят, кабинет
     занят, предмет уже стоит у параллели в этой строке) - оставляем как
     есть, дыра честнее нарушения правил */
  function compact(ctx, placed, log) {
    var moves = 0;
    var guard = 0;
    for (var ci = 0; ci < ctx.classes.length; ci++) {
      var cls = ctx.classes[ci];
      if (isWide(cls)) continue;
      if (++guard > 200) break;
      for (var di = 0; di < ctx.days.length; di++) {
        var day = ctx.days[di];
        if (!dayAllowed(cls, day)) continue;
        var rows = ctx.rowsForClass(cls, day);
        for (var ri = 0; ri < rows.length; ri++) {
          var target = rows[ri];
          var cell = ctx.cellOf(cls.id, day, target.id);
          var freeHalf = 0;
          for (var hi = 1; hi <= 2; hi++) {
            if (!isWide(cls)) { if (!cell[1]) freeHalf = 1; break; }
            if (!cell[hi]) { freeHalf = hi; break; }
          }
          if (!freeHalf) continue;
          /* ищем урок ниже, который можно поднять. берём первый
             подходящий, а не ближайший: ближайшим часто оказывается
             предмет, запрещённый в этой строке, и полоса остаётся с дырой */
          var hole = { day: day, row: target, half: freeHalf };
          var movedUp = false;
          for (var rj = rows.length - 1; rj > ri && !movedUp; rj--) {
            var cj = ctx.occ[cls.id] && ctx.occ[cls.id][day] && ctx.occ[cls.id][day][rows[rj].id];
            if (!cj || !cj[freeHalf]) continue;
            var src = cj[freeHalf];
            if (!src.demand) continue;
            var sd = src.demand;
            /* урок, стоящий в закреплённом слоте (классный час), не двигаем:
               его место задано правилами параллели, а не свободным поиском */
            if (sd.classHour) continue;
            /* проверяем запреты на снятом уроке: пока он стоит ниже,
               его собственный учитель и кабинет держат его строку */
            drop(ctx, src, sd);
            var at = placed.indexOf(src);
            if (at >= 0) placed.splice(at, 1);
            var blocked = ctx.autogen.spread &&
              ctx.parallelSubjectBlocked(cls.id, day, target.id, sd.subjectId);
            var teacherBusyHere = src.teacherId &&
              ctx.busyHas(ctx.teacherBusy, day, src.teacherId, target);
            var roomBusyHere = src.roomId &&
              ctx.busyHas(ctx.roomBusy, day, src.roomId, target);
            if (blocked || teacherBusyHere || roomBusyHere) {
              var back = put(ctx, sd, { day: src.day, row: ctx.rowsById[src.gridId], half: src.half },
                { teacherId: src.teacherId, roomId: src.roomId,
                  teacherBusy: src.teacherBusy, roomBusy: src.roomBusy });
              back.demand = sd;
              back.penalty = src.penalty;
              back.moved = true;
              placed.push(back);
              continue;
            }
            var up = put(ctx, sd, hole,
              { teacherId: src.teacherId, roomId: src.roomId, teacherBusy: false, roomBusy: false });
            up.demand = sd;
            up.penalty = src.penalty;
            up.moved = true;
            placed.push(up);
            moves++;
            log.relocated++;
            movedUp = true;
          }
        }
      }
    }
    return moves;
  }

  /* ---------- публичный api ---------- */

  /* один заход раскладки с одним зерном. вынесено из plan, потому что
     plan теперь делает несколько заходов и выбирает лучший.
     важно: состояние ctx живёт только внутри захода, поэтому заходы
     независимы и не тянут мусор друг у друга */
  function attempt(doc, opts, seed) {
    var o = {};
    for (var k in opts) {
      if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
    }
    o.seed = seed;
    /* джиттер это единственный источник случайности в выборе слота:
       без него жадный проход детерминирован и у всей параллели выходит
       одна и та же полоса. величина меньше hole и repeat, поэтому
       случайность не покупает окно или повтор */
    if (typeof o.jitter !== 'number') o.jitter = 26;

    var ctx = buildCtx(doc, o);
    var placed = [];
    var log = { conflicts: [], unplaced: [], noTeacher: 0, noRoom: 0, relocated: 0 };

    greedy(ctx, placed);
    log.moved = repair(ctx, placed, log);
    /* пары профиль/база ставим до уплотнения: они меняют занятость клеток */
    log.moved += pairSplits(ctx, placed, log);
    log.moved += compact(ctx, placed, log);
    /* compact пропускает широкие классы, для 10-11 отдельный проход */
    log.moved += wideCompact(ctx, placed, log);
    /* compact мог развести пару по разным строкам, добираем ещё раз */
    log.moved += pairSplits(ctx, placed, log);
    log.moved += wideCompact(ctx, placed, log);

    for (var i = 0; i < placed.length; i++) {
      var l = placed[i];
      if (!l.teacherId) log.noTeacher++;
      if (!l.roomId) log.noRoom++;
    }
    for (var j = 0; j < ctx.demands.length; j++) {
      var d = ctx.demands[j];
      if (d.left <= 0) continue;
      var cls = ctx.clsById[d.classId];
      log.unplaced.push({
        classId: d.classId,
        className: cls ? cls.name : d.classId,
        subjectId: d.subjectId,
        subjectName: ctx.subjName(d.subjectId),
        need: d.left
      });
    }
    /* накладки в ИТОГОВОМ расписании, то есть среди ручных уроков и среди
       только что поставленных вместе. раньше смотрели только на placed, и
       накладка нового урока на ручной урок того же учителя в отчёт не
       попадала: отчёт показывал 8 накладок при 9 на деле. по такому
       отчёту решают, хватает ли учителей, поэтому врать он не должен.
       conflictsOf возвращает накладки по трём видам, lastLog.conflicts
       ждали один плоский список - собираем его здесь */
    var conf = conflictsOf(ctx, doc, placed);
    log.conflicts = conf.teachers.concat(conf.classes, conf.rooms);

    var out = placed.map(function (l) {
      /* у 10-11 в том же уроке может стоять второй предмет (база).
         отдаём и его, иначе вторая колонка на листе останется пустой:
         раньше поля с двойкой просто не попадали в результат генерации */
      return {
        classId: l.classId, day: l.day, gridId: l.gridId,
        subjectId: l.subjectId, roomId: l.roomId, teacherId: l.teacherId,
        subjectId2: l.subjectId2 || '', roomId2: l.roomId2 || '', teacherId2: l.teacherId2 || '',
        half: l.half
      };
    });
    return { plan: out, log: log, score: scoreOf(ctx, doc, out, log), hours: hoursOf(ctx, out) };
  }

  /* итоговые клетки захода: ручные уроки плюс новые. без ручных нельзя
     считать ни окна, ни совпадения - они держат свои строки */
  function mergedCells(doc, plan) {
    var cells = [];
    function push(classId, day, gridId, subjectId, half) {
      if (!subjectId) return;
      cells.push({ classId: classId, day: day, gridId: gridId, subjectId: subjectId, half: half });
    }
    var lessons = (doc.lessons || []);
    for (var i = 0; i < lessons.length; i++) {
      var l = lessons[i];
      if (!l || l.classId == null || l.day == null || l.gridId == null) continue;
      push(l.classId, l.day, l.gridId, l.subjectId || l.subject, 1);
      push(l.classId, l.day, l.gridId, l.subjectId2 || l.subject2, 2);
    }
    for (var p = 0; p < plan.length; p++) {
      var x = plan[p];
      push(x.classId, x.day, x.gridId, x.subjectId, Number(x.half) === 2 ? 2 : 1);
      push(x.classId, x.day, x.gridId, x.subjectId2, 2);
    }
    return cells;
  }

  /* одинокая половина у 10-11: в клетке стоит только одна колонка, вторая
     пуста, а это простой половины класса. считается по итогу */
  function loneHalves(ctx, doc, plan) {
    var out = { total: 0, middle: 0 };
    var byCell = {};
    var lessons = (doc.lessons || []);
    function mark(classId, day, gridId, half) {
      var k = classId + '|' + day + '|' + gridId;
      if (!byCell[k]) byCell[k] = { classId: classId, day: day, gridId: gridId, h1: false, h2: false };
      if (half === 2) byCell[k].h2 = true; else byCell[k].h1 = true;
    }
    for (var i = 0; i < lessons.length; i++) {
      var l = lessons[i];
      if (!l || !ctx.clsById[l.classId]) continue;
      if (!isWide(ctx.clsById[l.classId])) continue;
      if (l.subjectId || l.subject) mark(l.classId, l.day, l.gridId, 1);
      if (l.subjectId2 || l.subject2) mark(l.classId, l.day, l.gridId, 2);
    }
    for (var q = 0; q < plan.length; q++) {
      var x = plan[q];
      var cls = ctx.clsById[x.classId];
      if (!cls || !isWide(cls)) continue;
      if (x.subjectId2 && x.subjectId2 === x.subjectId) { continue; }
      mark(x.classId, x.day, x.gridId, Number(x.half) === 2 ? 2 : 1);
      if (x.subjectId2) mark(x.classId, x.day, x.gridId, 2);
    }
    for (var k in byCell) {
      var c = byCell[k];
      if (c.h1 === c.h2) continue;  // либо пара, либо пустая клетка
      out.total++;
      var clss = ctx.clsById[c.classId];
      var rows = ctx.rowsForClass(clss, Number(c.day));
      var pos = -1;
      for (var r = 0; r < rows.length; r++) if (rows[r].id === c.gridId) { pos = r; break; }
      if (pos > 0 && pos < rows.length - 1) out.middle++;
    }
    return out;
  }

  /* сколько уроков у класса по дням: если раскладка перекашивает дни
     (один день пустой, другой забит под потолок), это читается как брак */
  function hoursOf(ctx, plan) {
    var out = {};
    for (var i = 0; i < plan.length; i++) {
      var p = plan[i];
      if (p.subjectId2 && p.subjectId2 === p.subjectId) {
        // общая клетка 10-11 это один урок, а не два
      }
      var key = p.classId + '|' + p.day;
      if (!out[key]) out[key] = {};
      var row = out[key];
      row[p.gridId] = true;
    }
    var counts = {};
    for (var k in out) {
      counts[k] = Object.keys(out[k]).length;
    }
    return counts;
  }

  /* качество захода одним числом, меньше - лучше. порядок слагаемых
     отражает цену брака: непоставленный урок и накладка по учителю
     несравнимо хуже окна, окно хуже совпадения в параллели */
  function scoreOf(ctx, doc, plan, log) {
    var score = 0;
    score += log.unplaced.length * 10000;
    score += log.conflicts.length * 10000;

    var cells = mergedCells(doc, plan);
    var byClassDay = {};
    var byParallel = {};
    var gradeOf = {};
    for (var i = 0; i < ctx.classes.length; i++) gradeOf[ctx.classes[i].id] = String(ctx.classes[i].grade);

    for (var c = 0; c < cells.length; c++) {
      var cell = cells[c];
      var kd = cell.classId + '|' + cell.day;
      if (!byClassDay[kd]) byClassDay[kd] = {};
      byClassDay[kd][cell.gridId] = true;
      var grade = gradeOf[cell.classId];
      if (!grade) continue;
      var kp = cell.day + '|' + grade + '|' + cell.gridId + '|' + cell.subjectId;
      if (!byParallel[kp]) byParallel[kp] = {};
      byParallel[kp][cell.classId] = true;
    }

    /* окна: пустая строка между двумя занятыми в полосе класса */
    for (var k in byClassDay) {
      var parts = k.split('|');
      var cls = ctx.clsById[parts[0]];
      var day = Number(parts[1]);
      if (!cls) continue;
      var rows = ctx.rowsForClass(cls, day);
      var pos = [];
      for (var r = 0; r < rows.length; r++) {
        if (byClassDay[k][rows[r].id]) pos.push(r);
      }
      if (pos.length < 2) continue;
      score += (pos[pos.length - 1] - pos[0] + 1 - pos.length) * 120;
    }

    /* совпадения внутри параллели сверх разрешённого предела. классный час
       исключение: он обязан стоять у всей параллели в одном слоте */
    for (var kk in byParallel) {
      var n = Object.keys(byParallel[kk]).length;
      if (n <= 1) continue;
      var sid = kk.split('|')[3];
      if (ctx.isClassHour(sid)) continue;
      if (n > PARALLEL_LIMIT) score += (n - PARALLEL_LIMIT) * 400;
      else score += (n - 1) * 6;
    }

    /* одинокая половина у 10-11: половина класса простаивает. в середине дня
       это дороже, потому что простой режет день пополам */
    var lone = loneHalves(ctx, doc, plan);
    score += lone.total * 150;
    score += lone.middle * 200;
    return score;
  }

  /* один заход без перебора: нужен тестам и отчёту. публичное plan()
     само выбирает лучший из нескольких */
  function planOnce(doc, opts) {
    opts = opts || {};
    var seed = (opts.seed === undefined || opts.seed === null) ? 1 : opts.seed;
    var res = attempt(doc, opts, seed);
    lastLog = res.log;
    return res.plan;
  }

  function plan(doc, opts) {
    opts = opts || {};
    if (!doc || typeof doc !== 'object') return [];
    /* каждый заход идёт со своим зерном. фиксированный набор зерен при
       отсутствии opts.seed сохраняет детерминизм: повторный прогон на том
       же документе даёт тот же результат. интерфейс передаёт seed от
       времени, поэтому у человека каждая пересборка это новый вариант.
       джиттер без seed выключен: прогоны тестов и отчёта обязаны совпадать
       попиксельно, а случайность нужна только живой пересборке */
    if (opts.seed === undefined || opts.seed === null) {
      if (typeof opts.jitter !== 'number') opts.jitter = 0;
    }
    var base = (opts.seed === undefined || opts.seed === null) ? 1 : (Number(opts.seed) >>> 0) || 1;
    var best = null;
    for (var a = 0; a < ATTEMPTS; a++) {
      var seed = (base + a * 7919) >>> 0;
      if (!seed) seed = a + 1;
      var res = attempt(doc, opts, seed);
      if (!best || res.score < best.score) best = res;
      if (best.score === 0) break;
    }
    if (!best) {
      lastLog = { conflicts: [], unplaced: [], noTeacher: 0, noRoom: 0, relocated: 0, moved: 0 };
      return [];
    }
    lastLog = best.log;
    return best.plan;
  }

  /* накладки среди только что поставленных уроков: их показываем, чтобы
     видеть, где мягкое правило пришлось нарушить */
  function detectClashes(ctx, placed) {
    var out = [];
    var byTeacher = {}, byClass = {}, byRoom = {};
    /* кто с кем столкнулся. в запись идёт вид накладки и её владелец,
       иначе отчёт не сможет сказать, чья это накладка */
    function pairCheck(store, kind, key, l) {
      var list = store[key] || (store[key] = []);
      for (var i = 0; i < list.length; i++) {
        var a = list[i];
        if (a.day !== l.day) continue;
        var ra = ctx.rowsById[a.gridId], rb = ctx.rowsById[l.gridId];
        if (!ra || !rb || !overlaps(ra, rb)) continue;
        // у 10-11 две половины одной строки идут одновременно, это не накладка
        if (a.classId === l.classId && a.gridId === l.gridId) continue;
        out.push({
          kind: kind, key: key, day: l.day,
          order: rb.order, time: timeRange(rb),
          a: { classId: a.classId, gridId: a.gridId, subjectId: a.subjectId },
          b: { classId: l.classId, gridId: l.gridId, subjectId: l.subjectId }
        });
      }
      list.push(l);
    }
    for (var i = 0; i < placed.length; i++) {
      var l = placed[i];
      if (l.teacherId) pairCheck(byTeacher, 'teacher', l.teacherId, l);
      if (l.roomId) pairCheck(byRoom, 'room', l.roomId, l);
      pairCheck(byClass, 'class', l.classId, l);
    }
    return out;
  }

  function report(doc) {
    if (!doc || typeof doc !== 'object') {
      return { days: [], totals: emptyTotals(), rows: [], missing: [], extra: [],
        teacherConflicts: [], classConflicts: [], roomConflicts: [] };
    }
    var ctx = buildCtx(doc, {});
    var rows = [], missing = [], extra = [];
    var planned = 0, actual = 0, miss = 0, over = 0;
    for (var i = 0; i < ctx.demands.length; i++) {
      var d = ctx.demands[i];
      var cls = ctx.clsById[d.classId];
      var rec = {
        classId: d.classId,
        className: cls ? cls.name : d.classId,
        grade: cls ? cls.grade : null,
        shift: cls ? cls.shift : null,
        subjectId: d.subjectId,
        subjectName: ctx.subjName(d.subjectId),
        planned: d.plan,
        actual: d.fact,
        diff: d.fact - d.plan
      };
      rows.push(rec);
      planned += d.plan;
      actual += d.fact;
      if (rec.diff < 0) { missing.push(mkGap(rec, 'need', -rec.diff)); miss += -rec.diff; }
      if (rec.diff > 0) { extra.push(mkGap(rec, 'over', rec.diff)); over += rec.diff; }
    }
    var conf = conflictsOf(ctx, doc, null);
    return {
      days: ctx.days.slice(),
      totals: {
        classes: ctx.classes.length,
        pairs: rows.length,
        planned: planned,
        actual: actual,
        missing: miss,
        extra: over,
        teachers: ctx.teachers.length,
        activeTeachers: ctx.teachers.filter(function (t) { return t.active; }).length,
        lessons: (doc.lessons || []).length
      },
      rows: rows,
      missing: missing,
      extra: extra,
      teacherConflicts: conf.teachers,
      classConflicts: conf.classes,
      roomConflicts: conf.rooms
    };
  }

  function mkGap(rec, kind, n) {
    return {
      classId: rec.classId, className: rec.className,
      subjectId: rec.subjectId, subjectName: rec.subjectName,
      planned: rec.planned, actual: rec.actual,
      need: kind === 'need' ? n : 0,
      over: kind === 'over' ? n : 0
    };
  }

  function emptyTotals() {
    return { classes: 0, pairs: 0, planned: 0, actual: 0, missing: 0, extra: 0,
      teachers: 0, activeTeachers: 0, lessons: 0 };
  }

  /* накладки по уже стоящим урокам. тот же поиск, что и среди только что
     поставленных: урок занимает обе половины своей строки, поэтому в
     проверке он один. в отчёт идут обе стороны: по одной половине
     непонятно, с кем столкнулось */
  /* added - уроки, которые генератор поставил сейчас. без них в отчёт
     попадают только ручные накладки, а накладки новых уроков теряются.
     учитываем оба списка: итоговое расписание это их объединение */
  function conflictsOf(ctx, doc, added) {
    doc = doc || {};
    var known = [];
    var lessons = (doc.lessons || []).slice();
    if (added && added.length) lessons = lessons.concat(added);
    for (var i = 0; i < lessons.length; i++) {
      var l = lessons[i];
      if (!l || !ctx.rowsById[l.gridId]) continue;
      // пустой урок не занимает место
      if (!hasHalfOne(l) && !hasHalfTwo(l)) continue;
      if (!ctx.clsById[l.classId]) continue;
      function addKnown(half) {
        var suffix = half === 2 ? '2' : '';
        var subjectId = l['subjectId' + suffix] || '';
        var subject = l['subject' + suffix] || '';
        var teacherId = l['teacherId' + suffix] || '';
        var roomId = l['roomId' + suffix] || '';
        var room = l['room' + suffix] || '';
        if (!subjectId && !subject && !teacherId && !roomId && !room) return;
        known.push({
          classId: l.classId, gridId: l.gridId, day: l.day,
          subjectId: subjectId || subject,
          teacherId: teacherId,
          roomId: roomId || (room ? 'text:' + text(room) : '')
        });
      }
      addKnown(1);
      if (hasHalfTwo(l)) addKnown(2);
    }
    var teachers = [], classes = [], rooms = [];
    var all = detectClashes(ctx, known);
    for (var k = 0; k < all.length; k++) {
      var c = all[k];
      var rec = {
        day: c.day,
        dayName: ctx.dayNameOf(c.day),
        time: c.time,
        order: c.order,
        classes: [sideOf(ctx, c.a), sideOf(ctx, c.b)]
      };
      if (c.kind === 'teacher') {
        rec.teacherId = c.key;
        rec.teacherName = ctx.teacherNameOf(c.key);
        teachers.push(rec);
      } else if (c.kind === 'room') {
        rec.roomId = c.key;
        rec.roomName = ctx.roomNameOf(c.key);
        rooms.push(rec);
      } else {
        rec.classId = c.key;
        rec.className = ctx.clsById[c.key] ? ctx.clsById[c.key].name : c.key;
        classes.push(rec);
      }
    }
    return { teachers: teachers, classes: classes, rooms: rooms };
  }

  function sideOf(ctx, side) {
    return {
      classId: side.classId,
      className: ctx.clsById[side.classId] ? ctx.clsById[side.classId].name : side.classId,
      subjectId: side.subjectId,
      subjectName: ctx.subjName(side.subjectId),
      gridId: side.gridId
    };
  }

  /* вторая половина урока (база у 10-11) не делает клетку занятой для
     проверки занятости: обе половины стоят в одной строке сетки */
  function hasHalfOne(l) { return !!(l.subject || l.subjectId || l.room || l.roomId); }
  function hasHalfTwo(l) { return !!(l.subject2 || l.subjectId2 || l.room2 || l.roomId2); }

  window.RaspAuto = {
    plan: plan,
    /* один заход без перебора: нужен тестам, отчёту и отладке */
    planOnce: planOnce,
    report: report,
    /* что произошло в последнем прогоне: конфликты, допущенные из-за
       нехватки мест, и то, что поставить не удалось. до генерации их
       не видно, поэтому интерфейс спрашивает их после запуска */
    lastRun: function () {
      return lastLog;
    }
  };
})();
