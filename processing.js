/* Bildverarbeitung: Laden (inkl. EXIF), Banknoten-Erkennung, Zuschnitt, Drehen, Collage.
   Läuft komplett lokal im Browser – keine Bibliotheken, kein Upload. */
'use strict';

const MAX_EDGE = 2000;        // Fotos werden auf diese maximale Kantenlänge verkleinert
const DETECT_EDGE = 500;      // Arbeitsgröße für die Erkennung (schneller)
const CROP_MARGIN = 0.015;    // Rand um die erkannte Banknote (1,5 %)
const MAX_ANGLE = 20;         // maximaler Drehwinkel-Ausgleich in Grad

/* ---------- EXIF-Ausrichtung ---------- */

// Winziges 2x1-JPEG mit EXIF-Orientation 6. Dreht der Browser es automatisch,
// ist es danach 1x2 – dann müssen wir selbst nichts tun (aktuelles iOS-Safari).
const ORIENT_TEST = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDFoooryz7w/9k=';

let _autoOrientPromise = null;
function browserAppliesExif() {
  if (!_autoOrientPromise) {
    _autoOrientPromise = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth === 1 && img.naturalHeight === 2);
      img.onerror = () => resolve(true);
      img.src = ORIENT_TEST;
    });
  }
  return _autoOrientPromise;
}

// Liest den EXIF-Orientation-Wert (1–8) aus einem JPEG. 1 = normal.
function readExifOrientation(buffer) {
  try {
    const v = new DataView(buffer);
    if (v.getUint16(0) !== 0xFFD8) return 1;
    let off = 2;
    while (off + 4 < v.byteLength) {
      const marker = v.getUint16(off);
      const size = v.getUint16(off + 2);
      if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) { // "Exif"
        const tiff = off + 10;
        const little = v.getUint16(tiff) === 0x4949;
        const first = v.getUint32(tiff + 4, little);
        const dir = tiff + first;
        const n = v.getUint16(dir, little);
        for (let i = 0; i < n; i++) {
          const e = dir + 2 + i * 12;
          if (v.getUint16(e, little) === 0x0112) return v.getUint16(e + 8, little) || 1;
        }
        return 1;
      }
      if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA) break;
      off += 2 + size;
    }
  } catch (e) { /* ignorieren */ }
  return 1;
}

function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Bild konnte nicht geladen werden')); };
    img.src = url;
  });
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

// Lädt eine Datei, korrigiert die Ausrichtung und verkleinert auf MAX_EDGE.
async function loadPhoto(file) {
  const [img, auto, buf] = await Promise.all([
    loadImageFromBlob(file), browserAppliesExif(), file.arrayBuffer()
  ]);
  const orientation = auto ? 1 : readExifOrientation(buf);
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const swap = orientation >= 5 && orientation <= 8;
  const ow = swap ? ih : iw, oh = swap ? iw : ih;
  const scale = Math.min(1, MAX_EDGE / Math.max(ow, oh));
  const cw = Math.round(ow * scale), ch = Math.round(oh * scale);
  const c = makeCanvas(cw, ch);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Transformation je Orientation (in Zielkoordinaten)
  const W = cw, H = ch;
  switch (orientation) {
    case 2: ctx.setTransform(-1, 0, 0, 1, W, 0); break;
    case 3: ctx.setTransform(-1, 0, 0, -1, W, H); break;
    case 4: ctx.setTransform(1, 0, 0, -1, 0, H); break;
    case 5: ctx.setTransform(0, 1, 1, 0, 0, 0); break;
    case 6: ctx.setTransform(0, 1, -1, 0, W, 0); break;
    case 7: ctx.setTransform(0, -1, -1, 0, W, H); break;
    case 8: ctx.setTransform(0, -1, 1, 0, 0, H); break;
    default: break;
  }
  const dw = swap ? H : W, dh = swap ? W : H;
  ctx.drawImage(img, 0, 0, dw, dh);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return c;
}

/* ---------- Erkennung ---------- */

function otsu(hist, total) {
  let sum = 0;
  for (let i = 0; i < hist.length; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 0;
  const mean = sum / total;
  let varTotal = 0;
  for (let i = 0; i < hist.length; i++) varTotal += hist[i] * (i - mean) * (i - mean);
  varTotal /= total;
  for (let i = 0; i < hist.length; i++) {
    wB += hist[i];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = (wB / total) * (wF / total) * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = i; }
  }
  return { threshold: thr, separability: varTotal > 0 ? best / varTotal : 0 };
}

function median(arr) {
  const a = Array.from(arr).sort((x, y) => x - y);
  return a[a.length >> 1];
}

/**
 * Sucht die Banknote im Bild. Liefert {ok, angle, cx, cy, w, h, bg, reason}
 * in Koordinaten des übergebenen Canvas (angle in Grad).
 */
function detectNote(src) {
  const scale = Math.min(1, DETECT_EDGE / Math.max(src.width, src.height));
  const w = Math.max(8, Math.round(src.width * scale));
  const h = Math.max(8, Math.round(src.height * scale));
  const sx = src.width / w, sy = src.height / h;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const N = w * h;

  // 1) Hintergrundfarbe aus dem Bildrand schätzen (Median eines Randstreifens)
  const b = Math.max(2, Math.round(0.03 * Math.min(w, h)));
  const rs = [], gs = [], bs = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x >= b && x < w - b && y >= b && y < h - b) { x = w - b - 1; continue; }
      const i = (y * w + x) * 4;
      rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
    }
  }
  const bg = [median(rs), median(gs), median(bs)];

  // 2) Farbabstand zum Hintergrund, leicht geglättet (3x3)
  const dist = new Float32Array(N);
  for (let p = 0, i = 0; p < N; p++, i += 4) {
    const dr = data[i] - bg[0], dg = data[i + 1] - bg[1], db = data[i + 2] - bg[2];
    dist[p] = Math.sqrt(dr * dr + dg * dg + db * db);
  }
  const sm = new Uint8Array(N);
  const hist = new Float64Array(256);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          s += dist[yy * w + xx]; n++;
        }
      }
      const v = Math.min(255, Math.round((s / n) * (255 / 441.7)));
      sm[y * w + x] = v; hist[v]++;
    }
  }

  // 3) Schwellenwert per Otsu
  const { threshold, separability } = otsu(hist, N);
  const fail = (reason) => ({ ok: false, reason, bg });
  if (separability < 0.3 || threshold < 4) return fail('kein klarer Kontrast zum Hintergrund');

  const mask = new Uint8Array(N);
  for (let p = 0; p < N; p++) mask[p] = sm[p] > threshold ? 1 : 0;

  // 4) Größte zusammenhängende Fläche
  const label = new Int32Array(N);
  const stack = new Int32Array(N);
  let bestLabel = 0, bestSize = 0, cur = 0;
  for (let p = 0; p < N; p++) {
    if (!mask[p] || label[p]) continue;
    cur++;
    let sp = 0, size = 0;
    stack[sp++] = p; label[p] = cur;
    while (sp) {
      const q = stack[--sp]; size++;
      const x = q % w, y = (q / w) | 0;
      if (x > 0 && mask[q - 1] && !label[q - 1]) { label[q - 1] = cur; stack[sp++] = q - 1; }
      if (x < w - 1 && mask[q + 1] && !label[q + 1]) { label[q + 1] = cur; stack[sp++] = q + 1; }
      if (y > 0 && mask[q - w] && !label[q - w]) { label[q - w] = cur; stack[sp++] = q - w; }
      if (y < h - 1 && mask[q + w] && !label[q + w]) { label[q + w] = cur; stack[sp++] = q + w; }
    }
    if (size > bestSize) { bestSize = size; bestLabel = cur; }
  }
  if (!bestLabel) return fail('nichts gefunden');

  // Löcher füllen: alles, was vom Rand aus nicht erreichbar ist, gehört zur Banknote
  const obj = new Uint8Array(N);
  for (let p = 0; p < N; p++) obj[p] = label[p] === bestLabel ? 1 : 0;
  const outside = new Uint8Array(N);
  let sp = 0;
  const pushOut = (q) => { if (!obj[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } };
  for (let x = 0; x < w; x++) { pushOut(x); pushOut((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { pushOut(y * w); pushOut(y * w + w - 1); }
  while (sp) {
    const q = stack[--sp];
    const x = q % w, y = (q / w) | 0;
    if (x > 0) pushOut(q - 1);
    if (x < w - 1) pushOut(q + 1);
    if (y > 0) pushOut(q - w);
    if (y < h - 1) pushOut(q + w);
  }
  let filledArea = 0;
  for (let p = 0; p < N; p++) if (!outside[p]) filledArea++;

  // Randpunkte der Fläche
  const px = [], py = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (outside[p]) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
          outside[p - 1] || outside[p + 1] || outside[p - w] || outside[p + w]) {
        px.push(x + 0.5); py.push(y + 0.5);
      }
    }
  }

  // 5) Kleinstes umschließendes Rechteck im Winkelbereich ±MAX_ANGLE
  const fit = (deg) => {
    const a = deg * Math.PI / 180, co = Math.cos(a), si = Math.sin(a);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < px.length; i++) {
      const u = px[i] * co + py[i] * si, v = -px[i] * si + py[i] * co;
      if (u < u0) u0 = u; if (u > u1) u1 = u;
      if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    return { deg, u0, u1, v0, v1, area: (u1 - u0 + 1) * (v1 - v0 + 1) };
  };
  let best = fit(0);
  for (let d = -MAX_ANGLE; d <= MAX_ANGLE; d += 0.5) { const f = fit(d); if (f.area < best.area) best = f; }
  const coarse = best.deg;
  for (let d = coarse - 0.5; d <= coarse + 0.5; d += 0.05) {
    if (Math.abs(d) > MAX_ANGLE) continue;
    const f = fit(d); if (f.area < best.area) best = f;
  }

  const rw = best.u1 - best.u0 + 1, rh = best.v1 - best.v0 + 1;
  const fillRatio = filledArea / best.area;
  const areaFrac = filledArea / N;
  const aspect = Math.max(rw, rh) / Math.min(rw, rh);

  // 6) Plausibilitätsprüfung
  if (areaFrac < 0.04) return fail('Fläche zu klein');
  if (areaFrac > 0.97) return fail('Fläche füllt das ganze Bild');
  if (fillRatio < 0.85) return fail('Form ist kein Rechteck');
  if (aspect > 3.5) return fail('Seitenverhältnis unplausibel');

  const a = best.deg * Math.PI / 180, co = Math.cos(a), si = Math.sin(a);
  const uc = (best.u0 + best.u1) / 2, vc = (best.v0 + best.v1) / 2;
  const cx = uc * co - vc * si, cy = uc * si + vc * co;
  // Seiten in Originalkoordinaten (bei ungleicher Skalierung grob gemittelt)
  const s = (sx + sy) / 2;
  return {
    ok: true, angle: best.deg, cx: cx * sx, cy: cy * sy, w: rw * s, h: rh * s, bg,
    stats: { separability, threshold, fillRatio, areaFrac, aspect }
  };
}

/* ---------- Zuschnitt, Drehung, Collage ---------- */

// Schneidet die erkannte Banknote aus und richtet sie gerade aus.
function cropToNote(src, det) {
  const m = Math.round(CROP_MARGIN * Math.max(det.w, det.h));
  const out = makeCanvas(det.w + 2 * m, det.h + 2 * m);
  const ctx = out.getContext('2d');
  ctx.fillStyle = 'rgb(' + det.bg.join(',') + ')';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(-det.angle * Math.PI / 180);
  ctx.drawImage(src, -det.cx, -det.cy);
  return out;
}

// Dreht ein Canvas um quarter × 90° im Uhrzeigersinn.
function rotateQuarter(src, quarter) {
  const q = ((quarter % 4) + 4) % 4;
  if (q === 0) return src;
  const swap = q % 2 === 1;
  const out = makeCanvas(swap ? src.height : src.width, swap ? src.width : src.height);
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(q * Math.PI / 2);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

// Erzeugt das fertige Bild eines Fotos gemäß den Einstellungen.
function processPhoto(src, { autoCrop, rotation }) {
  let base = src, det = null;
  if (autoCrop) {
    det = detectNote(src);
    if (det.ok) base = cropToNote(src, det);
  }
  return { canvas: rotateQuarter(base, rotation), detection: det };
}

/* Collage-Einstellungen – hier leicht änderbar */
const COLLAGE = {
  width: 1600,               // Breite in Pixel
  padding: 70,               // Außenrand
  gap: 70,                   // Abstand zwischen den Fotos
  background: '#ffffff',     // Hintergrundfarbe
  shadow: { color: 'rgba(0,0,0,0.22)', blur: 28, offsetY: 8 },
  maxHeightRatio: 1.0        // max. Höhe je Foto relativ zur Innenbreite (für Hochformat)
};

function buildCollage(front, back, opt = COLLAGE) {
  const inner = opt.width - 2 * opt.padding;
  const maxH = inner * opt.maxHeightRatio;
  const fit = (c) => {
    const s = Math.min(inner / c.width, maxH / c.height);
    return { w: Math.round(c.width * s), h: Math.round(c.height * s) };
  };
  const a = fit(front), b = fit(back);
  const height = opt.padding * 2 + a.h + opt.gap + b.h;
  const out = makeCanvas(opt.width, height);
  const ctx = out.getContext('2d');
  ctx.fillStyle = opt.background;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const draw = (c, d, y) => {
    const x = Math.round((opt.width - d.w) / 2);
    ctx.save();
    ctx.shadowColor = opt.shadow.color;
    ctx.shadowBlur = opt.shadow.blur;
    ctx.shadowOffsetY = opt.shadow.offsetY;
    ctx.fillStyle = opt.background;
    ctx.fillRect(x, y, d.w, d.h);   // Fläche für den Schatten
    ctx.restore();
    ctx.drawImage(c, x, y, d.w, d.h);
  };
  draw(front, a, opt.padding);
  draw(back, b, opt.padding + a.h + opt.gap);
  return out;
}

window.BNProcessing = { loadPhoto, detectNote, cropToNote, rotateQuarter, processPhoto, buildCollage, readExifOrientation, COLLAGE };
