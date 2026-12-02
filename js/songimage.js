// The song image: one PNG that is both a poster and the record.
//
// It is a 16-bit RGB picture. The top 8 bits of each channel are what you see:
// the record with every picture of the song drawn as resting sand, a printed
// label and a title band. The bottom 8 bits carry the record itself (see
// SONG_MARK in codec.js): the 16-bit groove value of every pixel of the record
// square, exactly as in the grey master. The two layers don't touch, so the
// poster can look like anything and still play bit for bit.
import * as C from './codec.js';

const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, monospace';
const ACCENT = '#ff4d00';
const BGS = { light: [236, 235, 230], dark: [14, 14, 14] };
const MAX_CANVAS = 16e6; // iOS refuses canvases above ~16.7 M pixels

const fmt = (s) => { s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const lum = (c) => c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;

// Draw on a canvas no bigger than iOS allows, return pixels at full size.
function paint(w, h, draw) {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const k = Math.min(1, Math.sqrt(MAX_CANVAS / (w * h))), cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
  const cv = new OffscreenCanvas(cw, ch), x = cv.getContext('2d');
  x.scale(cw / w, ch / h); draw(x);
  return { w: cw, h: ch, k: cw / w, px: x.getImageData(0, 0, cw, ch).data };
}
function sample(img, x, y) { // nearest pixel of a painted layer, in full-size coordinates
  const i = Math.min(img.h - 1, (y * img.k) | 0) * img.w + Math.min(img.w - 1, (x * img.k) | 0);
  return i * 4;
}
function spaced(x, px) { if ('letterSpacing' in x) x.letterSpacing = `${px}px`; }
function caps(x, t, X, Y, size, color, align = 'left', weight = 500) {
  x.font = `${weight} ${size}px ${SANS}`; spaced(x, size * 0.16); x.fillStyle = color; x.textAlign = align; x.fillText(t.toUpperCase(), X, Y); spaced(x, 0);
}
function fit(x, t, maxW, size, weight = 700) {
  let s = size;
  for (;;) { x.font = `${weight} ${s}px ${SANS}`; spaced(x, -s * 0.035); if (x.measureText(t).width <= maxW || s < 12) return s; s *= 0.94; }
}

// rec: { q, depth, sandP, T } · a, b: first and one-past-last picture to press
// o: { title, artist, look: {mode, stops, grain}, bg: 'light'|'dark'|'plate', plate: [r,g,b], snr, duration }
export async function buildSongImage(rec, a, b, o, progress = () => {}) {
  const T = b - a, cells = C.cellsFor(T), S = cells * C.G;
  const m = Math.round(S * 0.075), W = S + 2 * m, band = Math.round(W * 1.25) - S - 2 * m, H = S + 2 * m + band;
  const R = S / 2, cx = m + R, cy = m + R;

  // the record layer, always 16 bit
  progress('Pressing the record', 0.05);
  let q = rec.q.subarray(a * C.TILE, b * C.TILE);
  if (rec.depth === 8) q = Uint16Array.from(q, (v) => (v ? 1 + Math.round(((v - 1) / 254) * 65534) : 0));
  const groove = C.pressRecord(q, T, 16).img;

  // the picture layer
  progress('Printing every picture as sand', 0.15);
  const artN = Math.min(S, 4096), art = C.renderArt(rec.sandP.subarray(a * C.NS, b * C.NS), T, cells, artN, { ...o.look, vinyl: [11, 11, 11], ripple: o.ripple ?? 0 });
  const ak = artN / S;
  const bg = o.bg === 'plate' ? o.plate : BGS[o.bg] || BGS.light, dark = lum(bg) < 128;
  const ink = dark ? '#f2f2ee' : '#111111', sub = dark ? 'rgba(242,242,238,.58)' : 'rgba(17,17,17,.56)', faint = dark ? 'rgba(242,242,238,.16)' : 'rgba(17,17,17,.14)';
  const secs = T / C.FPS, whole = a === 0 && b === rec.T;

  progress('Printing the label', 0.6);
  const Rl = S * C.LABEL_FRAC * 0.94;
  const label = paint(2 * Rl, 2 * Rl, (x) => {
    x.translate(Rl, Rl);
    x.fillStyle = '#efeee9'; x.beginPath(); x.arc(0, 0, Rl, 0, 7); x.fill();
    x.strokeStyle = 'rgba(0,0,0,.08)'; x.lineWidth = Rl * 0.01; x.beginPath(); x.arc(0, 0, Rl * 0.93, 0, 7); x.stroke();
    x.fillStyle = ACCENT; x.fillRect(-Rl * 0.07, -Rl * 0.82, Rl * 0.14, Rl * 0.14);
    x.fillStyle = '#111'; x.textAlign = 'center';
    fit(x, o.title, Rl * 1.45, Rl * 0.2); x.fillText(o.title, 0, -Rl * 0.3); spaced(x, 0);
    if (o.artist) { x.font = `400 ${Rl * 0.1}px ${SANS}`; x.fillStyle = '#333'; x.fillText(o.artist, 0, -Rl * 0.14); }
    caps(x, 'Side A · playable record', 0, Rl * 0.36, Rl * 0.058, '#666', 'center');
    caps(x, `${T.toLocaleString()} pictures · ${C.FPS.toFixed(2)} / s · ${fmt(secs)}`, 0, Rl * 0.5, Rl * 0.05, '#888', 'center');
    caps(x, 'Nodal', 0, Rl * 0.72, Rl * 0.07, '#111', 'center', 700);
    x.fillStyle = '#0b0b0b'; x.beginPath(); x.arc(0, 0, Rl * 0.055, 0, 7); x.fill();
  });

  const fs = W * 0.0105;
  const top = paint(W, m, (x) => {
    x.fillStyle = ACCENT; x.fillRect(m, m * 0.5 - fs * 0.62, fs * 0.62, fs * 0.62);
    caps(x, 'Nodal · sand record press', m + fs * 1.3, m * 0.5, fs, ink, 'left', 600);
    caps(x, whole ? `Full song · ${fmt(secs)}` : `${fmt(a / C.FPS)} – ${fmt(b / C.FPS)} · ${fmt(secs)}`, W - m, m * 0.5, fs, sub, 'right');
  });
  const bottom = paint(W, band + m, (x) => {
    // laid out from the bottom edge up, so nothing can run off the page
    const Hb = band + m, note = Hb - m * 0.45, vals = note - fs * 2.4, labs = vals - fs * 2;
    const wh = W * 0.032, wy = labs - fs * 2 - wh, rule = m * 0.35;
    caps(x, 'Drop this file into Nodal to play it. Screenshots and re-saved copies lose the record.', m, note, fs * 0.8, sub);
    const items = [['Pictures', T.toLocaleString()], ['Rate', `${C.FPS.toFixed(2)}/s`], ['Length', fmt(secs)], ['Fidelity', o.snr != null ? `${o.snr.toFixed(1)} dB` : '16-bit']];
    const cw = S / items.length;
    items.forEach(([k, v], i) => {
      caps(x, k, m + i * cw, labs, fs * 0.85, sub);
      x.font = `500 ${fs * 1.5}px ${MONO}`; x.fillStyle = ink; x.textAlign = 'left'; x.fillText(v, m + i * cw, vals);
    });
    // loudness of every picture, like a waveform
    const L = C.loudness(rec.sandP.subarray(a * C.NS, b * C.NS), T).L, n = 160, bw = S / n;
    let mx = 0; for (const v of L) if (v > mx) mx = v;
    x.fillStyle = ink;
    for (let i = 0; i < n; i++) {
      let v = 0; for (let k = Math.floor((i * T) / n); k < Math.floor(((i + 1) * T) / n); k++) if (L[k] > v) v = L[k];
      const h = Math.max(W / 900, Math.sqrt(v / (mx || 1)) * wh);
      x.fillRect(m + i * bw, wy + (wh - h) / 2, bw * 0.5, h);
    }
    x.fillStyle = faint; x.fillRect(m, rule, S, Math.max(1, W / 1400));
    const room = wy - W * 0.035 - rule - (o.artist ? W * 0.05 : 0);
    const ts = fit(x, o.title, S * 0.85, Math.min(W * 0.075, room / 1.05)); x.fillStyle = ink; x.textAlign = 'left';
    const ty = rule + ts * 1.05; x.fillText(o.title, m, ty); spaced(x, 0);
    if (o.artist) { x.font = `400 ${W * 0.028}px ${SANS}`; x.fillStyle = sub; x.fillText(o.artist, m, ty + W * 0.045); }
  });

  // compose row by row straight into the PNG
  progress('Writing the PNG', 0.7);
  const MARK = C.SONG_MARK, shadowR = S * 0.035;
  const blend = (base, img, i) => { const al = img.px[i + 3] / 255; return [base[0] + (img.px[i] - base[0]) * al, base[1] + (img.px[i + 1] - base[1]) * al, base[2] + (img.px[i + 2] - base[2]) * al]; };
  const fill = (y, out) => {
    if ((y & 255) === 0) progress('Writing the PNG', 0.7 + (0.3 * y) / H);
    for (let x = 0; x < W; x++) {
      let c, qv = -1;
      const sx = x - m, sy = y - m, dx = x + 0.5 - cx, dy = y + 0.5 - cy, d = Math.hypot(dx, dy);
      if (sx >= 0 && sx < S && sy >= 0 && sy < S) qv = groove[sy * S + sx];
      if (d < R - 0.5) {
        if (label && d < Rl) c = blend([11, 11, 11], label, sample(label, x - cx + Rl, y - cy + Rl));
        else { const i = (Math.min(artN - 1, (sy * ak) | 0) * artN + Math.min(artN - 1, (sx * ak) | 0)) * 4; c = art[i + 3] ? [art[i], art[i + 1], art[i + 2]] : [11, 11, 11]; }
      } else {
        // paper, with the record's soft shadow just below it
        const sd = Math.hypot(dx, dy - S * 0.012) - R, sh = sd < shadowR * 4 ? Math.exp(-Math.max(0, sd) / shadowR) * (dark ? 0.5 : 0.22) : 0;
        c = [bg[0] * (1 - sh), bg[1] * (1 - sh), bg[2] * (1 - sh)];
        if (y < m && top) c = blend(c, top, sample(top, x, y));
        else if (y >= m + S && bottom) c = blend(c, bottom, sample(bottom, x, y - m - S));
      }
      const o6 = x * 6;
      out[o6] = c[0]; out[o6 + 2] = c[1]; out[o6 + 4] = c[2];
      if (qv >= 0) { out[o6 + 1] = qv >> 8; out[o6 + 3] = qv & 255; out[o6 + 5] = MARK; }
      else { out[o6 + 1] = 0; out[o6 + 3] = 0; out[o6 + 5] = 0; }
    }
  };
  const bytes = await C.encodePNG(W, H, fill, 16, 2, { Software: 'Nodal sand record press', Title: o.title, Author: o.artist || '', Comment: 'Song image: the low 8 bits of red and green hold a playable 16-bit record.' });
  return { bytes, W, H, S, T };
}
