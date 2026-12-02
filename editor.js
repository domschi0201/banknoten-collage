/* Ecken prüfen und anpassen: vier ziehbare Punkte mit Lupe. */
'use strict';
(function () {
  const el = document.getElementById('editor');
  const canvas = document.getElementById('ed-canvas');
  const stage = document.querySelector('.ed-stage');
  const msgEl = document.getElementById('ed-msg');
  const okBtn = document.getElementById('ed-ok');
  const fullBtn = document.getElementById('ed-full');
  const resetBtn = document.getElementById('ed-reset');

  const HANDLE_R = 13, HIT_R = 40, LOUPE_R = 62, LOUPE_ZOOM = 3;
  let img = null, quad = null, initial = null, view = null, drag = -1, dragPt = null, resolver = null;

  function layout() {
    const r = stage.getBoundingClientRect();
    const pad = 22;
    const s = Math.min((r.width - 2 * pad) / img.width, (r.height - 2 * pad) / img.height);
    const w = img.width * s, h = img.height * s;
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width = r.width + 'px';
    canvas.style.height = r.height + 'px';
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    view = { s, ox: (r.width - w) / 2, oy: (r.height - h) / 2, w: r.width, h: r.height, dpr };
    draw();
  }

  const toScreen = ([x, y]) => [x * view.s + view.ox, y * view.s + view.oy];
  const toImage = ([x, y]) => [
    Math.max(0, Math.min(img.width, (x - view.ox) / view.s)),
    Math.max(0, Math.min(img.height, (y - view.oy) / view.s))
  ];

  function draw() {
    const ctx = canvas.getContext('2d');
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    ctx.clearRect(0, 0, view.w, view.h);
    ctx.drawImage(img, view.ox, view.oy, img.width * view.s, img.height * view.s);
    const pts = quad.map(toScreen);
    // außerhalb abdunkeln
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.beginPath();
    ctx.rect(view.ox, view.oy, img.width * view.s, img.height * view.s);
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.strokeStyle = '#3ddc84'; ctx.lineWidth = 2.5;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath(); ctx.stroke();
    pts.forEach(([x, y], i) => {
      ctx.beginPath(); ctx.arc(x, y, HANDLE_R, 0, Math.PI * 2);
      ctx.fillStyle = i === drag ? 'rgba(61,220,132,0.55)' : 'rgba(255,255,255,0.25)';
      ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = '#3ddc84'; ctx.stroke();
    });
    if (drag >= 0) drawLoupe(ctx, pts[drag]);
  }

  // Lupe: vergrößert die Umgebung des gezogenen Punkts, oben auf der Gegenseite des Fingers
  function drawLoupe(ctx, [px, py]) {
    const left = px > view.w / 2;
    const cx = left ? LOUPE_R + 14 : view.w - LOUPE_R - 14, cy = LOUPE_R + 14;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, LOUPE_R, 0, Math.PI * 2); ctx.closePath();
    ctx.fillStyle = '#000'; ctx.fill();
    ctx.clip();
    const [ix, iy] = quad[drag];
    const z = view.s * LOUPE_ZOOM;
    ctx.drawImage(img, cx - ix * z, cy - iy * z, img.width * z, img.height * z);
    // Viereck-Kanten in der Lupe
    ctx.strokeStyle = '#3ddc84'; ctx.lineWidth = 2;
    ctx.beginPath();
    quad.forEach(([x, y], i) => { const sx = cx + (x - ix) * z, sy = cy + (y - iy) * z; i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
    ctx.closePath(); ctx.stroke();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(cx - 12, cy); ctx.lineTo(cx + 12, cy); ctx.moveTo(cx, cy - 12); ctx.lineTo(cx, cy + 12); ctx.stroke();
    ctx.restore();
    ctx.beginPath(); ctx.arc(cx, cy, LOUPE_R, 0, Math.PI * 2);
    ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
  }

  function pointerPos(e) {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  canvas.addEventListener('pointerdown', (e) => {
    const p = pointerPos(e);
    let best = -1, bd = HIT_R;
    quad.map(toScreen).forEach((q, i) => { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < bd) { bd = d; best = i; } });
    if (best < 0) return;
    drag = best;
    const s = toScreen(quad[best]);
    dragPt = [s[0] - p[0], s[1] - p[1]];   // Versatz beibehalten (kein Springen)
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
    draw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag < 0) return;
    const p = pointerPos(e);
    quad[drag] = toImage([p[0] + dragPt[0], p[1] + dragPt[1]]);
    e.preventDefault();
    draw();
  });
  const end = () => { if (drag >= 0) { drag = -1; draw(); } };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  function close(result) {
    el.hidden = true;
    document.body.classList.remove('overlay-open');
    window.removeEventListener('resize', layout);
    const r = resolver; resolver = null;
    if (r) r(result);
  }

  okBtn.addEventListener('click', () => close({ quad: quad.map((p) => p.slice()) }));
  fullBtn.addEventListener('click', () => close({ full: true }));
  resetBtn.addEventListener('click', () => { quad = initial.map((p) => p.slice()); draw(); });

  /** Öffnet den Editor. Ergebnis: {quad} oder {full:true} */
  function open(image, startQuad, message) {
    img = image;
    initial = startQuad.map((p) => p.slice());
    quad = startQuad.map((p) => p.slice());
    msgEl.textContent = message || 'Ziehe die vier Punkte genau auf die Ecken der Banknote.';
    el.hidden = false;
    document.body.classList.add('overlay-open');
    window.addEventListener('resize', layout);
    requestAnimationFrame(layout);
    return new Promise((res) => { resolver = res; });
  }

  window.BNEditor = { open };
})();
