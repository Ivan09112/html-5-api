/**
 * Ядро вычислений для Web Worker.
 *
 * Функция workerCore(scope) содержит все тяжёлые задачи и обработчик сообщений.
 *  - В воркере (js/worker.js) она вызывается как workerCore(self) и слушает postMessage.
 *  - На странице она подключается обычным <script> только для двух целей:
 *      1) запуск тех же задач в основном потоке (для сравнения);
 *      2) запасной вариант: если страница открыта как file:// и браузер запрещает
 *         new Worker('js/worker.js'), воркер создаётся из этого же кода через Blob.
 *
 * Протокол сообщений:
 *   страница → воркер: { id, type, params }
 *   воркер → страница: { kind: 'ready' }
 *                      { id, kind: 'progress', value: 0..1 }
 *                      { id, kind: 'result', type, result, time }
 *                      { id, kind: 'error',  type, message }
 */
function workerCore(scope) {
  'use strict';

  /* Прогресс отправляем не чаще раза в 60 мс, чтобы не забивать канал сообщений */
  function throttle(cb) {
    var last = 0;
    return function (p) {
      var now = Date.now();
      if (now - last > 60 || p >= 1) { last = now; cb(Math.min(1, p)); }
    };
  }

  function checkInt(name, value, min, max) {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new TypeError('Параметр «' + name + '» должен быть целым числом');
    }
    if (value < min || value > max) {
      throw new RangeError('Параметр «' + name + '» должен быть в диапазоне от ' +
        min.toLocaleString('ru-RU') + ' до ' + max.toLocaleString('ru-RU'));
    }
  }

  var tasks = {
    /* 1. Решето Эратосфена */
    primes: function (params, progress) {
      var n = params.n;
      checkInt('N', n, 2, 50000000);
      var sieve = new Uint8Array(n + 1); // 0 — простое, 1 — составное
      var lim = Math.floor(Math.sqrt(n));
      var i, j;
      for (i = 2; i <= lim; i++) {
        if (sieve[i] === 0) {
          for (j = i * i; j <= n; j += i) sieve[j] = 1;
        }
        if ((i & 255) === 0) progress(0.55 * i / lim);
      }
      var count = 0, first = [];
      var chunk = 1 << 20;
      for (i = 2; i <= n; i++) {
        if (sieve[i] === 0) {
          count++;
          if (first.length < 20) first.push(i);
        }
        if ((i & (chunk - 1)) === 0) progress(0.55 + 0.45 * i / n);
      }
      var last = [];
      for (i = n; i >= 2 && last.length < 10; i--) if (sieve[i] === 0) last.unshift(i);
      progress(1);
      return { n: n, count: count, first: first, last: last, largest: last[last.length - 1], density: count / n };
    },

    /* 2. N-е число Фибоначчи в BigInt */
    fib: function (params, progress) {
      var n = params.n;
      checkInt('N', n, 1, 300000);
      if (typeof BigInt === 'undefined') throw new Error('Браузер не поддерживает BigInt');
      var a = BigInt(0), b = BigInt(1), t;
      for (var i = 0; i < n; i++) {
        t = a + b; a = b; b = t;
        if ((i & 1023) === 0) progress(0.92 * i / n);
      }
      progress(0.95);
      var s = a.toString();
      progress(1);
      return {
        n: n,
        digits: s.length,
        full: s.length <= 120 ? s : null,
        head: s.slice(0, 40),
        tail: s.slice(-40)
      };
    },

    /* 3. Число π методом Монте-Карло (быстрый генератор xorshift32) */
    pi: function (params, progress) {
      var n = params.n;
      checkInt('Количество точек', n, 1000, 500000000);
      var seed = (Date.now() ^ 0x9e3779b9) >>> 0 || 1;
      var inside = 0;
      var inv = 1 / 4294967296;
      var step = 1 << 20;
      for (var i = 0; i < n; i++) {
        seed ^= seed << 13; seed >>>= 0;
        seed ^= seed >>> 17;
        seed ^= seed << 5; seed >>>= 0;
        var x = seed * inv;
        seed ^= seed << 13; seed >>>= 0;
        seed ^= seed >>> 17;
        seed ^= seed << 5; seed >>>= 0;
        var y = seed * inv;
        if (x * x + y * y <= 1) inside++;
        if ((i & (step - 1)) === 0) progress(i / n);
      }
      progress(1);
      var pi = 4 * inside / n;
      return { n: n, inside: inside, pi: pi, error: Math.abs(pi - Math.PI) };
    },

    /* 4. Множество Мандельброта с плавной раскраской */
    mandelbrot: function (params, progress) {
      var w = params.width, h = params.height, maxIter = params.maxIter;
      checkInt('Ширина', w, 100, 2400);
      checkInt('Высота', h, 100, 1600);
      checkInt('Итерации', maxIter, 10, 10000);
      var cx = +params.cx, cy = +params.cy, scale = +params.scale;
      if (!isFinite(cx) || !isFinite(cy) || !(scale > 0)) throw new Error('Неверные координаты области');

      var data = new Uint8ClampedArray(w * h * 4);
      var pxSize = scale / w;
      var x0 = cx - scale / 2;
      var y0 = cy - (pxSize * h) / 2;
      var LOG2 = Math.log(2);

      // Палитра заранее (плавный градиент по опорным цветам) — быстрее, чем считать цвет на каждый пиксель
      var stops = [[0, 7, 10, 40], [0.16, 32, 60, 190], [0.42, 140, 92, 246], [0.6, 236, 250, 255], [0.8, 34, 211, 238], [1, 7, 10, 40]];
      var PAL = 1024, pal = new Uint8Array(PAL * 3);
      for (var k = 0; k < PAL; k++) {
        var t = k / PAL, si = 0;
        while (si < stops.length - 2 && t > stops[si + 1][0]) si++;
        var A = stops[si], B = stops[si + 1], f = (t - A[0]) / (B[0] - A[0]);
        pal[k * 3] = A[1] + (B[1] - A[1]) * f;
        pal[k * 3 + 1] = A[2] + (B[2] - A[2]) * f;
        pal[k * 3 + 2] = A[3] + (B[3] - A[3]) * f;
      }

      for (var py = 0; py < h; py++) {
        var ci = y0 + py * pxSize;
        for (var px = 0; px < w; px++) {
          var cr = x0 + px * pxSize;
          var zr = 0, zi = 0, zr2 = 0, zi2 = 0, it = 0;
          // Быстрая проверка главной кардиоиды и круга — там точно внутри множества
          var q = (cr - 0.25) * (cr - 0.25) + ci * ci;
          if (q * (q + (cr - 0.25)) <= 0.25 * ci * ci || (cr + 1) * (cr + 1) + ci * ci <= 0.0625) {
            it = maxIter;
          } else {
            while (zr2 + zi2 <= 256 && it < maxIter) {
              zi = 2 * zr * zi + ci;
              zr = zr2 - zi2 + cr;
              zr2 = zr * zr; zi2 = zi * zi;
              it++;
            }
          }
          var o = (py * w + px) * 4;
          if (it >= maxIter) {
            data[o] = 6; data[o + 1] = 7; data[o + 2] = 16;
          } else {
            var nu = it + 1 - Math.log(Math.log(zr2 + zi2) / 2 / LOG2) / LOG2;
            var idx = ((nu * 14) | 0) % PAL;
            if (idx < 0) idx += PAL;
            data[o] = pal[idx * 3]; data[o + 1] = pal[idx * 3 + 1]; data[o + 2] = pal[idx * 3 + 2];
          }
          data[o + 3] = 255;
        }
        if ((py & 7) === 0) progress(py / h);
      }
      progress(1);
      return { width: w, height: h, maxIter: maxIter, cx: cx, cy: cy, scale: scale, buffer: data.buffer };
    },

    /* Проверка обработки ошибок: задача намеренно падает */
    crash: function () {
      var obj = null;
      return obj.missingProperty; // TypeError
    }
  };

  scope.onmessage = function (e) {
    var msg = e.data || {};
    var id = msg.id, type = msg.type;
    var t0 = performance.now();
    try {
      var task = tasks[type];
      if (!task) throw new Error('Неизвестная задача: ' + type);
      var progress = throttle(function (p) { scope.postMessage({ id: id, kind: 'progress', value: p }); });
      var result = task(msg.params || {}, progress);
      var time = performance.now() - t0;
      if (result && result.buffer instanceof ArrayBuffer) {
        // Передаём буфер изображения без копирования (Transferable)
        scope.postMessage({ id: id, kind: 'result', type: type, result: result, time: time }, [result.buffer]);
      } else {
        scope.postMessage({ id: id, kind: 'result', type: type, result: result, time: time });
      }
    } catch (err) {
      scope.postMessage({ id: id, kind: 'error', type: type, message: (err && err.message) || String(err) });
    }
  };

  // Сообщаем странице, что воркер загрузился (только внутри настоящего воркера)
  if (typeof scope.postMessage === 'function' && typeof WorkerGlobalScope !== 'undefined') {
    scope.postMessage({ kind: 'ready' });
  }

  return tasks;
}
