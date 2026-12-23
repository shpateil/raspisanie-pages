/* состояние документа, история команд и синхронизация с сервером.
   сервер — источник правды (чтобы изменения были одинаковы на всех устройствах),
   localStorage — страховка от потери несохранённых правок при падении вкладки. */
(function () {
  var DRAFT_KEY = 'rasp-draft';
  var HIST_MAX = 200;
  var COALESCE_MS = 400;
  var AUTOSAVE_MS = 1200;

  var doc = null;
  var rev = 0;
  var updatedAt = null;
  var updatedBy = null;
  var dirty = false;
  var saving = false;
  var conflict = null;
  // наши правки, сохранённые перед подстановкой чужого документа при 409.
  // без этого «оставить мои» отправляло бы обратно чужое состояние
  var myConflict = null;
  // правка, попавшая в момент сетевого обмена: её надо сохранить следом
  var saveQueued = false;

  var past = [];
  var future = [];
  var lastCmd = null;
  var lastAt = 0;

  var listeners = [];
  var saveTimer = null;
  var lastAppliedLabel = '';

  function clone(v) {
    return v === undefined ? v : JSON.parse(JSON.stringify(v));
  }

  function emit(what) {
    listeners.forEach(function (fn) {
      try { fn(what, api); } catch (e) { console.error(e); }
    });
  }

  function newId(prefix) {
    return prefix + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  }

  /* Индекс уроков по клетке: день|строка|класс -> урок. Строится один раз
     на документ и сбрасывается после любой правки. Раньше поиск урока шёл
     перебором всего массива на КАЖДУЮ клетку листа: на 790 уроках рендер
     сетки делал около 150 тысяч сравнений, и это ощущалось как подтормаживание
     при каждом клике. */
  var lessonIdx = null;

  function idxKey(day, gridId, classId) {
    return day + '|' + gridId + '|' + classId;
  }

  /* счётчик правок: всё, что кэширует производные от документа (индексы
     накладок в app.js), сверяет его и перестраивается само. Раньше кэш
     можно было забыть сбросить, и подсказки о занятом кабинете врали бы
     после правки урока. */
  var stamp = 0;

  function dropIndex() {
    lessonIdx = null;
    stamp++;
  }

  function getIndex() {
    if (lessonIdx) return lessonIdx;
    var m = {};
    (doc.lessons || []).forEach(function (l) {
      var k = idxKey(l.day, l.gridId, l.classId);
      // первый урок в клетке выигрывает: так же вёл себя перебор findLesson,
      // а сервер дубли в одной клетке не сохраняет (validate_doc)
      if (!(k in m)) m[k] = l;
    });
    lessonIdx = m;
    return m;
  }

  /* снимок клетки для undo. кроме текстовых полей берём и ссылки на
     справочники: без них откат вернул бы урок без учителя, и следующая
     правка уже не нашла бы его в панели. subject2/room2 есть только у
     10-11 классов, где в одной клетке две строки предмета (профиль и
     база), поэтому их тоже. */
  function pick(l) {
    return {
      subject: l.subject || '', room: l.room || '', teacher: l.teacher || '',
      subject2: l.subject2 || '', room2: l.room2 || '', teacher2: l.teacher2 || '',
      subjectId: l.subjectId || '', roomId: l.roomId || '', teacherId: l.teacherId || '',
      subjectId2: l.subjectId2 || '', roomId2: l.roomId2 || '', teacherId2: l.teacherId2 || '',
    };
  }

  function hhmm(min) {
    if (typeof min !== 'number' || !isFinite(min)) return '';
    var h = Math.floor(min / 60), m = min % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  // ------------------------------------------------------------- черновик
  function saveDraft() {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        doc: doc, rev: rev, at: Date.now(), updatedAt: updatedAt,
      }));
    } catch (e) { /* приватный режим или переполнение: не критично */ }
  }

  function readDraft() {
    try {
      var raw = localStorage.getItem(DRAFT_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function dropDraft() {
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}
  }

  // --------------------------------------------------------------- сеть
  function load() {
    return fetch('/api/doc', { credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 401) { window.location.replace('/login'); throw new Error('нет сессии'); }
        if (!r.ok) throw new Error('сервер ответил ' + r.status);
        return r.json();
      })
      .then(function (data) {
        doc = data.doc;
        dropIndex();
        rev = data.rev;
        updatedAt = data.updatedAt;
        updatedBy = data.updatedBy;
        past = [];
        future = [];
        dirty = false;
        conflict = null;
        dropDraft();
        emit('load');
        return data;
      });
  }

  function doSave() {
    // если сохранение уже идёт — не отсекаем правку, а запоминаем, что нужно
    // догнать документ после текущего запроса. иначе правка, сделанная в момент
    // сетевого обмена, потерялась бы молча.
    if (saving) {
      saveQueued = true;
      return Promise.resolve(false);
    }
    if (!doc) return Promise.resolve(false);
    saving = true;
    dirty = false;
    saveQueued = false;
    emit('saving');
    var baseRev = rev;
    var ok = false;
    var failure = null;
    return fetch('/api/doc', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doc: doc, rev: baseRev }),
    })
      .then(function (r) {
        return r.json().then(function (data) { return { status: r.status, data: data }; });
      })
      .then(function (res) {
        if (res.status === 200) {
          rev = res.data.rev;
          /* сервер мог выбросить уроки каскадом (ссылка на удалённый класс
             или строку сетки). сохранять это молча нельзя, но и запирать
             сохранение нельзя: показываем предупреждение и подтягиваем
             свежий документ, чтобы экран совпал с базой */
          if (res.data && res.data.dropped) {
            emit('dropped', res.data.dropped);
          }
          updatedAt = new Date().toISOString();
          updatedBy = null;
          // конфликт снят: пока он не сброшен, подпись в меню навсегда
          // показывает «загружена версия с другого устройства» даже после
          // успешного сохранения
          conflict = null;
          if (!saveQueued && !dirty) dropDraft();
          ok = true;
          return;
        }
        if (res.status === 409) {
          /* Другое устройство успело сохранить раньше. Свой документ надо
             СОХРАНИТЬ ДО подстановки чужого: ниже doc перезаписывается
             чужим, и кнопка «оставить мои» потом копировала бы именно его.
             Поэтому держим копию своих правок и отдаём её по запросу. */
          myConflict = { doc: clone(doc), rev: rev };
          conflict = { doc: res.data.doc, rev: res.data.rev, at: res.data.updatedAt, by: res.data.updatedBy };
          doc = res.data.doc;
          dropIndex();
          rev = res.data.rev;
          past = [];
          future = [];
          saveQueued = false;
          return;
        }
        // 400 и прочее: правки не приняты, документ остаётся как был
        dirty = true;
        failure = (res.data && res.data.error) || 'сервер отклонил правки';
      })
      .catch(function () {
        dirty = true;
        failure = 'сервер недоступен';
      })
      .then(function () {
        // сбрасываем флаг ДО события: иначе подпись остаётся «сохраняем» навсегда
        saving = false;
        if (ok) emit('saved');
        else if (conflict) emit('conflict');
        else emit('savefailed', failure);
        if (ok && (saveQueued || dirty)) return doSave();
        return ok;
      });
  }

  function scheduleSave() {
    dirty = true;
    saveDraft();
    emit('dirty');
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = null;
      doSave();
    }, AUTOSAVE_MS);
  }

  function flush() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (dirty || saveQueued) return doSave();
    return Promise.resolve(true);
  }

  // ------------------------------------------------------------ команды
  /* команда = {type, before, after, label, mergeKey}
     before/after — снимок затронутой части документа, а не всего. */
  function run(cmd) {
    var now2 = Date.now();
    var mergeable = lastCmd && lastCmd.mergeKey && lastCmd.mergeKey === cmd.mergeKey &&
      cmd.type === lastCmd.type && (now2 - lastAt) < COALESCE_MS;

    if (mergeable) {
      // жест продолжается: до состояния берём самое первое
      cmd.before = lastCmd.before;
    } else {
      past.push(cmd);
      if (past.length > HIST_MAX) past.shift();
    }
    future.length = 0;
    lastCmd = cmd;
    lastAt = now2;

    // применяем команду к документу. cmd.after НЕ перезаписываем результатом:
    // applyToDoc возвращает сам документ, и в after должен лежать снимок ячейки.
    applyToDoc(doc, cmd);
    dropIndex();
    lastAppliedLabel = cmd.label || '';
    scheduleSave();
    emit('change');
    return cmd;
  }

  /* урок: put — поставить в слот, move — перенести, clear — убрать */
  function findLesson(d, day, gridId, classId) {
    for (var i = 0; i < d.lessons.length; i++) {
      var l = d.lessons[i];
      if (l.day === day && l.gridId === gridId && l.classId === classId) return i;
    }
    return -1;
  }

  function applyToDoc(d, cmd) {
    if (cmd.type === 'lesson') {
      var idx = findLesson(d, cmd.day, cmd.gridId, cmd.classId);
      if (cmd.after) {
        if (idx >= 0) {
          d.lessons[idx] = Object.assign({}, d.lessons[idx], cmd.after);
        } else {
          var l = Object.assign({
            id: newId('l'), day: cmd.day, gridId: cmd.gridId, classId: cmd.classId,
          }, cmd.after);
          d.lessons.push(l);
        }
      } else if (idx >= 0) {
        d.lessons.splice(idx, 1);
      }
      return d;
    }
    if (cmd.type === 'lesson-move') {
      /* Порядок важен. Раньше цель искалась ДО удаления источника, и если
         источник стоял в массиве раньше цели, индекс цели после splice
         уезжал за конец: d.lessons[i2] становился undefined, и попытка
         переписать его роняла приложение. А вырезанный урок к этому
         моменту уже лежал вне массива — то есть просто исчезал из
         расписания до перезагрузки страницы. Поэтому сначала достаём
         обе ссылки, потом удаляем, и только потом кладём обратно. */
      var moving = null;
      var i1 = findLesson(d, cmd.day, cmd.gridId, cmd.classId);
      if (i1 < 0) return d;
      moving = d.lessons[i1];
      d.lessons.splice(i1, 1);
      // цель ищем после удаления: индексы в массиве уже сдвинулись
      var i2 = findLesson(d, cmd.to.day, cmd.to.gridId, cmd.to.classId);
      if (i2 >= 0) {
        // занятую клетку не затираем молча: вытесненный урок уходит на место
        // источника, иначе он просто потеряется
        var occupant = d.lessons[i2];
        d.lessons.splice(i2, 1);
        occupant.day = cmd.day;
        occupant.gridId = cmd.gridId;
        occupant.classId = cmd.classId;
        // половину меняем на ту, что была у источника: перенос профильной
        // половины не должен утащить за собой базовую
        occupant.half = cmd.half;
        d.lessons.push(occupant);
      }
      moving.day = cmd.to.day;
      moving.gridId = cmd.to.gridId;
      moving.classId = cmd.to.classId;
      moving.half = cmd.to.half;
      d.lessons.push(moving);
      return d;
    }
    if (cmd.type === 'bulk-lessons') {
      cmd.changes.forEach(function (ch) {
        var i = findLesson(d, ch.day, ch.gridId, ch.classId);
        if (ch.after) {
          if (i >= 0) d.lessons[i] = Object.assign({}, d.lessons[i], ch.after);
          else d.lessons.push(Object.assign({ id: newId('l'), day: ch.day, gridId: ch.gridId, classId: ch.classId }, ch.after));
        } else if (i >= 0) {
          d.lessons.splice(i, 1);
        }
      });
      return d;
    }
    if (cmd.type === 'doc') {
      // замена части документа: справочники, сетка, мета, учебный план
      Object.keys(cmd.patch).forEach(function (k) {
        d[k] = clone(cmd.patch[k]);
      });
      return d;
    }
    return d;
  }

  function undo() {
    var cmd = past.pop();
    if (!cmd) return null;
    lastCmd = null;
    if (cmd.type === 'doc') {
      var back = {};
      Object.keys(cmd.patch).forEach(function (k) { back[k] = clone(cmd.before[k]); });
      applyToDoc(doc, { type: 'doc', patch: back });
    } else {
      replay(cmd, true);
    }
    dropIndex();
    future.push(cmd);
    lastAppliedLabel = 'отменено: ' + (cmd.label || '');
    scheduleSave();
    emit('change');
    return cmd;
  }

  function redo() {
    var cmd = future.pop();
    if (!cmd) return null;
    lastCmd = null;
    if (cmd.type === 'doc') {
      applyToDoc(doc, { type: 'doc', patch: clone(cmd.patch) });
    } else {
      replay(cmd, false);
    }
    dropIndex();
    past.push(cmd);
    lastAppliedLabel = 'возвращено: ' + (cmd.label || '');
    scheduleSave();
    emit('change');
    return cmd;
  }

  /* повторное применение команды: before — это «до», с него и раскручиваем */
  function replay(cmd, reverse) {
    if (cmd.type === 'lesson') {
      applyToDoc(doc, { type: 'lesson', day: cmd.day, gridId: cmd.gridId, classId: cmd.classId,
                        after: reverse ? cmd.before : cmd.after });
    } else if (cmd.type === 'lesson-move') {
      /* Отмена разворачивает перенос: источником становится текущая цель,
         а целью — то место, откуда урок ушли. Раньше в обе стороны
         передавалось cmd.to, поэтому отмена повторяла перенос, урок
         оставался на новом месте, а кнопка показывала «отменено». */
      var from = reverse ? cmd.to : { day: cmd.day, gridId: cmd.gridId, classId: cmd.classId, half: cmd.half };
      var to = reverse ? { day: cmd.day, gridId: cmd.gridId, classId: cmd.classId, half: cmd.half } : cmd.to;
      applyToDoc(doc, { type: 'lesson-move', day: from.day, gridId: from.gridId,
        classId: from.classId, half: from.half, to: to });
    } else if (cmd.type === 'bulk-lessons') {
      var chs = cmd.changes.map(function (ch) {
        return { day: ch.day, gridId: ch.gridId, classId: ch.classId, after: reverse ? ch.before : ch.after };
      });
      applyToDoc(doc, { type: 'bulk-lessons', changes: chs });
    }
  }

  // ------------------------------------------------------------- api
  var api = {
    get doc() { return doc; },
    get rev() { return rev; },
    get dirty() { return dirty; },
    get saving() { return saving; },
    get conflict() { return conflict; },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get undoLabel() { return past.length ? past[past.length - 1].label : ''; },
    get redoLabel() { return future.length ? future[future.length - 1].label : ''; },
    get lastLabel() { return lastAppliedLabel; },
    get updatedAt() { return updatedAt; },
    get stamp() { return stamp; },

    on: function (fn) { listeners.push(fn); },
    load: load,
    flush: flush,
    newId: newId,
    hhmm: hhmm,
    clone: clone,

    nameOf: function (kind, id) {
      var list = doc[kind] || [];
      for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i].name || '';
      return '';
    },

    /* список справочника всегда массив, даже если ключа в документе нет.
       документы, сохранённые до появления учителей, ключа teachers не
       содержат, и прямое обращение к нему роняло панель урока */
    list: function (kind) {
      return doc[kind] || [];
    },

    lessonAt: function (day, gridId, classId) {
      var l = getIndex()[idxKey(day, gridId, classId)];
      return l || null;
    },

    setLesson: function (day, gridId, classId, after, label, half) {
      var existing = api.lessonAt(day, gridId, classId);
      return run({
        type: 'lesson', day: day, gridId: gridId, classId: classId,
        before: existing ? pick(existing) : null,
        after: after,
        label: label,
        // половина входит в ключ: без неё две быстрые правки в клетке 10-11
        // (профиль и база) склеивались в одну команду и Ctrl+Z откатывал обе
        mergeKey: 'lesson:' + day + ':' + gridId + ':' + classId + ':' + (Number(half) === 2 ? 2 : 1),
      });
    },

    moveLesson: function (from, to) {
      var l = api.lessonAt(from.day, from.gridId, from.classId);
      if (!l) return null;
      return run({
        type: 'lesson-move',
        day: from.day, gridId: from.gridId, classId: from.classId, half: from.half,
        to: to,
        label: 'перенос урока',
      });
    },

    bulkSet: function (changes, label) {
      var before = changes.map(function (ch) {
        var ex = api.lessonAt(ch.day, ch.gridId, ch.classId);
        return { day: ch.day, gridId: ch.gridId, classId: ch.classId,
                 before: ex ? pick(ex) : null };
      });
      var cmd = { type: 'bulk-lessons', changes: before, label: label || 'массовое изменение' };
      cmd.changes.forEach(function (ch, i) { ch.after = changes[i].after; });
      return run(cmd);
    },

    patchDoc: function (patch, label) {
      var before = {};
      Object.keys(patch).forEach(function (k) { before[k] = clone(doc[k]); });
      return run({ type: 'doc', patch: patch, before: before, label: label || 'изменение справочников' });
    },

    undo: undo,
    redo: redo,

    draft: readDraft,

    /* конфликт: оставить серверное, взять своё */
    resolveConflictKeepMine: function () {
      /* Отправляем не текущий doc (он уже чужой — его подставили при 409),
         а сохранённую копию своих правок. Раньше здесь копировался именно
         чужой документ, и кнопка «оставить мои» молча затирала правки,
         обещая обратное. */
      var mine = myConflict ? myConflict.doc : null;
      if (!mine) return load().then(function () { return false; });
      /* Сначала забираем свежую серверную версию: она задаёт актуальный rev,
         с которым можно писать. Раньше rev брался ДО загрузки, и сервер
         отвечал 409 каждый следующий раз — правки не сохранялись никогда. */
      return load().then(function () {
        return fetch('/api/doc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ doc: mine, rev: rev }),
        }).then(function (r) {
          return r.json().then(function (data) { return { ok: r.status === 200, data: data }; });
        });
      }).then(function (res) {
        if (!res.ok) {
          // сервер снова отверг: снимаем конфликт и показываем его версию,
          // иначе диалог будет крутиться бесконечно
          conflict = null;
          myConflict = null;
          return load().then(function () { return false; });
        }
        /* Возвращаем СВОИ правки и в экране, и по rev: раньше сервер
           сохранял моё, а в браузере оставалось чужое расписание, и
           следующая правка снова упиралась в конфликт. */
        doc = mine;
        dropIndex();
        rev = res.data.rev;
        updatedAt = new Date().toISOString();
        conflict = null;
        myConflict = null;
        past = [];
        future = [];
        dirty = false;
        dropDraft();
        emit('load');
        return true;
      });
    },
  };

  window.raspStore = api;
})();
