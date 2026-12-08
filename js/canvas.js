/**
 * Canvas API + requestAnimationFrame
 *  - Draw: интерактивное рисование (кисть, ластик, фигуры, отмена, PNG)
 *  - Anim: физическая анимация шаров (гравитация, столкновения, магнит)
 *  - Hero: декоративное «созвездие» на главной
 *
 * Оптимизации:
 *  - все циклы анимации работают только когда их видно (страница/вкладка активна,
 *    документ не скрыт — событие visibilitychange);
 *  - шаг физики считается по реальному времени кадра (delta time);
 *  - столкновения ищутся через равномерную сетку (spatial hash), а не перебором всех пар;
 *  - шары рисуются готовыми спрайтами из offscreen-холстов вместо градиента на каждый кадр;
 *  - HUD обновляется 2 раза в секунду, а не каждый кадр;
 *  - холсты учитывают devicePixelRatio (чётко на Retina), но не больше 2×.
 */
(function () {
  'use strict';

  var TAU = Math.PI * 2;
  var getDPR = function () { return Math.min(window.devicePixelRatio || 1, 2); };
  var $ = function (id) { return document.getElementById(id); };
  var notify = function (msg, type, title) { if (window.toast) window.toast(msg, type, title); };

  /* Обновление заливки ползунка (CSS-переменная --p) */
  function paintRange(input) {
    var min = +input.min || 0, max = +input.max || 100;
    input.style.setProperty('--p', ((input.value - min) / (max - min)) * 100 + '%');
  }

  /* =========================================================
     РИСОВАНИЕ
     ========================================================= */
  var Draw = {
    tool: 'brush',
    color: '#8b5cf6',
    size: 6,
    fill: false,
    bg: '#0f1222',
    undoStack: [],
    redoStack: [],
    maxHistory: 30,
    drawing: false,
    ready: false,

    init: function () {
      var self = this;
      this.c = $('drawCanvas');
      this.wrap = $('drawWrap');
      this.cursor = $('brushCursor');
      this.ctx = this.c.getContext('2d', { willReadFrequently: true });
      if (!this.ctx) { notify('Canvas 2D не поддерживается этим браузером', 'error'); return; }

      // Инструменты
      document.querySelectorAll('#tools .tool').forEach(function (b) {
        b.addEventListener('click', function () { self.setTool(b.dataset.tool); });
      });
      // Палитра
      document.querySelectorAll('#swatches .swatch').forEach(function (s) {
        s.addEventListener('click', function () { self.setColor(s.dataset.color); });
      });
      $('dColor').addEventListener('input', function (e) { self.setColor(e.target.value, true); });
      // Размер
      var size = $('dSize');
      paintRange(size);
      size.addEventListener('input', function () {
        self.size = +size.value; $('dSizeOut').textContent = size.value; paintRange(size); self.updateCursorSize();
      });
      $('dFill').addEventListener('change', function (e) { self.fill = e.target.checked; });
      // Действия
      $('dUndo').addEventListener('click', function () { self.undo(); });
      $('dRedo').addEventListener('click', function () { self.redo(); });
      $('dClear').addEventListener('click', function () { self.clear(); });
      $('dSave').addEventListener('click', function () { self.save(); });

      // Pointer Events — мышь, перо и палец одним API
      this.c.addEventListener('pointerdown', function (e) { self.down(e); });
      this.c.addEventListener('pointermove', function (e) { self.move(e); });
      this.c.addEventListener('pointerup', function (e) { self.up(e); });
      this.c.addEventListener('pointercancel', function (e) { self.up(e); });
      this.c.addEventListener('pointerleave', function () { self.cursor.style.opacity = ''; });

      // Горячие клавиши
      window.addEventListener('keydown', function (e) { self.keys(e); });

      // Холст подстраивается под размер контейнера с сохранением рисунка
      if ('ResizeObserver' in window) new ResizeObserver(function () { self.resize(); }).observe(this.wrap);
      else window.addEventListener('resize', function () { self.resize(); });

      this.updateButtons();
      this.updateCursorSize();
    },

    resize: function () {
      var r = this.wrap.getBoundingClientRect();
      if (!r.width || !r.height) return; // вкладка скрыта
      var dpr = getDPR();
      var W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
      if (W === this.c.width && H === this.c.height && this.ready) return;

      var tmp = null;
      if (this.ready) {
        tmp = document.createElement('canvas');
        tmp.width = this.c.width; tmp.height = this.c.height;
        tmp.getContext('2d').drawImage(this.c, 0, 0);
      }
      this.c.width = W; this.c.height = H;
      this.dpr = dpr;
      var ctx = this.ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = this.bg;
      ctx.fillRect(0, 0, W, H);
      if (tmp) ctx.drawImage(tmp, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (!this.ready) { this.ready = true; this.drawWelcome(); }
    },

    drawWelcome: function () {
      var ctx = this.ctx, w = this.c.width / this.dpr, h = this.c.height / this.dpr;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.font = '700 ' + Math.max(22, Math.min(46, w / 16)) + 'px Manrope, sans-serif';
      ctx.fillText('Рисуйте здесь', w / 2, h / 2);
      ctx.restore();
    },

    pos: function (e) {
      var r = this.c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    },

    setTool: function (t) {
      this.tool = t;
      document.querySelectorAll('#tools .tool').forEach(function (b) { b.classList.toggle('active', b.dataset.tool === t); });
      this.updateCursorSize();
    },

    setColor: function (c, fromPicker) {
      this.color = c;
      if (!fromPicker) $('dColor').value = c;
      document.querySelectorAll('#swatches .swatch').forEach(function (s) {
        s.classList.toggle('active', !fromPicker && s.dataset.color === c);
      });
      if (this.tool === 'eraser') this.setTool('brush');
    },

    updateCursorSize: function () {
      var s = Math.max(6, this.tool === 'eraser' ? this.size * 2 : this.size);
      this.cursor.style.width = s + 'px';
      this.cursor.style.height = s + 'px';
      this.cursor.style.borderRadius = '50%';
    },

    snapshot: function () {
      return this.ctx.getImageData(0, 0, this.c.width, this.c.height);
    },
    restore: function (img) { this.ctx.putImageData(img, 0, 0); },

    pushUndo: function () {
      this.undoStack.push(this.snapshot());
      if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
      this.redoStack.length = 0;
      this.updateButtons();
    },

    updateButtons: function () {
      $('dUndo').disabled = this.undoStack.length === 0;
      $('dRedo').disabled = this.redoStack.length === 0;
    },

    strokeStyle: function () { return this.tool === 'eraser' ? this.bg : this.color; },
    lineWidth: function () { return this.tool === 'eraser' ? this.size * 2 : this.size; },

    down: function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (!this.ready) this.resize();
      e.preventDefault();
      try { this.c.setPointerCapture(e.pointerId); } catch (_) { /* не критично */ }
      this.drawing = true;
      this.pushUndo();
      this.start = this.pos(e);
      this.pts = [this.start];
      var ctx = this.ctx;
      if (this.tool === 'brush' || this.tool === 'eraser') {
        // Точка при одиночном клике
        ctx.fillStyle = this.strokeStyle();
        ctx.beginPath();
        ctx.arc(this.start.x, this.start.y, this.lineWidth() / 2, 0, TAU);
        ctx.fill();
      } else {
        this.base = this.snapshot(); // для предпросмотра фигуры
      }
    },

    move: function (e) {
      var p = this.pos(e);
      // Кастомный курсор-кисть
      this.cursor.style.transform = 'translate(' + (p.x - this.cursor.offsetWidth / 2) + 'px,' + (p.y - this.cursor.offsetHeight / 2) + 'px)';
      if (!this.drawing) return;

      var ctx = this.ctx;
      if (this.tool === 'brush' || this.tool === 'eraser') {
        // getCoalescedEvents даёт все промежуточные точки — линия получается гладкой
        var evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        if (!evs.length) evs = [e];
        ctx.strokeStyle = this.strokeStyle();
        ctx.lineWidth = this.lineWidth();
        for (var i = 0; i < evs.length; i++) {
          this.pts.push(this.pos(evs[i]));
          var n = this.pts.length;
          if (n < 3) {
            ctx.beginPath();
            ctx.moveTo(this.pts[0].x, this.pts[0].y);
            ctx.lineTo(this.pts[n - 1].x, this.pts[n - 1].y);
            ctx.stroke();
          } else {
            // Сглаживание: квадратичная кривая через середины отрезков
            var a = this.pts[n - 3], b = this.pts[n - 2], c = this.pts[n - 1];
            ctx.beginPath();
            ctx.moveTo((a.x + b.x) / 2, (a.y + b.y) / 2);
            ctx.quadraticCurveTo(b.x, b.y, (b.x + c.x) / 2, (b.y + c.y) / 2);
            ctx.stroke();
          }
        }
        if (this.pts.length > 64) this.pts = this.pts.slice(-3);
      } else {
        this.restore(this.base);
        this.drawShape(this.start, p, e.shiftKey);
      }
    },

    drawShape: function (a, b, proportional) {
      var ctx = this.ctx;
      var dx = b.x - a.x, dy = b.y - a.y;
      ctx.lineWidth = this.size;
      ctx.strokeStyle = this.color;
      ctx.fillStyle = this.color;
      ctx.beginPath();
      if (this.tool === 'line') {
        if (proportional) { // привязка к 45°
          var ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          var len = Math.hypot(dx, dy);
          dx = Math.cos(ang) * len; dy = Math.sin(ang) * len;
        }
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(a.x + dx, a.y + dy);
        ctx.stroke();
        return;
      }
      if (proportional) {
        var m = Math.max(Math.abs(dx), Math.abs(dy));
        dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m;
      }
      var x = Math.min(a.x, a.x + dx), y = Math.min(a.y, a.y + dy);
      var w = Math.abs(dx), h = Math.abs(dy);
      if (this.tool === 'rect') ctx.rect(x, y, w, h);
      else ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, TAU);
      if (this.fill) { ctx.globalAlpha = 0.35; ctx.fill(); ctx.globalAlpha = 1; }
      ctx.stroke();
    },

    up: function (e) {
      if (!this.drawing) return;
      this.drawing = false;
      this.base = null;
      try { this.c.releasePointerCapture(e.pointerId); } catch (_) { /* не критично */ }
    },

    undo: function () {
      if (!this.undoStack.length) { notify('Нечего отменять', 'info'); return; }
      this.redoStack.push(this.snapshot());
      this.restore(this.undoStack.pop());
      this.updateButtons();
    },
    redo: function () {
      if (!this.redoStack.length) { notify('Нечего повторять', 'info'); return; }
      this.undoStack.push(this.snapshot());
      this.restore(this.redoStack.pop());
      this.updateButtons();
    },

    clear: function () {
      if (!this.ready) return;
      this.pushUndo();
      var ctx = this.ctx;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = this.bg;
      ctx.fillRect(0, 0, this.c.width, this.c.height);
      ctx.restore();
      notify('Холст очищен. Отменить можно через Ctrl+Z', 'success');
    },

    save: function () {
      try {
        this.c.toBlob(function (blob) {
          if (!blob) { notify('Не удалось сформировать изображение', 'error', 'Ошибка сохранения'); return; }
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'risunok-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.png';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
          notify('Файл ' + a.download + ' (' + Math.round(blob.size / 1024) + ' КБ)', 'success', 'Рисунок сохранён');
        }, 'image/png');
      } catch (err) {
        notify(err.message, 'error', 'Ошибка сохранения');
      }
    },

    keys: function (e) {
      if (!CanvasLab.isDrawVisible()) return;
      var tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      var k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'я')) { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
      if ((e.ctrlKey || e.metaKey) && (k === 'y' || k === 'н')) { e.preventDefault(); this.redo(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var map = { b: 'brush', 'и': 'brush', e: 'eraser', 'у': 'eraser', l: 'line', 'д': 'line', r: 'rect', 'к': 'rect', c: 'ellipse', 'с': 'ellipse' };
      if (map[k]) this.setTool(map[k]);
    }
  };

  /* =========================================================
     АНИМАЦИЯ (физика шаров)
     ========================================================= */
  var Anim = {
    balls: [],
    raf: 0,
    active: false,   // вкладка «Анимация» открыта
    playing: true,   // не нажата пауза
    settings: { gravity: true, collide: true, trails: true, speed: 1 },
    mouse: { x: 0, y: 0, down: false, moved: false, t: 0, attract: false },
    stats: { frames: 0, acc: 0, last: 0, checks: 0 },
    W: 0, H: 0, MAX: 600, MAX_R: 16,

    init: function () {
      var self = this;
      this.c = $('animCanvas');
      this.wrap = $('animWrap');
      this.ctx = this.c.getContext('2d', { alpha: false });
      this.buildSprites();

      var count = $('aCount'), speed = $('aSpeed');
      paintRange(count); paintRange(speed);
      count.addEventListener('input', function () {
        self.setCount(+count.value); $('aCountOut').textContent = count.value; paintRange(count);
      });
      speed.addEventListener('input', function () {
        self.settings.speed = +speed.value; $('aSpeedOut').textContent = (+speed.value).toFixed(1) + '×'; paintRange(speed);
      });
      $('aGravity').addEventListener('change', function (e) { self.settings.gravity = e.target.checked; });
      $('aCollide').addEventListener('change', function (e) { self.settings.collide = e.target.checked; });
      $('aTrails').addEventListener('change', function (e) { self.settings.trails = e.target.checked; });
      $('aToggle').addEventListener('click', function () { self.togglePlay(); });
      $('aShake').addEventListener('click', function () { self.shake(); });
      $('aReset').addEventListener('click', function () { self.reset(); });

      this.c.addEventListener('pointerdown', function (e) { self.pDown(e); });
      this.c.addEventListener('pointermove', function (e) { self.pMove(e); });
      this.c.addEventListener('pointerup', function (e) { self.pUp(e); });
      this.c.addEventListener('pointercancel', function () { self.mouse.down = false; self.mouse.attract = false; });
      this.c.addEventListener('contextmenu', function (e) { e.preventDefault(); });

      if ('ResizeObserver' in window) new ResizeObserver(function () { self.resize(); }).observe(this.wrap);
      else window.addEventListener('resize', function () { self.resize(); });
    },

    /* Спрайты шаров заранее: 24 оттенка, светящийся градиент */
    buildSprites: function () {
      this.sprites = [];
      var S = 64;
      for (var i = 0; i < 24; i++) {
        var hue = 190 + i * 7.5; // от бирюзового к фиолетовому и розовому
        var cv = document.createElement('canvas');
        cv.width = cv.height = S * 2;
        var g = cv.getContext('2d');
        var grad = g.createRadialGradient(S * 0.8, S * 0.8, 0, S, S, S);
        grad.addColorStop(0, 'hsla(' + hue + ',100%,92%,1)');
        grad.addColorStop(0.25, 'hsla(' + hue + ',95%,66%,1)');
        grad.addColorStop(0.48, 'hsla(' + hue + ',90%,52%,1)');
        grad.addColorStop(0.52, 'hsla(' + hue + ',90%,52%,0.35)');
        grad.addColorStop(1, 'hsla(' + hue + ',90%,50%,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, S * 2, S * 2);
        this.sprites.push(cv);
      }
    },

    resize: function () {
      var r = this.wrap.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var dpr = getDPR();
      this.W = r.width; this.H = r.height;
      this.c.width = Math.round(r.width * dpr);
      this.c.height = Math.round(r.height * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.ctx.fillStyle = '#0a0c18';
      this.ctx.fillRect(0, 0, this.W, this.H);
      if (!this.balls.length) this.setCount(+$('aCount').value);
      for (var i = 0; i < this.balls.length; i++) {
        var b = this.balls[i];
        b.x = Math.min(Math.max(b.x, b.r), this.W - b.r);
        b.y = Math.min(Math.max(b.y, b.r), this.H - b.r);
      }
      if (!this.raf) this.draw();
    },

    makeBall: function (x, y, vx, vy) {
      var r = 5 + Math.random() * (this.MAX_R - 5);
      return {
        x: x == null ? r + Math.random() * Math.max(1, this.W - 2 * r) : x,
        y: y == null ? r + Math.random() * Math.max(1, this.H * 0.6) : y,
        vx: vx == null ? (Math.random() - 0.5) * 420 : vx,
        vy: vy == null ? (Math.random() - 0.5) * 420 : vy,
        r: r,
        m: r * r,
        s: (Math.random() * this.sprites.length) | 0
      };
    },

    setCount: function (n) {
      n = Math.max(1, Math.min(this.MAX, n | 0));
      while (this.balls.length < n) this.balls.push(this.makeBall());
      if (this.balls.length > n) this.balls.length = n;
    },

    syncCountUI: function () {
      var cnt = $('aCount');
      cnt.value = this.balls.length;
      $('aCountOut').textContent = this.balls.length;
      paintRange(cnt);
    },

    burst: function (x, y, k) {
      var free = this.MAX - this.balls.length;
      if (free <= 0) { notify('Достигнут максимум — ' + this.MAX + ' шаров', 'warn'); return; }
      k = Math.min(k, free);
      for (var i = 0; i < k; i++) {
        var a = (i / k) * TAU + Math.random() * 0.5;
        var sp = 200 + Math.random() * 300;
        this.balls.push(this.makeBall(x, y, Math.cos(a) * sp, Math.sin(a) * sp));
      }
      this.syncCountUI();
    },

    shake: function () {
      for (var i = 0; i < this.balls.length; i++) {
        var b = this.balls[i];
        b.vx += (Math.random() - 0.5) * 1400;
        b.vy -= 400 + Math.random() * 900;
      }
      if (!this.playing) this.togglePlay();
    },

    reset: function () {
      this.balls.length = 0;
      this.settings = { gravity: true, collide: true, trails: true, speed: 1 };
      $('aGravity').checked = true; $('aCollide').checked = true; $('aTrails').checked = true;
      var sp = $('aSpeed'); sp.value = 1; $('aSpeedOut').textContent = '1.0×'; paintRange(sp);
      var cnt = $('aCount'); cnt.value = 120;
      this.setCount(120);
      this.syncCountUI();
      notify('Настройки анимации сброшены', 'info');
    },

    togglePlay: function () {
      this.playing = !this.playing;
      var btn = $('aToggle');
      btn.querySelector('span').textContent = this.playing ? 'Пауза' : 'Старт';
      $('aToggleIcon').setAttribute('d', this.playing ? 'M7 5h3v14H7zM14 5h3v14h-3z' : 'M7 4l13 8-13 8z');
      if (this.playing) this.start(); else this.stop();
    },

    /* --- Указатель --- */
    localPos: function (e) {
      var r = this.c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    },
    pDown: function (e) {
      var p = this.localPos(e);
      var m = this.mouse;
      m.x = p.x; m.y = p.y; m.down = true; m.moved = false; m.t = performance.now();
      m.sx = p.x; m.sy = p.y;
      try { this.c.setPointerCapture(e.pointerId); } catch (_) { /* не критично */ }
    },
    pMove: function (e) {
      var p = this.localPos(e), m = this.mouse;
      m.x = p.x; m.y = p.y;
      if (m.down && Math.hypot(p.x - m.sx, p.y - m.sy) > 6) m.moved = true;
    },
    pUp: function () {
      var m = this.mouse;
      if (m.down && !m.moved && performance.now() - m.t < 220) this.burst(m.x, m.y, 8);
      m.down = false; m.attract = false;
    },

    /* --- Физика --- */
    step: function (dt) {
      var s = this.settings, balls = this.balls, n = balls.length;
      var W = this.W, H = this.H;
      var g = s.gravity ? 980 : 0;
      var rest = s.gravity ? 0.86 : 1;
      var m = this.mouse;
      m.attract = m.down && (m.moved || performance.now() - m.t > 180);
      var i, b;

      for (i = 0; i < n; i++) {
        b = balls[i];
        if (m.attract) {
          var dx = m.x - b.x, dy = m.y - b.y;
          var d = Math.sqrt(dx * dx + dy * dy) + 30;
          var f = 2600 / d * 60;
          b.vx += dx / d * f * dt;
          b.vy += dy / d * f * dt;
          b.vx *= 0.985; b.vy *= 0.985;
        }
        b.vy += g * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;

        if (b.x < b.r) { b.x = b.r; b.vx = -b.vx * rest; }
        else if (b.x > W - b.r) { b.x = W - b.r; b.vx = -b.vx * rest; }
        if (b.y < b.r) { b.y = b.r; b.vy = -b.vy * rest; }
        else if (b.y > H - b.r) {
          b.y = H - b.r; b.vy = -b.vy * rest;
          if (s.gravity) b.vx *= 0.992; // трение о пол
        }
      }

      this.stats.checks = 0;
      if (s.collide && n > 1) this.collide(rest);
    },

    /* Поиск столкновений через сетку: каждая ячейка = диаметр максимального шара */
    collide: function (rest) {
      var balls = this.balls, n = balls.length;
      var cell = this.MAX_R * 2 + 2;
      var cols = Math.max(1, Math.ceil(this.W / cell)), rows = Math.max(1, Math.ceil(this.H / cell));
      var size = cols * rows;
      if (!this.head || this.head.length < size) this.head = new Int32Array(size);
      if (!this.next || this.next.length < n) this.next = new Int32Array(this.MAX);
      if (!this.cellOf || this.cellOf.length < n) this.cellOf = new Int32Array(this.MAX);
      var head = this.head, next = this.next, cellOf = this.cellOf;
      head.fill(-1, 0, size);
      var i, b, cx, cy, ci;
      for (i = 0; i < n; i++) {
        b = balls[i];
        cx = Math.min(cols - 1, Math.max(0, (b.x / cell) | 0));
        cy = Math.min(rows - 1, Math.max(0, (b.y / cell) | 0));
        ci = cy * cols + cx;
        cellOf[i] = ci;
        next[i] = head[ci];
        head[ci] = i;
      }
      var checks = 0;
      for (i = 0; i < n; i++) {
        b = balls[i];
        ci = cellOf[i];
        cx = ci % cols; cy = (ci / cols) | 0;
        for (var oy = -1; oy <= 1; oy++) {
          var yy = cy + oy;
          if (yy < 0 || yy >= rows) continue;
          for (var ox = -1; ox <= 1; ox++) {
            var xx = cx + ox;
            if (xx < 0 || xx >= cols) continue;
            for (var j = head[yy * cols + xx]; j !== -1; j = next[j]) {
              if (j <= i) continue;
              checks++;
              this.resolve(b, balls[j], rest);
            }
          }
        }
      }
      this.stats.checks = checks;
    },

    resolve: function (a, b, rest) {
      var dx = b.x - a.x, dy = b.y - a.y;
      var rs = a.r + b.r;
      var d2 = dx * dx + dy * dy;
      if (d2 >= rs * rs || d2 === 0) return;
      var d = Math.sqrt(d2);
      var nx = dx / d, ny = dy / d;
      var overlap = rs - d;
      var tm = a.m + b.m;
      // Раздвигаем пропорционально массам
      a.x -= nx * overlap * (b.m / tm);
      a.y -= ny * overlap * (b.m / tm);
      b.x += nx * overlap * (a.m / tm);
      b.y += ny * overlap * (a.m / tm);
      // Импульс вдоль нормали
      var rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (rv > 0) return;
      var e = Math.min(rest, 0.95);
      var jImp = -(1 + e) * rv / (1 / a.m + 1 / b.m);
      a.vx -= jImp * nx / a.m; a.vy -= jImp * ny / a.m;
      b.vx += jImp * nx / b.m; b.vy += jImp * ny / b.m;
    },

    draw: function () {
      var ctx = this.ctx, W = this.W, H = this.H;
      if (!W) return;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = this.settings.trails ? 'rgba(10,12,24,0.28)' : '#0a0c18';
      ctx.fillRect(0, 0, W, H);

      ctx.globalCompositeOperation = 'lighter';
      var balls = this.balls, sprites = this.sprites;
      for (var i = 0; i < balls.length; i++) {
        var b = balls[i], s = b.r * 2;
        ctx.drawImage(sprites[b.s], b.x - s, b.y - s, s * 2, s * 2);
      }
      ctx.globalCompositeOperation = 'source-over';

      if (this.mouse.attract) {
        var t = performance.now() / 300;
        ctx.strokeStyle = 'rgba(167,139,250,0.7)';
        ctx.lineWidth = 2;
        for (var k = 0; k < 3; k++) {
          var rr = 14 + ((t + k / 3) % 1) * 46;
          ctx.globalAlpha = 1 - ((t + k / 3) % 1);
          ctx.beginPath();
          ctx.arc(this.mouse.x, this.mouse.y, rr, 0, TAU);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    },

    loop: function (now) {
      var self = Anim;
      var dt = (now - self.last) / 1000;
      self.last = now;
      // Ограничиваем шаг, чтобы после паузы/лага шары не «телепортировались»
      dt = Math.min(dt, 1 / 30) * self.settings.speed;

      var t0 = performance.now();
      // Подшаги при высокой скорости — для стабильных столкновений
      var sub = self.settings.speed > 1.5 ? 2 : 1;
      for (var i = 0; i < sub; i++) self.step(dt / sub);
      self.draw();
      var cost = performance.now() - t0;

      var st = self.stats;
      st.frames++; st.acc += cost;
      if (now - st.last >= 500) {
        var fps = st.frames * 1000 / (now - st.last);
        $('aFps').textContent = Math.round(fps);
        $('aMs').textContent = (st.acc / st.frames).toFixed(2);
        $('aObjs').textContent = self.balls.length;
        $('aChecks').textContent = st.checks;
        st.frames = 0; st.acc = 0; st.last = now;
      }
      self.raf = requestAnimationFrame(self.loop);
    },

    start: function () {
      if (this.raf || !this.active || !this.playing || document.hidden) return;
      this.resize();
      this.last = performance.now();
      this.stats.last = this.last;
      this.raf = requestAnimationFrame(this.loop);
    },
    stop: function () {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  };

  /* =========================================================
     HERO: декоративное «созвездие» на главной
     ========================================================= */
  var Hero = {
    raf: 0, active: false, pts: [], mouse: { x: -999, y: -999 },
    init: function () {
      var self = this;
      this.c = $('heroCanvas');
      this.ctx = this.c.getContext('2d');
      this.c.addEventListener('pointermove', function (e) {
        var r = self.c.getBoundingClientRect();
        self.mouse.x = e.clientX - r.left; self.mouse.y = e.clientY - r.top;
      });
      this.c.addEventListener('pointerleave', function () { self.mouse.x = self.mouse.y = -999; });
      if ('ResizeObserver' in window) new ResizeObserver(function () { self.resize(); }).observe(this.c);
    },
    resize: function () {
      var r = this.c.getBoundingClientRect();
      if (!r.width) return;
      var dpr = getDPR();
      this.W = r.width; this.H = r.height;
      this.c.width = Math.round(r.width * dpr); this.c.height = Math.round(r.height * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var n = Math.round(Math.min(90, (r.width * r.height) / 4200));
      while (this.pts.length < n) {
        this.pts.push({
          x: Math.random() * r.width, y: Math.random() * r.height,
          vx: (Math.random() - 0.5) * 30, vy: (Math.random() - 0.5) * 30,
          r: 1 + Math.random() * 2.2, h: Math.random() < 0.5 ? 265 : 190
        });
      }
      this.pts.length = n;
    },
    loop: function (now) {
      var s = Hero, ctx = s.ctx, W = s.W, H = s.H, pts = s.pts;
      var dt = Math.min((now - s.last) / 1000, 0.05); s.last = now;
      ctx.clearRect(0, 0, W, H);
      var i, j, p, q;
      for (i = 0; i < pts.length; i++) {
        p = pts[i];
        var dx = p.x - s.mouse.x, dy = p.y - s.mouse.y, d2 = dx * dx + dy * dy;
        if (d2 < 14400) { var d = Math.sqrt(d2) || 1; p.vx += dx / d * 120 * dt; p.vy += dy / d * 120 * dt; }
        p.vx *= 0.995; p.vy *= 0.995;
        var sp = Math.hypot(p.vx, p.vy);
        if (sp < 8) { p.vx += (Math.random() - 0.5) * 4; p.vy += (Math.random() - 0.5) * 4; }
        p.x += p.vx * dt; p.y += p.vy * dt;
        if (p.x < 0 || p.x > W) { p.vx = -p.vx; p.x = Math.max(0, Math.min(W, p.x)); }
        if (p.y < 0 || p.y > H) { p.vy = -p.vy; p.y = Math.max(0, Math.min(H, p.y)); }
      }
      ctx.lineWidth = 1;
      for (i = 0; i < pts.length; i++) {
        p = pts[i];
        for (j = i + 1; j < pts.length; j++) {
          q = pts[j];
          var ddx = p.x - q.x, ddy = p.y - q.y, dd = ddx * ddx + ddy * ddy;
          if (dd < 12100) {
            ctx.strokeStyle = 'rgba(167,139,250,' + (0.28 * (1 - dd / 12100)).toFixed(3) + ')';
            ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
          }
        }
      }
      for (i = 0; i < pts.length; i++) {
        p = pts[i];
        ctx.fillStyle = 'hsla(' + p.h + ',90%,72%,0.9)';
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
      }
      s.raf = requestAnimationFrame(s.loop);
    },
    start: function () {
      if (this.raf || !this.active || document.hidden) return;
      this.resize();
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.loop);
    },
    stop: function () { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
  };

  /* =========================================================
     Публичный интерфейс модуля
     ========================================================= */
  var currentTab = 'draw';
  var pageVisible = false;

  function moveInk() {
    var active = document.querySelector('.tab.active');
    var ink = $('tabInk');
    if (!active || !ink) return;
    ink.style.width = active.offsetWidth + 'px';
    ink.style.transform = 'translateX(' + active.offsetLeft + 'px)';
  }

  function setTab(name) {
    currentTab = name;
    document.querySelectorAll('.tab').forEach(function (t) {
      var on = t.dataset.tab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on);
    });
    $('tab-draw').classList.toggle('active', name === 'draw');
    $('tab-anim').classList.toggle('active', name === 'anim');
    moveInk();
    Anim.active = pageVisible && name === 'anim';
    if (Anim.active) Anim.start(); else Anim.stop();
    if (name === 'draw') requestAnimationFrame(function () { Draw.resize(); });
  }

  var CanvasLab = {
    init: function () {
      Draw.init();
      Anim.init();
      Hero.init();
      document.querySelectorAll('.tab').forEach(function (t) {
        t.addEventListener('click', function () { setTab(t.dataset.tab); });
      });
      window.addEventListener('resize', moveInk);
      // Анимации на паузе, когда вкладка браузера скрыта — экономим CPU и батарею
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) { Anim.stop(); Hero.stop(); }
        else { Anim.start(); Hero.start(); }
      });
    },
    show: function () {
      pageVisible = true;
      requestAnimationFrame(function () { moveInk(); setTab(currentTab); });
    },
    hide: function () {
      pageVisible = false;
      Anim.active = false;
      Anim.stop();
    },
    heroShow: function () { Hero.active = true; requestAnimationFrame(function () { Hero.start(); }); },
    heroHide: function () { Hero.active = false; Hero.stop(); },
    isDrawVisible: function () { return pageVisible && currentTab === 'draw'; },
    paintRange: paintRange
  };

  window.CanvasLab = CanvasLab;
})();
