// Nodal — core codec.
//
// A square plate has vibration modes (n, m). With free edges, their classic
// Rayleigh–Ritz shapes are
//     sym(n,m)  = cos(nπy)cos(mπx) + cos(mπy)cos(nπx)
//     anti(n,m) = cos(nπy)cos(mπx) − cos(mπy)cos(nπx)
// and for a thin plate the resonant frequency grows like n² + m².
//
// Each moment of the song (a short-time spectrum) drives the plate: frequency
// bin k excites the k-th mode in order of n² + m², so low notes make big
// shapes and high notes make fine ones. The bin's in-phase part goes to the
// sym shape and its quadrature part to the anti shape (the two shapes share a
// frequency, so a mix of them is still one resonance of the plate).
// The plate's height field at that moment is saved as a 64×64 picture.
//
// Playing back is pure measurement: project each picture onto the plate modes
// (the shapes are orthogonal, so each amplitude comes out on its own), undo the
// emphasis, and overlap-add the spectra back into sound. No stored metadata,
// no lookup, no pattern matching: the pictures alone hold the song.
//
// Runs in browsers (main thread or worker) and in Node 18+.

export const SR = 44100;          // the "speed" of every record
export const N = 4096;            // window length (samples)
export const HOP = N / 2;         // one picture every 2048 samples
export const FPS = SR / HOP;      // ≈ 21.53 pictures per second
export const G = 64;              // plate grid: 64×64 picture per frame
export const TILE = G * G;
export const NBINS = (G * (G - 1)) / 2; // 2016 bins (10.8 Hz … 21.7 kHz)
export const LABEL_FRAC = 0.2;    // label radius as a fraction of record size
export const SAND_MAX_N = 32;     // sand responds to modes with n ≤ 32 (≈ 4.3 kHz)

// ---------- plate modes ----------
export const MODES = (() => {
  const list = [];
  for (let n = 1; n < G; n++) for (let m = 0; m < n; m++) list.push([n, m]);
  list.sort((a, b) => (a[0] * a[0] + a[1] * a[1]) - (b[0] * b[0] + b[1] * b[1]) || a[0] - b[0]);
  return list;
})();
export const binFreq = (k) => (k * SR) / N; // k is 1-based

// Bins whose mode is coarse enough to move sand.
export const SAND_BINS = (() => {
  const out = [];
  for (let i = 0; i < NBINS; i++) if (MODES[i][0] <= SAND_MAX_N) out.push(i);
  return Int32Array.from(out);
})();
export const NS = SAND_BINS.length;

// RIAA-style emphasis: like a vinyl cut, bass is reduced and treble boosted
// before engraving, and the exact inverse is applied on playback, which pushes
// the picture's quantisation noise (the "hiss") down where ears are sensitive.
function riaaRecord(f) {
  return (Math.hypot(1, f / 50.05) * Math.hypot(1, f / 2122)) / Math.hypot(1, f / 500.5);
}
const R1K = riaaRecord(1000);
export const EMPH = Float64Array.from({ length: NBINS }, (_, i) => riaaRecord(binFreq(i + 1)) / R1K);

// The 63 diagonal modes (n,n) are left over after the pairs. They carry the
// two edges of the spectrum the pairs can't: 0 Hz, and the 31 bins from
// 21.7 kHz to 22.05 kHz (in-phase on (d,d), quadrature on (d+1,d+1)).
// Only the single Nyquist bin (22.05 kHz exactly) is not stored.
export const EDGE = 31;
const W0 = riaaRecord(0) / R1K;
const EDGE_W = Float64Array.from({ length: EDGE }, (_, e) => riaaRecord(binFreq(NBINS + 1 + e)) / R1K);
const diag = (d) => d * G + d;
function writeEdges(re, im, C) {
  C[diag(1)] = re[0] * W0;
  for (let e = 0; e < EDGE; e++) {
    const k = NBINS + 1 + e, w = EDGE_W[e], d = 2 + 2 * e;
    C[diag(d)] = re[k] * w; C[diag(d + 1)] = im[k] * w;
  }
}
function readEdges(C, re, im) {
  re[0] = C[diag(1)] / W0; im[0] = 0;
  for (let e = 0; e < EDGE; e++) {
    const k = NBINS + 1 + e, w = EDGE_W[e], d = 2 + 2 * e;
    const xr = C[diag(d)] / w, xi = C[diag(d + 1)] / w;
    re[k] = xr; im[k] = xi; re[N - k] = xr; im[N - k] = -xi;
  }
}

// ---------- FFT (radix-2, in place) ----------
const LOG2N = Math.log2(N);
const BITREV = new Uint32Array(N);
for (let i = 0; i < N; i++) {
  let r = 0, x = i;
  for (let b = 0; b < LOG2N; b++) { r = (r << 1) | (x & 1); x >>= 1; }
  BITREV[i] = r;
}
const COS = new Float64Array(N / 2), SIN = new Float64Array(N / 2);
for (let i = 0; i < N / 2; i++) { COS[i] = Math.cos((2 * Math.PI * i) / N); SIN[i] = Math.sin((2 * Math.PI * i) / N); }

export function fft(re, im, inverse) {
  for (let i = 0; i < N; i++) {
    const j = BITREV[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  const sgn = inverse ? 1 : -1;
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let start = 0; start < N; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = COS[k * step], wi = sgn * SIN[k * step];
        const a = start + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

// sqrt-Hann window: w² overlaps to exactly 1 at 50% hop (perfect reconstruction)
export const WIN = Float64Array.from({ length: N }, (_, i) => Math.sin((Math.PI * i) / N));

// ---------- 2-D DCT (orthonormal) = projection onto cos(aπy)cos(bπx) ----------
export const BASIS = (() => {
  const B = new Float64Array(G * G);
  for (let a = 0; a < G; a++) {
    const s = a === 0 ? Math.sqrt(1 / G) : Math.sqrt(2 / G);
    for (let i = 0; i < G; i++) B[a * G + i] = s * Math.cos((Math.PI * a * (i + 0.5)) / G);
  }
  return B;
})();

// height field u[i][j] (i = row/y, j = col/x) from mode amplitudes C[a][b]
export function synthField(C, u, tmp) {
  tmp.fill(0); u.fill(0);
  for (let a = 0; a < G; a++) {
    const ta = a * G;
    for (let b = 0; b < G; b++) {
      const c = C[ta + b]; if (c === 0) continue;
      const bb = b * G;
      for (let j = 0; j < G; j++) tmp[ta + j] += c * BASIS[bb + j];
    }
  }
  for (let a = 0; a < G; a++) {
    const ta = a * G;
    for (let i = 0; i < G; i++) {
      const c = BASIS[ta + i], ui = i * G;
      for (let j = 0; j < G; j++) u[ui + j] += c * tmp[ta + j];
    }
  }
}

// mode amplitudes C[a][b] measured from a height field u
export function measureModes(u, C, tmp) {
  for (let i = 0; i < G; i++) {
    const ui = i * G;
    for (let b = 0; b < G; b++) {
      const bb = b * G; let s = 0;
      for (let j = 0; j < G; j++) s += u[ui + j] * BASIS[bb + j];
      tmp[ui + b] = s;
    }
  }
  C.fill(0);
  for (let a = 0; a < G; a++) {
    const ta = a * G;
    for (let i = 0; i < G; i++) {
      const c = BASIS[ta + i], ui = i * G;
      for (let b = 0; b < G; b++) C[ta + b] += c * tmp[ui + b];
    }
  }
}

const SQRT1_2 = Math.SQRT1_2;
export const frameCount = (len) => Math.floor((len - 1) / HOP) + 2;

// ---------- engrave: sound → pictures ----------
// pcm: mono Float32Array at SR. Returns 16-bit and 8-bit quantised pictures.
export function engrave(pcm, onProgress) {
  const L = pcm.length, T = frameCount(L);
  const field = new Float32Array(T * TILE);
  const re = new Float64Array(N), im = new Float64Array(N);
  const C = new Float64Array(TILE), u = new Float64Array(TILE), tmp = new Float64Array(TILE);
  let maxAbs = 0;
  for (let t = 0; t < T; t++) {
    const s0 = t * HOP - HOP;
    for (let i = 0; i < N; i++) {
      const j = s0 + i;
      re[i] = j >= 0 && j < L ? pcm[j] * WIN[i] : 0; im[i] = 0;
    }
    fft(re, im, false);
    C.fill(0);
    for (let k = 0; k < NBINS; k++) {
      const e = EMPH[k], xr = re[k + 1] * e, xi = im[k + 1] * e;
      const n = MODES[k][0], m = MODES[k][1];
      C[n * G + m] = (xr + xi) * SQRT1_2;  // sym ⟵ in-phase
      C[m * G + n] = (xr - xi) * SQRT1_2;  // anti ⟵ quadrature
    }
    writeEdges(re, im, C);
    synthField(C, u, tmp);
    const off = t * TILE;
    for (let i = 0; i < TILE; i++) { const v = u[i]; field[off + i] = v; const a = v < 0 ? -v : v; if (a > maxAbs) maxAbs = a; }
    if (onProgress && (t & 63) === 0) onProgress(t / T);
  }
  // map height to grey: 0.5 is a flat plate. Code 0 is reserved for "no groove".
  const s = maxAbs > 0 ? 0.49 / maxAbs : 1;
  const q16 = new Uint16Array(T * TILE), q8 = new Uint8Array(T * TILE);
  for (let i = 0; i < field.length; i++) {
    const v = 0.5 + s * field[i];
    q16[i] = 1 + Math.round(v * 65534);
    q8[i] = 1 + Math.round(v * 254);
  }
  return { T, q16, q8 };
}

// ---------- play: pictures → sound ----------
// q: quantised pictures (depth 16 or 8). Returns audio plus the per-frame mode
// power the sand needs, all measured from the pictures.
export function play(q, depth, T, onProgress) {
  const top = depth === 16 ? 65534 : 254;
  const L = (T - 1) * HOP;
  const out = new Float32Array(L);
  const sandP = new Float32Array(T * NS);
  const rms = new Float32Array(T);
  const re = new Float64Array(N), im = new Float64Array(N);
  const C = new Float64Array(TILE), u = new Float64Array(TILE), tmp = new Float64Array(TILE);
  for (let t = 0; t < T; t++) {
    const off = t * TILE; let ss = 0;
    for (let i = 0; i < TILE; i++) { const v = (q[off + i] - 1) / top - 0.5; u[i] = v; ss += v * v; }
    rms[t] = Math.sqrt(ss / TILE);
    measureModes(u, C, tmp);
    re.fill(0); im.fill(0);
    for (let k = 0; k < NBINS; k++) {
      const n = MODES[k][0], m = MODES[k][1];
      const cs = C[n * G + m], ca = C[m * G + n], e = EMPH[k];
      const xr = (cs + ca) * SQRT1_2 / e, xi = (cs - ca) * SQRT1_2 / e;
      re[k + 1] = xr; im[k + 1] = xi; re[N - k - 1] = xr; im[N - k - 1] = -xi;
    }
    readEdges(C, re, im);
    for (let s = 0; s < NS; s++) {
      const k = SAND_BINS[s], n = MODES[k][0], m = MODES[k][1];
      const cs = C[n * G + m], ca = C[m * G + n];
      sandP[t * NS + s] = cs * cs + ca * ca;
    }
    fft(re, im, true);
    const s0 = t * HOP - HOP;
    for (let i = 0; i < N; i++) {
      const j = s0 + i;
      if (j >= 0 && j < L) out[j] += (re[i] / N) * WIN[i];
    }
    if (onProgress && (t & 63) === 0) onProgress(t / T);
  }
  let peak = 0;
  for (let i = 0; i < L; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
  if (peak > 0) { const g = 0.95 / peak; for (let i = 0; i < L; i++) out[i] *= g; }
  return { pcm: out, sandP, rms };
}

// Signal-to-noise of a copy against the original (after best volume match).
export function snrDb(orig, copy) {
  const n = Math.min(orig.length, copy.length);
  let xy = 0, yy = 0, xx = 0;
  for (let i = 0; i < n; i++) { xy += orig[i] * copy[i]; yy += copy[i] * copy[i]; xx += orig[i] * orig[i]; }
  const g = yy > 0 ? xy / yy : 0;
  let ee = 0;
  for (let i = 0; i < n; i++) { const e = orig[i] - g * copy[i]; ee += e * e; }
  return 10 * Math.log10(xx / Math.max(ee, 1e-30));
}

// ---------- the record: frames laid out as grooves on a disc ----------
// Cells of a square grid that fit on the disc (outside the label) are read in
// rings from the rim inward, counter-clockwise from 12 o'clock in picture
// coordinates — so on a clockwise-spinning disc a fixed needle reads them in
// order. Frame 0 sits at the rim, like the lead-in of a vinyl record.
const layoutCache = new Map();
export function layout(cells) {
  if (layoutCache.has(cells)) return layoutCache.get(cells);
  const S = cells * G, R = S / 2, Rl = S * LABEL_FRAC, h = G / 2;
  const list = [];
  for (let r = 0; r < cells; r++) for (let c = 0; c < cells; c++) {
    const cx = (c + 0.5) * G - R, cy = (r + 0.5) * G - R;
    const d = Math.hypot(cx, cy);
    if (Math.hypot(Math.abs(cx) + h, Math.abs(cy) + h) > R || d < Rl) continue;
    let ang = Math.atan2(-cx, -cy); if (ang < 0) ang += 2 * Math.PI;
    list.push({ r, c, band: Math.floor((R - d) / G), ang, d });
  }
  list.sort((a, b) => a.band - b.band || a.ang - b.ang || a.r - b.r || a.c - b.c);
  layoutCache.set(cells, list);
  return list;
}
export function cellsFor(T) {
  let c = Math.max(8, 2 * Math.floor(Math.sqrt((T * 4) / (Math.PI * (1 - 4 * LABEL_FRAC * LABEL_FRAC))) / 2) - 6);
  while (layout(c).length < T) c += 2;
  return c;
}

// q: T tiles → S×S picture of the whole record (0 = bare vinyl)
export function pressRecord(q, T, depth) {
  const cells = cellsFor(T), S = cells * G, L = layout(cells);
  const img = depth === 16 ? new Uint16Array(S * S) : new Uint8Array(S * S);
  for (let t = 0; t < T; t++) {
    const { r, c } = L[t], off = t * TILE;
    for (let i = 0; i < G; i++) {
      const row = (r * G + i) * S + c * G;
      for (let j = 0; j < G; j++) img[row + j] = q[off + i * G + j];
    }
  }
  return { S, cells, img };
}

// S×S picture → tiles, reading grooves until the run-out (an empty cell)
export function readGrooves(img, S) {
  if (S % G !== 0) throw new Error(`A record must be a multiple of ${G} pixels wide (got ${S}).`);
  const cells = S / G, L = layout(cells);
  const tiles = [];
  for (const { r, c } of L) {
    let any = false;
    const tile = new Uint16Array(TILE);
    for (let i = 0; i < G; i++) {
      const row = (r * G + i) * S + c * G;
      for (let j = 0; j < G; j++) { const v = img[row + j]; tile[i * G + j] = v; if (v) any = true; }
    }
    if (!any) break;
    tiles.push(tile);
  }
  const T = tiles.length, q = new Uint16Array(T * TILE);
  tiles.forEach((tile, t) => q.set(tile, t * TILE));
  return { T, q };
}

// ---------- PNG (gray / RGB / RGBA, 8 or 16 bit) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(bytes, crc = 0) {
  crc = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}
async function pipe(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}
export const zlibDeflate = (b) => pipe(b, new CompressionStream('deflate'));
export const zlibInflate = (b) => pipe(b, new DecompressionStream('deflate'));
const inflateRaw = (b) => pipe(b, new DecompressionStream('deflate-raw'));

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
const PNG_SIG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };
// Paeth on every row: measured within 0.5% of trying all five filters per row, at half the cost.
const FILTERS = [4];

// Write a PNG. pixels: Uint16Array (depth 16) or Uint8Array (depth 8) holding
// CHANNELS[colorType] values per pixel, or a function fill(y, rowBytes) that
// writes one row's bytes. Rows are streamed into the compressor in batches, so
// a very large image never needs a second full-size copy.
export async function encodePNG(width, height, pixels, depth = 16, colorType = 0, text = null) {
  const ch = CHANNELS[colorType], stride = (width * ch * depth) / 8;
  const fill = typeof pixels === 'function' ? pixels : depth === 16
    ? (y, out) => { const o = y * width * ch; for (let x = 0; x < width * ch; x++) { const v = pixels[o + x]; out[2 * x] = v >> 8; out[2 * x + 1] = v & 255; } }
    : (y, out) => out.set(pixels.subarray(y * stride, (y + 1) * stride));
  const cs = new CompressionStream('deflate'), w = cs.writable.getWriter();
  const done = new Response(cs.readable).arrayBuffer();
  // filter each row (with several FILTERS, the one with the smallest residuals wins, as in libpng)
  const bpp = Math.max(1, (ch * depth) / 8), per = Math.max(1, Math.floor((1 << 22) / (stride + 1)));
  let cur = new Uint8Array(stride), prev = new Uint8Array(stride);
  const cand = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y0 = 0; y0 < height; y0 += per) {
    const n = Math.min(per, height - y0), buf = new Uint8Array(n * (stride + 1));
    for (let k = 0; k < n; k++) {
      fill(y0 + k, cur);
      let best = 0, bestSum = Infinity;
      for (const f of FILTERS) {
        const c = cand[f]; let sum = 0;
        for (let x = 0; x < stride; x++) {
          const A = x >= bpp ? cur[x - bpp] : 0, B = prev[x], Cc = x >= bpp ? prev[x - bpp] : 0;
          let pr = 0;
          if (f === 1) pr = A; else if (f === 2) pr = B; else if (f === 3) pr = (A + B) >> 1;
          else if (f === 4) { const pp = A + B - Cc, pa = Math.abs(pp - A), pb = Math.abs(pp - B), pc = Math.abs(pp - Cc); pr = pa <= pb && pa <= pc ? A : pb <= pc ? B : Cc; }
          const v = (cur[x] - pr) & 255; c[x] = v; sum += v < 128 ? v : 256 - v;
          if (sum >= bestSum) break;
        }
        if (sum < bestSum) { bestSum = sum; best = f; }
      }
      const o = k * (stride + 1); buf[o] = best; buf.set(cand[best], o + 1);
      const t = prev; prev = cur; cur = t;
    }
    await w.write(buf);
  }
  await w.close();
  const idat = new Uint8Array(await done);
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width); dv.setUint32(4, height); ihdr[8] = depth; ihdr[9] = colorType;
  const parts = [PNG_SIG, chunk('IHDR', ihdr)];
  for (const [k, v] of Object.entries(text || {})) parts.push(chunk('tEXt', new TextEncoder().encode(`${k}\0${v}`)));
  parts.push(chunk('IDAT', idat), chunk('IEND', new Uint8Array(0)));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// A song image is a 16-bit RGB PNG. The top 8 bits of every channel are the
// picture you see. The bottom 8 bits of red and green hold the record's 16-bit
// groove value (high byte in red, low byte in green); the bottom 8 bits of blue
// are SONG_MARK inside the record's square and 0 elsewhere, so the reader can
// find the record wherever it sits in the picture. Below 1/256 of a step, none
// of this changes what the eye sees.
export const SONG_MARK = 0xa5;

// Returns the first channel (gray, or red) at native depth, or for a song image
// the record square's groove values (song: true).
export async function decodePNG(bytes) {
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) throw new Error('Not a PNG file.');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 8, width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
  const idats = [], text = {};
  while (p < bytes.length) {
    const len = dv.getUint32(p), type = String.fromCharCode(...bytes.subarray(p + 4, p + 8));
    const data = bytes.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { width = dv.getUint32(p + 8); height = dv.getUint32(p + 12); depth = data[8]; colorType = data[9]; interlace = data[12]; }
    else if (type === 'IDAT') idats.push(data);
    else if (type === 'tEXt') { const z = data.indexOf(0); if (z > 0) text[new TextDecoder().decode(data.subarray(0, z))] = new TextDecoder().decode(data.subarray(z + 1)); }
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (interlace) throw new Error('Interlaced PNGs are not supported.');
  if (colorType === 3) throw new Error('Palette PNGs are not supported.');
  if (depth !== 8 && depth !== 16) throw new Error(`Unsupported PNG bit depth ${depth}.`);
  const ch = CHANNELS[colorType], song = colorType === 2 && depth === 16;
  const zipped = new Uint8Array(idats.reduce((s, d) => s + d.length, 0));
  { let o = 0; for (const d of idats) { zipped.set(d, o); o += d.length; } }
  const raw = await zlibInflate(zipped);
  const bpp = (ch * depth) / 8, stride = width * bpp;
  let cur = new Uint8Array(stride), prev = new Uint8Array(stride);
  const out = depth === 16 ? new Uint16Array(width * height) : new Uint8Array(width * height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1), f = raw[o];
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let v = raw[o + 1 + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = v & 255;
    }
    if (song) {
      for (let x = 0; x < width; x++) {
        const k = x * 6; out[y * width + x] = (cur[k + 1] << 8) | cur[k + 3];
        if (cur[k + 5] === SONG_MARK) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
    } else for (let x = 0; x < width; x++) out[y * width + x] = depth === 16 ? (cur[x * bpp] << 8) | cur[x * bpp + 1] : cur[x * bpp];
    const t = prev; prev = cur; cur = t;
  }
  if (song) {
    if (x1 < 0) throw new Error('This 16-bit colour PNG carries no record. Only song images saved by Nodal play.');
    const S = x1 - x0 + 1;
    if (y1 - y0 + 1 !== S) throw new Error('The record in this song image is damaged (its marked area is not square).');
    const sq = new Uint16Array(S * S);
    for (let y = 0; y < S; y++) sq.set(out.subarray((y0 + y) * width + x0, (y0 + y) * width + x0 + S), y * S);
    return { width: S, height: S, depth: 16, colorType, pixels: sq, song: true, text };
  }
  return { width, height, depth, colorType, pixels: out, text };
}

// ---------- ZIP (store) writer and reader ----------
export function zipStore(files) { // [{name, data: Uint8Array}]
  const enc = new TextEncoder(), local = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data);
    const h = new Uint8Array(30 + name.length), d = new DataView(h.buffer);
    d.setUint32(0, 0x04034b50, true); d.setUint16(4, 20, true); d.setUint32(14, crc, true);
    d.setUint32(18, f.data.length, true); d.setUint32(22, f.data.length, true); d.setUint16(26, name.length, true);
    h.set(name, 30); local.push(h, f.data);
    const c = new Uint8Array(46 + name.length), e = new DataView(c.buffer);
    e.setUint32(0, 0x02014b50, true); e.setUint16(4, 20, true); e.setUint16(6, 20, true); e.setUint32(16, crc, true);
    e.setUint32(20, f.data.length, true); e.setUint32(24, f.data.length, true); e.setUint16(28, name.length, true);
    e.setUint32(42, offset, true); c.set(name, 46); central.push(c);
    offset += h.length + f.data.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22), g = new DataView(end.buffer);
  g.setUint32(0, 0x06054b50, true); g.setUint16(8, files.length, true); g.setUint16(10, files.length, true);
  g.setUint32(12, cdSize, true); g.setUint32(16, offset, true);
  return new Blob([...local, ...central, end], { type: 'application/zip' });
}
export async function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), dec = new TextDecoder();
  let e = bytes.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Not a zip file.');
  const count = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  const files = [];
  for (let i = 0; i < count; i++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const lo = dv.getUint32(p + 42, true), name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
    const comp = bytes.subarray(start, start + csize);
    files.push({ name, method, comp });
    p += 46 + nlen + xlen + clen;
  }
  for (const f of files) f.data = f.method === 0 ? f.comp : await inflateRaw(f.comp);
  return files;
}

// ---------- look: a picture rendered as "where sand would sit" ----------
// Grains rest where the plate is still (height ≈ 0), so brightness peaks there.
export function sandShade(u, rms) {
  const z = u / (rms * 0.55 + 1e-9);
  return Math.exp(-z * z);
}

// ---------- sand ----------
// Sand reacts to the time-averaged shaking energy of the plate: E = Σ P_k ψ_k².
// Each mode is drawn in one of its two classic Chladni shapes, alternating
// sym / anti by bin, so neither diagonal collects a systematic excess.
// sym² expands into products of cosines at doubled frequencies, so E is itself
// a cosine series: we accumulate its coefficients D and evaluate it exactly.
const cosTables = new Map();
function cosTable(res, maxP) {
  const key = res + ':' + maxP;
  let t = cosTables.get(key);
  if (!t) {
    t = new Float64Array((maxP + 1) * res);
    for (let p = 0; p <= maxP; p++) for (let i = 0; i < res; i++) t[p * res + i] = Math.cos((Math.PI * p * (i + 0.5)) / res);
    cosTables.set(key, t);
  }
  return t;
}
// P: sand-mode powers for one frame (length NS, offset po). out: Float32Array(res*res)
export function sandField(P, po, res, nCap, out) {
  const W = 2 * nCap + 1, D = new Float64Array(W * W);
  const add = (py, qx, v) => { D[py * W + qx] += v; };
  for (let s = 0; s < NS; s++) {
    const k = SAND_BINS[s], n = MODES[k][0], m = MODES[k][1];
    if (n > nCap) continue;
    const p = P[po + s]; if (!(p > 0)) continue;
    const e = p / 8, x = (k & 1 ? -p : p) / 4, a = n + m, b = n - m;
    add(0, 0, 2 * e); add(2 * n, 0, e); add(0, 2 * m, e); add(2 * n, 2 * m, e);
    add(2 * m, 0, e); add(0, 2 * n, e); add(2 * m, 2 * n, e);
    add(a, a, x); add(a, b, x); add(b, a, x); add(b, b, x);
  }
  const ct = cosTable(res, W - 1), tmp = new Float64Array(W * res);
  for (let py = 0; py < W; py++) for (let qx = 0; qx < W; qx++) {
    const d = D[py * W + qx]; if (d === 0) continue;
    const o = py * res, c = qx * res;
    for (let j = 0; j < res; j++) tmp[o + j] += d * ct[c + j];
  }
  out.fill(0);
  for (let py = 0; py < W; py++) {
    const o = py * res;
    for (let i = 0; i < res; i++) {
      const c = ct[o + i], r = i * res;
      for (let j = 0; j < res; j++) out[r + j] += c * tmp[o + j];
    }
  }
  return out;
}

export function loudness(sandP, T) {
  const L = new Float32Array(T);
  for (let t = 0; t < T; t++) { let s = 0; for (let k = 0; k < NS; k++) s += sandP[t * NS + k]; L[t] = s; }
  const sorted = Float32Array.from(L).sort();
  return { L, ref: sorted[Math.floor(sorted.length * 0.8)] || 1 };
}

// One picture, smoothly resampled to res×res by evaluating its own mode series.
export function tileField(q, off, depth, res) {
  const top = depth === 16 ? 65534 : 254;
  const u = new Float64Array(TILE), Cc = new Float64Array(TILE), tmp = new Float64Array(TILE);
  for (let i = 0; i < TILE; i++) u[i] = (q[off + i] - 1) / top - 0.5;
  measureModes(u, Cc, tmp);
  const B = new Float64Array(G * res);
  for (let a = 0; a < G; a++) {
    const s = a === 0 ? Math.sqrt(1 / G) : Math.sqrt(2 / G);
    for (let i = 0; i < res; i++) B[a * res + i] = s * Math.cos((Math.PI * a * (i + 0.5)) / res);
  }
  Cc[0] = 0;
  const t2 = new Float64Array(G * res), out = new Float32Array(res * res);
  for (let a = 0; a < G; a++) for (let b = 0; b < G; b++) {
    const c = Cc[a * G + b]; if (c === 0) continue;
    for (let j = 0; j < res; j++) t2[a * res + j] += c * B[b * res + j];
  }
  let ss = 0;
  for (let a = 0; a < G; a++) for (let i = 0; i < res; i++) {
    const c = B[a * res + i];
    for (let j = 0; j < res; j++) out[i * res + j] += c * t2[a * res + j];
  }
  for (let i = 0; i < out.length; i++) ss += out[i] * out[i];
  return { u: out, rms: Math.sqrt(ss / out.length) };
}

// ---------- palettes ----------
// stops: [[position 0..1, [r,g,b]], ...]
export const DEFAULT_STOPS = [[0, [240, 228, 204]], [0.28, [236, 176, 92]], [0.55, [226, 112, 86]], [0.8, [176, 104, 186]], [1, [112, 140, 222]]];
export function colorAt(stops, f) {
  f = Math.min(1, Math.max(0, f));
  for (let i = 1; i < stops.length; i++) {
    const [b, cb] = stops[i], [a, ca] = stops[i - 1];
    if (f <= b) { const t = (f - a) / (b - a || 1); return ca.map((v, j) => Math.round(v + (cb[j] - v) * t)); }
  }
  return stops[stops.length - 1][1];
}
export const timeColor = (f) => colorAt(DEFAULT_STOPS, f);
export const SAND_RGB = [236, 222, 196];

// ---------- artwork: the record with every picture shown as resting sand ----------
// RGBA out×out. Label area left transparent for the caller to print on.
// opts.mode: 'time' (colour by position in song) | 'heat' (colour by how much sand) | 'mono'
export function renderArt(sandP, T, cells, out, opts = {}) {
  const mode = opts.mode || 'time', stops = opts.stops || DEFAULT_STOPS, grain = opts.grain || SAND_RGB;
  const vinyl = opts.vinyl || [14, 13, 12], ripple = opts.ripple ?? 5;
  const S = cells * G, L = layout(cells), scale = out / S;
  const rgba = new Uint8ClampedArray(out * out * 4);
  const R = out / 2, Rl = R * 2 * LABEL_FRAC - 2;
  const light = vinyl[0] + vinyl[1] + vinyl[2] > 384, gs = light ? -1 : 1;
  for (let y = 0; y < out; y++) for (let x = 0; x < out; x++) {
    const dx = x + 0.5 - R, dy = y + 0.5 - R, d = Math.hypot(dx, dy);
    if (d > R - 0.5 || d < Rl) continue;
    const g = gs * (ripple * Math.pow(Math.sin(d * 1.7), 2) + (d > R - 6 ? 8 : 0));
    const o = (y * out + x) * 4;
    rgba[o] = vinyl[0] + g; rgba[o + 1] = vinyl[1] + g; rgba[o + 2] = vinyl[2] + g; rgba[o + 3] = 255;
  }
  const { L: loud, ref } = loudness(sandP, T);
  for (let t = 0; t < T; t++) {
    const { r, c } = L[t];
    const x0 = Math.round(c * G * scale), x1 = Math.round((c + 1) * G * scale);
    const y0 = Math.round(r * G * scale), y1 = Math.round((r + 1) * G * scale);
    const res = Math.max(4, x1 - x0, y1 - y0), nCap = Math.max(2, Math.min(SAND_MAX_N, Math.floor(res / 3)));
    const E = sandField(sandP, t * NS, res, nCap, new Float32Array(res * res));
    let mean = 0, lo = Infinity; for (let i = 0; i < E.length; i++) { mean += E[i]; if (E[i] < lo) lo = E[i]; }
    mean /= E.length; const span = mean - lo;
    const lvl = Math.min(1, Math.pow(loud[t] / ref, 0.35));
    const col = mode === 'time' ? colorAt(stops, t / Math.max(1, T - 1)) : grain;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = Math.min(res - 1, y - y0), j = Math.min(res - 1, x - x0);
      const sh = span > 0 ? Math.exp((-2.2 * (E[i * res + j] - lo)) / span) * lvl : 0;
      const o = (y * out + x) * 4, c = mode === 'heat' ? colorAt(stops, sh) : col;
      rgba[o] += (c[0] - rgba[o]) * sh; rgba[o + 1] += (c[1] - rgba[o + 1]) * sh; rgba[o + 2] += (c[2] - rgba[o + 2]) * sh; rgba[o + 3] = 255;
    }
  }
  return rgba;
}
