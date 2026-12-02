// The SR-1's built-in instrument: a 16-step pattern of drums, bass and eight
// scale notes, synthesized with Web Audio. The same code plays it live
// (AudioContext) and renders it sample-exact for pressing (OfflineAudioContext).

export const STEPS = 16;
export const ROWS = 8; // note rows, bottom = the key's root
export const SCALES = {
  minor: { name: 'Minor', iv: [0, 3, 5, 7, 10, 12, 15, 17] },
  dorian: { name: 'Dorian', iv: [0, 2, 3, 5, 7, 9, 10, 12] },
  major: { name: 'Major', iv: [0, 2, 4, 7, 9, 12, 14, 16] },
};
export const VOICES = { plate: 'Plate', keys: 'Keys', synth: 'Synth' };
export const DRUMS = ['bass', 'kick', 'snare', 'hat'];
export const KEY_NAMES = ['A', 'A♯', 'B', 'C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯'];
const ROOT_MIDI = 57; // A3

const bits = (on) => { const a = new Array(STEPS).fill(0); for (const i of on) a[i] = 1; return a; };
export function defaultJam() {
  const notes = new Array(STEPS).fill(0);
  const put = (s, ...rows) => { for (const r of rows) notes[s] |= 1 << r; };
  put(0, 2, 4); put(2, 5); put(4, 6); put(6, 5); put(7, 4); put(8, 2, 4); put(10, 3); put(11, 4); put(13, 2); put(15, 0);
  return {
    bpm: 92, swing: 0.35, key: 0, scale: 'minor', voice: 'plate',
    bass: bits([0, 3, 7, 10, 14]), kick: bits([0, 7, 10]), snare: bits([4, 12]), hat: bits([0, 2, 4, 6, 8, 10, 12, 14, 15]),
    notes,
  };
}
export function emptyJam(j) { return { ...j, bass: bits([]), kick: bits([]), snare: bits([]), hat: bits([]), notes: new Array(STEPS).fill(0) }; }

// a random but musical pattern
export function diceJam(j) {
  const r = Math.random, notes = new Array(STEPS).fill(0);
  let row = 2 + Math.floor(r() * 3);
  for (let s = 0; s < STEPS; s++) {
    if (r() < (s % 4 === 0 ? 0.75 : 0.35)) {
      row = Math.max(0, Math.min(ROWS - 1, row + Math.round((r() - 0.5) * 4)));
      notes[s] |= 1 << row;
      if (s % 8 === 0 && r() < 0.5) notes[s] |= 1 << Math.max(0, row - 2);
    }
  }
  const pick = (p) => bits([...Array(STEPS).keys()].filter((s) => r() < p(s)));
  return {
    ...j, notes,
    kick: pick((s) => (s === 0 ? 1 : s % 4 === 0 ? 0.35 : 0.12)),
    snare: pick((s) => (s === 4 || s === 12 ? 1 : 0.05)),
    hat: pick((s) => (s % 2 === 0 ? 0.9 : 0.3)),
    bass: pick((s) => (s === 0 ? 1 : s % 2 === 0 ? 0.3 : 0.12)),
  };
}

// Share links: everything in one URL-safe string.
const hex4 = (a) => a.reduce((v, b, i) => v | (b ? 1 << i : 0), 0).toString(16).padStart(4, '0');
const unhex4 = (h) => { const v = parseInt(h, 16) || 0; return Array.from({ length: STEPS }, (_, i) => (v >> i) & 1); };
export function encodeJam(j) {
  return ['1', j.bpm, Math.round(j.swing * 100), j.key, j.scale, j.voice, hex4(j.bass), hex4(j.kick), hex4(j.snare), hex4(j.hat), j.notes.map((n) => n.toString(16).padStart(2, '0')).join('')].join('.');
}
export function decodeJam(s) {
  const p = String(s).split('.');
  if (p[0] !== '1' || p.length !== 11 || p[10].length !== STEPS * 2) return null;
  const num = (v, lo, hi, d) => { const n = +v; return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  return {
    bpm: num(p[1], 50, 190, 92), swing: num(p[2], 0, 60, 0) / 100, key: num(p[3], 0, 11, 0) | 0,
    scale: SCALES[p[4]] ? p[4] : 'minor', voice: VOICES[p[5]] ? p[5] : 'plate',
    bass: unhex4(p[6]), kick: unhex4(p[7]), snare: unhex4(p[8]), hat: unhex4(p[9]),
    notes: Array.from({ length: STEPS }, (_, i) => (parseInt(p[10].slice(i * 2, i * 2 + 2), 16) || 0) & 255),
  };
}

export const stepDur = (j) => 60 / j.bpm / 4;
export const barDur = (j) => stepDur(j) * STEPS;
// odd steps lean late by the swing amount
export const stepTime = (j, s) => s * stepDur(j) + (s & 1 ? j.swing * stepDur(j) * 0.5 : 0);
export const noteHz = (j, row) => 440 * 2 ** ((ROOT_MIDI + j.key + SCALES[j.scale].iv[row] - 69) / 12);

// ---------- sound ----------
const kits = new WeakMap();
function noise(ctx) {
  if (kits.has(ctx)) return kits.get(ctx);
  const b = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.5), ctx.sampleRate), d = b.getChannelData(0);
  let seed = 12345; for (let i = 0; i < d.length; i++) { seed = (seed * 1103515245 + 12345) >>> 0; d[i] = seed / 2147483648 - 1; }
  kits.set(ctx, b); return b;
}
function env(ctx, dest, t, peak, attack, decay) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + attack); g.gain.exponentialRampToValueAtTime(1e-4, t + attack + decay);
  g.connect(dest); return g;
}
function osc(ctx, type, f, t, len, dest) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.connect(dest); o.start(t); o.stop(t + len); return o; }

function kick(ctx, dest, t) {
  const g = env(ctx, dest, t, 0.95, 0.002, 0.42), o = osc(ctx, 'sine', 140, t, 0.5, g);
  o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(44, t + 0.12);
}
function snare(ctx, dest, t) {
  const n = ctx.createBufferSource(); n.buffer = noise(ctx);
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1400;
  n.connect(hp).connect(env(ctx, dest, t, 0.42, 0.001, 0.17)); n.start(t); n.stop(t + 0.25);
  osc(ctx, 'triangle', 190, t, 0.15, env(ctx, dest, t, 0.28, 0.001, 0.09));
}
function hat(ctx, dest, t, open) {
  const n = ctx.createBufferSource(); n.buffer = noise(ctx);
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7200;
  n.connect(hp).connect(env(ctx, dest, t, open ? 0.14 : 0.17, 0.001, open ? 0.16 : 0.04)); n.start(t); n.stop(t + 0.25);
}
function bass(ctx, dest, t, f, len) {
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 2;
  lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(160, t + len);
  lp.connect(env(ctx, dest, t, 0.32, 0.004, len));
  osc(ctx, 'sawtooth', f, t, len + 0.05, lp); osc(ctx, 'sine', f, t, len + 0.05, lp);
}
// A struck plate rings at inharmonic partials (that is what the sand shows),
// so the plate voice is a few of a square plate's mode ratios.
const PLATE_PARTIALS = [[1, 0.3, 1.6], [2.0, 0.09, 0.9], [2.76, 0.07, 0.6], [5.4, 0.025, 0.25]];
function note(ctx, dest, t, f, voice, len) {
  if (voice === 'plate') for (const [r, a, d] of PLATE_PARTIALS) osc(ctx, 'sine', f * r, t, d + 0.05, env(ctx, dest, t, a, 0.003, d));
  else if (voice === 'keys') {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600; lp.connect(env(ctx, dest, t, 0.22, 0.005, 0.9));
    osc(ctx, 'triangle', f, t, 1, lp); osc(ctx, 'sine', f * 2, t, 1, env(ctx, dest, t, 0.05, 0.004, 0.4));
  } else {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 6;
    lp.frequency.setValueAtTime(3200, t); lp.frequency.exponentialRampToValueAtTime(380, t + Math.max(0.15, len));
    lp.connect(env(ctx, dest, t, 0.13, 0.006, Math.max(0.2, len)));
    osc(ctx, 'sawtooth', f, t, len + 0.3, lp); osc(ctx, 'sawtooth', f * 1.006, t, len + 0.3, lp);
  }
}

// play step s of the pattern at audio time t into dest
export function playStep(ctx, dest, j, s, t) {
  const sd = stepDur(j);
  if (j.kick[s]) kick(ctx, dest, t);
  if (j.snare[s]) snare(ctx, dest, t);
  if (j.hat[s]) hat(ctx, dest, t, s % 4 === 2 && !j.hat[(s + 1) % STEPS]);
  if (j.bass[s]) bass(ctx, dest, t, noteHz(j, 0) / 2, sd * 1.8);
  for (let r = 0; r < ROWS; r++) if (j.notes[s] & (1 << r)) note(ctx, dest, t, noteHz(j, r), j.voice, sd * 2);
}

// a gentle glue stage, the same live and rendered
export function master(ctx) {
  const input = ctx.createGain(), comp = ctx.createDynamicsCompressor(), out = ctx.createGain();
  input.gain.value = 0.55; comp.threshold.value = -16; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.15; out.gain.value = 0.9;
  input.connect(comp).connect(out);
  return { input, out };
}

// bars of the loop, rendered mono at 44.1 kHz, with a short tail
export async function renderJam(j, bars, sr = 44100) {
  const len = barDur(j) * bars + 1.2;
  const ctx = new OfflineAudioContext(1, Math.ceil(len * sr), sr), m = master(ctx);
  m.out.connect(ctx.destination);
  for (let b = 0; b < bars; b++) for (let s = 0; s < STEPS; s++) playStep(ctx, m.input, j, s, 0.02 + b * barDur(j) + stepTime(j, s));
  const pcm = (await ctx.startRendering()).getChannelData(0).slice();
  let peak = 0; for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  if (peak > 0) { const g = 0.89 / peak; for (let i = 0; i < pcm.length; i++) pcm[i] *= g; } // like setting the cutting level
  return pcm;
}
