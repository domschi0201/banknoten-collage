/* Mehrere Banknoten: Serie fotografieren oder viele Fotos laden, Paare bilden, prüfen, alle Collagen speichern. */
'use strict';
(function () {
  const P = window.BNProcessing;
  const A = window.BNApp;
  const $ = (s, el = document) => el.querySelector(s);
  const PAIR_OK = 0.4;         // Ähnlichkeit, ab der Vorder- und Rückseite als zusammengehörig gelten
  const SINGLE_SCORE = 0.1;     // Wert eines Fotos ohne Partner bei der Zuordnung (klein: Reihenfolge zählt stark)

  let items = [];               // alle Fotos
  let groups = [];              // [{ front: item, back: item|null, sim, collage: Blob, url }]
  let selected = null;          // { g, slot } für das Tauschen
  let nextId = 1, busy = false;

  const list = $('#batch-list'), summary = $('#batch-summary');
  const progress = $('#batch-progress'), bar = $('#batch-progress span'), progText = $('#batch-progress p');
  const saveBtn = $('#batch-save'), clearBtn = $('#batch-clear'), hint = $('#batch-hint');

  const tick = () => new Promise((r) => setTimeout(r, 20));
  const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
  const free = (c) => { if (c && c.width) { c.width = 0; c.height = 0; } };

  function decode(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob), img = new Image();
      img.onload = () => {
        const c = P.makeCanvas(img.naturalWidth, img.naturalHeight);
        c.getContext('2d').drawImage(img, 0, 0);
        URL.revokeObjectURL(url); resolve(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }

  function showProgress(done, total, text) {
    progress.hidden = total === 0;
    bar.style.width = (total ? (100 * done / total) : 0) + '%';
    progText.textContent = text || '';
  }

  /* ---------- Verarbeitung eines Fotos ---------- */

  async function processItem(item, redetect) {
    const src = await P.loadPhoto(item.source);
    if (redetect) {
      const det = P.detectNote(src, { hint: item.hint });
      item.quad = det.quad || det.suggestion || null;
      item.bg = det.bg;
      item.conf = det.confidence;
      item.reason = det.reason;
    }
    const margin = A.settings.margin / 100;
    let crop = item.quad ? P.warpQuad(src, item.quad, item.bg, margin) : src;
    const lim = 1600 / Math.max(crop.width, crop.height);
    if (lim < 1) {
      const small = P.makeCanvas(crop.width * lim, crop.height * lim), sctx = small.getContext('2d');
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(crop, 0, 0, small.width, small.height);
      if (crop !== src) free(crop);
      crop = small;
    }
    item.feat = P.noteFeatures(crop, item.quad ? margin : 0);
    item.crop = await toBlob(crop, 'image/jpeg', 0.93);
    const ts = 300 / Math.max(crop.width, crop.height);
    const th = P.makeCanvas(crop.width * ts, crop.height * ts);
    th.getContext('2d').drawImage(crop, 0, 0, th.width, th.height);
    item.thumb = th.toDataURL('image/jpeg', 0.8);
    free(th); if (crop !== src) free(crop); free(src);
  }

  /* ---------- Paare bilden ---------- */

  const sim = (a, b) => (a && b && a.feat && b.feat ? P.featureSim(a.feat, b.feat).total : 0);

  // Reihenfolge gilt (Vorderseite, dann Rückseite). Optimale Aufteilung in Paare/Einzelfotos per DP,
  // damit ein fehlendes Foto nicht alle folgenden Paare verschiebt.
  function pairUp(seq) {
    const n = seq.length, f = new Array(n + 1).fill(-Infinity), how = new Array(n + 1);
    f[0] = 0;
    for (let k = 1; k <= n; k++) {
      if (f[k - 1] + SINGLE_SCORE > f[k]) { f[k] = f[k - 1] + SINGLE_SCORE; how[k] = 1; }
      if (k >= 2) { const v = f[k - 2] + sim(seq[k - 2], seq[k - 1]); if (v > f[k]) { f[k] = v; how[k] = 2; } }
    }
    const out = [];
    for (let k = n; k > 0;) {
      if (how[k] === 2) { out.unshift({ front: seq[k - 2], back: seq[k - 1] }); k -= 2; }
      else { out.unshift({ front: seq[k - 1], back: null }); k -= 1; }
    }
    return out;
  }

  async function buildGroup(g) {
    if (g.url) URL.revokeObjectURL(g.url);
    g.url = null; g.collage = null;
    g.sim = g.back ? sim(g.front, g.back) : 0;
    if (!g.back) return;
    const [a, b] = await Promise.all([decode(g.front.crop), decode(g.back.crop)]);
    const ra = P.rotateQuarter(a, g.front.rot), rb = P.rotateQuarter(b, g.back.rot);
    const c = P.buildCollage(ra, rb, A.collageOptions());
    g.collage = await toBlob(c, 'image/jpeg', 0.92);
    g.url = URL.createObjectURL(g.collage);
    [a, b, ra, rb, c].forEach(free);
  }

  /* ---------- Anzeige ---------- */

  function render() {
    list.innerHTML = '';
    const pairs = groups.filter((g) => g.back), singles = groups.filter((g) => !g.back);
    const warnPairs = pairs.filter((g) => g.sim < PAIR_OK).length;
    const warnCrops = items.filter((i) => i.conf !== 'high' && i.conf !== 'manual' && i.conf !== 'full').length;
    const parts = [];
    if (pairs.length) parts.push(pairs.length + (pairs.length === 1 ? ' Banknote' : ' Banknoten'));
    if (warnPairs) parts.push(warnPairs + ' Paar' + (warnPairs === 1 ? '' : 'e') + ' bitte prüfen');
    if (warnCrops) parts.push(warnCrops + ' Zuschnitt' + (warnCrops === 1 ? '' : 'e') + ' prüfen');
    if (singles.length) parts.push(singles.length + ' Foto' + (singles.length === 1 ? '' : 's') + ' ohne Partner');
    summary.textContent = parts.join(' · ');
    summary.hidden = !items.length;

    groups.forEach((g, gi) => {
      const card = document.createElement('div');
      const warn = g.back && g.sim < PAIR_OK;
      card.className = 'pair' + (warn || !g.back ? ' warn' : '');
      if (g.url) {
        const img = document.createElement('img');
        img.className = 'pair-collage'; img.src = g.url; img.alt = 'Collage Banknote ' + (gi + 1);
        card.appendChild(img);
      }
      const meta = document.createElement('div');
      meta.className = 'pair-meta';
      meta.innerHTML = '<strong>' + (g.back ? 'Banknote ' + (pairs.indexOf(g) + 1) : 'Foto ohne Partner') + '</strong>' +
        (g.back ? (warn ? '<span class="badge warn">⚠ Seiten passen evtl. nicht zusammen</span>' : '<span class="badge ok">✓ Vorder- und Rückseite passen</span>')
          : '<span class="badge warn">Tippe es an und dann ein anderes Foto zum Tauschen</span>');
      card.appendChild(meta);
      const sides = document.createElement('div');
      sides.className = 'pair-sides';
      sides.appendChild(sideEl(g, gi, 'front'));
      if (g.back) {
        const sw = document.createElement('button');
        sw.className = 'btn small swap'; sw.type = 'button'; sw.textContent = '⇄'; sw.title = 'Vorder- und Rückseite tauschen';
        sw.addEventListener('click', () => swapSlots({ g: gi, slot: 'front' }, { g: gi, slot: 'back' }));
        sides.appendChild(sw);
        sides.appendChild(sideEl(g, gi, 'back'));
      }
      card.appendChild(sides);
      list.appendChild(card);
    });
    const ready = pairs.filter((g) => g.collage).length;
    saveBtn.hidden = !ready;
    saveBtn.textContent = ready === 1 ? 'Collage speichern' : 'Alle ' + ready + ' Collagen speichern';
    clearBtn.hidden = !items.length;
  }

  function sideEl(g, gi, slot) {
    const it = g[slot];
    const el = document.createElement('div');
    const cropWarn = it.conf !== 'high' && it.conf !== 'manual' && it.conf !== 'full';
    el.className = 'side' + (selected && selected.g === gi && selected.slot === slot ? ' selected' : '') + (cropWarn ? ' crop-warn' : '');
    const img = document.createElement('img');
    img.src = it.thumb; img.alt = slot === 'front' ? 'Vorderseite' : 'Rückseite';
    img.style.transform = 'rotate(' + (it.rot * 90) + 'deg)';
    img.addEventListener('click', () => onSelect(gi, slot));
    const label = document.createElement('small');
    label.textContent = (slot === 'front' ? 'Vorderseite' : 'Rückseite') + (cropWarn ? ' · Ecken prüfen' : '');
    const tools = document.createElement('div');
    tools.className = 'side-tools';
    const rot = document.createElement('button');
    rot.className = 'btn small'; rot.type = 'button'; rot.textContent = '⟳';
    rot.title = 'Um 90° drehen';
    rot.addEventListener('click', () => withBusy(async () => { it.rot = (it.rot + 1) % 4; await buildGroup(g); }));
    const edit = document.createElement('button');
    edit.className = 'btn small'; edit.type = 'button'; edit.textContent = 'Ecken';
    edit.addEventListener('click', () => editItem(g, it));
    tools.append(rot, edit);
    el.append(img, label, tools);
    return el;
  }

  function onSelect(gi, slot) {
    if (busy) return;
    if (!selected) { selected = { g: gi, slot }; render(); return; }
    const a = selected; selected = null;
    if (a.g === gi && a.slot === slot) { render(); return; }
    swapSlots(a, { g: gi, slot });
  }

  function swapSlots(a, b) {
    withBusy(async () => {
      const ga = groups[a.g], gb = groups[b.g];
      const ia = ga[a.slot], ib = gb[b.slot];
      ga[a.slot] = ib; gb[b.slot] = ia;
      // leere Plätze aufräumen
      groups.forEach((g) => { if (!g.front && g.back) { g.front = g.back; g.back = null; } });
      groups = groups.filter((g) => g.front);
      const touched = new Set([ga, gb].filter((g) => groups.includes(g)));
      for (const g of touched) await buildGroup(g);
    });
  }

  async function editItem(g, it) {
    if (busy) return;
    const src = await P.loadPhoto(it.source);
    const start = it.quad || P.defaultQuad(src, it.hint);
    const res = await window.BNEditor.open(src, start, 'Ziehe die vier Punkte genau auf die Ecken der Banknote.');
    free(src);
    await withBusy(async () => {
      if (res.full) { it.quad = null; it.conf = 'full'; } else { it.quad = res.quad; it.conf = 'manual'; }
      await processItem(it, false);
      await buildGroup(g);
    });
  }

  async function withBusy(fn) {
    if (busy) return;
    busy = true;
    document.body.classList.add('batch-busy');
    try { await fn(); } finally {
      busy = false;
      document.body.classList.remove('batch-busy');
      render();
    }
  }

  /* ---------- Fotos hinzufügen ---------- */

  async function addSources(sources) {
    if (!sources.length) return;
    await withBusy(async () => {
      const fresh = [];
      for (let i = 0; i < sources.length; i++) {
        showProgress(i, sources.length, 'Foto ' + (i + 1) + ' von ' + sources.length + ' wird zugeschnitten …');
        await tick();
        const s = sources[i];
        const it = { id: nextId++, source: s.blob, hint: s.hint || null, time: s.time, rot: 0, order: i };
        try { await processItem(it, true); fresh.push(it); } catch (e) { /* unlesbares Foto überspringen */ }
      }
      // Aufnahmezeit nur nutzen, wenn alle Fotos eine eindeutige haben; sonst gilt die Auswahl-Reihenfolge
      const times = fresh.map((x) => x.time);
      if (times.every((t) => t) && new Set(times).size === times.length) fresh.sort((a, b) => a.time - b.time);
      const newGroups = pairUp(fresh);
      items = items.concat(fresh);
      groups = groups.concat(newGroups);
      for (let i = 0; i < newGroups.length; i++) {
        showProgress(i, newGroups.length, 'Collage ' + (i + 1) + ' von ' + newGroups.length + ' …');
        await tick();
        await buildGroup(newGroups[i]);
      }
      showProgress(0, 0);
    });
  }

  $('#batch-files').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    const sources = [];
    for (const f of files) {
      let time = null;
      try { time = P.readExifDate(await f.arrayBuffer()); } catch (err) { /* egal */ }
      sources.push({ blob: f, time });
    }
    addSources(sources);
  });

  $('#batch-shoot').addEventListener('click', async () => {
    if (busy) return;
    const shots = [];
    for (;;) {
      const n = shots.length;
      const label = 'Schein ' + (Math.floor(n / 2) + 1) + ': ' + (n % 2 === 0 ? 'Vorderseite' : 'Rückseite');
      const res = await window.BNCamera.open(null, { series: true, label, count: n });
      if (!res) break;
      const blob = await toBlob(res.canvas, 'image/jpeg', 0.92);
      free(res.canvas);
      shots.push({ blob, hint: res.hint, time: null });
    }
    window.BNCamera.release();
    addSources(shots);
  });

  /* ---------- Speichern ---------- */

  saveBtn.addEventListener('click', async () => {
    const ready = groups.filter((g) => g.back && g.collage);
    if (!ready.length) return;
    const d = new Date(), z = (x) => String(x).padStart(2, '0');
    const stamp = d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes());
    const files = ready.map((g, i) => new File([g.collage], 'banknote-' + stamp + '-' + z(i + 1) + '.jpg', { type: 'image/jpeg' }));
    if (navigator.canShare && navigator.canShare({ files })) {
      try { await navigator.share({ files }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    // Fallback: nacheinander herunterladen
    for (const [i, f] of files.entries()) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(f); a.download = f.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      if (i < files.length - 1) await new Promise((r) => setTimeout(r, 350));
    }
    hint.textContent = 'Heruntergeladen. Alternativ: eine Collage oben gedrückt halten → „Zu Fotos hinzufügen“.';
    hint.hidden = false;
  });

  clearBtn.addEventListener('click', () => {
    if (busy) return;
    groups.forEach((g) => g.url && URL.revokeObjectURL(g.url));
    items = []; groups = []; selected = null; hint.hidden = true;
    render();
  });

  // Einstellungen geändert → Zuschnitt bzw. Collagen neu berechnen
  A.onChange(async (key) => {
    if (!items.length) return;
    await withBusy(async () => {
      if (key === 'margin') {
        for (let i = 0; i < items.length; i++) {
          showProgress(i, items.length, 'Zuschnitt wird angepasst … ' + (i + 1) + '/' + items.length);
          await tick();
          await processItem(items[i], false);
        }
      }
      for (let i = 0; i < groups.length; i++) {
        showProgress(i, groups.length, 'Collagen werden erneuert … ' + (i + 1) + '/' + groups.length);
        await tick();
        await buildGroup(groups[i]);
      }
      showProgress(0, 0);
    });
  });

  render();
  window.BNBatch = { pairUp, get groups() { return groups; }, get items() { return items; } };
})();
