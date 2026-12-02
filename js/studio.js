// Studio: compositions for sharing. Pure drawing — the app hands in the
// record, the look, prepared sand images and the live plate.
import * as C from './codec.js';
import { isLight, hex } from './themes.js';

export const FORMATS = { '1:1': [1080, 1080], '4:5': [1080, 1350], '9:16': [1080, 1920] };
const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, monospace';
const ACCENT = '#ff4d00';

export const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Which moments a grid shows: the loudest picture in each equal slice of
// pictures a..b (default: the whole song).
export function pickMoments(rec, n, a = 0, b = rec.T) {
  const out = [], seg = (b - a) / n;
  for (let k = 0; k < n; k++) {
    const lo = a + Math.floor(k * seg), hi = Math.max(lo + 1, a + Math.floor((k + 1) * seg));
    let best = lo, v = -1;
    for (let i = lo; i < hi && i < rec.T; i++) if (rec.loud[i] > v) { v = rec.loud[i]; best = i; }
    out.push(best / C.FPS);
  }
  return out;
}

function palette(bgChoice, look) {
  const bg = bgChoice === 'dark' ? [11, 11, 11] : bgChoice === 'light' ? [239, 239, 235] : look.plate;
  const light = isLight(bg);
  return { bg: hex(bg), ink: light ? '#111111' : '#f2f2ee', sub: light ? 'rgba(17,17,17,.55)' : 'rgba(242,242,238,.55)', faint: light ? 'rgba(17,17,17,.14)' : 'rgba(242,242,238,.16)', light };
}

function setSpacing(ctx, px) { if ('letterSpacing' in ctx) ctx.letterSpacing = `${px}px`; }
function caps(ctx, text, x, y, size, color, align = 'left') {
  ctx.font = `500 ${size}px ${SANS}`; setSpacing(ctx, size * 0.14); ctx.fillStyle = color; ctx.textAlign = align;
  ctx.fillText(text.toUpperCase(), x, y); setSpacing(ctx, 0);
}
function mono(ctx, text, x, y, size, color, align = 'left') {
  ctx.font = `${size}px ${MONO}`; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(text, x, y);
}
function fitText(ctx, text, maxW, size, weight = 700) {
  let s = size;
  do { ctx.font = `${weight} ${s}px ${SANS}`; setSpacing(ctx, -s * 0.03); if (ctx.measureText(text).width <= maxW) break; s -= 2; } while (s > 18);
  return s;
}
function title(ctx, text, x, y, maxW, size, color, align = 'left') {
  const s = fitText(ctx, text, maxW, size); ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(text, x, y); setSpacing(ctx, 0); return s;
}
function brand(ctx, x, y, size, p, align = 'left') {
  const w = size * 0.62;
  const bx = align === 'right' ? x - w : x;
  ctx.fillStyle = ACCENT; ctx.fillRect(bx, y - w, w, w);
  caps(ctx, 'Nodal · sand record press', align === 'right' ? bx - size * 0.6 : bx + w + size * 0.6, y, size, p.ink, align);
}

function waveform(ctx, peaks, x, y, w, h, p, progress = null, marks = []) {
  const n = Math.max(40, Math.floor(w / 6)), bw = Math.max(1.5, (w / n) * 0.55);
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i / n) * peaks.length), b = Math.floor(((i + 1) / n) * peaks.length);
    let v = 0; for (let k = a; k < b; k++) if (peaks[k] > v) v = peaks[k];
    const bh = Math.max(2, v * h), f = i / n;
    ctx.fillStyle = progress == null || f <= progress ? p.ink : p.faint;
    ctx.fillRect(x + (i * w) / n, y + (h - bh) / 2, bw, bh);
  }
  for (const m of marks) { ctx.fillStyle = ACCENT; ctx.fillRect(x + m * w - 1.5, y - 6, 3, h + 12); }
  if (progress != null) { ctx.fillStyle = ACCENT; ctx.fillRect(x + progress * w - 1.5, y - 8, 3, h + 16); }
}

function metaRow(ctx, d, x, y, w, size, p) {
  const items = [`${d.rec.T.toLocaleString()} pictures`, `${C.FPS.toFixed(2)} / s`, `${fmtTime(d.duration)}`];
  if (d.snr != null) items.push(`${d.snr.toFixed(1)} dB`);
  const step = w / items.length;
  items.forEach((t, i) => caps(ctx, t, x + i * step, y, size, p.sub));
}

function drawSquareImage(ctx, img, x, y, s, radius = 0) {
  ctx.save();
  if (radius) { ctx.beginPath(); ctx.roundRect(x, y, s, s, radius); ctx.clip(); }
  ctx.drawImage(img, x, y, s, s); ctx.restore();
}

function storedPicture(ctx, d, t, x, y, s) {
  const r = d.rec, i = Math.max(0, Math.min(r.T - 1, Math.floor(t * C.FPS)));
  const c = document.createElement('canvas'); c.width = c.height = C.G;
  const g = c.getContext('2d'), img = g.createImageData(C.G, C.G), top = r.depth === 16 ? 65534 : 254;
  let ss = 0; for (let k = 0; k < C.TILE; k++) { const v = (r.q[i * C.TILE + k] - 1) / top - 0.5; ss += v * v; }
  const sc = 1 / (3 * Math.sqrt(ss / C.TILE) + 1e-9);
  for (let k = 0; k < C.TILE; k++) {
    const v = Math.max(-1, Math.min(1, ((r.q[i * C.TILE + k] - 1) / top - 0.5) * sc)), o = k * 4, l = 128 + 127 * v;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = l; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = false; ctx.drawImage(c, x, y, s, s); ctx.imageSmoothingEnabled = true;
  return i;
}

function loudestMode(d, t) {
  const r = d.rec, i = Math.max(0, Math.min(r.T - 1, Math.floor(t * C.FPS))), off = i * C.NS;
  let best = 0; for (let s = 1; s < C.NS; s++) if (r.sandP[off + s] > r.sandP[off + best]) best = s;
  const k = C.SAND_BINS[best]; return { nm: C.MODES[k], hz: Math.round(C.binFreq(k + 1)) };
}

function disc(ctx, d, cx, cy, R, angle, p) {
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(angle);
  ctx.fillStyle = '#050505'; ctx.beginPath(); ctx.arc(0, 0, R * 1.012, 0, 7); ctx.fill();
  if (d.art) ctx.drawImage(d.art, -R, -R, 2 * R, 2 * R);
  const lr = R * 0.38;
  ctx.fillStyle = '#efefeb'; ctx.beginPath(); ctx.arc(0, 0, lr, 0, 7); ctx.fill();
  ctx.fillStyle = ACCENT; ctx.fillRect(-lr * 0.06, -lr * 0.78, lr * 0.12, lr * 0.12);
  ctx.fillStyle = '#111'; ctx.textAlign = 'center';
  fitText(ctx, d.title, lr * 1.45, lr * 0.2); ctx.fillText(d.title, 0, -lr * 0.3); setSpacing(ctx, 0);
  if (d.artist) { ctx.font = `400 ${lr * 0.11}px ${SANS}`; ctx.fillText(d.artist, 0, -lr * 0.15); }
  caps(ctx, `${d.rec.T.toLocaleString()} pictures · ${C.FPS.toFixed(2)}/s`, 0, lr * 0.5, lr * 0.065, '#555', 'center');
  ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(0, 0, lr * 0.06, 0, 7); ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// d: { title, artist, rec, duration, snr, look, peaks, art, live (canvas), now (s) }
// o: { format, layout, moment, momentT, count, pick, showTitle, showMeta, showWave, bg }
// a: { moment: canvas, grid: [{t, canvas}] }  (prepared settled sand)
export function draw(ctx, W, H, d, o, a, videoMode = false) {
  const p = palette(o.bg, d.look), m = Math.round(W * 0.06);
  ctx.fillStyle = p.bg; ctx.fillRect(0, 0, W, H);
  const t = o.moment === 'live' || videoMode ? d.now : o.momentT;
  const plateImg = o.moment === 'live' || videoMode ? d.live : a.moment || d.live;
  const prog = d.duration ? t / d.duration : 0;
  const L = o.layout, F = o.format;

  if (L === 'plate') {
    if (F === '1:1') {
      ctx.drawImage(plateImg, 0, 0, W, W);
      const q = isLight(d.look.plate) ? { ...p, ink: '#111', sub: 'rgba(17,17,17,.6)', faint: 'rgba(17,17,17,.2)' } : { ...p, ink: '#f2f2ee', sub: 'rgba(242,242,238,.6)', faint: 'rgba(242,242,238,.2)' };
      brand(ctx, m, m + 8, 20, q);
      caps(ctx, fmtTime(t), W - m, m + 8, 20, q.sub, 'right');
      if (o.showTitle) { title(ctx, d.title, m, H - m - (o.showMeta && d.artist ? 44 : 6), W - 2 * m, 68, q.ink); if (d.artist && o.showMeta) caps(ctx, d.artist, m, H - m, 20, q.sub); }
      if (o.showWave) waveform(ctx, d.peaks, W * 0.58, H - m - 30, W * 0.42 - m, 30, q, prog);
      return;
    }
    const s = W - 2 * m, py = F === '9:16' ? Math.round((H - s) / 2 - 40) : m;
    drawSquareImage(ctx, plateImg, m, py, s, 6);
    if (F === '9:16') {
      brand(ctx, m, m + 30, 22, p);
      caps(ctx, fmtTime(t), W - m, m + 30, 22, p.sub, 'right');
      if (o.showTitle) { title(ctx, d.title, m, py - 64, s, 92, p.ink); if (d.artist) caps(ctx, d.artist, m, py - 22, 22, p.sub); }
      if (o.showWave) waveform(ctx, d.peaks, m, py + s + 70, s, 70, p, prog);
      if (o.showMeta) metaRow(ctx, d, m, H - m - 10, s, 19, p);
    } else {
      const y0 = py + s;
      if (o.showTitle) { title(ctx, d.title, m, y0 + 88, s * 0.62, 70, p.ink); if (d.artist) caps(ctx, d.artist, m, y0 + 130, 20, p.sub); }
      brand(ctx, W - m, y0 + 58, 18, p, 'right');
      caps(ctx, fmtTime(t) + ' / ' + fmtTime(d.duration), W - m, y0 + 92, 18, p.sub, 'right');
      if (o.showWave) waveform(ctx, d.peaks, m, H - m - 46, s, 40, p, prog);
      else if (o.showMeta) metaRow(ctx, d, m, H - m - 10, s, 18, p);
    }
    return;
  }

  if (L === 'grid') {
    const n = o.count, cols = Math.round(Math.sqrt(n)), gap = Math.round(W * 0.012);
    const s = W - 2 * m, cell = (s - gap * (cols - 1)) / cols;
    let gy = m + 120;
    if (F === '1:1') gy = m + 92;
    if (F === '9:16') gy = Math.round((H - s) / 2);
    const head = F === '9:16' ? gy - 70 : m + 52;
    if (o.showTitle) title(ctx, d.title, m, head, s * 0.66, F === '1:1' ? 46 : 64, p.ink);
    brand(ctx, W - m, F === '9:16' ? m + 30 : m + 18, 17, p, 'right');
    if (d.artist && o.showTitle) caps(ctx, d.artist, W - m, F === '9:16' ? m + 62 : m + 48, 17, p.sub, 'right');
    (a.grid || []).forEach((g, k) => {
      const cx = m + (k % cols) * (cell + gap), cy = gy + Math.floor(k / cols) * (cell + gap);
      drawSquareImage(ctx, g.canvas, cx, cy, cell, 4);
      const lightPlate = isLight(d.look.plate);
      caps(ctx, fmtTime(g.t), cx + 12, cy + cell - 12, Math.max(11, cell * 0.055), lightPlate ? 'rgba(17,17,17,.6)' : 'rgba(242,242,238,.7)');
    });
    const below = gy + s + (F === '1:1' ? 0 : 40);
    if (F !== '1:1') {
      if (o.showWave) waveform(ctx, d.peaks, m, below, s, 54, p, null, (a.grid || []).map((g) => g.t / d.duration));
      if (o.showMeta) metaRow(ctx, d, m, H - m - 6, s, 18, p);
    }
    return;
  }

  if (L === 'record') {
    const angle = angleAt(d, t);
    if (F === '1:1') {
      const R = W * 0.36; disc(ctx, d, W / 2, H / 2 - 10, R, angle, p);
      brand(ctx, m, m + 8, 18, p);
      caps(ctx, fmtTime(t) + ' / ' + fmtTime(d.duration), W - m, m + 8, 18, p.sub, 'right');
      if (o.showMeta) metaRow(ctx, d, m, H - m + 4, W - 2 * m, 16, p);
      return;
    }
    const R = (W - 2 * m) / 2, cy = F === '9:16' ? H * 0.44 : m + 40 + R;
    disc(ctx, d, W / 2, cy, R, angle, p);
    brand(ctx, m, m + 8, 18, p);
    caps(ctx, fmtTime(t) + ' / ' + fmtTime(d.duration), W - m, m + 8, 18, p.sub, 'right');
    const y0 = cy + R + (F === '9:16' ? 120 : 76);
    if (o.showTitle) { title(ctx, d.title, m, y0, W - 2 * m, 72, p.ink); if (d.artist) caps(ctx, d.artist, m, y0 + 42, 20, p.sub); }
    if (o.showWave && F === '9:16') waveform(ctx, d.peaks, m, y0 + 110, W - 2 * m, 70, p, prog);
    if (o.showMeta) metaRow(ctx, d, m, H - m - 6, W - 2 * m, 17, p);
    return;
  }

  if (L === 'spec') {
    // a technical data sheet: plate with crop marks, a spec table, the stored picture
    const lineW = Math.max(1, W / 1080), side = F !== '9:16';
    const s = side ? W * 0.56 : W - 2 * m;
    const px = m, py = side ? m + 136 : m + 300;
    if (o.showTitle) {
      title(ctx, d.title, m, side ? m + 64 : py - 90, W - 2 * m - (side ? 260 : 0), side ? 66 : 92, p.ink);
      if (d.artist) caps(ctx, d.artist, m, side ? m + 96 : py - 44, 18, p.sub);
    }
    brand(ctx, W - m, m + 14, 16, p, 'right');
    drawSquareImage(ctx, plateImg, px, py, s, 4);
    ctx.strokeStyle = p.ink; ctx.lineWidth = lineW * 1.5; const k = 18 * (W / 1080);
    for (const [x, y, dx, dy] of [[px, py, -1, -1], [px + s, py, 1, -1], [px, py + s, -1, 1], [px + s, py + s, 1, 1]]) {
      ctx.beginPath(); ctx.moveTo(x + dx * 6, y); ctx.lineTo(x + dx * (6 + k), y); ctx.moveTo(x, y + dy * 6); ctx.lineTo(x, y + dy * (6 + k)); ctx.stroke();
    }
    const lm = loudestMode(d, t);
    const rows = [
      ['Pictures', d.rec.T.toLocaleString()], ['Rate', `${C.FPS.toFixed(2)} / s`], ['Plate grid', '64 × 64'],
      ['Modes', '2,016 pairs'], ['Length', fmtTime(d.duration)], ['Fidelity', d.snr != null ? `${d.snr.toFixed(1)} dB` : '—'],
      ['Loudest mode', `(${lm.nm[0]},${lm.nm[1]}) ${lm.hz} Hz`], ['Moment', fmtTime(t)],
    ];
    const tx = side ? px + s + 36 : m, ty = side ? py : py + s + 50, tw = side ? W - m - tx : W - 2 * m;
    const cols = side ? 1 : 2, gapC = cols > 1 ? 24 : 0, colW = tw / cols, rowH = side ? 44 : 52;
    rows.forEach(([kk, v], i) => {
      const cx = tx + (i % cols) * colW, cy = ty + Math.floor(i / cols) * rowH;
      ctx.fillStyle = p.faint; ctx.fillRect(cx, cy, colW - gapC, lineW);
      caps(ctx, kk, cx, cy + 22, 12, p.sub);
      mono(ctx, v, cx + colW - gapC, cy + 23, 16, p.ink, 'right');
    });
    const picY = ty + Math.ceil(rows.length / cols) * rowH + 18;
    const picS = side ? Math.min(tw, py + s - picY - 26) : 150;
    if (picS > 60) {
      const i = storedPicture(ctx, d, t, tx, picY, picS);
      caps(ctx, `Stored picture #${String(i).padStart(5, '0')}`, side ? tx : tx + picS + 24, side ? picY + picS + 22 : picY + 16, 11, p.sub);
      if (!side && o.showWave) waveform(ctx, d.peaks, tx + picS + 24, picY + 46, tw - picS - 24, picS - 56, p, prog);
    }
    if (F === '4:5') {
      const wy = py + s + 70;
      caps(ctx, 'Whole song · moment marked', m, wy, 12, p.sub);
      if (o.showWave) waveform(ctx, d.peaks, m, wy + 26, W - 2 * m, H - m - wy - 70, p, prog);
      if (o.showMeta) metaRow(ctx, d, m, H - m - 4, W - 2 * m, 15, p);
    }
    return;
  }
}

function angleAt(d, t) {
  const r = d.rec, f = Math.max(0, Math.min(r.T - 1.0001, t * C.FPS)), i = Math.floor(f), fr = f - i, j = Math.min(i + 1, r.T - 1);
  return r.cum[i] * (1 - fr) + r.cum[j] * fr;
}
