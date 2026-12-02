/* Bildverarbeitung: Laden (inkl. EXIF), Banknoten-Erkennung, Entzerren, Drehen, Collage.
   Läuft komplett lokal im Browser – keine Bibliotheken, kein Upload. */
'use strict';

const MAX_EDGE = 2000;        // Fotos werden auf diese maximale Kantenlänge verkleinert
const DETECT_EDGE = 640;      // Arbeitsgröße für die Erkennung
const CROP_MARGIN = 0.015;    // Standard-Rand um die erkannte Banknote (1,5 %), in den Einstellungen änderbar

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

// Aufnahmezeitpunkt (EXIF DateTimeOriginal) als Zeitstempel in ms, sonst null
function readExifDate(buffer) {
  try {
    const v = new DataView(buffer);
    if (v.getUint16(0) !== 0xFFD8) return null;
    let off = 2;
    while (off + 4 < v.byteLength) {
      const marker = v.getUint16(off), size = v.getUint16(off + 2);
      if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) {
        const tiff = off + 10, little = v.getUint16(tiff) === 0x4949;
        const ifd = (start) => {
          const n = v.getUint16(start, little), out = {};
          for (let i = 0; i < n; i++) { const e = start + 2 + i * 12; out[v.getUint16(e, little)] = { count: v.getUint32(e + 4, little), val: v.getUint32(e + 8, little) }; }
          return out;
        };
        const ifd0 = ifd(tiff + v.getUint32(tiff + 4, little));
        let dt = null, sub = 0;
        const str = (t) => { let s = ''; for (let i = 0; i < t.count - 1; i++) s += String.fromCharCode(v.getUint8(tiff + t.val + i)); return s; };
        if (ifd0[0x8769]) {
          const ex = ifd(tiff + ifd0[0x8769].val);
          if (ex[0x9003]) dt = str(ex[0x9003]);
          if (ex[0x9291] && ex[0x9291].count > 1) {
            const t = ex[0x9291]; let s2 = '';
            if (t.count <= 4) { for (let i = 0; i < t.count - 1; i++) s2 += String.fromCharCode((t.val >> (little ? 8 * i : 24 - 8 * i)) & 255); } else s2 = str(t);
            sub = parseFloat('0.' + s2.replace(/\D/g, '')) || 0;
          }
        }
        if (!dt && ifd0[0x0132]) dt = str(ifd0[0x0132]);
        const m = dt && dt.match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
        return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() + sub * 1000 : null;
      }
      if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA) break;
      off += 2 + size;
    }
  } catch (e) { /* ignorieren */ }
  return null;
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

/* ---------- Hilfsfunktionen ---------- */

const clamp01 = (v) => Math.max(0, Math.min(1, v));

function readPixels(src, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(src.width, src.height));
  const w = Math.max(16, Math.round(src.width * scale));
  const h = Math.max(16, Math.round(src.height * scale));
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const N = w * h;
  const r = new Float32Array(N), g = new Float32Array(N), b = new Float32Array(N), gray = new Float32Array(N);
  for (let p = 0, i = 0; p < N; p++, i += 4) {
    r[p] = d[i]; g[p] = d[i + 1]; b[p] = d[i + 2];
    gray[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  }
  return { w, h, N, r: boxBlur(r, w, h, 1), g: boxBlur(g, w, h, 1), b: boxBlur(b, w, h, 1), gray: boxBlur(gray, w, h, 1),
    sx: src.width / w, sy: src.height / h };
}

function boxBlur(a, w, h, rad) {
  const tmp = new Float32Array(a.length), out = new Float32Array(a.length);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = -rad; k <= rad; k++) { const xx = x + k; if (xx >= 0 && xx < w) { s += a[o + xx]; n++; } }
      tmp[o + x] = s / n;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = -rad; k <= rad; k++) { const yy = y + k; if (yy >= 0 && yy < h) { s += tmp[yy * w + x]; n++; } }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

// Morphologie (quadratisches Fenster, separierbar). op: 'dilate' | 'erode'
function morph(m, w, h, rad, op) {
  if (rad <= 0) return m;
  const tmp = new Uint8Array(m.length), out = new Uint8Array(m.length);
  const want = op === 'dilate';
  const pass = (src, dst, len, count, idx) => {
    for (let line = 0; line < count; line++) {
      let s = 0;
      for (let k = 0; k <= Math.min(rad, len - 1); k++) s += src[idx(line, k)];
      for (let i = 0; i < len; i++) {
        const lo = Math.max(0, i - rad), hi = Math.min(len - 1, i + rad);
        const n = hi - lo + 1;
        dst[idx(line, i)] = want ? (s > 0 ? 1 : 0) : (s === n ? 1 : 0);
        const add = i + rad + 1, rem = i - rad;
        if (add < len) s += src[idx(line, add)];
        if (rem >= 0) s -= src[idx(line, rem)];
      }
    }
  };
  pass(m, tmp, w, h, (line, i) => line * w + i);
  pass(tmp, out, h, w, (line, i) => i * w + line);
  return out;
}

function otsuThreshold(values, N, bins, maxVal) {
  const hist = new Float64Array(bins);
  const f = (bins - 1) / maxVal;
  for (let p = 0; p < N; p++) hist[Math.min(bins - 1, Math.max(0, Math.round(values[p] * f)))]++;
  let sum = 0; for (let i = 0; i < bins; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = -1, thr = 0;
  for (let i = 0; i < bins; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = N - wB; if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = i; }
  }
  return (thr + 0.5) / f;
}

function percentile(values, q, step) {
  const s = [];
  for (let i = 0; i < values.length; i += step) s.push(values[i]);
  s.sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] || 0;
}

/* ---------- Hintergrundmodell ---------- */

// Stichproben aus dem Bereich, der sicher Hintergrund ist: außerhalb des Rahmens oder am Bildrand.
function backgroundSamples(w, h, hint) {
  const idx = [];
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / 25000)));
  if (hint) {
    const ex = 0.07 * Math.max(w, h);
    const x0 = hint.x - ex, x1 = hint.x + hint.w + ex, y0 = hint.y - ex, y1 = hint.y + hint.h + ex;
    for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step)
      if (x < x0 || x > x1 || y < y0 || y > y1) idx.push(y * w + x);
  }
  if (idx.length < 400) {
    idx.length = 0;
    const bw = Math.max(2, Math.round(0.04 * Math.min(w, h)));
    for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step)
      if (x < bw || x >= w - bw || y < bw || y >= h - bw) idx.push(y * w + x);
  }
  return idx;
}

// Robuste Ebene a + b·x + c·y je Farbkanal (gleicht Lichtverläufe aus).
function fitPlane(vals, idx, w, h) {
  let coef = [0, 0, 0];
  let use = idx;
  for (let iter = 0; iter < 2; iter++) {
    let s1 = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, sv = 0, svx = 0, svy = 0;
    for (const p of use) {
      const x = (p % w) / w, y = ((p / w) | 0) / h, v = vals[p];
      s1++; sx += x; sy += y; sxx += x * x; sxy += x * y; syy += y * y; sv += v; svx += v * x; svy += v * y;
    }
    const A = [[s1, sx, sy], [sx, sxx, sxy], [sy, sxy, syy]], B = [sv, svx, svy];
    const sol = solve3(A, B);
    if (!sol) { coef = [sv / Math.max(1, s1), 0, 0]; break; }
    coef = sol;
    if (iter === 0) {
      const res = use.map((p) => Math.abs(vals[p] - (coef[0] + coef[1] * (p % w) / w + coef[2] * ((p / w) | 0) / h)));
      const sorted = res.slice().sort((a, b) => a - b);
      const lim = Math.max(6, 2.5 * sorted[sorted.length >> 1]);
      const keep = use.filter((p, i) => res[i] <= lim);
      if (keep.length < 50) break;
      use = keep;
    }
  }
  return coef;
}

function solve3(A, B) {
  const M = A.map((row, i) => [...row, B[i]]);
  for (let c = 0; c < 3; c++) {
    let piv = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-9) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
    }
  }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}

/* ---------- Geometrie ---------- */

function convexHull(xs, ys) {
  const n = xs.length;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => xs[a] - xs[b] || ys[a] - ys[b]);
  const cross = (o, a, b) => (xs[a] - xs[o]) * (ys[b] - ys[o]) - (ys[a] - ys[o]) * (xs[b] - xs[o]);
  const lower = [], upper = [];
  for (const i of idx) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop(); lower.push(i); }
  for (let k = idx.length - 1; k >= 0; k--) { const i = idx[k]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop(); upper.push(i); }
  upper.pop(); lower.pop();
  return lower.concat(upper).map((i) => [xs[i], ys[i]]);
}

function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return Math.abs(a) / 2;
}

// Kleinstes umschließendes Rechteck (beliebiger Winkel) über die Kanten der konvexen Hülle.
function minAreaRect(hull) {
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i], q = hull[(i + 1) % hull.length];
    const ang = Math.atan2(q[1] - p[1], q[0] - p[0]);
    const c = Math.cos(ang), s = Math.sin(ang);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, y] of hull) {
      const u = x * c + y * s, v = -x * s + y * c;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, c, s, u0, u1, v0, v1 };
  }
  const { c, s, u0, u1, v0, v1 } = best;
  const toXY = (u, v) => [u * c - v * s, u * s + v * c];
  best.corners = [toXY(u0, v0), toXY(u1, v0), toXY(u1, v1), toXY(u0, v1)];
  best.center = toXY((u0 + u1) / 2, (v0 + v1) / 2);
  return best;
}

// Ecken in Reihenfolge oben-links, oben-rechts, unten-rechts, unten-links (minimale Drehung).
function orderQuad(q) {
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  const pts = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let bestK = 0, bestA = Infinity;
  for (let k = 0; k < 4; k++) {
    const a = pts[k], b = pts[(k + 1) % 4];
    const ang = Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0]));
    if (ang < bestA) { bestA = ang; bestK = k; }
  }
  return [0, 1, 2, 3].map((i) => pts[(bestK + i) % 4].slice());
}

function isConvex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-9) return false;
    const s = Math.sign(cr);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function quadAspect(q) {
  const wq = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, hq = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
  return Math.max(wq, hq) / Math.max(1e-6, Math.min(wq, hq));
}

// Verfeinert die Ecken, indem an jede Seite eine Gerade angepasst wird (robust bei runden/abgestoßenen Ecken).
function refineQuad(q, bx, by) {
  const lines = [];
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4];
    const L = dist(a, b); if (L < 8) return q;
    const dx = (b[0] - a[0]) / L, dy = (b[1] - a[1]) / L;
    const tol = Math.max(2.5, 0.035 * L);
    let n = 0, mx = 0, my = 0;
    const sel = [];
    for (let i = 0; i < bx.length; i++) {
      const px = bx[i] - a[0], py = by[i] - a[1];
      const t = (px * dx + py * dy) / L, d = Math.abs(-px * dy + py * dx);
      if (t > 0.12 && t < 0.88 && d < tol) { sel.push(i); mx += bx[i]; my += by[i]; n++; }
    }
    if (n < 12) return q;
    mx /= n; my /= n;
    let sxx = 0, sxy = 0, syy = 0;
    for (const i of sel) { const ux = bx[i] - mx, uy = by[i] - my; sxx += ux * ux; sxy += ux * uy; syy += uy * uy; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    lines.push({ px: mx, py: my, dx: Math.cos(th), dy: Math.sin(th) });
  }
  const out = [];
  for (let k = 0; k < 4; k++) {
    const l1 = lines[(k + 3) % 4], l2 = lines[k];
    const cr = l1.dx * l2.dy - l1.dy * l2.dx;
    if (Math.abs(cr) < 1e-6) return q;
    const t = ((l2.px - l1.px) * l2.dy - (l2.py - l1.py) * l2.dx) / cr;
    out.push([l1.px + t * l1.dx, l1.py + t * l1.dy]);
  }
  const diag = dist(q[0], q[2]);
  for (let k = 0; k < 4; k++) if (dist(out[k], q[k]) > 0.06 * diag) return q;
  return isConvex(out) ? out : q;
}

/* ---------- Kanten-Einrastung ---------- */

// Gradienten je Farbkanal (für die Kantenstärke senkrecht zu einer Seite)
function gradients(P) {
  const { w, h, N } = P;
  const chs = [P.r, P.g, P.b];
  const gx = chs.map(() => new Float32Array(N)), gy = chs.map(() => new Float32Array(N));
  for (let c = 0; c < 3; c++) {
    const a = chs[c], X = gx[c], Y = gy[c];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      X[p] = (a[p - w + 1] + 2 * a[p + 1] + a[p + w + 1] - a[p - w - 1] - 2 * a[p - 1] - a[p + w - 1]) / 4;
      Y[p] = (a[p + w - 1] + 2 * a[p + w] + a[p + w + 1] - a[p - w - 1] - 2 * a[p - w] - a[p - w + 1]) / 4;
    }
  }
  return { gx, gy, w, h };
}

function edgeScore(G, ax, ay, bx, by, nx, ny) {
  const M = 48;
  let s = 0, n = 0;
  for (let i = 0; i < M; i++) {
    const t = 0.08 + 0.84 * (i / (M - 1));
    const x = Math.round(ax + (bx - ax) * t), y = Math.round(ay + (by - ay) * t);
    if (x < 1 || y < 1 || x >= G.w - 1 || y >= G.h - 1) continue;
    const p = y * G.w + x;
    let best = 0;
    for (let c = 0; c < 3; c++) { const v = Math.abs(G.gx[c][p] * nx + G.gy[c][p] * ny); if (v > best) best = v; }
    s += best; n++;
  }
  return n > M / 2 ? s / n : 0;
}

// Mittlere Farbe entlang einer Linie
function lineColor(P, ax, ay, bx, by, t0 = 0.08, t1 = 0.92) {
  const M = 40;
  let r = 0, g = 0, bb = 0, n = 0;
  for (let i = 0; i < M; i++) {
    const t = t0 + (t1 - t0) * (i / (M - 1));
    const x = Math.round(ax + (bx - ax) * t), y = Math.round(ay + (by - ay) * t);
    if (x < 0 || y < 0 || x >= P.w || y >= P.h) continue;
    const p = y * P.w + x;
    r += P.r[p]; g += P.g[p]; bb += P.b[p]; n++;
  }
  return n > M / 2 ? [r / n, g / n, bb / n] : null;
}

// Abweichung vom Untergrund: Farbänderung und Aufhellen zählen voll, Abdunkeln (Schatten) wenig
function colorDev(c, bg, wDark = 0.3) {
  const nb = Math.hypot(bg[0], bg[1], bg[2]) || 1;
  const k = (c[0] * bg[0] + c[1] * bg[1] + c[2] * bg[2]) / (nb * nb);
  const ch = Math.hypot(c[0] - k * bg[0], c[1] - k * bg[1], c[2] - k * bg[2]);
  const lum = k >= 1 ? (k - 1) * nb : (1 - k) * nb * wDark;
  return Math.hypot(ch, lum);
}

// Zieht jede Seite auf die echte Papierkante: Linie von weit außen nach innen schieben, bis sie sich
// vom Untergrund unterscheidet (findet auch hellen Papierrand auf hellem Tisch). Jede Seite wird in zwei
// Hälften abgetastet (korrigiert den Winkel). Danach Feinabgleich an der stärksten Kante.
function snapQuad(q, G, P) {
  const wq = Math.min(dist(q[0], q[1]), dist(q[3], q[2])), hq = Math.min(dist(q[0], q[3]), dist(q[1], q[2]));
  const R = Math.max(3, Math.round(0.05 * Math.min(wq, hq)));
  const ROut = Math.max(R + 12, Math.round(Math.max(0.6 * Math.min(wq, hq), 0.4 * Math.max(wq, hq))));
  const lines = [];
  let total = 0, unsure = false;
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4];
    const L = dist(a, b);
    const dx = (b[0] - a[0]) / L, dy = (b[1] - a[1]) / L;
    const nx = dy, ny = -dx;                // nach außen (Ecken im Uhrzeigersinn)
    const at = (d) => [a[0] + nx * d, a[1] + ny * d, b[0] + nx * d, b[1] + ny * d];
    const ok = (d) => at(d).every((v, i) => v >= 0 && v < (i % 2 ? P.h : P.w));
    let dOut = ROut;
    while (dOut > R && !ok(dOut)) dOut -= 1;

    const scan = (t0, t1) => {
      const prof = [];
      for (let d = dOut; d >= -R; d -= 1) { const c = lineColor(P, ...at(d), t0, t1); if (c) prof.push({ d, c }); }
      if (prof.length <= 16 || dOut <= R + 8) return null;
      const outerN = Math.max(6, Math.min(14, Math.floor(prof.length / 4)));
      const ref = prof.slice(0, outerN);
      const mean = [0, 1, 2].map((i) => ref.reduce((s, p) => s + p.c[i], 0) / ref.length);
      const noise = Math.sqrt(ref.reduce((s, p) => s + colorDev(p.c, mean) ** 2, 0) / ref.length);
      const thr = Math.max(5, 4 * noise);
      for (let i = outerN; i < prof.length - 1; i++) {
        const win = prof.slice(Math.max(0, i - 11), i - 3);
        const bgc = [0, 1, 2].map((j) => win.reduce((s, p) => s + p.c[j], 0) / win.length);
        if (colorDev(prof[i].c, bgc) > thr && colorDev(prof[i + 1].c, bgc) > thr) {
          // Nur dunkler (Schatten?) → folgt innerhalb weniger Pixel eine echte Farb-/Helligkeitskante, ist das die Papierkante
          if (colorDev(prof[i].c, bgc, 0) <= thr) {
            for (let j = i + 1; j < Math.min(prof.length - 1, i + 11); j++) {
              if (colorDev(prof[j].c, bgc, 0) > thr && colorDev(prof[j + 1].c, bgc, 0) > thr) return prof[j].d + 0.5;
            }
          }
          return prof[i].d + 0.5;
        }
      }
      return null;
    };
    const h1 = scan(0.06, 0.48), h2 = scan(0.52, 0.94);
    let pickA = null, pickB = null;
    if (h1 !== null && h2 !== null) {
      if (Math.abs(h1 - h2) > 0.15 * L) {
        // Hälften widersprechen sich stark: äußere Kante nehmen (lieber zu viel als zu wenig), Nutzer prüfen lassen
        pickA = pickB = Math.max(h1, h2); unsure = true;
      } else {
        const slope = (h2 - h1) / 0.46;     // Offsets bei t=0.27 / t=0.73 → Endpunkte
        pickA = h1 - slope * 0.27; pickB = h2 + slope * 0.27;
      }
    } else if (h1 !== null || h2 !== null) { pickA = pickB = (h1 !== null ? h1 : h2); unsure = true; }
    if (pickA === null) {
      // Fallback: stärkste Kante nahe der bisherigen Lage
      let best = -1, pick = 0;
      for (let d = -R; d <= R; d += 0.5) { const e = edgeScore(G, ...at(d), nx, ny); if (e > best) { best = e; pick = d; } }
      pickA = pickB = pick;
    }
    // Feinabgleich: Position und Winkel auf die stärkste Kante in ±2 px
    let best = { da: pickA, db: pickB, e: -1 };
    for (let da = pickA - 2; da <= pickA + 2; da += 0.5) for (let db = pickB - 2; db <= pickB + 2; db += 0.5) {
      const e = edgeScore(G, a[0] + nx * da, a[1] + ny * da, b[0] + nx * db, b[1] + ny * db, nx, ny);
      if (e > best.e) best = { da, db, e };
    }
    total += Math.max(0, best.e);
    const pa = [a[0] + nx * best.da, a[1] + ny * best.da], pb = [b[0] + nx * best.db, b[1] + ny * best.db];
    lines.push({ px: pa[0], py: pa[1], dx: pb[0] - pa[0], dy: pb[1] - pa[1] });
  }
  const res = (quad) => ({ quad, edge: total / 4, unsure });
  const out = [];
  for (let k = 0; k < 4; k++) {
    const l1 = lines[(k + 3) % 4], l2 = lines[k];
    const cr = l1.dx * l2.dy - l1.dy * l2.dx;
    if (Math.abs(cr) < 1e-9) return res(q);
    const t = ((l2.px - l1.px) * l2.dy - (l2.py - l1.py) * l2.dx) / cr;
    out.push([l1.px + t * l1.dx, l1.py + t * l1.dy]);
  }
  const diag = dist(q[0], q[2]);
  for (let k = 0; k < 4; k++) if (dist(out[k], q[k]) > 0.45 * diag) return res(q);
  return isConvex(out) ? res(out) : res(q);
}

// Prüft einen Streifen direkt außerhalb jeder Seite: sieht er aus wie Untergrund (oder Schatten)?
function outsideLooksLikeBackground(q, S, w, h, limit) {
  const wq = Math.min(dist(q[0], q[1]), dist(q[3], q[2])), hq = Math.min(dist(q[0], q[3]), dist(q[1], q[2]));
  const depth = Math.max(4, 0.06 * Math.min(wq, hq));
  let worst = 0;
  for (let k = 0; k < 4; k++) {
    const a = q[k], b = q[(k + 1) % 4], L = dist(a, b);
    const nx = (b[1] - a[1]) / L, ny = -(b[0] - a[0]) / L;
    let s = 0, n = 0;
    for (let i = 0; i < 30; i++) {
      const t = 0.1 + 0.8 * i / 29;
      for (let d = 3; d <= 3 + depth; d += 1.5) {
        const x = Math.round(a[0] + (b[0] - a[0]) * t + nx * d), y = Math.round(a[1] + (b[1] - a[1]) * t + ny * d);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        s += S[y * w + x]; n++;
      }
    }
    if (n) worst = Math.max(worst, s / n);
  }
  return { ok: worst <= limit, worst };
}

/* ---------- Kandidaten ---------- */

// Prüft eine Maske: größte Flächen → Form → Bewertung. Liefert die besten Kandidaten.
function evaluateMask(mask, P, hint, method) {
  const { w, h, N } = P;
  const rad = Math.max(1, Math.round(Math.max(w, h) * 0.004));
  let m = morph(mask, w, h, rad, 'erode'); m = morph(m, w, h, rad, 'dilate');
  m = morph(m, w, h, rad, 'dilate'); m = morph(m, w, h, rad, 'erode');

  const label = new Int32Array(N), stack = new Int32Array(N);
  const comps = [];
  let cur = 0;
  const minSize = 0.015 * N;
  for (let p = 0; p < N; p++) {
    if (!m[p] || label[p]) continue;
    cur++;
    let sp = 0, size = 0;
    stack[sp++] = p; label[p] = cur;
    while (sp) {
      const q = stack[--sp]; size++;
      const x = q % w;
      if (x > 0 && m[q - 1] && !label[q - 1]) { label[q - 1] = cur; stack[sp++] = q - 1; }
      if (x < w - 1 && m[q + 1] && !label[q + 1]) { label[q + 1] = cur; stack[sp++] = q + 1; }
      if (q >= w && m[q - w] && !label[q - w]) { label[q - w] = cur; stack[sp++] = q - w; }
      if (q < N - w && m[q + w] && !label[q + w]) { label[q + w] = cur; stack[sp++] = q + w; }
    }
    if (size >= minSize) comps.push({ id: cur, size });
  }
  comps.sort((a, b) => b.size - a.size);
  const out = [];
  for (const comp of comps.slice(0, 3)) {
    const cand = analyzeRegion(label, comp.id, stack, P, hint);
    if (cand) { cand.method = method; out.push(cand); }
  }
  return out;
}

function analyzeRegion(label, id, stack, P, hint) {
  const { w, h, N } = P;
  // Löcher füllen: alles, was vom Rand aus nicht erreichbar ist, gehört dazu
  const outside = new Uint8Array(N);
  let sp = 0;
  const push = (q) => { if (label[q] !== id && !outside[q]) { outside[q] = 1; stack[sp++] = q; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const q = stack[--sp], x = q % w;
    if (x > 0) push(q - 1);
    if (x < w - 1) push(q + 1);
    if (q >= w) push(q - w);
    if (q < N - w) push(q + w);
  }
  let area = 0, onBorder = 0, inHint = 0, inHintEx = 0;
  const bx = [], by = [];
  let hx0, hx1, hy0, hy1, ex0, ex1, ey0, ey1;
  if (hint) {
    hx0 = hint.x; hx1 = hint.x + hint.w; hy0 = hint.y; hy1 = hint.y + hint.h;
    const e = 0.15 * Math.max(hint.w, hint.h);
    ex0 = hx0 - e; ex1 = hx1 + e; ey0 = hy0 - e; ey1 = hy1 + e;
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (outside[p]) continue;
      area++;
      const border = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      if (border) onBorder++;
      if (border || outside[p - 1] || outside[p + 1] || outside[p - w] || outside[p + w]) { bx.push(x + 0.5); by.push(y + 0.5); }
      if (hint) {
        if (x >= hx0 && x <= hx1 && y >= hy0 && y <= hy1) inHint++;
        if (x >= ex0 && x <= ex1 && y >= ey0 && y <= ey1) inHintEx++;
      }
    }
  }
  if (bx.length < 20) return null;
  const hull = convexHull(bx, by);
  if (hull.length < 4) return null;
  const hullArea = polyArea(hull);
  const rect = minAreaRect(hull);
  // Startecken: extremste Hüllpunkte in Richtung der Rechteckecken
  let quad = rect.corners.map((cpt) => {
    const dx = cpt[0] - rect.center[0], dy = cpt[1] - rect.center[1];
    let best = hull[0], bv = -Infinity;
    for (const p of hull) { const v = (p[0] - rect.center[0]) * dx + (p[1] - rect.center[1]) * dy; if (v > bv) { bv = v; best = p; } }
    return best.slice();
  });
  if (!isConvex(quad)) quad = rect.corners;
  quad = refineQuad(quad, bx, by);
  quad = orderQuad(quad);
  const quadArea = polyArea(quad);

  const fill = Math.min(area, quadArea) / Math.max(area, quadArea);
  const solidity = area / Math.max(1, hullArea);
  const aspect = quadAspect(quad);
  const areaFrac = area / N;
  const borderTouch = onBorder / bx.length;

  let s = 1;
  s *= clamp01((fill - 0.72) / 0.2);
  s *= clamp01((solidity - 0.8) / 0.12);
  if (aspect < 1.1 || aspect > 3.4) s *= 0.15;
  else if (aspect < 1.25 || aspect > 2.8) s *= 0.6;
  if (areaFrac < 0.02 || areaFrac > 0.96) s = 0;
  else if (areaFrac < 0.06) s *= 0.5;
  s *= Math.max(0.15, 1 - borderTouch * 6);
  let containment = 1, coverage = 1;
  if (hint) {
    containment = inHintEx / area;
    coverage = inHint / Math.max(1, hint.w * hint.h);
    s *= 0.2 + 0.8 * containment * containment;
    s *= 0.35 + 0.65 * clamp01(coverage / 0.55);
  } else {
    s *= 0.75 + 0.25 * clamp01(areaFrac / 0.25);
  }
  return { quad, score: s, metrics: { fill, solidity, aspect, areaFrac, borderTouch, containment, coverage } };
}

/**
 * Sucht die Banknote. hint (optional): {x,y,w,h} normiert 0..1 – der Rahmen aus der Kamera-Ansicht.
 * Liefert { confidence: 'high'|'low'|'none', quad: [[x,y]×4] (oben-links, oben-rechts, unten-rechts, unten-links)
 *           in Pixeln des übergebenen Bildes, bg: [r,g,b], score, method }.
 */
function detectNote(src, opts = {}) {
  const P = readPixels(src, opts.fast ? 320 : DETECT_EDGE);
  const { w, h, N } = P;
  const hint = opts.hint ? { x: opts.hint.x * w, y: opts.hint.y * h, w: opts.hint.w * w, h: opts.hint.h * h } : null;

  // Hintergrund (mit Lichtverlauf) schätzen
  const samples = backgroundSamples(w, h, hint);
  const planes = [P.r, P.g, P.b].map((ch) => fitPlane(ch, samples, w, h));
  const D = new Float32Array(N);
  for (let p = 0; p < N; p++) {
    const x = (p % w) / w, y = ((p / w) | 0) / h;
    let s = 0;
    const chs = [P.r, P.g, P.b];
    for (let c = 0; c < 3; c++) { const pl = planes[c]; const d = chs[c][p] - (pl[0] + pl[1] * x + pl[2] * y); s += d * d; }
    D[p] = Math.sqrt(s);
  }
  // Schatten-unempfindlicher Abstand: Abdunkeln ohne Farbänderung zählt kaum
  const S = new Float32Array(N);
  {
    const chs = [P.r, P.g, P.b];
    for (let p = 0; p < N; p++) {
      const x = (p % w) / w, y = ((p / w) | 0) / h;
      let ib = 0, bb = 0;
      const B = [0, 0, 0];
      for (let c = 0; c < 3; c++) { const pl = planes[c]; B[c] = Math.max(1, pl[0] + pl[1] * x + pl[2] * y); ib += chs[c][p] * B[c]; bb += B[c] * B[c]; }
      const k = ib / bb, nb = Math.sqrt(bb);
      let ch = 0;
      for (let c = 0; c < 3; c++) { const d = chs[c][p] - k * B[c]; ch += d * d; }
      const lum = k >= 1 ? (k - 1) * nb : (1 - k) * nb * 0.2;
      S[p] = Math.sqrt(ch + lum * lum);
    }
  }
  const bgS = samples.map((p) => S[p]).sort((a, b) => a - b);
  const noiseS = bgS[Math.floor(bgS.length * 0.9)] || 0;
  const bgD = samples.map((p) => D[p]).sort((a, b) => a - b);
  const noise = bgD[Math.floor(bgD.length * 0.9)] || 0;
  const bgColor = planes.map((pl) => Math.round(Math.max(0, Math.min(255, pl[0] + pl[1] * 0.5 + pl[2] * 0.5))));

  const candidates = [];
  const tryMask = (fn, method) => {
    const mask = new Uint8Array(N);
    let cnt = 0;
    for (let p = 0; p < N; p++) if (fn(p)) { mask[p] = 1; cnt++; }
    if (cnt < 0.02 * N || cnt > 0.97 * N) return;
    candidates.push(...evaluateMask(mask, P, hint, method));
  };

  // A) Farbabstand zum Hintergrund: Otsu und Varianten
  const dMax = Math.max(30, percentile(D, 0.995, 3));
  const tO = otsuThreshold(D, N, 256, dMax);
  const thresholds = opts.fast ? [tO, Math.max(noise * 1.6 + 6, tO * 0.55)]
    : [tO, tO * 0.6, tO * 1.4, noise * 1.6 + 6, noise * 2.5 + 10];
  const seen = new Set();
  for (const t of thresholds) {
    const key = Math.round(t);
    if (seen.has(key) || t <= 1) continue;
    seen.add(key);
    tryMask((p) => D[p] > t, 'farbe@' + key);
  }

  // A2) Schatten-unempfindlicher Farbabstand
  {
    const sMax = Math.max(30, percentile(S, 0.995, 3));
    const tS = otsuThreshold(S, N, 256, sMax);
    for (const t of opts.fast ? [tS] : [tS, tS * 0.6, noiseS * 2 + 6]) {
      const key = 's' + Math.round(t);
      if (seen.has(key) || t <= 1) continue;
      seen.add(key);
      tryMask((p) => S[p] > t, 'farbe-o-schatten@' + Math.round(t));
    }
  }

  // B) Kanten (für hellen Schein auf hellem Untergrund)
  if (!opts.fast || candidates.every((c) => c.score < 0.6)) {
    const Gm = new Float32Array(N), gr = P.gray;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      const gx = gr[p - w + 1] + 2 * gr[p + 1] + gr[p + w + 1] - gr[p - w - 1] - 2 * gr[p - 1] - gr[p + w - 1];
      const gy = gr[p + w - 1] + 2 * gr[p + w] + gr[p + w + 1] - gr[p - w - 1] - 2 * gr[p - w] - gr[p - w + 1];
      Gm[p] = Math.hypot(gx, gy);
    }
    const gMax = Math.max(20, percentile(Gm, 0.995, 3));
    const tG = otsuThreshold(Gm, N, 256, gMax);
    const rad = Math.max(1, Math.round(Math.max(w, h) * 0.004));
    for (const f of opts.fast ? [1] : [1, 0.6]) {
      let e = new Uint8Array(N);
      for (let p = 0; p < N; p++) e[p] = Gm[p] > tG * f ? 1 : 0;
      e = morph(e, w, h, rad + 1, 'dilate');
      // Inneres = vom Rand nicht erreichbar
      const outside = new Uint8Array(N), stack = new Int32Array(N);
      let sp = 0;
      const push = (q) => { if (!e[q] && !outside[q]) { outside[q] = 1; stack[sp++] = q; } };
      for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
      for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
      while (sp) { const q = stack[--sp], x = q % w; if (x > 0) push(q - 1); if (x < w - 1) push(q + 1); if (q >= w) push(q - w); if (q < N - w) push(q + w); }
      let region = new Uint8Array(N), cnt = 0;
      for (let p = 0; p < N; p++) if (!outside[p]) { region[p] = 1; cnt++; }
      region = morph(region, w, h, rad + 1, 'erode');
      if (cnt > 0.02 * N && cnt < 0.97 * N) candidates.push(...evaluateMask(region, P, hint, 'kanten'));
    }
  }

  // C) Helligkeit (Otsu auf Grauwert, beide Richtungen)
  if (!opts.fast) {
    const tGray = otsuThreshold(P.gray, N, 256, 255);
    tryMask((p) => P.gray[p] > tGray, 'hell');
    tryMask((p) => P.gray[p] < tGray, 'dunkel');
  }

  const toFull = (q) => q.map(([x, y]) => [x * P.sx, y * P.sy]);
  if (!candidates.length) return { confidence: 'none', quad: null, bg: bgColor, score: 0, reason: 'nichts gefunden' };

  // Beste Kandidaten an die Kanten einrasten und nach Kantenschärfe nachbewerten
  candidates.sort((a, b) => b.score - a.score);
  const G = gradients(P);
  const top = candidates.filter((c) => c.score > 0.2).slice(0, opts.fast ? 3 : 8);
  if (!top.length) top.push(candidates[0]);
  for (const c of top) { const r = snapQuad(c.quad, G, P); c.quad = orderQuad(r.quad); c.edge = r.edge; c.unsure = !!r.unsure; }
  const emax = Math.max(1e-6, ...top.map((c) => c.edge));
  for (const c of top) c.rank = c.score * (0.6 + 0.4 * c.edge / emax);
  top.sort((a, b) => b.rank - a.rank);
  const best = top[0];
  const diag = Math.hypot(w, h);
  const agree = top.slice(1).filter((c) => c.score > 0.3 && c.quad.every((p, i) => dist(p, best.quad[i]) < 0.015 * diag)).length;
  const m = best.metrics;
  m.aspect = quadAspect(best.quad);
  const outside = outsideLooksLikeBackground(best.quad, S, w, h, Math.max(noiseS * 2.2, noiseS + 10));
  m.outside = outside.worst;
  const structural = m.fill >= 0.9 && m.solidity >= 0.93 && m.borderTouch < 0.02 && m.aspect >= 1.2 && m.aspect <= 3.0 &&
    (!hint || m.containment > 0.9) && outside.ok && isConvex(best.quad) && !best.unsure;
  m.unsure = best.unsure;
  let confidence = 'none';
  if (best.score >= 0.25) confidence = 'low';
  if (structural && ((best.score >= 0.7 && agree >= 1) || best.score >= 0.88)) confidence = 'high';
  m.outsideOk = outside.ok;
  return { confidence, quad: confidence === 'none' ? null : toFull(best.quad), suggestion: toFull(best.quad), bg: bgColor, score: best.score, agree, method: best.method, metrics: m,
    reason: confidence === 'high' ? '' : explain(m, hint) };
}

function explain(m, hint) {
  if (m.borderTouch >= 0.02) return 'Banknote berührt den Bildrand';
  if (hint && m.containment <= 0.9) return 'Banknote liegt nicht im Rahmen';
  if (m.fill < 0.9 || m.solidity < 0.93) return 'Umriss nicht eindeutig';
  if (m.outsideOk === false || m.unsure) return 'Rand der Banknote nicht eindeutig';
  if (m.aspect < 1.2 || m.aspect > 3.0) return 'ungewöhnliches Seitenverhältnis';
  return 'Erkennung unsicher';
}

// Vorschlag, wenn nichts erkannt wurde: der Kamera-Rahmen oder ein eingerücktes Rechteck.
function defaultQuad(src, hint) {
  const W = src.width, H = src.height;
  let x0, y0, x1, y1;
  if (hint) { x0 = hint.x * W; y0 = hint.y * H; x1 = (hint.x + hint.w) * W; y1 = (hint.y + hint.h) * H; }
  else { x0 = W * 0.1; y0 = H * 0.1; x1 = W * 0.9; y1 = H * 0.9; }
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

/* ---------- Entzerren, Drehen ---------- */

const _pixelCache = new WeakMap();
function sourcePixels(src) {
  let d = _pixelCache.get(src);
  if (!d) { d = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, src.width, src.height); _pixelCache.set(src, d); }
  return d;
}

// Perspektivische Abbildung Einheitsquadrat → Viereck (p0 oben-links, p1 oben-rechts, p2 unten-rechts, p3 unten-links).
function squareToQuad(q) {
  const [x0, y0] = q[0], [x1, y1] = q[1], [x2, y2] = q[2], [x3, y3] = q[3];
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  let a, b, c, d, e, f, g, hh;
  if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) {
    a = x1 - x0; b = x2 - x1; c = x0; d = y1 - y0; e = y2 - y1; f = y0; g = 0; hh = 0;
  } else {
    const den = dx1 * dy2 - dx2 * dy1;
    g = (dx3 * dy2 - dx2 * dy3) / den;
    hh = (dx1 * dy3 - dx3 * dy1) / den;
    a = x1 - x0 + g * x1; b = x3 - x0 + hh * x3; c = x0;
    d = y1 - y0 + g * y1; e = y3 - y0 + hh * y3; f = y0;
  }
  return (u, v) => { const z = g * u + hh * v + 1; return [(a * u + b * v + c) / z, (d * u + e * v + f) / z]; };
}

// Schneidet das Viereck aus und entzerrt es zu einem geraden Rechteck (mit einstellbarem Rand).
function warpQuad(src, quadIn, bg = [255, 255, 255], marginFrac = CROP_MARGIN) {
  const quad = orderQuad(quadIn);
  let W = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  let H = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  const lim = MAX_EDGE / Math.max(W, H);
  if (lim < 1) { W *= lim; H *= lim; }
  W = Math.max(8, Math.round(W)); H = Math.max(8, Math.round(H));
  const m = Math.round(marginFrac * Math.max(W, H));
  const OW = W + 2 * m, OH = H + 2 * m;
  const map = squareToQuad(quad);
  const S = sourcePixels(src), sd = S.data, SW = S.width, SH = S.height;
  const out = makeCanvas(OW, OH);
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(OW, OH), od = img.data;
  for (let Y = 0; Y < OH; Y++) {
    const v = (Y + 0.5 - m) / H;
    for (let X = 0; X < OW; X++) {
      const u = (X + 0.5 - m) / W;
      const [sx, sy] = map(u, v);
      const fx = sx - 0.5, fy = sy - 0.5;
      const o = (Y * OW + X) * 4;
      const ix = Math.floor(fx), iy = Math.floor(fy);
      if (ix < 0 || iy < 0 || ix >= SW - 1 || iy >= SH - 1) {
        od[o] = bg[0]; od[o + 1] = bg[1]; od[o + 2] = bg[2]; od[o + 3] = 255; continue;
      }
      const ax = fx - ix, ay = fy - iy;
      const i00 = (iy * SW + ix) * 4, i10 = i00 + 4, i01 = i00 + SW * 4, i11 = i01 + 4;
      const w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
      od[o] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
      od[o + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
      od[o + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
      od[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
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

/* ---------- Merkmale zum Zuordnen von Vorder- und Rückseite ---------- */

// Seitenverhältnis, Farbverteilung und Papierfarbe am Rand einer zugeschnittenen Banknote
function noteFeatures(canvas, marginFrac = 0) {
  const sc = 160 / Math.max(canvas.width, canvas.height);
  const w = Math.max(8, Math.round(canvas.width * sc)), h = Math.max(8, Math.round(canvas.height * sc));
  const c = makeCanvas(w, h), ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const mx = Math.round(marginFrac * Math.max(w, h));
  const iw = w - 2 * mx, ih = h - 2 * mx;
  const hist = new Float64Array(16);
  let pr = 0, pg = 0, pb = 0, pn = 0;
  const band = Math.max(2, Math.round(0.06 * Math.min(iw, ih))), skip = Math.max(1, Math.round(0.02 * Math.min(iw, ih)));
  for (let y = mx; y < h - mx; y++) for (let x = mx; x < w - mx; x++) {
    const i = (y * w + x) * 4, r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), sat = max ? (max - min) / max : 0;
    if (sat > 0.18 && max > 0.15) {
      let hue = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min);
      hue = ((hue * 60) + 360) % 360;
      hist[Math.floor(hue / 30) % 12] += sat;
    } else hist[12 + Math.min(3, Math.floor(max * 4))] += 0.5;
    const ex = Math.min(x - mx, w - mx - 1 - x), ey = Math.min(y - mx, h - mx - 1 - y), e = Math.min(ex, ey);
    if (e >= skip && e < skip + band) { pr += d[i]; pg += d[i + 1]; pb += d[i + 2]; pn++; }
  }
  const tot = hist.reduce((a, b) => a + b, 0) || 1;
  return { aspect: Math.max(iw, ih) / Math.max(1, Math.min(iw, ih)), hist: Array.from(hist, (v) => v / tot), paper: pn ? [pr / pn, pg / pn, pb / pn] : [0, 0, 0] };
}

// Ähnlichkeit 0..1: wie wahrscheinlich gehören zwei Seiten zur selben Banknote?
function featureSim(a, b) {
  const aspect = Math.exp(-Math.abs(Math.log(a.aspect / b.aspect)) / 0.035);
  let bc = 0; for (let i = 0; i < 16; i++) bc += Math.sqrt(a.hist[i] * b.hist[i]);
  const paper = Math.exp(-Math.hypot(a.paper[0] - b.paper[0], a.paper[1] - b.paper[1], a.paper[2] - b.paper[2]) / 30);
  return { total: 0.55 * aspect + 0.3 * bc + 0.15 * paper, aspect, color: bc, paper };
}

/* Collage-Einstellungen – hier leicht änderbar */
const COLLAGE = {
  width: 1600,               // Breite in Pixel
  square: true,              // true = quadratisch (1600 × 1600), false = Höhe passt sich an
  padding: 0.04,             // Außenrand (Anteil der Breite)
  gap: 0.07,                 // Abstand zwischen Vorder- und Rückseite (Anteil der Breite)
  background: '#f4f4f4',     // Hintergrundfarbe (z. B. '#ffffff' für reines Weiß)
  shadow: false,             // dezenter Schatten unter den Scheinen
  shadowStyle: { color: 'rgba(0,0,0,0.18)', blur: 24, offsetY: 6 }
};

function buildCollage(front, back, options = {}) {
  const opt = Object.assign({}, COLLAGE, options);
  const W = opt.width;
  const pad = Math.round(opt.padding * W), gap = Math.round(opt.gap * W);
  const inner = W - 2 * pad;
  // beide Scheine auf dieselbe Breite, hochkante Scheine höchstens so hoch wie breit
  const fit = (c) => { const s = Math.min(inner / c.width, inner / c.height); return { w: c.width * s, h: c.height * s }; };
  let a = fit(front), b = fit(back);
  let H;
  if (opt.square) {
    H = W;
    const avail = H - 2 * pad - gap;
    const f = Math.min(1, avail / (a.h + b.h));
    a = { w: a.w * f, h: a.h * f }; b = { w: b.w * f, h: b.h * f };
  } else {
    H = Math.round(2 * pad + a.h + gap + b.h);
  }
  const out = makeCanvas(W, H);
  const ctx = out.getContext('2d');
  ctx.fillStyle = opt.background;
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const total = a.h + gap + b.h;
  let y = (H - total) / 2;
  const draw = (c, d) => {
    const x = Math.round((W - d.w) / 2), yy = Math.round(y), w = Math.round(d.w), h = Math.round(d.h);
    if (opt.shadow) {
      ctx.save();
      ctx.shadowColor = opt.shadowStyle.color;
      ctx.shadowBlur = opt.shadowStyle.blur;
      ctx.shadowOffsetY = opt.shadowStyle.offsetY;
      ctx.fillStyle = opt.background;
      ctx.fillRect(x, yy, w, h);
      ctx.restore();
    }
    ctx.drawImage(c, x, yy, w, h);
    y += d.h + gap;
  };
  draw(front, a);
  draw(back, b);
  return out;
}

window.BNProcessing = { readExifDate, noteFeatures, featureSim, loadPhoto, detectNote, defaultQuad, warpQuad, orderQuad, rotateQuarter, buildCollage, readExifOrientation, makeCanvas, COLLAGE };
