'use strict';
(function () {
  const P = window.BNProcessing;
  const JPEG_QUALITY = 0.92;

  const state = {
    front: { src: null, out: null, rotation: 0, autoCrop: true },
    back: { src: null, out: null, rotation: 0, autoCrop: true }
  };
  let collageBlob = null, collageUrl = null, collageGen = 0;

  const $ = (s, el = document) => el.querySelector(s);
  const slots = {};
  document.querySelectorAll('.slot').forEach((el) => { slots[el.dataset.side] = el; });

  function setStatus(side, text, cls) {
    const s = $('.status', slots[side]);
    s.textContent = text || '';
    s.className = 'status' + (cls ? ' ' + cls : '');
  }

  function render(side) {
    const st = state[side], el = slots[side];
    if (!st.src) {
      el.classList.remove('has-photo');
      $('.preview', el).hidden = true;
      $('.rotate', el).disabled = true;
      setStatus(side, '');
      return;
    }
    const { canvas, detection } = P.processPhoto(st.src, st);
    st.out = canvas;
    const pv = $('.preview', el);
    pv.width = canvas.width; pv.height = canvas.height;
    pv.getContext('2d').drawImage(canvas, 0, 0);
    pv.hidden = false;
    el.classList.add('has-photo');
    $('.rotate', el).disabled = false;
    if (!st.autoCrop) setStatus(side, 'Originalbild (Zuschnitt aus)');
    else if (detection && detection.ok) {
      const a = Math.abs(Math.round(detection.angle * 10) / 10);
      setStatus(side, '✓ Banknote erkannt' + (a ? ' · um ' + String(a).replace('.', ',') + '° begradigt' : ''), 'ok');
    } else setStatus(side, 'Keine Banknote sicher erkannt – Originalbild wird verwendet. (' + (detection ? detection.reason : '') + ')', 'warn');
  }

  function updateCollage() {
    const res = $('#result');
    const gen = ++collageGen;
    if (!state.front.out || !state.back.out) { res.hidden = true; clearCollage(); return; }
    const c = P.buildCollage(state.front.out, state.back.out);
    clearCollage();
    c.toBlob((blob) => {
      if (gen !== collageGen || !blob) return; // veraltet (z. B. nach „Neue Banknote“)
      collageBlob = blob;
      collageUrl = URL.createObjectURL(blob);
      $('#collage-img').src = collageUrl;
      res.hidden = false;
      $('#hint').hidden = true;
    }, 'image/jpeg', JPEG_QUALITY);
  }

  function clearCollage() {
    $('#hint').hidden = true;
    if (collageUrl) URL.revokeObjectURL(collageUrl);
    collageUrl = null; collageBlob = null;
  }

  async function handleFile(side, file) {
    if (!file) return;
    const el = slots[side];
    const busy = $('.busy', el);
    busy.hidden = false;
    setStatus(side, '');
    // dem Browser kurz Zeit zum Anzeigen geben
    await new Promise((r) => setTimeout(r, 30));
    try {
      state[side].src = await P.loadPhoto(file);
      state[side].rotation = 0;
      render(side);
      updateCollage();
    } catch (e) {
      setStatus(side, 'Foto konnte nicht geladen werden. Bitte erneut versuchen.', 'warn');
    } finally {
      busy.hidden = true;
    }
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
    $('.rotate', el).addEventListener('click', () => {
      state[side].rotation = (state[side].rotation + 1) % 4;
      render(side); updateCollage();
    });
    $('.autocrop', el).addEventListener('change', (e) => {
      state[side].autoCrop = e.target.checked;
      render(side); updateCollage();
    });
  });

  function fileName() {
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    return 'banknote-' + d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()) + '.jpg';
  }

  $('#save').addEventListener('click', async () => {
    if (!collageBlob) return;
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
      Object.assign(state[side], { src: null, out: null, rotation: 0, autoCrop: true });
      $('.autocrop', slots[side]).checked = true;
      render(side);
    });
    collageGen++;
    clearCollage();
    $('#collage-img').removeAttribute('src');
    $('#result').hidden = true;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
