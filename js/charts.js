/* Tiny canvas charts: donut + line with touch crosshair */
(function () {
  'use strict';
  var PALETTE = ['#3d6bff', '#00b894', '#f39c12', '#e17055', '#a685ff', '#00cec9', '#fd79a8', '#6c5ce7', '#2ecc71', '#e84393', '#0984e3', '#d63031', '#fdcb6e', '#16a085', '#8e44ad', '#ff7f50'];

  function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }

  function setup(canvas, w, h) {
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  function donut(canvas, items, opts) {
    opts = opts || {};
    var size = opts.size || 130;
    var ctx = setup(canvas, size, size);
    var total = items.reduce(function (a, b) { return a + Math.max(0, b.value); }, 0);
    var cx = size / 2, cy = size / 2, r = size / 2 - 2, ir = r * 0.62;
    ctx.clearRect(0, 0, size, size);
    if (!total) {
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.arc(cx, cy, ir, 0, Math.PI * 2, true);
      ctx.fillStyle = cssVar('--card2'); ctx.fill(); return;
    }
    var a = -Math.PI / 2;
    // 2.6 designer themes: --donut: ring -> thin rounded ring segments on a track, with a soft glow (--chart-glow px)
    var style = cssVar('--donut'), glow = parseFloat(cssVar('--chart-glow')) || 0;
    if (style === 'ring') {
      var lw = Math.max(8, size * 0.11), rr = size / 2 - lw / 2 - Math.max(3, glow / 2);
      ctx.lineWidth = lw; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(cx, cy, rr, 0, Math.PI * 2); ctx.strokeStyle = cssVar('--ring-track') || cssVar('--card2'); ctx.stroke();
      var n = items.filter(function (it) { return it.value > 0; }).length, gap = n > 1 ? Math.min(0.12, lw / rr) : 0;
      items.forEach(function (it, i) {
        var v = Math.max(0, it.value); if (!v) return;
        var sweep = v / total * Math.PI * 2, s0 = a + gap / 2, s1 = a + sweep - gap / 2;
        if (s1 <= s0) { s1 = s0 + 0.001; }
        var col = it.color || PALETTE[i % PALETTE.length];
        ctx.save(); if (glow) { ctx.shadowColor = col; ctx.shadowBlur = glow; }
        ctx.beginPath(); ctx.arc(cx, cy, rr, s0, s1); ctx.strokeStyle = col; ctx.stroke(); ctx.restore();
        a += sweep;
      });
      ctx.lineCap = 'butt';
    } else items.forEach(function (it, i) {
      var v = Math.max(0, it.value); if (!v) return;
      var sweep = v / total * Math.PI * 2;
      ctx.beginPath(); ctx.arc(cx, cy, r, a, a + sweep); ctx.arc(cx, cy, ir, a + sweep, a, true); ctx.closePath();
      ctx.fillStyle = it.color || PALETTE[i % PALETTE.length];
      if (glow) { ctx.save(); ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = glow; ctx.fill(); ctx.restore(); } else ctx.fill();
      a += sweep;
    });
    if (opts.center) {
      ctx.fillStyle = cssVar('--text'); ctx.font = '700 13px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(opts.center, cx, cy);
    }
  }

  function line(canvas, series, opts) {
    opts = opts || {};
    var w = canvas.parentNode.clientWidth || 320, h = opts.height || 220;
    var ctx = setup(canvas, w, h);
    var pad = { l: 6, r: 6, t: 24, b: 20 };
    ctx.clearRect(0, 0, w, h);
    if (!series || series.length < 2) {
      ctx.fillStyle = cssVar('--muted'); ctx.font = '13px system-ui'; ctx.textAlign = 'center';
      ctx.fillText(opts.empty || 'No chart data', w / 2, h / 2); return;
    }
    var xs = series.map(function (p) { return p[0]; }), ys = series.map(function (p) { return p[1]; });
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    if (opts.baseline !== undefined && isFinite(opts.baseline)) { minY = Math.min(minY, opts.baseline); maxY = Math.max(maxY, opts.baseline); }
    if (minY === maxY) { minY -= 1; maxY += 1; }
    var span = maxY - minY; minY -= span * 0.05; maxY += span * 0.05;
    var minX = xs[0], maxX = xs[xs.length - 1];
    function X(x) { return pad.l + (x - minX) / (maxX - minX || 1) * (w - pad.l - pad.r); }
    function Y(y) { return pad.t + (1 - (y - minY) / (maxY - minY)) * (h - pad.t - pad.b); }
    var up = ys[ys.length - 1] >= (opts.baseline !== undefined ? opts.baseline : ys[0]);
    var col = up ? cssVar('--gain') : cssVar('--loss');
    // grid
    ctx.strokeStyle = cssVar('--line'); ctx.lineWidth = 1;
    for (var g = 0; g <= 3; g++) { var gy = pad.t + g * (h - pad.t - pad.b) / 3; ctx.beginPath(); ctx.moveTo(pad.l, gy); ctx.lineTo(w - pad.r, gy); ctx.stroke(); }
    if (opts.baseline !== undefined && isFinite(opts.baseline)) {
      ctx.setLineDash([4, 4]); ctx.strokeStyle = cssVar('--muted'); ctx.beginPath(); ctx.moveTo(pad.l, Y(opts.baseline)); ctx.lineTo(w - pad.r, Y(opts.baseline)); ctx.stroke(); ctx.setLineDash([]);
    }
    // area
    var grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
    grad.addColorStop(0, col + '55'); grad.addColorStop(1, col + '00');
    ctx.beginPath();
    series.forEach(function (p, i) { if (i) ctx.lineTo(X(p[0]), Y(p[1])); else ctx.moveTo(X(p[0]), Y(p[1])); });
    ctx.lineTo(X(maxX), h - pad.b); ctx.lineTo(X(minX), h - pad.b); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();
    ctx.beginPath();
    series.forEach(function (p, i) { if (i) ctx.lineTo(X(p[0]), Y(p[1])); else ctx.moveTo(X(p[0]), Y(p[1])); });
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    var lg = parseFloat(cssVar('--chart-glow')) || 0;
    if (lg) { ctx.save(); ctx.shadowColor = col; ctx.shadowBlur = lg; ctx.stroke(); ctx.restore(); } else ctx.stroke();
    // labels
    ctx.fillStyle = cssVar('--muted'); ctx.font = '11px system-ui'; ctx.textAlign = 'right';
    var fmt = opts.fmtY || function (v) { return v.toFixed(2); };
    ctx.fillText('H ' + fmt(Math.max.apply(null, ys)), w - pad.r, 14);
    ctx.textAlign = 'left';
    var fx = opts.fmtX || function (t) { return new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }); };
    ctx.fillText(fx(minX), pad.l, h - 5);
    ctx.textAlign = 'right'; ctx.fillText(fx(maxX), w - pad.r, h - 5);
    ctx.textAlign = 'center'; ctx.fillText('L ' + fmt(Math.min.apply(null, ys)), w / 2, h - 5);

    // touch crosshair
    var tip = opts.tip;
    var snapshot = ctx.getImageData(0, 0, canvas.width, canvas.height);
    function show(clientX) {
      var rect = canvas.getBoundingClientRect();
      var x = clientX - rect.left, best = 0, bd = 1e9;
      for (var i = 0; i < series.length; i++) { var d = Math.abs(X(series[i][0]) - x); if (d < bd) { bd = d; best = i; } }
      var p = series[best];
      ctx.putImageData(snapshot, 0, 0);
      var dpr = window.devicePixelRatio || 1; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.strokeStyle = cssVar('--muted'); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X(p[0]), pad.t); ctx.lineTo(X(p[0]), h - pad.b); ctx.stroke();
      ctx.beginPath(); ctx.arc(X(p[0]), Y(p[1]), 4, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
      if (tip) tip.textContent = (opts.fmtTip ? opts.fmtTip(p) : fmt(p[1]));
    }
    function hide() { ctx.putImageData(snapshot, 0, 0); if (tip) tip.textContent = opts.defaultTip || ''; }
    canvas.ontouchstart = canvas.ontouchmove = function (e) { if (e.touches[0]) show(e.touches[0].clientX); };
    canvas.ontouchend = hide;
    canvas.onmousemove = function (e) { show(e.clientX); };
    canvas.onmouseleave = hide;
    if (tip) tip.textContent = opts.defaultTip || '';
  }

  window.Charts = { donut: donut, line: line, PALETTE: PALETTE };
})();
