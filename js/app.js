/**
 * HTML5 API Lab — основной модуль
 *  - Toast: уведомления об успехе / ошибках
 *  - Router: навигация через History API (pushState / popstate / replaceState)
 *  - HistoryPage: кнопки, стек переходов, журнал событий
 *  - WorkerCtl: управление Web Worker, прогресс, ошибки, сравнение с основным потоком
 *  - Resp: индикатор отзывчивости основного потока на requestAnimationFrame
 */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var fmt = function (n) { return Number(n).toLocaleString('ru-RU'); };
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var fmtMs = function (ms) {
    if (ms < 1000) return Math.round(ms) + ' мс';
    return (ms / 1000).toFixed(2).replace('.', ',') + ' с';
  };
  var clock = function (t) {
    var d = new Date(t);
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (x) { return String(x).padStart(2, '0'); }).join(':');
  };

  /* sessionStorage с защитой от ошибок (приватный режим, переполнение) */
  var store = {
    get: function (k, d) {
      try { var v = sessionStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
    },
    set: function (k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* не критично */ } }
  };

  /* =========================================================
     УВЕДОМЛЕНИЯ
     ========================================================= */
  var ICONS = { success: '✓', error: '!', info: 'i', warn: '!' };
  function toast(message, type, title) {
    type = type || 'info';
    var box = $('#toasts');
    var el = document.createElement('div');
    el.className = 'toast ' + type;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.innerHTML =
      '<span class="t-icon">' + ICONS[type] + '</span>' +
      '<div class="t-body">' + (title ? '<b>' + esc(title) + '</b>' : '') + '<span>' + esc(message) + '</span></div>' +
      '<button class="t-close" aria-label="Закрыть">×</button>' +
      '<span class="t-timer"></span>';
    var life = type === 'error' ? 7000 : 4200;
    el.style.setProperty('--life', life + 'ms');
    box.appendChild(el);
    var close = function () {
      if (el.classList.contains('out')) return;
      el.classList.add('out');
      el.addEventListener('animationend', function () { el.remove(); }, { once: true });
    };
    // Таймер закрытия = окончание анимации полоски (она ставится на паузу при наведении)
    el.querySelector('.t-timer').addEventListener('animationend', close);
    el.querySelector('.t-close').addEventListener('click', close);
    while (box.children.length > 5) box.firstElementChild.remove();
  }
  window.toast = toast;

  /* Глобальная страховка: любая непойманная ошибка показывается пользователю */
  window.addEventListener('error', function (e) {
    if (e.message) toast(e.message, 'error', 'Ошибка в приложении');
  });
  window.addEventListener('unhandledrejection', function (e) {
    toast(String(e.reason && e.reason.message || e.reason), 'error', 'Необработанная ошибка');
  });

  /* Эффект «волны» на кнопках */
  document.addEventListener('pointerdown', function (e) {
    var btn = e.target.closest && e.target.closest('.btn');
    if (!btn || btn.disabled) return;
    var r = btn.getBoundingClientRect();
    var s = Math.max(r.width, r.height);
    var rip = document.createElement('span');
    rip.className = 'ripple';
    rip.style.width = rip.style.height = s + 'px';
    rip.style.left = (e.clientX - r.left - s / 2) + 'px';
    rip.style.top = (e.clientY - r.top - s / 2) + 'px';
    btn.appendChild(rip);
    rip.addEventListener('animationend', function () { rip.remove(); });
  });

  /* Подсветка карточек за курсором */
  $$('.card').forEach(function (card) {
    card.addEventListener('pointermove', function (e) {
      var r = card.getBoundingClientRect();
      card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
      card.style.setProperty('--my', (e.clientY - r.top) + 'px');
    });
  });

  /* =========================================================
     РОУТЕР НА HISTORY API
     ========================================================= */
  var PAGES = {
    home: 'Главная',
    history: 'История браузера',
    canvas: 'Canvas и анимация',
    worker: 'Web Workers'
  };

  /* Что запускать/останавливать при входе на страницу и уходе с неё */
  var hooks = {
    home: { show: function () { CanvasLab.heroShow(); }, hide: function () { CanvasLab.heroHide(); } },
    canvas: { show: function () { CanvasLab.show(); }, hide: function () { CanvasLab.hide(); } },
    worker: { show: function () { Resp.start(); }, hide: function () { Resp.stop(); } },
    history: { show: function () { HistoryPage.render(); }, hide: function () {} }
  };

  var LOG_LABELS = {
    start: 'Старт · replaceState',
    reload: 'Перезагрузка страницы',
    push: 'pushState',
    back: 'popstate · назад',
    forward: 'popstate · вперёд',
    hash: 'Ручной ввод адреса',
    replace: 'replaceState'
  };

  function pageFromHash() {
    var m = /^#\/([\w-]+)/.exec(location.hash);
    return m && PAGES[m[1]] ? m[1] : 'home';
  }

  var Router = {
    current: null,
    idx: 0,      // позиция текущей записи в истории приложения
    maxIdx: 0,   // последняя доступная запись (для кнопки «Вперёд»)
    stack: [],   // какие страницы лежат на каждой позиции
    log: [],

    init: function () {
      if (!window.history || typeof history.pushState !== 'function') {
        toast('Браузер не поддерживает History API — навигация будет работать без истории', 'error');
      }
      this.log = store.get('navLog', []);
      var st = history.state;
      if (st && st.app === 'lab' && PAGES[st.page]) {
        // Страница перезагружена: восстанавливаем позицию из history.state
        this.idx = st.idx;
        this.maxIdx = Math.max(st.idx, store.get('navMax', 0));
        this.stack = store.get('navStack', []);
        this.stack[this.idx] = st.page;
        this.addLog('reload', st.page);
        this.render(st.page, 'none');
      } else {
        var page = pageFromHash();
        this.idx = 0; this.maxIdx = 0; this.stack = [page];
        history.replaceState(this.makeState(page), '', '#/' + page);
        this.addLog('start', page);
        this.render(page, 'none');
      }
      var self = this;
      window.addEventListener('popstate', function (e) { self.onPop(e); });
    },

    makeState: function (page, extra) {
      var s = { app: 'lab', page: page, idx: this.idx, title: PAGES[page], time: Date.now() };
      if (extra) for (var k in extra) s[k] = extra[k];
      return s;
    },

    navigate: function (page) {
      if (!PAGES[page]) { toast('Страница «' + page + '» не найдена', 'error'); return; }
      if (page === this.current) { toast('Вы уже на странице «' + PAGES[page] + '»', 'info'); return; }
      this.idx++;
      this.maxIdx = this.idx;           // новая запись обрезает «будущее»
      this.stack = this.stack.slice(0, this.idx);
      this.stack[this.idx] = page;
      try {
        history.pushState(this.makeState(page), '', '#/' + page);
      } catch (err) {
        toast(err.message, 'error', 'pushState не выполнен');
        this.idx--; this.maxIdx = this.idx;
        return;
      }
      this.addLog('push', page);
      this.render(page, 'forward');
    },

    onPop: function (e) {
      var st = e.state;
      if (st && st.app === 'lab' && PAGES[st.page]) {
        var dir = st.idx < this.idx ? 'back' : 'forward';
        this.idx = st.idx;
        this.stack[this.idx] = st.page;
        this.addLog(dir, st.page);
        this.render(st.page, dir);
      } else {
        // Адрес изменили вручную (#/canvas в строке браузера) — превращаем в полноценную запись
        var page = pageFromHash();
        this.idx++;
        this.maxIdx = this.idx;
        this.stack = this.stack.slice(0, this.idx);
        this.stack[this.idx] = page;
        history.replaceState(this.makeState(page), '', '#/' + page);
        if (location.hash.indexOf('#/' + page) !== 0 || !/^#\/[\w-]+$/.test(location.hash)) {
          toast('Неизвестный адрес — открыта страница «' + PAGES[page] + '»', 'warn');
        }
        this.addLog('hash', page);
        this.render(page, 'forward');
      }
    },

    back: function () {
      if (this.idx <= 0) { toast('Это первая страница в истории приложения — назад некуда', 'warn'); return; }
      history.back();
    },
    forward: function () {
      if (this.idx >= this.maxIdx) { toast('Вы на последней странице — вперёд некуда', 'warn'); return; }
      history.forward();
    },
    go: function (n) {
      var target = this.idx + n;
      if (target < 0 || target > this.maxIdx) {
        toast('history.go(' + (n > 0 ? '+' : '') + n + ') невозможен: доступны позиции 1…' + (this.maxIdx + 1) +
          ', сейчас ' + (this.idx + 1), 'error', 'Переход отклонён');
        return;
      }
      if (n === 0) return;
      history.go(n);
    },
    replaceMark: function () {
      var st = history.state || {};
      var marks = (st.marks || 0) + 1;
      try {
        history.replaceState(this.makeState(this.current, { marks: marks, note: 'Отметка №' + marks + ' в ' + clock(Date.now()) }), '', location.hash);
      } catch (err) { toast(err.message, 'error', 'replaceState не выполнен'); return; }
      this.addLog('replace', this.current, 'отметка №' + marks);
      HistoryPage.render(true);
      toast('Текущая запись изменена без создания новой — длина истории осталась прежней', 'success', 'replaceState выполнен');
    },

    addLog: function (type, page, extra) {
      this.log.unshift({ type: type, page: page, idx: this.idx, t: Date.now(), extra: extra || '' });
      if (this.log.length > 50) this.log.length = 50;
      store.set('navLog', this.log);
    },

    render: function (page, dir) {
      var prev = this.current;
      if (prev && prev !== page && hooks[prev]) hooks[prev].hide();

      $$('.page').forEach(function (p) {
        var on = p.dataset.page === page;
        p.classList.remove('from-left', 'from-right');
        if (on) {
          if (p.classList.contains('active') && dir === 'none') return;
          p.classList.remove('active');
          void p.offsetWidth; // перезапуск CSS-анимации
          p.classList.add('active');
          if (dir === 'back') p.classList.add('from-left');
          if (dir === 'forward') p.classList.add('from-right');
        } else {
          p.classList.remove('active');
        }
      });

      this.current = page;
      document.title = PAGES[page] + ' · HTML5 API Lab';
      $$('[data-nav]').forEach(function (a) {
        if (a.dataset.nav === page && a.parentElement.id === 'nav') a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      });
      movePill();
      store.set('navMax', this.maxIdx);
      store.set('navStack', this.stack);
      this.updateButtons();
      window.scrollTo({ top: 0, behavior: 'instant' });
      if (hooks[page]) hooks[page].show();
      HistoryPage.render();
    },

    updateButtons: function () {
      var canBack = this.idx > 0, canFwd = this.idx < this.maxIdx;
      $('#btnBack').disabled = !canBack;
      $('#btnForward').disabled = !canFwd;
      $('#hBack').disabled = !canBack;
      $('#hForward').disabled = !canFwd;
      $('#hGoBack2').disabled = this.idx < 2;
      $('#hGoFwd2').disabled = this.idx + 2 > this.maxIdx;
      $('#histPos').textContent = (this.idx + 1) + ' / ' + (this.maxIdx + 1);
    }
  };

  function movePill() {
    var a = $('#nav a[aria-current="page"]');
    var pill = $('#navPill');
    if (!a) { pill.style.width = '0'; return; }
    pill.style.width = a.offsetWidth + 'px';
    pill.style.transform = 'translateX(' + a.offsetLeft + 'px)';
    // На узких экранах меню прокручивается — показываем активный пункт
    var nav = $('#nav');
    if (nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: a.offsetLeft - (nav.clientWidth - a.offsetWidth) / 2, behavior: 'smooth' });
  }
  window.addEventListener('resize', movePill);

  /* Перехват кликов по навигации: вместо перезагрузки — pushState */
  document.addEventListener('click', function (e) {
    var el = e.target.closest && e.target.closest('[data-nav],[data-go]');
    if (!el) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return; // открытие в новой вкладке — как обычно
    e.preventDefault();
    Router.navigate(el.dataset.nav || el.dataset.go);
  });
  $$('.card[data-go]').forEach(function (c) {
    c.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); Router.navigate(c.dataset.go); } });
  });

  $('#btnBack').addEventListener('click', function () { Router.back(); });
  $('#btnForward').addEventListener('click', function () { Router.forward(); });

  /* =========================================================
     СТРАНИЦА «ИСТОРИЯ»
     ========================================================= */
  var HistoryPage = {
    init: function () {
      $('#hBack').addEventListener('click', function () { Router.back(); });
      $('#hForward').addEventListener('click', function () { Router.forward(); });
      $('#hGoBack2').addEventListener('click', function () { Router.go(-2); });
      $('#hGoFwd2').addEventListener('click', function () { Router.go(2); });
      $('#hReplace').addEventListener('click', function () { Router.replaceMark(); });
      $('#hRandom').addEventListener('click', function () {
        var others = Object.keys(PAGES).filter(function (p) { return p !== Router.current; });
        Router.navigate(others[(Math.random() * others.length) | 0]);
      });
      $('#hClearLog').addEventListener('click', function () {
        Router.log = []; store.set('navLog', []); HistoryPage.render();
        toast('Журнал событий очищен', 'success');
      });
      $('#hStack').addEventListener('click', function (e) {
        var li = e.target.closest('li[data-i]');
        if (!li) return;
        var n = +li.dataset.i - Router.idx;
        if (n === 0) { toast('Это текущая запись', 'info'); return; }
        Router.go(n);
      });
    },

    render: function (flashState) {
      if (Router.current !== 'history') return;
      $('#hUrl').textContent = location.hash || location.pathname;
      $('#hLen').textContent = history.length;
      $('#hIdx').textContent = (Router.idx + 1) + ' из ' + (Router.maxIdx + 1);
      var pre = $('#hState');
      pre.textContent = JSON.stringify(history.state, null, 2);
      if (flashState) { pre.classList.remove('flash'); void pre.offsetWidth; pre.classList.add('flash'); }

      var html = '';
      for (var i = Router.maxIdx; i >= 0; i--) {
        var p = Router.stack[i];
        var cls = i === Router.idx ? 'current' : (i < Router.idx ? 'past' : 'future');
        var tag = i === Router.idx ? 'вы здесь' : (i < Router.idx ? 'назад ' + (Router.idx - i) : 'вперёд ' + (i - Router.idx));
        html += '<li class="' + cls + '" data-i="' + i + '" style="animation-delay:' + ((Router.maxIdx - i) * 30) + 'ms">' +
          '<span class="ti-idx">' + (i + 1) + '</span>' +
          '<span class="ti-name">' + esc(p ? PAGES[p] : 'неизвестно') + '</span>' +
          '<span class="ti-tag">' + tag + '</span></li>';
      }
      $('#hStack').innerHTML = html;

      var log = Router.log;
      $('#hLog').innerHTML = log.length ? log.map(function (r) {
        return '<li><span class="l-time">' + clock(r.t) + '</span>' +
          '<span class="l-type t-' + r.type + '">' + esc(LOG_LABELS[r.type] || r.type) + '</span>' +
          '<span class="l-msg">' + esc(PAGES[r.page] || r.page) + ' · позиция ' + (r.idx + 1) + (r.extra ? ' · ' + esc(r.extra) : '') + '</span></li>';
      }).join('') : '<li class="empty">Событий пока нет — попробуйте переключить страницы</li>';
    }
  };

  /* =========================================================
     ИНДИКАТОР ОТЗЫВЧИВОСТИ ОСНОВНОГО ПОТОКА
     ========================================================= */
  var Resp = {
    raf: 0, x: 0, dir: 1, frames: 0, lastUpd: 0, maxLag: 0, winStart: 0,
    start: function () {
      if (this.raf || document.hidden) return;
      this.dot = $('#pulseDot');
      this.track = $('#pulseTrack');
      this.last = this.lastUpd = this.winStart = performance.now();
      this.frames = 0; this.maxLag = 0;
      this.raf = requestAnimationFrame(this.loop);
    },
    stop: function () { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; },
    loop: function (now) {
      var s = Resp;
      var dt = now - s.last; s.last = now;
      if (dt > s.maxLag) s.maxLag = dt;
      s.frames++;
      // Движение туда-обратно, скорость — 0.7 ширины в секунду
      s.x += s.dir * Math.min(dt, 50) / 1000 * 0.7;
      if (s.x > 1) { s.x = 1; s.dir = -1; } else if (s.x < 0) { s.x = 0; s.dir = 1; }
      var w = s.track.clientWidth - 28 - 16;
      s.dot.style.transform = 'translateX(' + (8 + s.x * w).toFixed(1) + 'px)';

      if (now - s.lastUpd >= 500) {
        var fps = Math.round(s.frames * 1000 / (now - s.lastUpd));
        var lag = Math.round(s.maxLag);
        var fpsEl = $('#rFps'), lagEl = $('#rLag'), stEl = $('#rState');
        fpsEl.textContent = fps;
        lagEl.textContent = lag + ' мс';
        lagEl.className = lag > 100 ? 'bad' : 'good';
        fpsEl.className = fps < 30 ? 'bad' : 'good';
        stEl.textContent = lag > 250 ? 'Блокировка' : (lag > 100 ? 'Подтормаживает' : 'Отзывчиво');
        stEl.className = lag > 100 ? 'bad' : 'good';
        s.track.classList.toggle('frozen', lag > 250);
        s.frames = 0; s.lastUpd = now;
        if (now - s.winStart > 2000) { s.maxLag = 0; s.winStart = now; }
      }
      s.raf = requestAnimationFrame(s.loop);
    }
  };
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) Resp.stop();
    else if (Router.current === 'worker') Resp.start();
  });

  /* =========================================================
     WEB WORKER
     ========================================================= */
  var TASKS = {
    primes: {
      name: 'Простые числа',
      fields: { n: { min: 2, max: 50000000, label: 'N' } },
      describe: function (p) { return 'N = ' + fmt(p.n); }
    },
    fib: {
      name: 'Фибоначчи',
      fields: { n: { min: 1, max: 300000, label: 'N' } },
      describe: function (p) { return 'N = ' + fmt(p.n); }
    },
    pi: {
      name: 'π Монте-Карло',
      fields: { n: { min: 1000, max: 500000000, label: 'Количество точек' } },
      describe: function (p) { return fmt(p.n) + ' точек'; }
    },
    mandelbrot: {
      name: 'Мандельброт',
      fields: {
        width: { min: 100, max: 2400, label: 'Ширина' },
        height: { min: 100, max: 1600, label: 'Высота' },
        maxIter: { min: 10, max: 10000, label: 'Итерации' }
      },
      describe: function (p) { return p.width + '×' + p.height + ', ' + fmt(p.maxIter) + ' ит., ×' + Math.round(3.4 / p.scale); }
    },
    crash: { name: 'Тест ошибки', fields: {}, describe: function () { return '—'; } }
  };

  var PRESETS = {
    full: { cx: -0.6, cy: 0, scale: 3.4 },
    seahorse: { cx: -0.7453, cy: 0.1127, scale: 0.012 },
    spiral: { cx: -0.761574, cy: -0.0847596, scale: 0.0046 },
    elephant: { cx: 0.2825, cy: 0.0103, scale: 0.018 }
  };

  /* Задачи для запуска в основном потоке (тот же код, что и в воркере) */
  var mainTasks = workerCore({});

  var WorkerCtl = {
    w: null,
    mode: '',
    ready: false,
    busy: null,
    seq: 0,
    runNo: 0,
    task: 'primes',
    view: Object.assign({}, PRESETS.full),
    elapsedRaf: 0,

    init: function () {
      var self = this;
      this.createWorker();

      $$('#taskSeg .seg').forEach(function (b) {
        b.addEventListener('click', function () { self.selectTask(b.dataset.task); });
      });
      window.addEventListener('resize', function () { self.moveSegInk(); });

      // Форматирование чисел с пробелами и снятие ошибки при вводе
      $$('#taskForm input.input').forEach(function (inp) {
        inp.addEventListener('input', function () { self.clearFieldError(inp); });
        inp.addEventListener('blur', function () {
          var v = self.parseNum(inp.value);
          if (Number.isInteger(v)) inp.value = fmt(v);
        });
      });
      $('#taskForm').addEventListener('submit', function (e) { e.preventDefault(); self.start(false); });
      $('#taskForm').addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); self.start(false); }
      });

      $('#f-m-preset').addEventListener('change', function (e) {
        if (PRESETS[e.target.value]) self.view = Object.assign({}, PRESETS[e.target.value]);
      });

      $('#wRun').addEventListener('click', function () { self.start(false); });
      $('#wRunMain').addEventListener('click', function () { self.start(true); });
      $('#wStop').addEventListener('click', function () { self.stop(); });
      $('#wCrash').addEventListener('click', function () { self.run('crash', {}); });
      $('#wClearRuns').addEventListener('click', function () {
        $('#wRuns').innerHTML = '<tr class="empty-row"><td colspan="6">Пока нет запусков</td></tr>';
        self.runNo = 0;
        toast('История запусков очищена', 'success');
      });

      // Приближение фрактала кликом
      var mc = $('#mandelCanvas');
      mc.addEventListener('click', function (e) { self.zoom(e, 1 / 2.5); });
      mc.addEventListener('contextmenu', function (e) { e.preventDefault(); self.zoom(e, 2.5); });
    },

    /* --- Создание воркера с запасным вариантом через Blob --- */
    createWorker: function () {
      if (typeof Worker === 'undefined') {
        this.mode = 'none';
        this.updateMode();
        toast('Браузер не поддерживает Web Workers — доступен только запуск в основном потоке', 'error');
        $('#wRun').disabled = true;
        return;
      }
      try {
        this.w = new Worker('js/worker.js');
        this.mode = 'file';
      } catch (err) {
        // Chrome при открытии через file:// запрещает загрузку воркера из файла
        this.createBlobWorker();
        return;
      }
      this.attach();
    },

    createBlobWorker: function () {
      try {
        var src = '(' + workerCore.toString() + ')(self);';
        var url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
        this.w = new Worker(url);
        this.mode = 'blob';
        this.attach();
        // Если задача ушла в несостоявшийся воркер — отправляем её повторно
        if (this.busy) this.w.postMessage({ id: this.busy.id, type: this.busy.type, params: this.busy.params });
      } catch (err) {
        this.mode = 'none';
        this.updateMode();
        toast(err.message, 'error', 'Не удалось создать Web Worker');
      }
    },

    attach: function () {
      var self = this;
      this.ready = false;
      this.w.onmessage = function (e) { self.onMessage(e.data); };
      this.w.onerror = function (e) { self.onError(e); };
      this.w.onmessageerror = function () { self.fail('Не удалось прочитать сообщение от воркера'); };
      this.updateMode();
    },

    updateMode: function () {
      var t = {
        file: 'Воркер: <b>js/worker.js</b>',
        blob: 'Воркер: <b>встроенный (Blob)</b> — страница открыта как файл, браузер не разрешил загрузить worker.js напрямую',
        none: 'Воркер: <b>недоступен</b>'
      }[this.mode] || 'Воркер: инициализация…';
      $('#wMode').innerHTML = t + (this.ready ? ' · <span style="color:var(--success)">готов</span>' : (this.mode === 'none' ? '' : ' · загрузка…'));
    },

    onMessage: function (d) {
      if (!d) return;
      if (d.kind === 'ready') { this.ready = true; this.updateMode(); return; }
      if (!this.busy || d.id !== this.busy.id) return; // ответ от отменённой задачи
      if (d.kind === 'progress') this.setProgress(d.value);
      else if (d.kind === 'result') this.finish(d.result, d.time, 'worker');
      else if (d.kind === 'error') this.fail(d.message);
    },

    onError: function (e) {
      if (e.preventDefault) e.preventDefault();
      if (!this.ready && this.mode === 'file') {
        // worker.js не загрузился (например, file:// в Firefox/Chrome) — пробуем Blob
        try { this.w.terminate(); } catch (_) { /* уже остановлен */ }
        this.createBlobWorker();
        return;
      }
      var where = e.filename ? ' (' + String(e.filename).split('/').pop() + ':' + e.lineno + ')' : '';
      this.fail((e.message || 'Неизвестная ошибка в воркере') + where);
      this.restart();
    },

    restart: function () {
      try { if (this.w) this.w.terminate(); } catch (_) { /* уже остановлен */ }
      this.w = null;
      if (this.mode === 'blob') this.createBlobWorker(); else this.createWorker();
    },

    /* --- Выбор задачи --- */
    selectTask: function (t) {
      this.task = t;
      $$('#taskSeg .seg').forEach(function (b) { b.classList.toggle('active', b.dataset.task === t); });
      $$('#taskForm .fields').forEach(function (f) { f.classList.toggle('active', f.dataset.for === t); });
      this.moveSegInk();
    },
    moveSegInk: function () {
      var a = $('#taskSeg .seg.active'), ink = $('#segInk');
      if (!a || !a.offsetWidth) return;
      ink.style.width = a.offsetWidth + 'px';
      ink.style.transform = 'translateX(' + a.offsetLeft + 'px)';
    },

    /* --- Проверка ввода --- */
    parseNum: function (s) {
      s = String(s).replace(/[\s _]/g, '').replace(',', '.');
      if (!/^-?\d+(\.\d+)?(e\d+)?$/i.test(s)) return NaN;
      return Number(s);
    },
    setFieldError: function (inp, msg) {
      inp.classList.remove('invalid'); void inp.offsetWidth; inp.classList.add('invalid');
      inp.setAttribute('aria-invalid', 'true');
      var err = inp.parentElement.querySelector('.field-err');
      if (err) err.textContent = msg;
    },
    clearFieldError: function (inp) {
      inp.classList.remove('invalid');
      inp.removeAttribute('aria-invalid');
      var err = inp.parentElement.querySelector('.field-err');
      if (err) err.textContent = '';
    },
    readParams: function (task) {
      var spec = TASKS[task].fields, params = {}, errors = [], self = this;
      Object.keys(spec).forEach(function (key) {
        var inp = $('#taskForm input[data-task="' + task + '"][data-key="' + key + '"]');
        var f = spec[key];
        var v = self.parseNum(inp.value);
        var msg = null;
        if (inp.value.trim() === '') msg = 'Поле не может быть пустым';
        else if (isNaN(v)) msg = 'Введите число (цифры, можно с пробелами)';
        else if (!Number.isInteger(v)) msg = 'Нужно целое число';
        else if (v < f.min || v > f.max) msg = 'Допустимо от ' + fmt(f.min) + ' до ' + fmt(f.max);
        if (msg) { self.setFieldError(inp, msg); errors.push(f.label + ': ' + msg); }
        else { self.clearFieldError(inp); params[key] = v; }
      });
      if (errors.length) {
        toast(errors.join('; '), 'error', 'Проверьте введённые данные');
        return null;
      }
      if (task === 'mandelbrot') {
        params.cx = this.view.cx; params.cy = this.view.cy; params.scale = this.view.scale;
      }
      return params;
    },

    start: function (onMain) {
      var params = this.readParams(this.task);
      if (!params) return;
      if (onMain) this.runMain(this.task, params);
      else this.run(this.task, params);
    },

    /* --- Запуск в воркере --- */
    run: function (type, params) {
      if (this.busy) { toast('Дождитесь окончания текущей задачи или остановите её', 'warn', 'Воркер занят'); return; }
      if (!this.w) { toast('Воркер недоступен', 'error'); return; }
      var id = ++this.seq;
      this.busy = { id: id, type: type, params: params, t0: performance.now(), where: 'worker' };
      this.setRunning(true, 'Воркер считает: ' + TASKS[type].name);
      try {
        this.w.postMessage({ id: id, type: type, params: params });
      } catch (err) {
        this.fail('Не удалось отправить задачу: ' + err.message);
      }
    },

    /* --- Запуск в основном потоке (для сравнения) --- */
    runMain: function (type, params) {
      if (this.busy) { toast('Дождитесь окончания текущей задачи или остановите её', 'warn'); return; }
      var self = this;
      this.busy = { id: ++this.seq, type: type, params: params, t0: 0, where: 'main' };
      this.setRunning(true, 'Основной поток занят — страница не отвечает…', true);
      $('#wStop').disabled = true;
      // Даём браузеру отрисовать статус перед блокировкой
      requestAnimationFrame(function () {
        setTimeout(function () {
          var t0 = performance.now();
          try {
            var res = mainTasks[type](params, function () {});
            var time = performance.now() - t0;
            self.finish(res, time, 'main');
            toast('Пока шёл расчёт, анимации и ввод не работали ' + fmtMs(time) + '. В воркере такого нет.', 'warn', 'Основной поток был заблокирован');
          } catch (err) {
            self.fail(err.message);
          }
        }, 30);
      });
    },

    stop: function () {
      if (!this.busy || this.busy.where !== 'worker') return;
      var b = this.busy;
      this.w.terminate();     // мгновенная остановка потока
      this.w = null;
      this.busy = null;
      this.setRunning(false);
      this.setStatus('idle', 'Остановлено пользователем');
      $('#wProgress').className = 'progress';
      this.addRun(b, performance.now() - b.t0, 'stop');
      toast('Задача «' + TASKS[b.type].name + '» прервана через worker.terminate(). Создан новый воркер.', 'info', 'Остановлено');
      if (this.mode === 'blob') this.createBlobWorker(); else this.createWorker();
    },

    /* --- Состояние интерфейса --- */
    setRunning: function (on, text, blocked) {
      $('#wRun').disabled = on || !this.w;
      $('#wRunMain').disabled = on;
      $('#wCrash').disabled = on;
      $('#wStop').disabled = !on;
      var pr = $('#wProgress');
      if (on) {
        pr.className = 'progress running';
        $('#wBar').style.transform = blocked ? 'scaleX(1)' : 'scaleX(0)';
        this.setStatus(blocked ? 'blocked' : 'running', text);
        if (!blocked) this.tickElapsed();
      } else {
        cancelAnimationFrame(this.elapsedRaf);
      }
    },
    tickElapsed: function () {
      var self = this;
      cancelAnimationFrame(this.elapsedRaf);
      var tick = function () {
        if (!self.busy || self.busy.where !== 'worker') return;
        $('#wElapsed').textContent = fmtMs(performance.now() - self.busy.t0);
        self.elapsedRaf = requestAnimationFrame(tick);
      };
      tick();
    },
    setProgress: function (p) {
      $('#wBar').style.transform = 'scaleX(' + p + ')';
      var s = $('#wStatus span');
      s.textContent = 'Воркер считает: ' + TASKS[this.busy.type].name + ' — ' + Math.round(p * 100) + '%';
    },
    setStatus: function (cls, text) {
      var st = $('#wStatus');
      st.className = 'status ' + cls;
      st.querySelector('span').textContent = text;
    },

    finish: function (res, time, where) {
      var b = this.busy;
      this.busy = null;
      this.setRunning(false);
      $('#wProgress').className = 'progress done';
      $('#wBar').style.transform = 'scaleX(1)';
      $('#wElapsed').textContent = fmtMs(time);
      this.setStatus('done', 'Готово' + (where === 'worker' ? ' (воркер)' : ' (основной поток)'));
      this.showResult(b.type, res, time, where);
      this.addRun(b, time, 'ok', where);
      if (where === 'worker') {
        toast('«' + TASKS[b.type].name + '» посчитано за ' + fmtMs(time) + ', интерфейс всё это время работал', 'success', 'Воркер завершил работу');
      }
    },

    fail: function (message) {
      var b = this.busy;
      this.busy = null;
      this.setRunning(false);
      $('#wProgress').className = 'progress error';
      this.setStatus('error', 'Ошибка');
      $('#wElapsed').textContent = b && b.t0 ? fmtMs(performance.now() - b.t0) : '—';
      var where = b ? b.where : 'worker';
      toast(message, 'error', where === 'worker' ? 'Ошибка в воркере' : 'Ошибка вычисления');
      if (b) this.addRun(b, b.t0 ? performance.now() - b.t0 : 0, 'err', where, message);
      var box = $('#wResult');
      box.className = 'result';
      box.innerHTML = '<div class="r-card" style="border-color:rgba(248,113,113,.4)"><span>Ошибка</span><b style="font-size:15px;color:#fca5a5">' + esc(message) + '</b></div>';
    },

    /* --- Вывод результатов --- */
    showResult: function (type, r, time, where) {
      var box = $('#wResult');
      box.className = 'result';
      var card = function (label, value, hl, i) {
        return '<div class="r-card' + (hl ? ' hl' : '') + '" style="--i:' + i + '"><span>' + label + '</span><b>' + value + '</b></div>';
      };
      var whereTxt = where === 'worker' ? 'Web Worker' : 'Основной поток';
      var html = '';
      $('#mandelWrap').hidden = type !== 'mandelbrot';

      if (type === 'primes') {
        html = '<div class="result-grid">' +
          card('Простых чисел до ' + fmt(r.n), fmt(r.count), true, 0) +
          card('Наибольшее', fmt(r.largest), false, 1) +
          card('Плотность', (r.density * 100).toFixed(3).replace('.', ',') + '%', false, 2) +
          card('Время · ' + whereTxt, fmtMs(time), false, 3) + '</div>' +
          '<div class="r-block"><span>Первые 20</span><div class="chips">' + r.first.map(function (x) { return '<span class="chip">' + x + '</span>'; }).join('') + '</div></div>' +
          '<div class="r-block"><span>Последние 10</span><div class="chips">' + r.last.map(function (x) { return '<span class="chip">' + fmt(x) + '</span>'; }).join('') + '</div></div>';
      } else if (type === 'fib') {
        html = '<div class="result-grid">' +
          card('F(' + fmt(r.n) + ') содержит цифр', fmt(r.digits), true, 0) +
          card('Время · ' + whereTxt, fmtMs(time), false, 1) + '</div>' +
          '<div class="r-block"><span>Значение</span><div class="digits">' +
          (r.full ? esc(r.full) : esc(r.head) + '<i> … ещё ' + fmt(r.digits - 80) + ' цифр … </i>' + esc(r.tail)) +
          '</div></div>';
      } else if (type === 'pi') {
        html = '<div class="result-grid">' +
          card('π ≈', r.pi.toFixed(8).replace('.', ','), true, 0) +
          card('Отклонение от Math.PI', r.error.toExponential(2), false, 1) +
          card('Попало в круг', fmt(r.inside) + ' из ' + fmt(r.n), false, 2) +
          card('Время · ' + whereTxt, fmtMs(time), false, 3) + '</div>';
      } else if (type === 'mandelbrot') {
        html = '<div class="result-grid">' +
          card('Изображение', r.width + ' × ' + r.height, true, 0) +
          card('Пикселей', fmt(r.width * r.height), false, 1) +
          card('Увеличение', '×' + fmt(Math.round(3.4 / r.scale)), false, 2) +
          card('Время · ' + whereTxt, fmtMs(time), false, 3) + '</div>';
        this.drawMandel(r);
      }
      box.innerHTML = html;
    },

    drawMandel: function (r) {
      try {
        var c = $('#mandelCanvas');
        c.width = r.width; c.height = r.height;
        var img = new ImageData(new Uint8ClampedArray(r.buffer), r.width, r.height);
        c.getContext('2d').putImageData(img, 0, 0);
        this.lastMandel = r;
      } catch (err) {
        toast(err.message, 'error', 'Не удалось вывести изображение');
      }
    },

    zoom: function (e, factor) {
      if (!this.lastMandel) return;
      if (this.busy) { toast('Дождитесь окончания расчёта', 'warn'); return; }
      var r = this.lastMandel, c = $('#mandelCanvas'), rect = c.getBoundingClientRect();
      var px = (e.clientX - rect.left) / rect.width * r.width;
      var py = (e.clientY - rect.top) / rect.height * r.height;
      var pxSize = r.scale / r.width;
      var cx = r.cx - r.scale / 2 + px * pxSize;
      var cy = r.cy - (pxSize * r.height) / 2 + py * pxSize;
      var scale = Math.min(4, r.scale * factor);
      if (scale < 1e-13) { toast('Достигнут предел точности чисел с плавающей точкой', 'warn'); return; }
      this.view = { cx: cx, cy: cy, scale: scale };
      $('#f-m-preset').value = 'custom';
      if (this.task !== 'mandelbrot') this.selectTask('mandelbrot');
      this.start(false);
    },

    addRun: function (b, time, status, where, message) {
      var tbody = $('#wRuns');
      var empty = tbody.querySelector('.empty-row');
      if (empty) empty.remove();
      this.runNo++;
      var st = { ok: '<span class="pill ok">успех</span>', err: '<span class="pill err" title="' + esc(message || '') + '">ошибка</span>', stop: '<span class="pill stop">остановлено</span>' }[status];
      var wh = (where || b.where) === 'main' ? '<span class="pill main">основной поток</span>' : '<span class="pill worker">воркер</span>';
      var tr = document.createElement('tr');
      tr.innerHTML = '<td class="mono">' + this.runNo + '</td><td>' + esc(TASKS[b.type].name) + '</td>' +
        '<td class="mono">' + esc(TASKS[b.type].describe(b.params)) + '</td><td>' + wh + '</td>' +
        '<td class="mono">' + fmtMs(time) + '</td><td>' + st + '</td>';
      tbody.insertBefore(tr, tbody.firstChild);
      while (tbody.children.length > 12) tbody.lastElementChild.remove();
    }
  };

  /* =========================================================
     ЗАПУСК
     ========================================================= */
  function boot() {
    CanvasLab.init();
    HistoryPage.init();
    WorkerCtl.init();
    Router.init();
    // Шрифты подгрузились — пересчитываем позиции «пилюль»
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { movePill(); WorkerCtl.moveSegInk(); });
    var obs = new MutationObserver(function () { if (Router.current === 'worker') WorkerCtl.moveSegInk(); });
    obs.observe($('#page-worker'), { attributes: true, attributeFilter: ['class'] });
  }

  try { boot(); }
  catch (err) {
    console.error(err);
    toast(err.message, 'error', 'Ошибка запуска приложения');
  }
})();
