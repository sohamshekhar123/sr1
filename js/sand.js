// Sand on a vibrating plate.
// Each grain sits still while the local shaking is below a threshold (it can't
// beat gravity). Above it, the grain is tossed a random distance that grows
// with the shaking, with a slight drift down the shaking gradient. Grains stop
// where the plate barely moves, which is how the nodal lines get drawn.
import { colorAt } from './codec.js';

export const GE = 128; // resolution of the shaking-energy field

export class Sand {
  constructor(count = 90000) {
    this.A = new Float32Array(GE * GE); this.gx = new Float32Array(GE * GE); this.gy = new Float32Array(GE * GE);
    this.s = 0x2545f491;
    this.th = 0.45; this.jump = 0.011; this.drift = 0.00009;
    this.size = 1;
    this.bufs = new Map();
    this.alpha = Float32Array.from({ length: 1024 }, (_, c) => 1 - Math.exp(-c * 0.42));
    this.setLook({ plate: [14, 14, 14], edge: [4, 4, 4], rim: [44, 44, 44], noise: 1.5, mode: 'mono', grain: [246, 246, 242], stops: [[0, [255, 255, 255]], [1, [255, 255, 255]]] });
    this.setCount(count);
  }

  setCount(n) {
    if (n === this.n) return;
    this.n = n; this.x = new Float32Array(n); this.y = new Float32Array(n); this.ci = new Uint8Array(n);
    this.scatter();
  }

  // physics: bounce scales the hop, grip raises the threshold, drift scales the slide
  setFeel({ bounce = 1, grip = 1, drift = 1 }) { this.jump = 0.011 * bounce; this.th = 0.45 * grip; this.drift = 0.00009 * drift; }

  setLook(look) {
    this.look = look;
    this.timeLut = new Uint8Array(768); this.heatLut = new Uint8Array(1024 * 3);
    for (let i = 0; i < 256; i++) this.timeLut.set(colorAt(look.stops, i / 255), i * 3);
    for (let c = 0; c < 1024; c++) this.heatLut.set(colorAt(look.stops, Math.min(1, Math.sqrt(c / 14))), c * 3);
    this.bgKey = [look.plate, look.edge, look.rim, look.noise].join('|');
  }

  scatter() {
    let s = this.s;
    for (let k = 0; k < this.n; k++) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5; this.x[k] = (s >>> 0) / 4294967296;
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5; this.y[k] = (s >>> 0) / 4294967296;
      this.ci[k] = 0;
    }
    this.s = s;
  }

  // E: shaking energy on a GE×GE grid. Amplitude is normalised to rms 1.
  setEnergy(E) {
    const { A, gx, gy } = this;
    let mean = 0; for (let i = 0; i < E.length; i++) mean += E[i] > 0 ? E[i] : 0;
    mean /= E.length;
    if (!(mean > 0)) { A.fill(0); gx.fill(0); gy.fill(0); return; }
    const inv = 1 / mean;
    for (let i = 0; i < A.length; i++) A[i] = Math.sqrt((E[i] > 0 ? E[i] : 0) * inv);
    for (let i = 0; i < GE; i++) for (let j = 0; j < GE; j++) {
      const jm = j > 0 ? j - 1 : 0, jp = j < GE - 1 ? j + 1 : GE - 1;
      const im = i > 0 ? i - 1 : 0, ip = i < GE - 1 ? i + 1 : GE - 1;
      gx[i * GE + j] = ((A[i * GE + jp] - A[i * GE + jm]) * GE) / (jp - jm);
      gy[i * GE + j] = ((A[ip * GE + j] - A[im * GE + j]) * GE) / (ip - im);
    }
  }

  // loud: how hard the plate is driven (1 ≈ a loud passage). color: 0–255 time index.
  step(loud, color) {
    const { x, y, ci, A, gx, gy, n, th, jump } = this;
    const drift = this.drift * loud, hi = th * 1.5, lim = GE - 1.0001;
    let s = this.s;
    for (let k = 0; k < n; k++) {
      let px = x[k], py = y[k];
      let fx = px * GE - 0.5, fy = py * GE - 0.5;
      fx = fx < 0 ? 0 : fx > lim ? lim : fx; fy = fy < 0 ? 0 : fy > lim ? lim : fy;
      const j0 = fx | 0, i0 = fy | 0, tx = fx - j0, ty = fy - i0, o = i0 * GE + j0;
      const a = loud * ((A[o] * (1 - tx) + A[o + 1] * tx) * (1 - ty) + (A[o + GE] * (1 - tx) + A[o + GE + 1] * tx) * ty);
      if (a <= th) continue;
      const h = jump * (a - th);
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5; const r1 = (s >>> 0) / 4294967296;
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5; const r2 = (s >>> 0) / 4294967296;
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5; const r3 = (s >>> 0) / 4294967296;
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5; const r4 = (s >>> 0) / 4294967296;
      px += h * (r1 + r2 - 1) - drift * gx[o];
      py += h * (r3 + r4 - 1) - drift * gy[o];
      if (px < 0) px = -px; else if (px > 1) px = 2 - px;
      if (py < 0) py = -py; else if (py > 1) py = 2 - py;
      x[k] = px < 0 ? 0 : px > 0.99999 ? 0.99999 : px;
      y[k] = py < 0 ? 0 : py > 0.99999 ? 0.99999 : py;
      if (a > hi) ci[k] = color;
    }
    this.s = s;
  }

  buf(size) {
    let b = this.bufs.get(size);
    if (!b) {
      b = { cnt: new Uint16Array(size * size), r: new Float32Array(size * size), g: new Float32Array(size * size), b: new Float32Array(size * size) };
      this.bufs.set(size, b);
    }
    if (b.bgKey !== this.bgKey) { b.bg = plateBackground(size, this.look); b.bgKey = this.bgKey; }
    return b;
  }

  render(ctx, size) {
    const b = this.buf(size), { cnt, r, g, bg } = b, bl = b.b;
    const mode = this.look.mode, lut = this.timeLut, grain = this.look.grain, heat = this.heatLut;
    cnt.fill(0);
    const { x, y, ci, n } = this, big = this.size > 1 && size > 2;
    if (mode === 'time') { r.fill(0); g.fill(0); bl.fill(0); }
    for (let k = 0; k < n; k++) {
      let ix = (x[k] * size) | 0, iy = (y[k] * size) | 0;
      if (big) { if (ix >= size - 1) ix = size - 2; if (iy >= size - 1) iy = size - 2; }
      const p = iy * size + ix;
      if (mode === 'time') {
        const c = ci[k] * 3, cr = lut[c], cg = lut[c + 1], cb = lut[c + 2];
        cnt[p]++; r[p] += cr; g[p] += cg; bl[p] += cb;
        if (big) { const q = p + 1, u = p + size, v = u + 1; cnt[q]++; r[q] += cr; g[q] += cg; bl[q] += cb; cnt[u]++; r[u] += cr; g[u] += cg; bl[u] += cb; cnt[v]++; r[v] += cr; g[v] += cg; bl[v] += cb; }
      } else {
        cnt[p]++;
        if (big) { cnt[p + 1]++; cnt[p + size]++; cnt[p + size + 1]++; }
      }
    }
    if (!b.img || b.ctx !== ctx) { b.img = ctx.createImageData(size, size); b.ctx = ctx; b.d32 = new Uint32Array(b.img.data.buffer); b.bg32 = new Uint32Array(bg.buffer); }
    if (b.bg32.buffer !== bg.buffer) b.bg32 = new Uint32Array(bg.buffer);
    // start from the bare plate, then touch only the pixels that hold sand
    const d32 = b.d32, bg32 = b.bg32, alpha = this.alpha;
    d32.set(bg32);
    for (let p = 0; p < cnt.length; p++) {
      const c = cnt[p];
      if (c === 0) continue;
      const cc = c > 1023 ? 1023 : c, al = alpha[cc], o = p << 2;
      let cr, cg, cb;
      if (mode === 'time') { const inv = 1 / c; cr = r[p] * inv; cg = g[p] * inv; cb = bl[p] * inv; }
      else if (mode === 'heat') { const h = cc * 3; cr = heat[h]; cg = heat[h + 1]; cb = heat[h + 2]; }
      else { cr = grain[0]; cg = grain[1]; cb = grain[2]; }
      const R = bg[o] + (cr - bg[o]) * al, G = bg[o + 1] + (cg - bg[o + 1]) * al, B = bg[o + 2] + (cb - bg[o + 2]) * al;
      d32[p] = 0xff000000 | ((B & 255) << 16) | ((G & 255) << 8) | (R & 255); // little-endian RGBA
    }
    ctx.putImageData(b.img, 0, 0);
  }
}

// The plate surface: brushed metal with a rim and the centre bolt it is mounted on.
function plateBackground(size, look) {
  const bg = new Uint8ClampedArray(size * size * 4);
  let s = 77;
  const nz = look.noise;
  const rowNoise = Float32Array.from({ length: size }, () => { s = (s * 16807) % 2147483647; return (s / 2147483647 - 0.5) * 2 * nz; });
  const c = size / 2, bolt = size * 0.022, P = look.plate, Ed = look.edge, Rm = look.rim;
  const light = P[0] + P[1] + P[2] > 384, boltC = light ? -26 : 18;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (x - c) / c, dy = (y - c) / c, f = Math.min(1, (dx * dx + dy * dy) * 0.6);
    s = (s * 16807) % 2147483647;
    const n = rowNoise[y] + (s / 2147483647 - 0.5) * nz;
    let r = P[0] + (Ed[0] - P[0]) * f + n, g = P[1] + (Ed[1] - P[1]) * f + n, b = P[2] + (Ed[2] - P[2]) * f + n;
    const edge = Math.min(x, y, size - 1 - x, size - 1 - y);
    if (edge < Math.max(2, size / 360)) { r = Rm[0]; g = Rm[1]; b = Rm[2]; }
    const d = Math.hypot(x - c, y - c);
    if (d < bolt) { const k = boltC * (1 - d / bolt); r += k; g += k; b += k; }
    else if (d < bolt + size / 480) { r = Rm[0]; g = Rm[1]; b = Rm[2]; }
    const o = (y * size + x) * 4;
    bg[o] = r; bg[o + 1] = g; bg[o + 2] = b; bg[o + 3] = 255;
  }
  return bg;
}
