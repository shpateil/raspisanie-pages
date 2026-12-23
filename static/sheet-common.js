/* Общие расчёты листа для экрана (app.js) и печати (print.js).

   Раньше эти функции лежали в обоих файлах копиями и уже разошлись:
   shiftOf и bandOf сравнивали смену по-разному, activeShift брал день из
   разных источников, dayLabel читал часовой пояс из разных мест. Пока
   правок не было, копии вели себя одинаково, но любая правка одной
   разводила экран с бумагой, а по правилам проекта они обязаны совпадать
   по структуре.

   Файл не зависит ни от стора, ни от документа: на вход обычные значения,
   поэтому его можно грузить первым и проверять в тестах без браузера.
   Функции, которым нужны данные документа, принимают их параметром
   (dayLabel получает tz, activeShift получает день). */
(function () {
  var DAYS = [
    { n: 1, short: 'пн', name: 'понедельник' },
    { n: 2, short: 'вт', name: 'вторник' },
    { n: 3, short: 'ср', name: 'среда' },
    { n: 4, short: 'чт', name: 'четверг' },
    { n: 5, short: 'пт', name: 'пятница' },
    { n: 6, short: 'сб', name: 'суббота' },
    { n: 7, short: 'вс', name: 'воскресенье' },
  ];
  var SHIFTS = [1, 2];
  var BANDS = [1, 2];
  var SHIFT_NAMES = { 1: 'первая смена', 2: 'вторая смена' };
  // по ряду подпись не выводится: blockName берёт SHIFT_NAMES. здесь только
  // для справки, второй ряд — тоже первая смена
  var BAND_NAMES = { 1: 'первая смена', 2: 'первая смена' };

  /* Порядок колонок фиксированный: сначала по параллели, потом по букве.
     Иначе при переименовании класса или правке названия колонки меняются
     местами и завуч теряет всю расстановку. */
  var GRADE_ORDER = { 5: 0, 6: 1, 7: 2, 8: 3, 9: 4, 10: 5, 11: 6 };
  var LETTERS = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя';

  var DAY_NAMES = {
    1: 'ПОНЕДЕЛЬНИК', 2: 'ВТОРНИК', 3: 'СРЕДА', 4: 'ЧЕТВЕРГ',
    5: 'ПЯТНИЦА', 6: 'СУББОТА', 7: 'ВОСКРЕСЕНЬЕ',
  };
  var WEEKDAY_INDEX = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

  function compareClasses(a, b) {
    var ga = GRADE_ORDER[a.grade] != null ? GRADE_ORDER[a.grade] : 99;
    var gb = GRADE_ORDER[b.grade] != null ? GRADE_ORDER[b.grade] : 99;
    if (ga !== gb) return ga - gb;
    var la = a.name.length > 1 ? a.name.slice(-1).toLowerCase() : a.name.toLowerCase();
    var lb = b.name.length > 1 ? b.name.slice(-1).toLowerCase() : b.name.toLowerCase();
    var ia = LETTERS.indexOf(la), ib = LETTERS.indexOf(lb);
    if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    return a.name.localeCompare(b.name, 'ru');
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function hhmm(min) {
    if (typeof min !== 'number' || !isFinite(min)) return '';
    var h = Math.floor(min / 60), m = min % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function shiftOf(o) {
    return o && (o.shift === 2 || o.shift === '2') ? 2 : 1;
  }

  function bandOf(o) {
    return o && (o.band === 2 || o.band === '2') ? 2 : 1;
  }

  function blockName(b) {
    return SHIFT_NAMES[b.shift];
  }

  /* 10-11 классы: внутри клетки два столбца (профильный и базовый предмет),
     поэтому такая колонка вдвое шире остальных */
  function isWide(c) {
    // grade может прийти строкой из импорта или версии, тогда сравнение
    // строго по числу теряло широкую колонку у 10-11
    return !!c && (Number(c.grade) === 10 || Number(c.grade) === 11);
  }

  /* обе половины у 10-11 с одним предметом: классный час, математика,
     физкультура. на листе такая клетка одна и широкая, а не две */
  function sameSubject(l) {
    if (!l) return false;
    var s1 = String(l.subject || '').trim().toLowerCase();
    var s2 = String(l.subject2 || '').trim().toLowerCase();
    var i1 = String(l.subjectId || '');
    var i2 = String(l.subjectId2 || '');
    if (i1 && i2) return i1 === i2;
    return !!(s1 && s2 && s1 === s2);
  }

  /* Занят ли ресурс в это время. Сравниваются интервалы, а не номера
     рядов: два урока в одном ряду с разным временем не конфликтуют, а два
     урока в разных рядах с одним временем конфликтуют. */
  function overlaps(a, b) {
    return a.startMin < b.endMin && b.startMin < a.endMin;
  }

  /* в субботу и воскресенье занятия идут по первой смене */
  function activeShift(shift, day) {
    return day >= 6 ? 1 : shift;
  }

  /* Подпись полосы: день недели и дата, например «СРЕДА 30.09».
     Дата берётся не из системных часов браузера, а из часового пояса
     школы (meta.tz), иначе у человека в другом поясе или после полуночи
     число съезжало на день. День считается в пределах той же недели:
     сегодня вторник 29.09, значит понедельник 28.09, среда 30.09.
     Если часовой пояс не разбирается, берём локальное время браузера. */
  function todayParts(tz) {
    var now = new Date();
    try {
      var parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
      }).formatToParts(now);
      var y = 0, m = 0, d = 0, wd = 1;
      parts.forEach(function (p) {
        if (p.type === 'year') y = +p.value;
        else if (p.type === 'month') m = +p.value;
        else if (p.type === 'day') d = +p.value;
        else if (p.type === 'weekday' && WEEKDAY_INDEX[p.value]) wd = WEEKDAY_INDEX[p.value];
      });
      if (y && m && d) return { y: y, m: m, d: d, wd: wd };
    } catch (e) { /* часовой пояс не разобрался: падаем на локальное время */ }
    return {
      y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate(),
      wd: now.getDay() === 0 ? 7 : now.getDay(),
    };
  }

  function dayLabel(dayN, tz) {
    var name = DAY_NAMES[dayN] || '';
    if (!name) return esc(blockName({ shift: 1 }));
    var t = todayParts(tz || '');
    // сдвиг внутри недели: понедельник это -1 от вторника, воскресенье +4
    var dt = new Date(Date.UTC(t.y, t.m - 1, t.d + (dayN - t.wd)));
    /* Две части в двух вертикальных колонках: «СУББОТА» и «03.10» рядом.
       Одной длинной строкой подпись читалась неуклюже: 17 символов подряд,
       а «03.10» терялось в общем потоке. */
    return '<span class="shift-part">' + esc(name) + '</span>' +
           '<span class="shift-part">' + esc(pad2(dt.getUTCDate()) + '.' + pad2(dt.getUTCMonth() + 1)) + '</span>';
  }

  window.raspSheet = {
    DAYS: DAYS, SHIFTS: SHIFTS, BANDS: BANDS,
    SHIFT_NAMES: SHIFT_NAMES, BAND_NAMES: BAND_NAMES,
    DAY_NAMES: DAY_NAMES, GRADE_ORDER: GRADE_ORDER,
    compareClasses: compareClasses, esc: esc, hhmm: hhmm, pad2: pad2,
    shiftOf: shiftOf, bandOf: bandOf, blockName: blockName,
    isWide: isWide, sameSubject: sameSubject, overlaps: overlaps,
    activeShift: activeShift, todayParts: todayParts, dayLabel: dayLabel,
  };
})();
