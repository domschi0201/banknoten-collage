'use strict';
(function () {
  const P = window.BNProcessing;
  const JPEG_QUALITY = 0.92;

  // Einstellungen (bleiben auf dem Gerät gespeichert)
  const settings = { margin: 1.5, square: true, shadow: false, white: false, frameCam: true, shortcut: false };
  const SHORTCUT_NAME = 'Banknote sichern';
  try {
    const v3 = localStorage.getItem('bn-settings-v3');
    if (v3) Object.assign(settings, JSON.parse(v3));
    else { Object.assign(settings, JSON.parse(localStorage.getItem('bn-settings-v2') || '{}')); settings.margin = 1.5; }
  } catch (e) { /* egal */ }
  const saveSettings = () => { try { localStorage.setItem('bn-settings-v3', JSON.stringify(settings)); } catch (e) { /* egal */ } };
  const listeners = [];
  const notify = (key) => listeners.forEach((fn) => fn(key));
  const collageOptions = () => ({ square: settings.square, shadow: settings.shadow, background: settings.white ? '#ffffff' : P.COLLAGE.background });
  window.BNApp = { settings, collageOptions, onChange: (fn) => listeners.push(fn) };

  const fresh = () => ({ src: null, hint: null, detection: null, quad: null, mode: null, cropped: null, out: null, rotation: 0, autoCrop: true });
  const state = { front: fresh(), back: fresh() };
  let collageBlob = null, collagePng = null, collageUrl = null, collageGen = 0;

  const $ = (s, el = document) => el.querySelector(s);
  const slots = {};
  document.querySelectorAll('.slot').forEach((el) => { slots[el.dataset.side] = el; });
  const tick = () => new Promise((r) => setTimeout(r, 30));

  function setStatus(side, text, cls) {
    const s = $('.status', slots[side]);
    s.textContent = text || '';
    s.className = 'status' + (cls ? ' ' + cls : '');
  }

  function setBusy(side, on) { $('.busy', slots[side]).hidden = !on; }

  // Zuschnitt neu berechnen (nur wenn sich Viereck/Einstellung ändert)
  function rebuild(side) {
    const st = state[side];
    if (!st.src) return;
    st.cropped = st.autoCrop && st.quad ? P.warpQuad(st.src, st.quad, (st.detection && st.detection.bg) || [255, 255, 255], settings.margin / 100) : st.src;
    render(side);
    updateCollage();
  }

  function render(side) {
    const st = state[side], el = slots[side];
    if (!st.src) {
      el.classList.remove('has-photo');
      $('.preview', el).hidden = true;
      $('.rotate', el).disabled = true;
      $('.adjust', el).disabled = true;
      setStatus(side, '');
      return;
    }
    st.out = P.rotateQuarter(st.cropped, st.rotation);
    const pv = $('.preview', el);
    pv.width = st.out.width; pv.height = st.out.height;
    pv.getContext('2d').drawImage(st.out, 0, 0);
    pv.hidden = false;
    el.classList.add('has-photo');
    $('.rotate', el).disabled = false;
    $('.adjust', el).disabled = false;
    if (!st.autoCrop) setStatus(side, 'Originalbild (Zuschnitt aus)');
    else if (st.mode === 'auto') setStatus(side, '✓ Banknote sicher erkannt und begradigt', 'ok');
    else if (st.mode === 'manual') setStatus(side, '✓ Zuschnitt von dir bestätigt', 'ok');
    else setStatus(side, 'Ganzes Bild wird verwendet');
  }

  // Erkennung; bei Unsicherheit entscheidet der Nutzer im Ecken-Editor
  async function autoCrop(side) {
    const st = state[side];
    setBusy(side, true);
    await tick();
    let det;
    try { det = P.detectNote(st.src, { hint: st.hint }); } catch (e) { det = { confidence: 'none', reason: 'Fehler' }; }
    setBusy(side, false);
    st.detection = det;
    if (det.confidence === 'high') {
      st.quad = det.quad; st.mode = 'auto';
      rebuild(side);
      return;
    }
    const msg = det.confidence === 'low'
      ? 'Bitte prüfen (' + det.reason + '): Liegen die Punkte genau auf den Ecken? Sonst verschieben.'
      : 'Keine Banknote sicher erkannt. Bitte die vier Punkte auf die Ecken ziehen.';
    await askUser(side, det.quad || det.suggestion || P.defaultQuad(st.src, st.hint), msg);
  }

  async function askUser(side, startQuad, msg) {
    const st = state[side];
    const res = await window.BNEditor.open(st.src, startQuad, msg);
    if (res.full) { st.quad = null; st.mode = 'full'; }
    else { st.quad = res.quad; st.mode = 'manual'; st.autoCrop = true; $('.autocrop', slots[side]).checked = true; }
    setBusy(side, true);
    await tick();
    rebuild(side);
    setBusy(side, false);
  }

  function updateCollage() {
    const res = $('#result');
    const gen = ++collageGen;
    if (!state.front.out || !state.back.out) { res.hidden = true; clearCollage(); return; }
    const c = P.buildCollage(state.front.out, state.back.out, collageOptions());
    clearCollage();
    c.toBlob((blob) => {
      if (gen !== collageGen || !blob) return; // veraltet (z. B. nach „Neue Banknote“)
      collageBlob = blob;
      collageUrl = URL.createObjectURL(blob);
      $('#collage-img').src = collageUrl;
      res.hidden = false;
      // Für den Kurzbefehl zusätzlich als PNG (die Zwischenablage auf dem iPhone kann nur PNG)
      if (settings.shortcut) c.toBlob((png) => { if (gen === collageGen) collagePng = png; }, 'image/png');
    }, 'image/jpeg', JPEG_QUALITY);
  }

  function clearCollage() {
    $('#hint').hidden = true;
    if (collageUrl) URL.revokeObjectURL(collageUrl);
    collageUrl = null; collageBlob = null; collagePng = null;
  }

  async function setPhoto(side, canvas, hint) {
    const st = state[side];
    Object.assign(st, fresh(), { autoCrop: $('.autocrop', slots[side]).checked });
    st.src = canvas; st.hint = hint || null;
    if (st.autoCrop) await autoCrop(side);
    else { st.mode = 'full'; rebuild(side); }
  }

  async function handleFile(side, file) {
    if (!file) return;
    if (window.BNCamera.isOpen()) window.BNCamera.close(null);
    setBusy(side, true);
    setStatus(side, '');
    await tick();
    let canvas;
    try { canvas = await P.loadPhoto(file); }
    catch (e) { setBusy(side, false); setStatus(side, 'Foto konnte nicht geladen werden. Bitte erneut versuchen.', 'warn'); return; }
    setBusy(side, false);
    await setPhoto(side, canvas, null);
  }

  Object.keys(slots).forEach((side) => {
    const el = slots[side];
    el.querySelectorAll('input[type=file]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const f = inp.files && inp.files[0];
        inp.value = '';
        handleFile(side, f);
      });
    });
    $('.drop', el).addEventListener('click', async () => {
      // Ohne Rahmen-Kamera direkt die iPhone-Kamera (fragt nie nach dem Kamerazugriff)
      if (!settings.frameCam) { document.getElementById('cam-' + side).click(); return; }
      const shot = await window.BNCamera.open('cam-' + side);
      if (shot) {
        await setPhoto(side, shot.canvas, shot.hint);
        if (state.front.src && state.back.src) window.BNCamera.release();
      }
    });
    $('.rotate', el).addEventListener('click', () => {
      state[side].rotation = (state[side].rotation + 1) % 4;
      render(side); updateCollage();
    });
    $('.adjust', el).addEventListener('click', () => {
      const st = state[side];
      if (!st.src) return;
      const d = st.detection || {};
      const q = st.quad || d.quad || d.suggestion || P.defaultQuad(st.src, st.hint);
      askUser(side, q, 'Ziehe die vier Punkte genau auf die Ecken der Banknote.');
    });
    $('.autocrop', el).addEventListener('change', (e) => {
      const st = state[side];
      st.autoCrop = e.target.checked;
      if (!st.src) return;
      if (st.autoCrop && !st.quad) autoCrop(side);
      else rebuild(side);
    });
  });

  function fileName() {
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    return 'banknote-' + d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()) + '.jpg';
  }

  async function saveViaShortcut() {
    // Bild in die Zwischenablage, dann Kurzbefehl starten; der legt es direkt in Fotos ab
    if (!collagePng || !navigator.clipboard || !window.ClipboardItem) return false;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': collagePng })]);
    } catch (e) { return false; }
    window.location.href = 'shortcuts://run-shortcut?name=' + encodeURIComponent(SHORTCUT_NAME) + '&input=clipboard';
    $('#hint').textContent = 'Wird über den Kurzbefehl „' + SHORTCUT_NAME + '“ in Fotos gesichert. Zurück zur App: oben links auf „◀ Banknoten“ tippen.';
    $('#hint').hidden = false;
    return true;
  }

  $('#save').addEventListener('click', async () => {
    if (!collageBlob) return;
    if (settings.shortcut && await saveViaShortcut()) return;
    $('#hint').textContent = 'Bild gedrückt halten → „Zu Fotos hinzufügen“';
    const file = new File([collageBlob], fileName(), { type: 'image/jpeg' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return; // Nutzer hat abgebrochen
      }
    }
    // Fallback: Download + Hinweis
    const a = document.createElement('a');
    a.href = collageUrl; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    $('#hint').hidden = false;
  });

  $('#reset').addEventListener('click', () => {
    ['front', 'back'].forEach((side) => {
      state[side] = fresh();
      $('.autocrop', slots[side]).checked = true;
      render(side);
    });
    collageGen++;
    window.BNCamera.release();
    clearCollage();
    $('#collage-img').removeAttribute('src');
    $('#result').hidden = true;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  const marginInput = $('#margin'), marginVal = $('#margin-val');
  const showMargin = () => { marginVal.textContent = String(settings.margin).replace('.', ',') + ' %'; };
  marginInput.value = settings.margin; showMargin();
  marginInput.addEventListener('input', () => { settings.margin = +marginInput.value; showMargin(); });
  marginInput.addEventListener('change', () => {
    settings.margin = +marginInput.value; saveSettings();
    ['front', 'back'].forEach((side) => { if (state[side].src) rebuild(side); });
    notify('margin');
  });

  [['#opt-square', 'square'], ['#opt-shadow', 'shadow'], ['#opt-white', 'white'], ['#opt-framecam', 'frameCam'], ['#opt-shortcut', 'shortcut']].forEach(([sel, key]) => {
    const el = $(sel);
    el.checked = !!settings[key];
    el.addEventListener('change', () => {
      settings[key] = el.checked; saveSettings();
      if (key !== 'frameCam') updateCollage();
      if (key !== 'frameCam' && key !== 'shortcut') notify(key);
      if (key === 'shortcut') $('#shortcut-help').open = el.checked;
    });
  });

  // Umschalten: eine Banknote / mehrere Banknoten
  document.querySelectorAll('.modes button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.modes button').forEach((x) => x.classList.toggle('active', x === b));
    $('#single-mode').hidden = b.dataset.mode !== 'single';
    $('#batch-mode').hidden = b.dataset.mode !== 'batch';
  }));

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
