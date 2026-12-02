/* Eigene Kamera-Ansicht mit Rahmen und Live-Erkennung. */
'use strict';
(function () {
  const P = window.BNProcessing;
  const GUIDE_ASPECT = 2.0;      // Seitenverhältnis des Rahmens (typische Banknote ≈ 2:1)
  const LIVE_INTERVAL = 450;     // ms zwischen zwei Live-Erkennungen

  const el = document.getElementById('camera');
  const video = document.getElementById('cam-video');
  const overlay = document.getElementById('cam-overlay');
  const msg = document.getElementById('cam-msg');
  const shutter = document.getElementById('cam-shutter');
  const cancel = document.getElementById('cam-cancel');
  const nativeBtn = document.getElementById('cam-native');
  const errBox = document.getElementById('cam-error');
  const errNative = document.getElementById('cam-error-native');

  let stream = null, resolver = null, liveTimer = null, liveQuad = null, liveOk = false, guide = null, label = '';
  const baseMsg = () => (label ? label + ' – ' : '') + 'Banknote in den Rahmen legen';

  function layout() {
    const r = el.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    overlay.width = Math.round(r.width * dpr);
    overlay.height = Math.round(r.height * dpr);
    const top = document.querySelector('.cam-top').getBoundingClientRect().bottom - r.top;
    const bottom = r.bottom - document.querySelector('.cam-bottom').getBoundingClientRect().top;
    const availW = r.width * 0.9, availH = (r.height - top - bottom) * 0.9;
    let gw = availW, gh = gw / GUIDE_ASPECT;
    if (gh > availH) { gh = availH; gw = gh * GUIDE_ASPECT; }
    guide = { x: (r.width - gw) / 2, y: top + (r.height - top - bottom - gh) / 2, w: gw, h: gh, ew: r.width, eh: r.height };
    draw();
  }

  // Abbildung Video-Pixel ↔ Bildschirm (object-fit: cover)
  function coverMap() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || !guide) return null;
    const s = Math.max(guide.ew / vw, guide.eh / vh);
    return { vw, vh, s, ox: (guide.ew - vw * s) / 2, oy: (guide.eh - vh * s) / 2 };
  }

  function hintNormalized() {
    const m = coverMap();
    if (!m) return null;
    return { x: (guide.x - m.ox) / m.s / m.vw, y: (guide.y - m.oy) / m.s / m.vh, w: guide.w / m.s / m.vw, h: guide.h / m.s / m.vh };
  }

  function draw() {
    if (!guide) return;
    const ctx = overlay.getContext('2d');
    const dpr = overlay.width / guide.ew;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, guide.ew, guide.eh);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.rect(0, 0, guide.ew, guide.eh);
    ctx.roundRect ? ctx.roundRect(guide.x, guide.y, guide.w, guide.h, 10) : ctx.rect(guide.x, guide.y, guide.w, guide.h);
    ctx.fill('evenodd');
    const col = liveOk ? '#3ddc84' : '#ffffff';
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.setLineDash([8, 6]);
    ctx.strokeRect(guide.x, guide.y, guide.w, guide.h);
    ctx.setLineDash([]); ctx.lineWidth = 5; ctx.lineCap = 'round';
    const L = Math.min(32, guide.w * 0.12);
    const { x, y, w, h } = guide;
    ctx.beginPath();
    ctx.moveTo(x, y + L); ctx.lineTo(x, y); ctx.lineTo(x + L, y);
    ctx.moveTo(x + w - L, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + L);
    ctx.moveTo(x + w, y + h - L); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - L, y + h);
    ctx.moveTo(x + L, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - L);
    ctx.stroke();
    if (liveQuad) {
      ctx.strokeStyle = '#3ddc84'; ctx.lineWidth = 3; ctx.fillStyle = 'rgba(61,220,132,0.12)';
      ctx.beginPath();
      liveQuad.forEach(([qx, qy], i) => (i ? ctx.lineTo(qx, qy) : ctx.moveTo(qx, qy)));
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
  }

  function liveDetect() {
    liveTimer = null;
    if (!stream) return;
    const m = coverMap();
    if (m) {
      try {
        const sc = Math.min(1, 360 / Math.max(m.vw, m.vh));
        const c = P.makeCanvas(m.vw * sc, m.vh * sc);
        c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
        const det = P.detectNote(c, { hint: hintNormalized(), fast: true });
        liveOk = det.confidence === 'high';
        liveQuad = liveOk ? det.quad.map(([x, y]) => [x / sc * m.s + m.ox, y / sc * m.s + m.oy]) : null;
        msg.textContent = liveOk ? (label ? label + ' – ' : '') + 'erkannt, jetzt auslösen' : baseMsg();
        msg.classList.toggle('ok', liveOk);
        draw();
      } catch (e) { /* Live-Erkennung ist nur eine Hilfe */ }
    }
    liveTimer = setTimeout(liveDetect, LIVE_INTERVAL);
  }

  function stop() {
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = null;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    liveQuad = null; liveOk = false;
  }

  // Kamera nach einem Foto kurz offen halten: so fragt iOS für die Rückseite nicht erneut nach dem Zugriff
  const KEEP_MS = 120000;
  let keepTimer = null;
  const streamAlive = () => stream && stream.getVideoTracks().some((t) => t.readyState === 'live');
  function release() { if (keepTimer) clearTimeout(keepTimer); keepTimer = null; stop(); }

  function close(result, keep) {
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = null; liveQuad = null; liveOk = false;
    if (keep && streamAlive()) {
      if (keepTimer) clearTimeout(keepTimer);
      keepTimer = setTimeout(release, KEEP_MS);
    } else release();
    el.hidden = true;
    document.body.classList.remove('overlay-open');
    window.removeEventListener('resize', layout);
    const r = resolver; resolver = null;
    if (r) r(result || null);
  }

  /** Öffnet die Kamera. nativeInputId: ID des System-Kamera-Inputs (Fallback).
      Ergebnis: {canvas, hint} | null (abgebrochen / System-Kamera gewählt) */
  async function open(nativeInputId, opts = {}) {
    if (resolver) close(null, true);
    label = opts.label || '';
    nativeBtn.htmlFor = nativeInputId || '';
    errNative.htmlFor = nativeInputId || '';
    nativeBtn.style.visibility = nativeInputId ? '' : 'hidden';
    errNative.hidden = !nativeInputId;
    cancel.textContent = opts.series && opts.count ? 'Fertig (' + opts.count + ')' : 'Abbrechen';
    el.hidden = false;
    errBox.hidden = true;
    shutter.disabled = true;
    msg.textContent = 'Kamera wird gestartet …';
    msg.classList.remove('ok');
    document.body.classList.add('overlay-open');
    window.addEventListener('resize', layout);
    const promise = new Promise((res) => { resolver = res; });
    requestAnimationFrame(layout);
    try {
      if (keepTimer) { clearTimeout(keepTimer); keepTimer = null; }
      if (!streamAlive()) {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('nicht unterstützt');
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }
        });
      }
      if (!resolver) { close(null, true); return promise; }
      if (video.srcObject !== stream) video.srcObject = stream;
      await video.play().catch(() => {});
      await new Promise((r) => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
      shutter.disabled = false;
      msg.textContent = baseMsg();
      layout();
      liveTimer = setTimeout(liveDetect, 300);
    } catch (e) {
      stop();
      errBox.hidden = false;
      msg.textContent = '';
    }
    return promise;
  }

  shutter.addEventListener('click', () => {
    const m = coverMap();
    if (!m || !stream) return;
    const sc = Math.min(1, 2000 / Math.max(m.vw, m.vh));
    const c = P.makeCanvas(m.vw * sc, m.vh * sc);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, 0, 0, c.width, c.height);
    const hint = hintNormalized();
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 180);
    close({ canvas: c, hint }, true);
  });
  cancel.addEventListener('click', () => close(null, true));
  document.getElementById('cam-error-cancel').addEventListener('click', () => close(null));
  // Wahl der System-Kamera: Ansicht schließen, das Foto kommt über den normalen Datei-Input
  [nativeBtn, errNative].forEach((b) => b.addEventListener('click', () => setTimeout(() => close(null), 0)));
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (resolver) close(null); else release(); } });

  window.BNCamera = { open, close, release, isOpen: () => !!resolver };
})();
