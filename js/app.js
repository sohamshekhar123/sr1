import * as C from './codec.js';
import { Sand, GE } from './sand.js';
import { THEMES, PALETTES, DEFAULTS, themeSettings, hex, rgbOf, isLight } from './themes.js';
import * as Studio from './studio.js';
import { muxMP4 } from './mp4.js';
import { makeRunner } from './runner.js';
import { GLYPHS, pixelSVG } from './pixfont.js';
import * as Jam from './jam.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const fmt = Studio.fmtTime;
const fmtClip = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const yieldNow = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });

// ---------- worker ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let jobSeq = 0;
const jobs = new Map();
worker.onmessage = ({ data }) => {
  const j = jobs.get(data.id); if (!j) return;
  if (data.type === 'progress') j.onProgress?.(data.stage, data.f);
  else { jobs.delete(data.id); data.type === 'done' ? j.resolve(data) : j.reject(new Error(data.message)); }
};
function run(cmd, payload = {}, transfer = [], quiet = false) {
  return new Promise((resolve, reject) => {
    const id = ++jobSeq;
    jobs.set(id, { resolve, reject, onProgress: quiet ? null : busyProgress });
    worker.postMessage({ id, cmd, ...payload }, transfer);
  });
}

// ---------- state ----------
const S = {
  title: '', artist: '', orig: null, buffers: {}, recs: {}, bytes: {}, snr: {},
  source: 'record', playing: false, offset: 0, startedAt: 0, node: null, lastSeek: 0,
  fieldIdx: -1, E0: new Float32Array(GE * GE), E1: new Float32Array(GE * GE), Eb: new Float32Array(GE * GE),
  art: null, peaks: null, recording: null, exporting: null, listening: null, tone: { k: 0, ph: 0 }, tab: 'home', clip: { a: 0, b: 0 },
};
const rec = () => S.recs[S.source === 'lofi' ? 'lofi' : 'master'];
const duration = () => (S.buffers[S.source] || S.buffers.record)?.duration || 0;

// ---------- settings (persisted) ----------
let set = { ...DEFAULTS };
try { set = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('cp1.settings') || '{}') }; } catch {}
if (!THEMES[set.theme]) set = { ...DEFAULTS };
if (set.clicks == null) set.clicks = true;
const save = () => localStorage.setItem('cp1.settings', JSON.stringify(set));
const lookOf = (st = set) => {
  const t = THEMES[st.theme];
  return { plate: t.plate, edge: t.edge, rim: t.rim, noise: t.noise, mode: st.mode, grain: st.grain, stops: PALETTES[st.palette].stops, glow: st.glow };
};

// ---------- audio ----------
// The browser runs audio at its own hardware rate; 44.1 kHz buffers are resampled on playback.
const actx = new AudioContext({ latencyHint: 'playback' });
let unlocked = false;
// Browsers keep audio muted until the page is clicked: unlock on the first gesture.
async function unlockAudio() {
  try { if (actx.state !== 'running') await actx.resume(); } catch {}
  if (!unlocked && actx.state === 'running') {
    const b = actx.createBuffer(1, 1, 22050), s = actx.createBufferSource(); s.buffer = b; s.connect(actx.destination); s.start(0);
    unlocked = true;
  }
  return actx.state === 'running';
}
for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, unlockAudio, { capture: true, passive: true });
const outGain = actx.createGain(); outGain.connect(actx.destination);
const makeBuffer = (pcm) => { const b = actx.createBuffer(1, pcm.length, C.SR); b.copyToChannel(pcm, 0); return b; };
const now = () => Math.min(duration(), S.playing ? actx.currentTime - S.startedAt : S.offset);

async function startAudio() {
  const buf = S.buffers[S.source]; if (!buf || S.exporting || S.listening) return;
  stopJam();
  if (!(await unlockAudio())) { toast('Your browser is blocking sound for this page. Click anywhere on the page, check the tab is not muted, then press play again.', true); return; }
  if (S.playing) return;
  if (S.offset >= buf.duration - 0.05) S.offset = 0;
  const node = actx.createBufferSource(); node.buffer = buf; node.connect(outGain);
  node.onended = () => { if (S.node === node) { S.playing = false; S.offset = buf.duration; S.node = null; updatePlay(); stopRealtimeVideo(); } };
  node.start(0, S.offset); S.node = node; S.startedAt = actx.currentTime - S.offset; S.playing = true; updatePlay();
}
function stopAudio() {
  if (!S.playing) return;
  S.offset = now(); const n = S.node; S.node = null; S.playing = false; n?.stop(); updatePlay(); studio.dirty = true;
}
function seek(t) {
  const was = S.playing; stopAudio(); S.offset = Math.max(0, Math.min(duration(), t)); S.fieldIdx = -1; S.lastSeek = performance.now(); studio.dirty = true;
  if (was) startAudio();
}
const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/></svg>';
function updatePlay() { const b = $('#btn-play'); b.innerHTML = S.playing ? ICON_PAUSE : ICON_PLAY; b.setAttribute('aria-label', S.playing ? 'Pause' : 'Play'); }

// ---------- busy / toast ----------
let onCancel = null;
function busy(on, stage = '', { cancel = null, see = false } = {}) {
  $('#busy').hidden = !on; $('#busy').classList.toggle('exporting', on && see);
  onCancel = on ? cancel : null; $('#busy-cancel').hidden = !onCancel;
  if (on) { $('#busy-stage').textContent = stage; $('#busy-bar').style.setProperty('--p', 0); }
}
function busyProgress(stage, f) { if (stage) $('#busy-stage').textContent = stage; $('#busy-bar').style.setProperty('--p', Math.max(0, Math.min(1, f))); }
$('#busy-cancel').addEventListener('click', () => onCancel?.());
function toast(msg, bad = false) {
  const t = $('#toast'); t.textContent = msg; t.classList.toggle('bad', bad); t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), bad ? 8000 : 4200);
}

// ---------- loading ----------
function niceName(file) {
  return decodeURIComponent(file).replace(/\.[^.]+$/, '').replace(/^\d{1,2}[\s._-]+/, '').replace(/_/g, ' ').trim();
}
async function openBytes(name, bytes, artist = '') {
  if (S.listening) stopListening(false);
  stopJam();
  stopAudio(); stopRealtimeVideo();
  const isPNG = bytes[0] === 0x89 && bytes[1] === 0x50, isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  try {
    if (isPNG || isZip) await loadRecord(name, bytes);
    else await loadSong(niceName(name), await decodeAudio(bytes), artist);
  } catch (e) { busy(false); console.error(e); toast(e.message || String(e), true); }
}
async function decodeAudio(bytes) {
  busy(true, 'Listening to the file');
  let tmp;
  try { tmp = await actx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); }
  catch { throw new Error("This browser can't decode that file. FLAC, WAV, MP3 and AAC work everywhere; ALAC (.m4a CD rips) needs Safari or a FLAC copy."); }
  return to44k(tmp);
}
// any AudioBuffer → mono at the record speed (44.1 kHz)
async function to44k(buf) {
  const off = new OfflineAudioContext(1, Math.ceil(buf.duration * C.SR), C.SR);
  const src = off.createBufferSource(); src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0).slice();
}
async function loadSong(title, pcm, artist = '') {
  busy(true, 'Engraving the plate, picture by picture');
  const copy = pcm.slice();
  const r = await run('engrave', { pcm: copy }, [copy.buffer]);
  S.title = title; S.artist = artist; S.orig = pcm; S.recs = { master: prep(r) }; S.bytes = { master: r.bytes }; S.snr = { record: r.snr };
  S.buffers = { original: makeBuffer(pcm), record: makeBuffer(r.pcm) };
  await afterLoad('record');
}
async function loadRecord(name, bytes) {
  busy(true, 'Reading the grooves');
  const copy = bytes.slice();
  const r = await run('play', { bytes: copy }, [copy.buffer]);
  const fromImage = r.song;
  S.title = niceName(name.replace(/(\.(master|lofi|frames|song))?\.(png|zip)$/i, '.x')); S.artist = '';
  S.orig = null; S.recs = { master: prep(r) }; S.snr = {};
  S.bytes = { master: bytes[0] === 0x89 && r.depth === 16 && !fromImage ? bytes : null };
  S.buffers = { record: makeBuffer(r.pcm) };
  if (r.depth === 8) { S.recs.lofi = S.recs.master; S.bytes.lofi = bytes[0] === 0x89 ? bytes : null; S.buffers.lofi = S.buffers.record; }
  await afterLoad(r.depth === 8 ? 'lofi' : 'record');
  if (fromImage) toast(`Playing from the song image: ${r.T.toLocaleString()} pictures read from its hidden bits.`);
}
function prep(r) {
  const L = C.layout(r.cells), T = r.T, cum = new Float64Array(T), dist = new Float32Array(T);
  for (let t = 0; t < T; t++) { cum[t] = L[t].band * 2 * Math.PI + L[t].ang; dist[t] = L[t].d; }
  const { L: loud, ref } = C.loudness(r.sandP, T);
  return { ...r, cum, dist, loud, ref, S: r.cells * C.G };
}
async function afterLoad(source) {
  busy(true, 'Printing the label art');
  await refreshArt(true);
  busy(false);
  S.source = source; S.offset = 0; S.fieldIdx = -1;
  sand.scatter();
  $('#empty').hidden = true;
  if (S.tab === 'home' || S.tab === 'make') showTab('deck');
  $('#btn-play').disabled = false; $('#tab-export').disabled = false;
  const m = S.recs.master;
  $('#now-title').textContent = S.artist ? `${S.title} — ${S.artist}` : S.title;
  $('#now-meta').textContent = `${fmt(m.T / C.FPS)} · ${m.T.toLocaleString()} pictures · ${m.depth}-bit record`;
  $('#disc-meta').textContent = `${m.T.toLocaleString()} grooves`;
  $('#st-title').value = S.title; $('#st-artist').value = S.artist;
  S.clip = loudestWindow(m, Math.min(15, m.T / C.FPS));
  buildPeaks(); updateSourceButtons(); updateFidelity(); updatePlay(); syncClip();
  studio.prepKey = ''; studio.dirty = true;
}
// the loudest stretch of the song, as a starting clip
function loudestWindow(r, secs) {
  const w = Math.max(1, Math.round(secs * C.FPS));
  if (w >= r.T) return { a: 0, b: r.T / C.FPS };
  let sum = 0; for (let i = 0; i < w; i++) sum += r.loud[i];
  let best = sum, at = 0;
  for (let i = w; i < r.T; i++) { sum += r.loud[i] - r.loud[i - w]; if (sum > best) { best = sum; at = i - w + 1; } }
  return { a: at / C.FPS, b: (at + w) / C.FPS };
}

// record art follows the look
let artSeq = 0;
async function refreshArt(foreground = false) {
  if (!S.recs.master) return;
  const seq = ++artSeq, look = lookOf();
  const r = await run('art', { size: 1400, key: 'master', opts: { mode: look.mode, stops: look.stops, grain: look.grain, vinyl: [10, 10, 10] } }, [], !foreground);
  if (seq !== artSeq) return;
  const c = document.createElement('canvas'); c.width = c.height = r.size;
  c.getContext('2d').putImageData(new ImageData(r.rgba, r.size, r.size), 0, 0);
  S.art = c; studio.dirty = true;
}

// ---------- sources ----------
async function setSource(src) {
  if (src === S.source) return;
  if (src === 'original' && !S.buffers.original) return;
  const was = S.playing, t = now(); stopAudio();
  if (src === 'lofi' && !S.buffers.lofi) {
    busy(true, 'Pressing an 8-bit copy');
    try {
      const r = await run('lofi');
      S.recs.lofi = prep(r); S.bytes.lofi = r.bytes; S.snr.lofi = r.snr; S.buffers.lofi = makeBuffer(r.pcm);
    } catch (e) { busy(false); toast(e.message, true); return; }
    busy(false); updateFidelity();
  }
  S.source = src; S.offset = t; S.fieldIdx = -1; updateSourceButtons(); buildPeaks();
  if (was) startAudio();
}
function updateSourceButtons() {
  $$('#source button').forEach((b) => {
    const s = b.dataset.src;
    b.setAttribute('aria-checked', String(s === S.source));
    b.disabled = s === 'original' ? !S.buffers.original : !S.recs.master;
  });
}
function updateFidelity() {
  const f = $('#fidelity');
  if (S.snr.record == null && S.snr.lofi == null) {
    f.innerHTML = '<p class="note">No original to compare with: this song is playing from the pictures alone.</p>'; return;
  }
  const pos = (db) => `${Math.max(0, Math.min(100, ((db - 20) / 90) * 100))}%`;
  const refs = [['Cassette', 55], ['Vinyl', 65], ['CD', 96]];
  const r = S.snr.record, lo = S.snr.lofi;
  f.innerHTML = `
    <div class="fid-row"><div class="fid-val">${r != null ? r.toFixed(1) : '—'}<small>dB</small></div>
      <div class="fid-sub"><span>16-bit record</span>${lo != null ? `<span>8-bit <b>${lo.toFixed(1)}</b></span>` : ''}</div></div>
    <div class="scale" aria-hidden="true"><div class="axis"></div>
      ${refs.map(([n, v], i) => `<div class="tick${i === 1 ? ' up' : ''}" style="left:${pos(v)}"><span>${n}</span></div>`).join('')}
      ${lo != null ? `<div class="mark" style="left:${pos(lo)}"></div>` : ''}
      ${r != null ? `<div class="mark hot" style="left:${pos(r)}"></div>` : ''}
    </div>
    <p class="note">Signal-to-noise of the played-back record against the original (mono), after matching volume.</p>`;
}

// ---------- plate ----------
const sand = new Sand(set.grains);
const plate = $('#plate'), pctx = plate.getContext('2d', { alpha: false });
const PS = plate.width;
const base = document.createElement('canvas'); base.width = base.height = PS;
const bctx = base.getContext('2d', { alpha: false });

function applyLook() {
  const look = lookOf();
  sand.setLook(look); sand.setCount(set.grains); sand.size = set.size; sand.setFeel(set);
  syncControls(); save(); studio.dirty = true;
  clearTimeout(applyLook.h); applyLook.h = setTimeout(() => refreshArt(false), 250);
}
// draw a sand canvas onto ctx with the glow of the current look
function composite(ctx, src, x, y, w, h, look = lookOf()) {
  ctx.drawImage(src, x, y, w, h);
  if (look.glow > 0) {
    ctx.save();
    ctx.globalCompositeOperation = isLight(look.plate) ? 'multiply' : 'screen';
    ctx.filter = `blur(${Math.max(1.5, w * 0.004)}px)`; ctx.globalAlpha = Math.min(1, look.glow * 0.9); ctx.drawImage(src, x, y, w, h);
    ctx.filter = `blur(${Math.max(4, w * 0.018)}px)`; ctx.globalAlpha = Math.min(1, look.glow * 0.7); ctx.drawImage(src, x, y, w, h);
    ctx.restore();
  }
}
function fieldFor(r, i, out) { return C.sandField(r.sandP, Math.min(i, r.T - 1) * C.NS, GE, C.SAND_MAX_N, out); }

// idle: before a song is loaded the plate plays slow pure tones on its own
const IDLE_BINS = [5, 14, 27, 41, 62, 88, 120, 150];
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const idleP = new Float32Array(C.NS), TONE_S = 4.5;
let idleT0 = performance.now();
function idleEnergy() {
  const el = (performance.now() - idleT0) / 1000, k = Math.floor(el / TONE_S) % IDLE_BINS.length;
  const s = C.SAND_BINS.indexOf(IDLE_BINS[k] - 1);
  idleP.fill(0); if (s >= 0) idleP[s] = 1;
  C.sandField(idleP, 0, GE, C.SAND_MAX_N, S.Eb);
  const ph = (el % TONE_S) / TONE_S, f = Math.round(C.binFreq(IDLE_BINS[k]));
  if (S.tab !== 'export' || !S.recs.master) $('#hud-l').textContent = 'idle · pure tones';
  $('#hud-r').textContent = `${f} Hz · mode (${C.MODES[IDLE_BINS[k] - 1]})`;
  S.tone = { k, ph };
  return { loud: ph < 0.75 ? 1.15 : 0, color: Math.floor(255 * ((el / 40) % 1)) };
}
function updateFrame(t) {
  const r = rec(); if (!r) return null;
  const f = Math.max(0, Math.min(r.T - 1.0001, t * C.FPS)), i = Math.floor(f), fr = f - i;
  if (i !== S.fieldIdx) {
    if (i === S.fieldIdx + 1) { const tmp = S.E0; S.E0 = S.E1; S.E1 = tmp; fieldFor(r, i + 1, S.E1); }
    else { fieldFor(r, i, S.E0); fieldFor(r, i + 1, S.E1); }
    S.fieldIdx = i; if (S.tab === 'deck') { drawTile(r, i); drawModes(r, i); }
    $('#hud-r').textContent = `picture ${String(i).padStart(5, '0')}`;
  }
  for (let k = 0; k < S.Eb.length; k++) S.Eb[k] = S.E0[k] * (1 - fr) + S.E1[k] * fr;
  const L = r.loud[i] * (1 - fr) + r.loud[Math.min(i + 1, r.T - 1)] * fr;
  return { loud: Math.min(1.6, Math.sqrt(L / r.ref)), i };
}

// A private sand plate for stills and offline video, at the live plate's density.
const grainsFor = (size) => Math.min(380000, Math.round(set.grains * (size / PS) ** 2 * 1.15));
const runnerOpts = (size, floor = 0) => ({ grains: grainsFor(size), look: lookOf(), feel: { bounce: set.bounce, grip: set.grip, drift: set.drift }, grainSize: set.size, dur: duration(), floor });
const recLite = () => { const r = S.recs.master; return { sandP: r.sandP, loud: r.loud, ref: r.ref, T: r.T }; };
// settle fresh sand at time t as if the song had been playing up to then
async function settleAt(t, size) {
  const run = makeRunner(recLite(), runnerOpts(size, 0.6));
  run.start(t); await run.advance(t, (k) => (k % 40 === 0 ? yieldNow() : null)); run.rest(t);
  const raw = document.createElement('canvas'); raw.width = raw.height = size;
  run.sand.render(raw.getContext('2d'), size);
  const out = document.createElement('canvas'); out.width = out.height = size;
  composite(out.getContext('2d'), raw, 0, 0, size, size);
  return out;
}

// ---------- picture & modes ----------
const tileCtx = $('#tile').getContext('2d'), tileImg = tileCtx.createImageData(C.G, C.G);
function drawTile(r, i) {
  const top = r.depth === 16 ? 65534 : 254, off = i * C.TILE, d = tileImg.data;
  let ss = 0; for (let k = 0; k < C.TILE; k++) { const v = (r.q[off + k] - 1) / top - 0.5; ss += v * v; }
  const sc = 1 / (3 * Math.sqrt(ss / C.TILE) + 1e-9);
  for (let k = 0; k < C.TILE; k++) {
    const v = Math.max(-1, Math.min(1, ((r.q[off + k] - 1) / top - 0.5) * sc)), o = k * 4, l = 128 + 127 * v;
    d[o] = d[o + 1] = d[o + 2] = l; d[o + 3] = 255;
  }
  tileCtx.putImageData(tileImg, 0, 0);
  $('#tile-meta').textContent = `#${String(i).padStart(5, '0')}  ${(i / C.FPS).toFixed(2)} s`;
}
const modeIcons = new Map();
function modeIcon(k) {
  if (modeIcons.has(k)) return modeIcons.get(k);
  const [n, m] = C.MODES[k], sz = 26, c = document.createElement('canvas'); c.width = c.height = sz;
  const x = c.getContext('2d'), img = x.createImageData(sz, sz), sgn = k & 1 ? -1 : 1;
  for (let i = 0; i < sz; i++) for (let j = 0; j < sz; j++) {
    const yy = (i + 0.5) / sz, xx = (j + 0.5) / sz;
    const psi = Math.cos(n * Math.PI * yy) * Math.cos(m * Math.PI * xx) + sgn * Math.cos(m * Math.PI * yy) * Math.cos(n * Math.PI * xx);
    const v = Math.exp(-(psi * psi) / 0.05), o = (i * sz + j) * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = 12 + 230 * v; img.data[o + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  const url = c.toDataURL(); modeIcons.set(k, url); return url;
}
function drawModes(r, i) {
  const off = i * C.NS, idx = Array.from({ length: C.NS }, (_, s) => s).sort((a, b) => r.sandP[off + b] - r.sandP[off + a]);
  const top = idx.slice(0, 5), p0 = r.sandP[off + top[0]] || 1e-30;
  $('#modes').innerHTML = top.map((s) => {
    const k = C.SAND_BINS[s], [n, m] = C.MODES[k], p = r.sandP[off + s];
    const db = p > 0 ? 10 * Math.log10(p / p0) : -99, w = Math.max(2, 100 + db * 2.5);
    return `<li><img src="${modeIcon(k)}" alt="" width="26" height="26"><span class="num">(${n},${m})</span><span class="num hz">${Math.round(C.binFreq(k + 1))}</span><span class="meter"><i style="width:${w}%"></i></span></li>`;
  }).join('');
}

// ---------- turntable ----------
const discC = $('#disc'), dctx = discC.getContext('2d');
const STYLUS = (58 * Math.PI) / 180;
function sizeCanvas(c) { const r = c.getBoundingClientRect(), dpr = devicePixelRatio || 1; if (!r.width) return; c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
function drawDisc(t) {
  const W = discC.width, H = discC.height; if (!W || S.tab !== 'deck') return;
  const cx = W * 0.45, cy = H * 0.53, R = Math.min(W * 0.4, H * 0.44);
  dctx.clearRect(0, 0, W, H);
  // plinth well + platter
  dctx.fillStyle = '#cfcfca'; dctx.beginPath(); dctx.arc(cx, cy, R * 1.08, 0, 7); dctx.fill();
  dctx.fillStyle = '#0b0b0b'; dctx.beginPath(); dctx.arc(cx, cy, R * 1.03, 0, 7); dctx.fill();
  const r = rec();
  let theta, rs = R * 0.8;
  if (r) {
    const f = Math.max(0, Math.min(r.T - 1.0001, t * C.FPS)), i = Math.floor(f), fr = f - i, j = Math.min(i + 1, r.T - 1);
    theta = STYLUS + r.cum[i] * (1 - fr) + r.cum[j] * fr;
    rs = ((r.dist[i] * (1 - fr) + r.dist[j] * fr) / (r.S / 2)) * R;
  } else theta = reduceMotion.matches ? 0 : performance.now() / 5000;
  dctx.save(); dctx.translate(cx, cy); dctx.rotate(theta);
  if (S.art && r) dctx.drawImage(S.art, -R, -R, 2 * R, 2 * R);
  else {
    dctx.strokeStyle = 'rgba(255,255,255,0.05)';
    for (let k = 0.42; k < 0.99; k += 0.014) { dctx.beginPath(); dctx.arc(0, 0, R * k, 0, 7); dctx.stroke(); }
  }
  const lr = R * 0.38;
  dctx.fillStyle = '#efefeb'; dctx.beginPath(); dctx.arc(0, 0, lr, 0, 7); dctx.fill();
  dctx.fillStyle = '#ff4d00'; dctx.fillRect(-lr * 0.06, -lr * 0.78, lr * 0.12, lr * 0.12);
  dctx.fillStyle = '#111'; dctx.textAlign = 'center';
  dctx.font = `700 ${Math.round(lr * 0.17)}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
  const tt = S.title || 'NODAL'; let w = dctx.measureText(tt).width, fs = lr * 0.17;
  while (w > lr * 1.5 && fs > 6) { fs -= 1; dctx.font = `700 ${fs}px "Helvetica Neue", Helvetica, Arial, sans-serif`; w = dctx.measureText(tt).width; }
  dctx.fillText(tt, 0, -lr * 0.22);
  dctx.font = `500 ${Math.round(lr * 0.075)}px "Helvetica Neue", Helvetica, Arial, sans-serif`; dctx.fillStyle = '#666';
  dctx.fillText(r ? `${C.FPS.toFixed(2)} PICTURES / S` : 'SAND RECORD PRESS', 0, lr * 0.5);
  dctx.fillStyle = '#111'; dctx.beginPath(); dctx.arc(0, 0, lr * 0.06, 0, 7); dctx.fill();
  dctx.restore();
  // tonearm
  const sx = cx + rs * Math.sin(STYLUS), sy = cy - rs * Math.cos(STYLUS), px = cx + R * 1.12, py = cy - R * 0.95;
  dctx.fillStyle = '#c4c4bf'; dctx.beginPath(); dctx.arc(px, py, R * 0.12, 0, 7); dctx.fill();
  dctx.fillStyle = '#111'; dctx.beginPath(); dctx.arc(px, py, R * 0.07, 0, 7); dctx.fill();
  dctx.lineCap = 'round'; dctx.strokeStyle = '#111'; dctx.lineWidth = Math.max(2, R * 0.022);
  dctx.beginPath(); dctx.moveTo(px, py); dctx.lineTo(sx, sy); dctx.stroke();
  const a = Math.atan2(sy - py, sx - px);
  dctx.save(); dctx.translate(sx, sy); dctx.rotate(a); dctx.fillStyle = '#111'; dctx.fillRect(-R * 0.1, -R * 0.035, R * 0.13, R * 0.07); dctx.restore();
  dctx.fillStyle = S.playing ? '#ff4d00' : '#777'; dctx.beginPath(); dctx.arc(sx, sy, R * 0.016, 0, 7); dctx.fill();
}

// ---------- timeline (with the clip's in/out handles in Export) ----------
const tl = $('#timeline'), tctx = tl.getContext('2d');
function buildPeaks() {
  const buf = S.buffers[S.source] || S.buffers.record; if (!buf) { S.peaks = null; return; }
  const d = buf.getChannelData(0), n = 1200, per = d.length / n, out = new Float32Array(n);
  let mx = 0;
  for (let i = 0; i < n; i++) { let v = 0; const a = Math.floor(i * per), b = Math.min(d.length, Math.floor((i + 1) * per)); for (let k = a; k < b; k += 8) { const x = Math.abs(d[k]); if (x > v) v = x; } out[i] = v; if (v > mx) mx = v; }
  if (mx > 0) for (let i = 0; i < n; i++) out[i] /= mx;
  S.peaks = out;
}
const showClip = () => S.tab === 'export' && !!S.recs.master;
function drawTimeline(t) {
  const W = tl.width, H = tl.height; if (!W) return; tctx.clearRect(0, 0, W, H);
  const dpr = devicePixelRatio || 1;
  if (!S.peaks) { tctx.fillStyle = '#333'; tctx.fillRect(0, H / 2, W, dpr); return; }
  const D = duration() || 1, step = 3 * dpr, n = Math.floor(W / step), prog = (t / D) * W;
  const clip = showClip(), ca = (S.clip.a / D) * W, cb = (S.clip.b / D) * W;
  if (clip) { tctx.fillStyle = 'rgba(255,77,0,0.16)'; tctx.fillRect(ca, 0, cb - ca, H); }
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i / n) * S.peaks.length), b = Math.floor(((i + 1) / n) * S.peaks.length);
    let v = 0; for (let k = a; k < b; k++) if (S.peaks[k] > v) v = S.peaks[k];
    const h = Math.max(dpr, v * H * 0.86), x = i * step, inClip = clip && x >= ca && x <= cb;
    tctx.fillStyle = inClip ? (x < prog ? '#ffd2bd' : '#c9805e') : x < prog ? '#ecece8' : '#4a4a46';
    tctx.fillRect(x, (H - h) / 2, Math.max(1, step - dpr), h);
  }
  if (clip) {
    tctx.fillStyle = '#ff4d00';
    for (const [x, dir] of [[ca, 1], [cb, -1]]) {
      tctx.fillRect(Math.round(x) - dpr, 0, 2 * dpr, H);
      tctx.fillRect(dir > 0 ? x : x - 7 * dpr, 0, 7 * dpr, 3 * dpr);
      tctx.fillRect(dir > 0 ? x : x - 7 * dpr, H - 3 * dpr, 7 * dpr, 3 * dpr);
    }
  }
  tctx.fillStyle = '#ffffff'; tctx.fillRect(Math.round(prog) - dpr, 0, 2 * dpr, H);
}
let tlDrag = null;
const tlTime = (e) => { const r = tl.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration(); };
tl.addEventListener('pointerdown', (e) => {
  if (!S.recs.master || S.exporting) return;
  tl.setPointerCapture(e.pointerId);
  const t = tlTime(e), r = tl.getBoundingClientRect(), px = (s) => (s / (duration() || 1)) * r.width, x = e.clientX - r.left, grab = e.pointerType === 'touch' ? 22 : 10;
  if (showClip()) {
    const da = Math.abs(x - px(S.clip.a)), db = Math.abs(x - px(S.clip.b));
    if (Math.min(da, db) <= grab) { tlDrag = da <= db ? 'a' : 'b'; return; }
  }
  tlDrag = 'seek'; seek(t);
});
tl.addEventListener('pointermove', (e) => {
  if (!tlDrag) return;
  const t = tlTime(e);
  if (tlDrag === 'seek') seek(t);
  else setClip(tlDrag === 'a' ? t : S.clip.a, tlDrag === 'b' ? t : S.clip.b, tlDrag);
});
tl.addEventListener('pointerup', () => (tlDrag = null));
tl.addEventListener('pointercancel', () => (tlDrag = null));

function setClip(a, b, moving = null) {
  const D = duration(), min = Math.min(1, D);
  a = Math.max(0, Math.min(D, a)); b = Math.max(0, Math.min(D, b));
  if (b - a < min) { if (moving === 'a') a = Math.max(0, b - min); else b = Math.min(D, a + min); if (b - a < min) a = Math.max(0, b - min); }
  S.clip = { a, b }; syncClip(); studio.prepKey = studio.prepKey.startsWith('grid') ? '' : studio.prepKey; studio.dirty = true;
}
function syncClip() {
  const { a, b } = S.clip;
  $('#clip-in').textContent = fmtClip(a); $('#clip-out').textContent = fmtClip(b); $('#clip-len').textContent = `${(b - a).toFixed(1)} s`;
  const L = b - a, D = duration();
  $$('#clip-len-keys button').forEach((k) => k.setAttribute('aria-pressed', String(+k.dataset.v ? Math.abs(L - +k.dataset.v) < 0.05 : Math.abs(L - D) < 0.05)));
}
$('#clip-set-in').addEventListener('click', () => setClip(now(), Math.max(S.clip.b, now() + 1), 'a'));
$('#clip-set-out').addEventListener('click', () => setClip(Math.min(S.clip.a, now() - 1), now(), 'b'));
$$('#clip-len-keys button').forEach((k) => k.addEventListener('click', () => {
  const L = +k.dataset.v, D = duration();
  if (!L) return setClip(0, D);
  const a = Math.min(S.clip.a, Math.max(0, D - L)); setClip(a, a + L, 'b');
}));

// ---------- dot-matrix clock ----------
const clock = $('#clock'), cctx = clock.getContext('2d');
let clockText = '';
function drawClock(t) {
  const txt = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}.${String(Math.floor((t % 1) * 100)).padStart(2, '0')}`;
  if (txt === clockText) return; clockText = txt;
  const W = clock.width, H = clock.height, dot = H / 10, cols = [...txt].reduce((s, ch) => s + GLYPHS[ch][0].length + 1, -1);
  cctx.fillStyle = '#0a0a0a'; cctx.fillRect(0, 0, W, H);
  let x = (W - cols * dot) / 2; const y0 = (H - 7 * dot) / 2;
  for (const ch of txt) {
    const g = GLYPHS[ch];
    for (let r = 0; r < 7; r++) for (let c = 0; c < g[r].length; c++) {
      cctx.fillStyle = g[r][c] === '1' ? '#ff4d00' : '#2a1406';
      cctx.beginPath(); cctx.arc(x + c * dot + dot / 2, y0 + r * dot + dot / 2, dot * 0.36, 0, 7); cctx.fill();
    }
    x += (g[0].length + 1) * dot;
  }
}

// ---------- looks, knobs & controls ----------
function swatchCanvas(key) {
  const t = THEMES[key], c = document.createElement('canvas'), sz = 64; c.width = c.height = sz;
  const look = { plate: t.plate, mode: t.mode, grain: t.grain, stops: PALETTES[t.palette].stops };
  const P = new Float32Array(C.NS); P[C.SAND_BINS.indexOf(26)] = 1;
  const E = C.sandField(P, 0, sz, 8, new Float32Array(sz * sz)); let mean = 0; E.forEach((v) => (mean += v)); mean /= E.length;
  const x = c.getContext('2d'), img = x.createImageData(sz, sz);
  for (let i = 0; i < sz * sz; i++) {
    const sh = Math.exp((-3 * E[i]) / mean), col = look.mode === 'time' ? C.colorAt(look.stops, (i % sz) / sz) : look.mode === 'heat' ? C.colorAt(look.stops, sh) : look.grain, o = i * 4;
    for (let k = 0; k < 3; k++) img.data[o + k] = look.plate[k] + (col[k] - look.plate[k]) * sh;
    img.data[o + 3] = 255;
  }
  x.putImageData(img, 0, 0); return c;
}
function buildLooks() {
  const box = $('#looks'); box.innerHTML = '';
  for (const key of Object.keys(THEMES)) {
    const b = document.createElement('button'); b.className = 'cart'; b.setAttribute('role', 'radio'); b.dataset.v = key;
    b.appendChild(swatchCanvas(key));
    const l = document.createElement('span'); l.textContent = THEMES[key].name; b.appendChild(l);
    b.addEventListener('click', () => { set = themeSettings(key, set); applyLook(); });
    box.appendChild(b);
  }
  const pal = $('#ctl-palette'); pal.innerHTML = '';
  for (const [key, p] of Object.entries(PALETTES)) {
    const b = document.createElement('button'); b.className = 'pal'; b.setAttribute('role', 'radio'); b.dataset.v = key; b.setAttribute('aria-label', p.name);
    b.style.background = `linear-gradient(90deg, ${p.stops.map(([f, c]) => `${hex(c)} ${f * 100}%`).join(', ')})`;
    const s = document.createElement('span'); s.textContent = p.name; b.appendChild(s);
    b.addEventListener('click', () => { set.palette = key; applyLook(); });
    pal.appendChild(b);
  }
}
const KNOBS = [
  { k: 'grains', name: 'Grains', min: 20000, max: 200000, step: 10000, cap: '#f2f2ee', show: (v) => `${Math.round(v / 1000)}k` },
  { k: 'glow', name: 'Glow', min: 0, max: 1, step: 0.05, cap: '#2f62e8', dark: true, show: (v) => `${Math.round(v * 100)}%` },
  { k: 'bounce', name: 'Bounce', min: 0.4, max: 2.2, step: 0.1, cap: '#1f9e57', dark: true, show: (v) => `${(+v).toFixed(1)}×` },
  { k: 'grip', name: 'Grip', min: 0.5, max: 1.7, step: 0.05, cap: '#262626', dark: true, show: (v) => `${(+v).toFixed(2)}×` },
  { k: 'drift', name: 'Drift', min: 0, max: 3, step: 0.1, cap: '#f2f2ee', show: (v) => `${(+v).toFixed(1)}×` },
];
// A rotary knob: drag up/right, scroll, arrow keys; double-click resets.
function makeKnob(K, get, put, def) {
  const el = document.createElement('div');
  el.className = 'knob'; el.tabIndex = 0; el.setAttribute('role', 'slider'); el.setAttribute('aria-label', K.name);
  el.setAttribute('aria-valuemin', K.min); el.setAttribute('aria-valuemax', K.max);
  el.innerHTML = `<div class="dial${K.dark ? ' dark-cap' : ''}" style="--cap:${K.cap}"><div class="body"></div><div class="cap"></div></div><span class="k-name">${K.name}</span><span class="k-val"></span>`;
  const setV = (v) => {
    v = Math.max(K.min, Math.min(K.max, Math.round(v / K.step) * K.step));
    v = +v.toFixed(4); if (v === get()) return;
    put(v); clickSound(0.35);
  };
  let drag = null;
  el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, v: get() }; el.focus({ preventScroll: true }); e.preventDefault(); });
  el.addEventListener('pointermove', (e) => { if (!drag) return; const d = (drag.y - e.clientY + (e.clientX - drag.x)) / 180; setV(drag.v + d * (K.max - K.min)); });
  const end = () => (drag = null);
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  el.addEventListener('wheel', (e) => { e.preventDefault(); setV(get() - Math.sign(e.deltaY) * K.step); }, { passive: false });
  el.addEventListener('dblclick', () => setV(def()));
  el.addEventListener('keydown', (e) => {
    const big = (K.max - K.min) / 10, v = get();
    const map = { ArrowUp: v + K.step, ArrowRight: v + K.step, ArrowDown: v - K.step, ArrowLeft: v - K.step, PageUp: v + big, PageDown: v - big, Home: K.min, End: K.max };
    if (e.key in map) { e.preventDefault(); e.stopPropagation(); setV(map[e.key]); }
  });
  K.el = el; return el;
}
function syncKnob(K, v) {
  if (!K.el) return;
  K.el.querySelector('.dial').style.setProperty('--v', (v - K.min) / (K.max - K.min));
  K.el.querySelector('.k-val').textContent = K.show(v);
  K.el.setAttribute('aria-valuenow', v); K.el.setAttribute('aria-valuetext', K.show(v));
}
function buildKnobs() {
  for (const K of KNOBS) $('#knobs').appendChild(makeKnob(K, () => set[K.k], (v) => { set[K.k] = v; applyLook(); }, () => DEFAULTS[K.k] ?? THEMES[set.theme][K.k] ?? K.min));
}
function syncControls() {
  $$('#looks .cart').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === set.theme)));
  $$('#ctl-mode button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === set.mode)));
  $$('#ctl-palette .pal').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === set.palette)));
  $('#ctl-palette').classList.toggle('off', set.mode === 'mono');
  $('#ctl-grain').value = hex(set.grain);
  $$('#ctl-size button').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.v === set.size)));
  for (const K of KNOBS) syncKnob(K, set[K.k]);
}
$$('#ctl-mode button').forEach((b) => b.addEventListener('click', () => { set.mode = b.dataset.v; applyLook(); }));
$$('#ctl-size button').forEach((b) => b.addEventListener('click', () => { set.size = +b.dataset.v; applyLook(); }));
$('#ctl-grain').addEventListener('input', (e) => { set.grain = rgbOf(e.target.value); if (set.mode !== 'mono') set.mode = 'mono'; applyLook(); });
$('#btn-reset').addEventListener('click', () => sand.scatter());
$('#btn-defaults').addEventListener('click', () => { set = { ...DEFAULTS, ...themeSettings(set.theme), grains: DEFAULTS.grains, size: 1, bounce: 1, grip: 1, drift: 1 }; applyLook(); });

function showTab(name) {
  S.tab = name;
  $$('.mode').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.tab === name)));
  $$('.pane').forEach((p) => (p.hidden = p.dataset.pane !== name));
  const ex = name === 'export' && !!S.recs.master;
  $('#preview').hidden = !ex;
  if (ex) { syncStudio(); studio.dirty = true; }
  S.fieldIdx = -1;
  if (name === 'deck') sizeCanvas(discC);
}
$$('.mode').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

// ---------- export ----------
const studio = { dirty: true, assets: {}, prepKey: '', prepping: null, opts: { format: '4:5', layout: 'plate', count: 9, showTitle: true, showMeta: true, showWave: true, bg: 'plate', songRange: 'full' } };
try { Object.assign(studio.opts, JSON.parse(localStorage.getItem('cp1.export') || '{}')); } catch {}
const pv = $('#preview'), pvctx = pv.getContext('2d');
function studioData(t = now(), live = plate) {
  return { title: $('#st-title').value || S.title || 'Untitled', artist: $('#st-artist').value, rec: S.recs.master, duration: duration(), snr: S.snr.record, look: lookOf(), peaks: S.peaks, art: S.art, live, now: t };
}
function syncStudio() {
  const o = studio.opts;
  for (const [id, key] of [['st-format', 'format'], ['st-layout', 'layout'], ['st-count', 'count'], ['st-bg', 'bg'], ['st-song-range', 'songRange']])
    $$(`#${id} button`).forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === String(o[key]))));
  $('#st-count').hidden = o.layout !== 'grid';
  $('#st-show-title').checked = o.showTitle; $('#st-show-meta').checked = o.showMeta; $('#st-show-wave').checked = o.showWave;
  $('#st-video').disabled = o.layout === 'grid';
  $('#st-video-sub').textContent = o.layout === 'grid' ? 'Grid is a still' : 'MP4 · the clip';
  const [W, H] = Studio.FORMATS[o.format]; if (pv.width !== W || pv.height !== H) { pv.width = W; pv.height = H; }
  localStorage.setItem('cp1.export', JSON.stringify(o));
  studio.dirty = true;
}
for (const [id, key, num] of [['st-format', 'format'], ['st-layout', 'layout'], ['st-count', 'count', true], ['st-bg', 'bg'], ['st-song-range', 'songRange']])
  $$(`#${id} button`).forEach((b) => b.addEventListener('click', () => { studio.opts[key] = num ? +b.dataset.v : b.dataset.v; syncStudio(); }));
for (const [id, key] of [['st-show-title', 'showTitle'], ['st-show-meta', 'showMeta'], ['st-show-wave', 'showWave']])
  $(`#${id}`).addEventListener('change', (e) => { studio.opts[key] = e.target.checked; syncStudio(); });
$('#st-title').addEventListener('input', () => (studio.dirty = true));
$('#st-artist').addEventListener('input', () => (studio.dirty = true));

// stills: settled sand at the playhead (or at the clip's loudest moments for a grid)
const lookKey = () => JSON.stringify(lookOf()) + set.size + set.bounce + set.grip + set.drift + set.grains;
function assetKey() {
  const o = studio.opts;
  if (o.layout === 'grid') return `grid|${o.count}|${S.clip.a.toFixed(2)}|${S.clip.b.toFixed(2)}|${lookKey()}`;
  if (o.layout === 'record' || S.playing) return '';
  return `m|${now().toFixed(2)}|${lookKey()}`;
}
function prepareAssets(force = false) {
  const key = assetKey();
  if (!key || key === studio.prepKey) return Promise.resolve();
  if (studio.prepping) return force ? studio.prepping.then(() => prepareAssets(true)) : studio.prepping;
  if (!force && performance.now() - S.lastSeek < 220) return Promise.resolve();
  const o = studio.opts;
  $('#hud-l').textContent = 'settling sand…';
  studio.prepping = (async () => {
    if (o.layout === 'grid') {
      const r = S.recs.master, ts = Studio.pickMoments(r, o.count, Math.floor(S.clip.a * C.FPS), Math.max(Math.floor(S.clip.a * C.FPS) + o.count, Math.floor(S.clip.b * C.FPS)));
      const size = o.count === 4 ? 640 : o.count === 9 ? 440 : 340, grid = [];
      for (const t of ts) grid.push({ t, canvas: await settleAt(t, size) });
      studio.assets.grid = grid;
    } else studio.assets.moment = await settleAt(now(), 1080);
    studio.prepKey = key; studio.dirty = true;
  })().finally(() => (studio.prepping = null));
  return studio.prepping;
}
function viewOpts(live) { return { ...studio.opts, moment: live ? 'live' : 'pick', momentT: now() }; }
function drawPreview() {
  if (S.tab !== 'export' || !S.recs.master || S.exporting) return;
  const live = S.playing || !!S.recording, o = studio.opts;
  if (!live) prepareAssets();
  const settled = o.layout === 'grid' || o.layout === 'record' || studio.prepKey === assetKey();
  if (!live && !studio.dirty && settled) return;
  studio.dirty = !settled;
  Studio.draw(pvctx, pv.width, pv.height, studioData(), viewOpts(live || !settled), studio.assets, !!S.recording);
  $('#hud-l').textContent = `export preview · ${pv.width} × ${pv.height}`;
}

$('#st-save').addEventListener('click', async () => {
  const live = S.playing;
  busy(true, 'Settling the sand for the picture');
  try { if (!live) await prepareAssets(true); } finally { busy(false); }
  Studio.draw(pvctx, pv.width, pv.height, studioData(), viewOpts(live), studio.assets);
  pv.toBlob((b) => download(b, `${slug()}.${studio.opts.layout}-${studio.opts.format.replace(':', 'x')}.png`), 'image/png');
  toast('Picture saved.');
});

// ---------- video: offline, as fast as the machine can draw ----------
const VIDEO_CODECS = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028'];
// Every H.264 setup this browser says it can do, software first: hardware
// encoders on some machines hold frames back or never finish a flush.
async function videoSupport(W, H) {
  if (!('VideoEncoder' in window)) return { why: 'this browser has no video encoder (WebCodecs)' };
  if (!('AudioEncoder' in window)) return { why: 'this browser has no audio encoder (WebCodecs)' };
  const vs = [];
  for (const hw of ['prefer-software', 'no-preference', 'prefer-hardware']) for (const codec of VIDEO_CODECS) {
    const cfg = { codec, width: W, height: H, bitrate: 12e6, framerate: 30, avc: { format: 'avc' }, latencyMode: 'realtime', hardwareAcceleration: hw };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) { vs.push(cfg); break; } } catch {}
  }
  if (!vs.length) return { why: `no H.264 encoder for ${W} × ${H} here` };
  const as = [];
  for (const ch of [1, 2]) {
    const cfg = { codec: 'mp4a.40.2', sampleRate: C.SR, numberOfChannels: ch, bitrate: 192000 };
    try { if ((await AudioEncoder.isConfigSupported(cfg)).supported) as.push(cfg); } catch {}
  }
  return as.length ? { vs, as } : { why: 'no AAC audio encoder here' };
}
const bytesOf = (d) => (d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength)).slice();
function aacConfig(ch) { return Uint8Array.from([(2 << 3) | (4 >> 1), ((4 & 1) << 7) | (ch << 3)]); } // AAC-LC, 44.1 kHz
// Some encoders wrap each AAC frame in an ADTS header; an MP4 wants the bare frame
// and the configuration in its header instead.
const isADTS = (d) => d.length > 7 && d[0] === 0xff && (d[1] & 0xf6) === 0xf0;
const ascFromADTS = (d) => { const obj = ((d[2] >> 6) & 3) + 1, sfi = (d[2] >> 2) & 15, ch = ((d[2] & 1) << 2) | (d[3] >> 6); return Uint8Array.from([(obj << 3) | (sfi >> 1), ((sfi & 1) << 7) | (ch << 3)]); };

// The clip's sound (samples a0 to a1 of src) as AAC frames, with 6 ms fades at the cut points.
async function encodeAudio(cfg, src, a0, a1, wait) {
  const ch = cfg.numberOfChannels, fade = Math.round(0.006 * C.SR), out = []; let asc = null, err = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => { if (meta?.decoderConfig?.description) asc = bytesOf(meta.decoderConfig.description); const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d); out.push(d); },
    error: (e) => (err = e),
  });
  try {
    enc.configure(cfg);
    for (let p = a0; p < a1; p += 8192) {
      const m = Math.min(8192, a1 - p), data = new Float32Array(m * ch);
      for (let i = 0; i < m; i++) {
        const k = p + i, g = Math.min(1, a0 > 0 ? (k - a0) / fade : 1, a1 < src.length ? (a1 - k) / fade : 1);
        for (let c = 0; c < ch; c++) data[c * m + i] = src[k] * g;
      }
      enc.encode(new AudioData({ format: 'f32-planar', sampleRate: C.SR, numberOfFrames: m, numberOfChannels: ch, timestamp: Math.round(((p - a0) / C.SR) * 1e6), data }));
    }
    await wait(enc.flush());
  } finally { try { enc.state !== 'closed' && enc.close(); } catch {} }
  if (err) throw err;
  if (!asc && out.length && isADTS(out[0])) asc = ascFromADTS(out[0]);
  const samples = out.map((d) => ({ data: isADTS(d) ? d.subarray(d[1] & 1 ? 7 : 9) : d }));
  return { cfg, ch, asc: asc || aacConfig(ch), samples };
}

// Proof the sound made it: decode the finished file's sound track the way a player
// would and compare its level and length with the clip. null means it's fine.
async function soundCheck(blob, src, a0, a1) {
  if (!blob.size || blob.size > 250e6) return null; // too big to read back twice
  let ss = 0; for (let k = a0; k < a1; k++) ss += src[k] * src[k];
  const want = ss / Math.max(1, a1 - a0), secs = (a1 - a0) / C.SR;
  if (want < 1e-7) return null; // a silent clip (below -70 dB): nothing to hear
  let got;
  try { got = await actx.decodeAudioData(await blob.arrayBuffer()); } catch (e) { console.error('[SR-1 video export] decode', e); return 'a player could not decode its sound'; }
  if (got.duration < 0.8 * secs) return `its sound lasts ${got.duration.toFixed(1)} s, not ${secs.toFixed(1)} s`;
  const d = got.getChannelData(0); ss = 0; for (let i = 0; i < d.length; i++) ss += d[i] * d[i];
  const have = ss / Math.max(1, d.length);
  return have > want / 16 ? null : `its sound came out ${(10 * Math.log10(want / Math.max(have, 1e-12))).toFixed(0)} dB too quiet`;
}

async function exportVideo(attempt = 0) {
  const o = studio.opts;
  if (o.layout === 'grid') return toast('Grid is a still. Pick Plate, Record or Spec for video.', true);
  const [W, H] = Studio.FORMATS[o.format], { a, b } = S.clip;
  const sup = await videoSupport(W, H);
  if (!sup.vs) { toast(`Fast export isn't available: ${sup.why}. Recording in real time instead.`, true); return startRealtimeVideo(); }
  const vcfg = sup.vs[attempt]; let stage = 'starting';
  stopAudio();
  const fps = 30, n = Math.max(1, Math.round((b - a) * fps));
  // every wait below is bounded and cancellable: a stuck encoder or sand thread
  // must never freeze the app
  let abortNow; const aborted = new Promise((r) => (abortNow = r));
  const job = { cancelled: false, error: null, cancel: () => { job.cancelled = true; abortNow(); } }; S.exporting = job;
  const CANCEL = { cancelled: true };
  const within = (p, ms, what) => Promise.race([p, aborted.then(() => { throw CANCEL; }),
    new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(`the ${what} stopped responding`), { stall: true })), ms))]);
  // polled with message-channel yields, which browsers don't slow down in background tabs
  const drained = async (max) => { while (venc.encodeQueueSize > max && !job.error && !job.cancelled) await yieldNow(); };
  busy(true, 'Pressing video', { cancel: job.cancel, see: true });
  const vs = []; let avcC = null;
  const venc = new VideoEncoder({
    output: (chunk, meta) => { if (meta?.decoderConfig?.description) avcC = bytesOf(meta.decoderConfig.description); const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d); vs.push({ data: d, key: chunk.type === 'key' }); },
    error: (e) => (job.error = e),
  });
  const t0 = performance.now(); let fallback = false, holds = false, retry = false;
  try {
    stage = 'setting up the encoders'; venc.configure(vcfg);
    // sound: the clip of whatever source is selected. Each AAC setup the browser
    // offers is tried in turn until one encodes and its sound survives into the file.
    const buf = S.buffers[S.source] || S.buffers.record, src = buf.getChannelData(0), a0 = Math.round(a * C.SR), a1 = Math.min(src.length, Math.round(b * C.SR));
    const sndWait = (p) => within(p, 30000, 'audio encoder');
    const sound = async (from) => {
      for (let i = from; i < sup.as.length; i++) {
        try { return Object.assign(await encodeAudio(sup.as[i], src, a0, a1, sndWait), { i }); }
        catch (e) { if (e === CANCEL) throw e; console.error('[SR-1 video export] audio encoder', { audio: sup.as[i], error: e }); }
      }
      return null;
    };
    stage = 'encoding the sound';
    let snd = await sound(0);
    // pictures: a private plate driven through the clip (on its own thread when the
    // browser allows), drawn into the layout at about the size it is shown
    const needSand = o.layout !== 'record', PSZ = o.layout === 'spec' && o.format !== '9:16' ? 640 : o.layout === 'plate' && o.format === '1:1' ? 1080 : 960;
    const plateC = document.createElement('canvas'); plateC.width = plateC.height = PSZ;
    const plctx = plateC.getContext('2d', { alpha: false });
    stage = 'starting the sand';
    const frames = needSand ? await within(sandFrames(a, fps, n, PSZ, job), 20000, 'sand simulation') : null;
    stage = 'encoding the pictures';
    if (pv.width !== W || pv.height !== H) { pv.width = W; pv.height = H; }
    const vopts = { ...o, moment: 'live' };
    try {
      for (let k = 0; k < n; k++) {
        if (job.cancelled) throw CANCEL;
        if (job.error) throw job.error;
        const t = a + k / fps;
        if (frames) { const img = await within(frames.get(k), 15000, 'sand simulation'); if (!img) throw job.error || new Error('no sand frame'); plctx.fillStyle = '#000'; plctx.fillRect(0, 0, PSZ, PSZ); composite(plctx, img, 0, 0, PSZ, PSZ); frames.done(img); }
        Studio.draw(pvctx, W, H, studioData(t, plateC), vopts, studio.assets, true);
        const frame = new VideoFrame(pv, { timestamp: Math.round((k / fps) * 1e6), duration: Math.round(1e6 / fps) });
        venc.encode(frame, { keyFrame: k % (fps * 2) === 0 }); frame.close();
        // Some encoders hold frames until more arrive or until a flush, so never wait
        // on the queue for long: past a short wait, flush it out.
        // Once it has shown it holds frames, flush in batches of 24 without waiting.
        if (holds ? venc.encodeQueueSize >= 24 : venc.encodeQueueSize > 6) {
          if (holds) await within(venc.flush(), 6000, 'video encoder');
          else {
            try { await within(drained(6), 1500, 'video encoder'); }
            catch (e) { if (!e.stall) throw e; holds = true; await within(venc.flush(), 6000, 'video encoder'); }
          }
        }
        if (k % 3 === 0) { busyProgress(`Pressing video · frame ${k + 1} of ${n}`, k / n); await yieldNow(); }
      }
    } finally { frames?.stop(); }
    busyProgress('Finishing the MP4', 1); stage = 'finishing the MP4';
    await within(venc.flush(), 30000, 'video encoder');
    if (job.error) throw job.error;
    if (!avcC) throw new Error('The video encoder gave no H.264 configuration.');
    let blob = null, bad = 'the audio encoder would not start';
    while (snd) {
      blob = muxMP4({ video: { width: W, height: H, fps, avcC, samples: vs }, audio: { sampleRate: C.SR, channels: snd.ch, asc: snd.asc, samples: snd.samples } });
      stage = 'checking the sound'; busyProgress('Listening to the MP4', 1);
      bad = snd.samples.length ? await soundCheck(blob, src, a0, a1) : 'the audio encoder gave back no sound';
      if (!bad) break;
      console.error('[SR-1 video export] sound check', { problem: bad, audio: snd.cfg, frames: snd.samples.length, asc: [...snd.asc].map((x) => x.toString(16).padStart(2, '0')).join(' '), first: [...(snd.samples[0]?.data || []).slice(0, 8)].map((x) => x.toString(16).padStart(2, '0')).join(' '), browser: navigator.userAgent });
      stage = 'encoding the sound again'; snd = await sound(snd.i + 1);
    }
    if (bad) { fallback = true; toast(`The video came out without its sound here (${bad}), so it's recording in real time instead.`, true); }
    else {
      download(blob, `${slug()}.${o.layout}-${o.format.replace(':', 'x')}.${fmt(a).replace(':', 'm')}s.mp4`);
      const secs = (performance.now() - t0) / 1000;
      toast(`Video saved with sound: ${(b - a).toFixed(1)} s of song in ${secs.toFixed(1)} s (${(blob.size / 1e6).toFixed(1)} MB).`);
    }
  } catch (e) {
    if (e === CANCEL) toast('Video cancelled.');
    else {
      console.error('[SR-1 video export]', { stage, encoder: vcfg, attempt, browser: navigator.userAgent, error: e });
      if (attempt + 1 < sup.vs.length) retry = true;
      else { fallback = true; toast(`Fast export failed while ${stage} (${e.message || e}), so it's recording in real time instead.`, true); }
    }
  } finally {
    try { venc.state !== 'closed' && venc.close(); } catch {}
    S.exporting = null; busy(false); studio.dirty = true; studio.prepKey = '';
  }
  if (retry) { busyProgress('Trying another encoder', 0); return exportVideo(attempt + 1); }
  if (fallback) startRealtimeVideo();
}

// Sand frames for a video: from a worker a few frames ahead, or drawn here.
async function sandFrames(a, fps, n, size, job) {
  const opts = runnerOpts(size);
  if (typeof OffscreenCanvas !== 'undefined' && 'transferToImageBitmap' in OffscreenCanvas.prototype) {
    const w = new Worker(new URL('./sandworker.js', import.meta.url), { type: 'module' });
    const got = new Map(), waiting = new Map();
    let fail = null;
    const ready = new Promise((res, rej) => {
      w.onmessage = ({ data }) => {
        if (data.type === 'ready') res();
        else if (data.type === 'frame') { const f = waiting.get(data.k); if (f) { waiting.delete(data.k); f(data.bmp); } else got.set(data.k, data.bmp); }
        else if (data.type === 'error') { fail = new Error(data.message); rej(fail); job.error = fail; for (const f of waiting.values()) f(null); }
      };
      w.onerror = (e) => { fail = new Error(e.message || 'sand worker failed'); rej(fail); };
    });
    busyProgress('Warming up the plate', 0);
    w.postMessage({ cmd: 'start', rec: recLite(), opts, a, fps, n, size, credit: 6 });
    try { await Promise.race([ready, new Promise((_, rej) => setTimeout(() => rej(new Error('sand thread did not start')), 8000))]); } catch (e) { w.terminate(); console.warn('sand worker unavailable, drawing here', e); return sandFramesHere(a, fps, size, opts); }
    return {
      get: (k) => (got.has(k) ? Promise.resolve(got.get(k)).finally(() => got.delete(k)) : new Promise((r) => waiting.set(k, r))),
      done: (bmp) => { bmp?.close?.(); w.postMessage({ cmd: 'ack' }); },
      stop: () => { w.postMessage({ cmd: 'stop' }); setTimeout(() => w.terminate(), 50); for (const b of got.values()) b.close(); },
    };
  }
  return sandFramesHere(a, fps, size, opts);
}
async function sandFramesHere(a, fps, size, opts) {
  const run = makeRunner(recLite(), opts), raw = document.createElement('canvas'); raw.width = raw.height = size;
  const rctx = raw.getContext('2d');
  run.start(a); await run.advance(a, (k) => (k % 30 === 0 ? yieldNow() : null));
  return {
    get: async (k) => { run.advanceSync(a + k / fps); run.sand.render(rctx, size); return raw; },
    done: () => {}, stop: () => {},
  };
}

// fallback for browsers without WebCodecs: record the preview in real time
function startRealtimeVideo() {
  const types = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const mime = types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
  if (!mime) return toast('This browser cannot make video.', true);
  const dest = actx.createMediaStreamDestination(); outGain.connect(dest);
  const stream = pv.captureStream(30); stream.addTrack(dest.stream.getAudioTracks()[0]);
  const mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12e6 }), chunks = [];
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  mr.onstop = () => { outGain.disconnect(dest); if (mr.discard) return toast('Video cancelled.'); download(new Blob(chunks, { type: mime }), `${slug()}.${studio.opts.layout}-${studio.opts.format.replace(':', 'x')}.${mime.includes('mp4') ? 'mp4' : 'webm'}`); toast('Video saved.'); };
  seek(S.clip.a);
  S.recording = { mr, until: S.clip.b };
  mr.start(500); startAudio();
  busy(true, `Recording in real time · ${(S.clip.b - S.clip.a).toFixed(0)} s clip`, { cancel: () => stopRealtimeVideo(false), see: true });
}
function stopRealtimeVideo(keep = true) {
  if (!S.recording) return;
  const { mr } = S.recording; S.recording = null; mr.discard = !keep; if (mr.state !== 'inactive') mr.stop();
  stopAudio(); busy(false);
}
$('#st-video').addEventListener('click', () => (S.recording ? stopRealtimeVideo() : exportVideo(0)));

// ---------- song image: the poster that plays ----------
$('#st-song').addEventListener('click', async () => {
  const r = S.recs.master, o = studio.opts, look = lookOf();
  const clip = o.songRange === 'clip', a = clip ? Math.floor(S.clip.a * C.FPS) : 0, b = clip ? Math.ceil(S.clip.b * C.FPS) : r.T;
  busy(true, 'Pressing the song image');
  try {
    const res = await run('songimage', { a, b, opts: { title: $('#st-title').value || S.title || 'Untitled', artist: $('#st-artist').value, look: { mode: look.mode, stops: look.stops, grain: look.grain }, bg: o.bg, plate: look.plate, snr: S.snr.record ?? null } });
    download(new Blob([res.bytes], { type: 'image/png' }), `${slug()}${clip ? '.' + fmt(S.clip.a).replace(':', 'm') + 's' : ''}.song.png`);
    toast(`Song image saved: ${res.W} × ${res.H}, ${(res.bytes.length / 1e6).toFixed(1)} MB. Drop it back in to play it.`);
  } catch (e) { toast(e.message, true); }
  busy(false);
});

// ---------- files ----------
const slug = () => (S.title || 'record').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'record';
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
function wavBlob(pcm) {
  const n = pcm.length, b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, C.SR, true); v.setUint32(28, C.SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 32767))), true);
  return new Blob([b], { type: 'audio/wav' });
}
const FILES = {
  async master() {
    if (!S.bytes.master) {
      busy(true, 'Pressing the grey master');
      try { S.bytes.master = (await run('master')).bytes; } catch (e) { toast(e.message, true); } finally { busy(false); }
    }
    if (S.bytes.master) { download(new Blob([S.bytes.master], { type: 'image/png' }), `${slug()}.master.png`); toast('Grey master saved. Drop it back in to play it.'); }
  },
  async lofi() {
    if (!S.bytes.lofi) { const was = S.source; await setSource('lofi'); if (was !== 'lofi') await setSource(was); }
    if (S.bytes.lofi) download(new Blob([S.bytes.lofi], { type: 'image/png' }), `${slug()}.lofi.png`);
  },
  async frames() {
    busy(true, 'Saving every picture');
    try { const r = await run('frames', { key: 'master' }); download(r.blob, `${slug()}.frames.zip`); } catch (e) { toast(e.message, true); }
    busy(false);
  },
  async wav() { const buf = S.buffers[S.source === 'lofi' ? 'lofi' : 'record']; download(wavBlob(buf.getChannelData(0)), `${slug()}.from-${S.source === 'lofi' ? 'lofi' : 'record'}.wav`); },
};
$$('[data-file]').forEach((b) => b.addEventListener('click', () => FILES[b.dataset.file]()));

// ---------- demo ----------
function demoSong() {
  const notes = [[0, 3, [110]], [3, 3, [164.8]], [6, 3, [220, 277.2]], [9, 3, [329.6]], [12, 3, [440, 554.4]], [15, 3, [659.3]], [18, 3, [880]], [21, 3, [1046.5, 1318.5]], [24, 4, [1760]], [28, 4, [196, 293.7, 392]]];
  const len = 32 * C.SR, pcm = new Float32Array(len);
  for (const [s, d, fs] of notes) {
    const a = Math.floor(s * C.SR), n = Math.floor(d * C.SR);
    for (const f of fs) for (let i = 0; i < n && a + i < len; i++) {
      const env = Math.min(1, i / (0.25 * C.SR)) * Math.min(1, (n - i) / (0.4 * C.SR));
      pcm[a + i] += (0.32 / fs.length) * env * Math.sin((2 * Math.PI * f * i) / C.SR);
    }
  }
  return pcm;
}

// ---------- key clicks: a short synthesized mechanical tick ----------
let clickBuf = null;
function clickSound(weight = 1) {
  if (!set.clicks || actx.state !== 'running') return;
  if (!clickBuf) {
    const sr = actx.sampleRate, n = Math.round(sr * 0.04); clickBuf = actx.createBuffer(1, n, sr);
    const d = clickBuf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.0018)) * 0.8 + Math.sin((2 * Math.PI * 160 * i) / sr) * Math.exp(-i / (sr * 0.007)) * 0.6;
  }
  const s = actx.createBufferSource(), g = actx.createGain();
  s.buffer = clickBuf; s.playbackRate.value = (weight > 0.6 ? 0.75 : 1.05) + Math.random() * 0.12; g.gain.value = 0.16 * weight;
  s.connect(g).connect(actx.destination); s.start();
}
document.addEventListener('pointerdown', (e) => {
  const k = e.target.closest?.('.key, .mode, .big-key, .pk, .cart, .pal, .play, .file');
  if (k && !k.disabled) clickSound(k.matches('.pk, .big-key, .play, .mode') ? 1 : 0.6);
});
function syncClicks() { $('#btn-clicks').setAttribute('aria-pressed', String(!!set.clicks)); }
const flashKey = (b) => { if (!b) return; b.classList.add('down'); clickSound(1); setTimeout(() => b.classList.remove('down'), 120); };

// ---------- home: the keypad ----------
const toneHz = (k) => Math.round(C.binFreq(IDLE_BINS[k]));
// pressing a tone key: the plate jumps to that mode and you hear the pure tone
function ringTone(k) {
  idleT0 = performance.now() - k * TONE_S * 1000; // the sand walks from the old pattern to the new one
  if (S.playing) stopAudio();
  if (jam.playing) stopJam();
  if (actx.state !== 'running') return;
  const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
  o.frequency.value = C.binFreq(IDLE_BINS[k]);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.13, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + TONE_S * 0.75);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + TONE_S * 0.75 + 0.05);
}
function go(what) {
  if (what === 'how') return $('#how').showModal();
  if (what === 'press') pick('audio');
  else if (what === 'play') pick('record');
  else if (what === 'listen') openListen();
  else if (what === 'demo') loadDemo();
}
$$('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
$$('.keypad .pk').forEach((b, i) => b.style.setProperty('--k', i));

// The demo is a real recording, pressed live: Kevin MacLeod's "Sidewalk Shade"
// (incompetech.com), CC BY 3.0. If it can't be fetched, the plate plays its own etudes.
async function loadDemo() {
  if (S.listening) await stopListening(false);
  stopJam();
  try {
    busy(true, 'Fetching the demo record');
    const r = await fetch('assets/sidewalk-shade.mp3'); if (!r.ok) throw new Error(`demo file: ${r.status}`);
    const pcm = await decodeAudio(new Uint8Array(await r.arrayBuffer()));
    await loadSong('Sidewalk Shade', pcm, 'Kevin MacLeod');
    toast('Demo: “Sidewalk Shade” by Kevin MacLeod (incompetech.com), CC BY 3.0. Playing from the record.');
  } catch (e) {
    console.warn(e);
    try { await loadSong('Plate Etudes', demoSong(), 'Nodal demo'); } catch (e2) { busy(false); toast(e2.message, true); return; }
  }
  startAudio();
}

// ---------- the readout: the right half of the display band ----------
const RO = { tags: '', big: '', norm: 1e-9 };
$('#ro-meter').innerHTML = '<i></i>'.repeat(8);
const BAND_EDGES = Array.from({ length: 9 }, (_, i) => Math.round(C.NS * (i / 8) ** 1.8));
// eight bands of the plate's own shapes, coarse to fine
function bandsOf(P, off, scale) {
  const g = new Array(8).fill(0); let mx = 1e-30;
  for (let b = 0; b < 8; b++) { for (let s = BAND_EDGES[b]; s < BAND_EDGES[b + 1]; s++) g[b] += P[off + s]; mx = Math.max(mx, g[b]); }
  return g.map((v) => Math.min(1, Math.sqrt(v / mx) * scale));
}
function setReadout(tags, big, unit, sub, bars, on = -1) {
  const tk = tags.join('|');
  if (tk !== RO.tags) { RO.tags = tk; $('#ro-tags').innerHTML = tags.map((t, i) => `<span${i === 0 ? ' class="o"' : ''}>${t}</span>`).join(''); }
  if (big !== RO.big) { RO.big = big; $('#ro-big').innerHTML = pixelSVG(big); }
  $('#ro-unit').textContent = unit; $('#ro-sub').textContent = sub;
  const ch = $('#ro-meter').children;
  for (let i = 0; i < 8; i++) { ch[i].style.setProperty('--h', (bars[i] || 0).toFixed(2)); ch[i].classList.toggle('on', on === -2 ? bars[i] > 0.66 : i === on); }
}
const pad = (v, n = 4) => String(Math.max(0, Math.round(v))).padStart(n, '0').slice(-n);

// ---------- live sound on the plate (listening, or the loop playing) ----------
// The live spectrum is read at the record's own bin frequencies, with the same
// emphasis the engraver applies, so the sand shows what would be pressed.
let micMap = null;
function liveEnergy(L) {
  const an = L.an;
  if (!micMap || micMap.rate !== L.rate) micMap = {
    rate: L.rate,
    j: Int32Array.from(C.SAND_BINS, (k) => Math.min(an.frequencyBinCount - 1, Math.round((C.binFreq(k + 1) * an.fftSize) / L.rate))),
    w: Float32Array.from(C.SAND_BINS, (k) => C.EMPH[k] * C.EMPH[k]),
  };
  an.getFloatFrequencyData(L.spec); an.getFloatTimeDomainData(L.wave);
  let sum = 0, pk = 0;
  for (let s = 0; s < C.NS; s++) { const p = 10 ** (L.spec[micMap.j[s]] / 10) * micMap.w[s]; idleP[s] = p; sum += p; }
  for (let i = 0; i < L.wave.length; i++) pk = Math.max(pk, Math.abs(L.wave[i]));
  L.level = Math.max(pk, L.level * 0.9); L.peak = pk;
  if (sum > 0) { for (let s = 0; s < C.NS; s++) idleP[s] /= sum; C.sandField(idleP, 0, GE, C.SAND_MAX_N, S.Eb); }
  L.ref = Math.max(sum, L.ref * 0.997);
  const loud = pk < 0.003 ? 0 : Math.min(1.5, 1.2 * Math.sqrt(sum / L.ref));
  return { loud, bars: bandsOf(idleP, 0, Math.min(1, loud)) };
}

// ---------- listen: press a tab, the computer's sound, or the room ----------
const TAP = `registerProcessor('nodal-tap', class extends AudioWorkletProcessor {
  process(inputs) { const c = inputs[0]; if (c && c.length) { const m = new Float32Array(c[0].length);
    for (const d of c) for (let i = 0; i < d.length; i++) m[i] += d[i] / c.length; this.port.postMessage(m, [m.buffer]); } return true; } });`;
const LISTEN_MAX_S = 300;
const canTab = !!navigator.mediaDevices?.getDisplayMedia && !matchMedia('(pointer: coarse)').matches;
let tapReady = null;
function openListen() {
  if (S.listening) return;
  stopJam(); stopAudio(); stopRealtimeVideo();
  $('#empty').hidden = true; $('#listen').hidden = false; $('#listen-pick').hidden = false; $('#listen-rec').hidden = true;
  $('#listen-tab').hidden = !canTab;
  $('#listen-pick-note').textContent = canTab
    ? 'Tab audio is recorded digitally. In the share window pick a browser Tab (not a window or the screen), choose the one that is playing, and leave “Also share tab audio” on. The microphone hears the room, speakers and echo included.'
    : 'The microphone hears the room, speakers and echo included. Hold the phone close to the speaker.';
  (canTab ? $('#listen-tab') : $('#listen-mic')).focus({ preventScroll: true });
}
function closeListen() { $('#listen').hidden = true; if (!S.recs.master) $('#empty').hidden = false; }
async function startListening(kind) {
  if (S.listening) return;
  $('#listen-pick').hidden = true; $('#listen-rec').hidden = false; $('#listen-warn').hidden = true; $('#listen-src').textContent = '';
  $('#listen-state').textContent = kind === 'tab' ? 'Waiting for a tab' : 'Waiting for the microphone'; $('#listen-stop').disabled = true;
  const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  let stream;
  try {
    if (kind === 'tab') {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: { ...raw, suppressLocalAudioPlayback: false }, systemAudio: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'include', preferCurrentTab: false });
      stream.getVideoTracks().forEach((t) => t.stop()); // only the sound is needed
      if (!stream.getAudioTracks().length) throw Object.assign(new Error('no audio'), { name: 'NoAudio' });
    } else stream = await navigator.mediaDevices.getUserMedia({ audio: { ...raw, channelCount: { ideal: 2 }, sampleRate: { ideal: 48000 } } });
  } catch (e) {
    stream?.getTracks().forEach((t) => t.stop()); closeListen();
    if (e.name === 'NotAllowedError' && kind === 'tab') return;
    toast(e.name === 'NoAudio' ? 'No sound came with that share. Only a browser tab can share its sound (on a Mac, windows and the whole screen share none): pick the Tab option, choose the tab that is playing, and leave “Also share tab audio” on.'
      : e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it from the address bar, then try again.'
      : `Could not start listening (${e.message}).`, true);
    return;
  }
  try {
    await unlockAudio();
    tapReady ||= actx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' })));
    await tapReady;
  } catch (e) { stream.getTracks().forEach((t) => t.stop()); closeListen(); toast(`Could not start listening: ${e.message}`, true); return; }
  const track = stream.getAudioTracks()[0], st = track.getSettings?.() || {};
  const src = actx.createMediaStreamSource(stream), tap = new AudioWorkletNode(actx, 'nodal-tap'), an = actx.createAnalyser(), mute = actx.createGain();
  an.fftSize = 4096; an.smoothingTimeConstant = 0.55; mute.gain.value = 0;
  src.connect(an); src.connect(tap); tap.connect(mute).connect(actx.destination);
  const L = { kind, stream, src, tap, mute, an, rate: actx.sampleRate, chunks: [], n: 0, spec: new Float32Array(an.frequencyBinCount), wave: new Float32Array(2048), ref: 1e-9, level: 0, clipAt: 0, state: '' };
  tap.port.onmessage = ({ data }) => { if (S.listening !== L) return; L.chunks.push(data); L.n += data.length; if (L.n >= LISTEN_MAX_S * L.rate) stopListening(true); };
  track.addEventListener('ended', () => { if (S.listening === L) stopListening(true); });
  S.listening = L; sand.scatter();
  // say exactly what is being recorded, and warn about Bluetooth call quality
  const label = track.label || (kind === 'tab' ? 'Shared audio' : 'Microphone'), inRate = st.sampleRate || 0;
  $('#listen-src').textContent = `${label}${inRate ? ` · ${+(inRate / 1000).toFixed(1)} kHz` : ''} · raw, no voice processing`;
  if (kind === 'mic' && ((inRate && inRate < 32000) || /airpods|bluetooth|hands-?free|headset|beats|buds/i.test(label))) {
    $('#listen-warn').textContent = 'This looks like a Bluetooth headset. AirPods and similar drop to call quality (about 16 kHz, mono) while any page uses their microphone. For a clean take use the computer’s built-in microphone, or Tab audio.';
    $('#listen-warn').hidden = false;
  }
  $('#listen-stop').disabled = false; $('#hud-l').textContent = kind === 'tab' ? 'listening · shared audio' : 'listening · microphone';
}
// Set the level of a take: digital captures by their peak; room takes by a
// high percentile, with a soft limit on the few samples above it.
function levelTake(pcm, kind) {
  let peak = 0; for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  if (peak < 1e-4) return false;
  if (kind === 'tab') { const g = 0.95 / peak; for (let i = 0; i < pcm.length; i++) pcm[i] *= g; return true; }
  const H = new Uint32Array(2048); for (let i = 0; i < pcm.length; i++) H[Math.min(2047, (Math.abs(pcm[i]) * 2047) | 0)]++;
  let c = 0, k = 0; const want = pcm.length * 0.9995; for (; k < 2048; k++) { c += H[k]; if (c >= want) break; }
  const g = Math.min(40, 0.85 / Math.max((k + 1) / 2047, 1e-4));
  for (let i = 0; i < pcm.length; i++) { const y = pcm[i] * g, a = Math.abs(y); pcm[i] = a <= 0.85 ? y : Math.sign(y) * (0.85 + 0.14 * Math.tanh((a - 0.85) / 0.14)); }
  return true;
}
async function stopListening(press) {
  const L = S.listening; if (!L) return;
  S.listening = null; L.tap.port.onmessage = null;
  try { L.src.disconnect(); L.tap.disconnect(); L.mute.disconnect(); } catch {}
  L.stream.getTracks().forEach((t) => t.stop());
  closeListen();
  if (!press) return;
  const secs = L.n / L.rate;
  if (secs < 2) { toast('That was under 2 seconds. Listen a little longer before pressing.', true); return; }
  const pcm = new Float32Array(L.n); let o = 0; for (const c of L.chunks) { pcm.set(c, o); o += c.length; }
  if (!levelTake(pcm, L.kind)) { toast('Nothing but silence came in. Check the input and try again.', true); return; }
  const buf = actx.createBuffer(1, pcm.length, L.rate); buf.copyToChannel(pcm, 0);
  try {
    busy(true, 'Setting the take to record speed');
    const when = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    await loadSong(`${L.kind === 'tab' ? 'Tab' : 'Room'} take ${when}`, await to44k(buf), '');
  } catch (e) { busy(false); toast(e.message || String(e), true); }
}
function listenUI(L, peak) {
  const secs = L.n / L.rate;
  $('#listen-time').textContent = fmtClip(secs);
  $('#listen-vu').style.setProperty('--l', Math.max(0, Math.min(1, (20 * Math.log10(L.level + 1e-9) + 60) / 60)).toFixed(3));
  $('#hud-r').textContent = `${fmt(secs)} / ${fmt(LISTEN_MAX_S)}`;
  if (peak >= 0.99) L.clipAt = performance.now();
  const state = performance.now() - L.clipAt < 1200 ? 'Rec · input is clipping, turn it down' : L.kind === 'tab' ? 'Rec · shared audio' : 'Rec · room take';
  if (state !== L.state) { L.state = state; $('#listen-state').textContent = state; }
  return secs;
}
$('#listen-tab').addEventListener('click', () => startListening('tab'));
$('#listen-mic').addEventListener('click', () => startListening('mic'));
$('#listen-back').addEventListener('click', closeListen);
$('#listen-stop').addEventListener('click', () => stopListening(true));
$('#listen-cancel').addEventListener('click', () => stopListening(false));

// ---------- make: a 16-step loop, played live, pressed sample-exact ----------
let J = Jam.defaultJam();
try { const saved = Jam.decodeJam(localStorage.getItem('sr1.jam') || ''); if (saved) J = saved; } catch {}
let jamBars = 8;
const jam = { playing: false, step: 0, bar0: 0, timer: 0, queue: [], live: null, bus: null, cols: [], cells: [], labels: [], now: -1 };
function jamBus() {
  if (jam.bus) return jam.bus;
  const m = Jam.master(actx), an = actx.createAnalyser(); an.fftSize = 4096; an.smoothingTimeConstant = 0.5;
  m.out.connect(an); m.out.connect(actx.destination);
  jam.live = { an, rate: actx.sampleRate, spec: new Float32Array(an.frequencyBinCount), wave: new Float32Array(2048), ref: 1e-9, level: 0 };
  return (jam.bus = m.input);
}
async function startJam() {
  if (jam.playing) return;
  if (S.listening) await stopListening(false);
  stopAudio();
  if (!(await unlockAudio())) { toast('Your browser is blocking sound for this page. Click the page, check the tab is not muted, then press play again.', true); return; }
  jamBus(); jam.playing = true; jam.step = 0; jam.bar0 = actx.currentTime + 0.06; jam.queue = [];
  tickJam(); syncJamPlay();
}
function tickJam() {
  if (!jam.playing) return;
  const ahead = actx.currentTime + 0.15;
  for (;;) {
    const t = jam.bar0 + Jam.stepTime(J, jam.step);
    if (t > ahead) break;
    Jam.playStep(actx, jam.bus, J, jam.step, t); jam.queue.push([t, jam.step]);
    if (++jam.step === Jam.STEPS) { jam.step = 0; jam.bar0 += Jam.barDur(J); }
  }
  jam.timer = setTimeout(tickJam, 30);
}
function stopJam() {
  if (!jam.playing) return;
  jam.playing = false; clearTimeout(jam.timer); jam.queue = []; showStep(-1); syncJamPlay(); S.fieldIdx = -1;
}
function syncJamPlay() { $('#jam-play').setAttribute('aria-pressed', String(jam.playing)); $('#jam-play .lbl').textContent = jam.playing ? 'Stop loop' : 'Play loop'; }
function showStep(s) {
  if (s === jam.now) return;
  if (jam.now >= 0) jam.cols[jam.now].forEach((c) => c.classList.remove('now'));
  jam.now = s; if (s >= 0) jam.cols[s].forEach((c) => c.classList.add('now'));
}
const noteName = (r) => { const m = 57 + J.key + Jam.SCALES[J.scale].iv[r]; return `${['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][m % 12]}${Math.floor(m / 12) - 1}`; };
function buildSeq() {
  const box = $('#seq'); box.replaceChildren(); jam.cols = Array.from({ length: Jam.STEPS }, () => []); jam.cells = []; jam.labels = [];
  const row = (label, kind, name, get, put, r) => {
    const l = document.createElement('span'); l.className = `rl ${kind}`; l.textContent = label; box.appendChild(l); if (kind === 'note') jam.labels.push([l, r]);
    for (let s = 0; s < Jam.STEPS; s++) {
      const b = document.createElement('button'); b.className = `cell ${kind}${s % 4 === 0 ? ' beat' : ''}`; b.type = 'button';
      b.setAttribute('aria-label', `${name}, step ${s + 1}`);
      b.get = () => get(s); b.put = (v) => put(s, v); b.kind = kind; b.row = r; b.track = name;
      box.appendChild(b); jam.cols[s].push(b); jam.cells.push(b);
    }
  };
  for (let r = Jam.ROWS - 1; r >= 0; r--) row(noteName(r), 'note', `Note ${r + 1}`, (s) => !!((J.notes[s] >> r) & 1), (s, v) => (J.notes[s] = v ? J.notes[s] | (1 << r) : J.notes[s] & ~(1 << r)), r);
  const gap = document.createElement('i'); gap.className = 'gap'; box.appendChild(gap);
  for (const d of Jam.DRUMS) row(d, 'drum', d, (s) => !!J[d][s], (s, v) => (J[d][s] = v ? 1 : 0));
  syncSeq();
}
function syncSeq() {
  for (const c of jam.cells) c.setAttribute('aria-pressed', String(c.get()));
  for (const [l, r] of jam.labels) l.textContent = noteName(r);
}
// hear a step the moment it is switched on
function audition(c) {
  if (jam.playing || actx.state !== 'running') return;
  const j = Jam.emptyJam(J);
  if (c.kind === 'note') j.notes[0] = 1 << c.row; else j[c.track][0] = 1;
  Jam.playStep(actx, jamBus(), j, 0, actx.currentTime + 0.01);
}
let paint = null;
const seqEl = $('#seq');
seqEl.addEventListener('pointerdown', (e) => {
  const c = e.target.closest('.cell'); if (!c) return;
  e.preventDefault(); paint = !c.get(); c.put(paint); if (paint) audition(c);
  syncSeq(); seqEl.setPointerCapture(e.pointerId);
});
seqEl.addEventListener('pointermove', (e) => {
  if (paint === null) return;
  const c = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.cell');
  if (c && seqEl.contains(c) && c.get() !== paint) { c.put(paint); syncSeq(); }
});
const endPaint = () => { if (paint === null) return; paint = null; jamChanged(); };
seqEl.addEventListener('pointerup', endPaint); seqEl.addEventListener('pointercancel', endPaint);
seqEl.addEventListener('click', (e) => { // keyboard: Enter / Space on a step
  if (e.detail !== 0) return; const c = e.target.closest('.cell'); if (!c) return;
  c.put(!c.get()); if (c.get()) audition(c); syncSeq(); jamChanged();
});
function jamChanged() {
  localStorage.setItem('sr1.jam', Jam.encodeJam(J));
  $('#jam-meta').textContent = `${J.bpm} bpm · ${Jam.KEY_NAMES[J.key]} ${Jam.SCALES[J.scale].name.toLowerCase()}`;
  $('#jam-len').textContent = `${jamBars} bars · ${fmt(Jam.barDur(J) * jamBars)}`;
  $$('#jam-voice button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === J.voice)));
  $$('#jam-scale button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === J.scale)));
  $$('#jam-bars button').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.v === jamBars)));
  for (const K of JAM_KNOBS) syncKnob(K, J[K.k]);
}
const JAM_KNOBS = [
  { k: 'bpm', name: 'Tempo', min: 50, max: 190, step: 1, cap: '#ff4d00', dark: true, show: (v) => `${v}`, def: 92 },
  { k: 'swing', name: 'Swing', min: 0, max: 0.6, step: 0.05, cap: '#f2f2ee', show: (v) => `${Math.round(v * 100)}%`, def: 0.35 },
  { k: 'key', name: 'Key', min: 0, max: 11, step: 1, cap: '#262626', dark: true, show: (v) => Jam.KEY_NAMES[v], def: 0 },
];
for (const K of JAM_KNOBS) $('#jam-knobs').appendChild(makeKnob(K, () => J[K.k], (v) => { J[K.k] = v; syncSeq(); jamChanged(); }, () => K.def));
$$('#jam-voice button').forEach((b) => b.addEventListener('click', () => { J.voice = b.dataset.v; jamChanged(); audition({ kind: 'note', row: 4 }); }));
$$('#jam-scale button').forEach((b) => b.addEventListener('click', () => { J.scale = b.dataset.v; syncSeq(); jamChanged(); }));
$$('#jam-bars button').forEach((b) => b.addEventListener('click', () => { jamBars = +b.dataset.v; jamChanged(); }));
$('#jam-play').addEventListener('click', () => (jam.playing ? stopJam() : startJam()));
$('#jam-dice').addEventListener('click', () => { J = Jam.diceJam(J); syncSeq(); jamChanged(); });
$('#jam-clear').addEventListener('click', () => { J = Jam.emptyJam(J); syncSeq(); jamChanged(); });
$('#jam-press').addEventListener('click', async () => {
  stopJam();
  if (!J.notes.some(Boolean) && !Jam.DRUMS.some((d) => J[d].some(Boolean))) { toast('The pattern is empty. Switch on a few steps first.', true); return; }
  try {
    busy(true, `Playing ${jamBars} bars onto tape`);
    const pcm = await Jam.renderJam(J, jamBars);
    await loadSong(`Jam · ${J.bpm} bpm ${Jam.KEY_NAMES[J.key]} ${Jam.SCALES[J.scale].name.toLowerCase()}`, pcm, 'made on the SR-1');
    showTab('export');
    toast('Pressed. Save the song image to share it, or copy the link to share the pattern.');
  } catch (e) { busy(false); toast(e.message || String(e), true); }
});
$('#jam-link').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}#jam=${Jam.encodeJam(J)}`;
  try { await navigator.clipboard.writeText(url); toast('Link copied. Whoever opens it gets this pattern on their SR-1.'); }
  catch { prompt('Copy this link:', url); }
});
function jamFromHash() {
  const m = location.hash.match(/^#jam=([\w.]+)$/); if (!m) return false;
  const j = Jam.decodeJam(m[1]); if (!j) { toast('That pattern link is damaged.', true); return false; }
  J = j; syncSeq(); jamChanged(); showTab('make'); toast('Loaded a shared pattern. Press Play loop.');
  return true;
}
addEventListener('hashchange', jamFromHash);

// ---------- main loop ----------
// the plate rings its own tones on Home and Make, or whenever there is no record
const idleView = () => !S.playing && (!S.recs.master || S.tab === 'home' || S.tab === 'make');
let last = performance.now(), roTick = 0;
function loop(ts) {
  const dt = Math.min(3, (ts - last) / (1000 / 60)); last = ts;
  const ro = (++roTick & 1) === 0;
  if (!S.exporting) {
    const t = now();
    if (S.listening) {
      const L = S.listening, st = liveEnergy(L); sand.setEnergy(S.Eb); sand.step(st.loud, Math.floor(255 * ((L.n / L.rate / 30) % 1)));
      const secs = listenUI(L, L.peak);
      if (ro) setReadout(['rec', L.kind === 'tab' ? 'tab' : 'mic'], pad(secs), 'sec', `${+(L.rate / 1000).toFixed(1)} khz in`, st.bars, -2);
    } else if (jam.playing) {
      const st = liveEnergy(jam.live); sand.setEnergy(S.Eb); sand.step(st.loud, Math.floor(255 * ((actx.currentTime / 20) % 1)));
      while (jam.queue.length && jam.queue[0][0] <= actx.currentTime) showStep(jam.queue.shift()[1]);
      $('#hud-l').textContent = 'make · loop'; $('#hud-r').textContent = `step ${String(jam.now + 1).padStart(2, '0')} / 16`;
      if (ro) setReadout(['make', 'loop'], pad(J.bpm), 'bpm', `step ${String(jam.now + 1).padStart(2, '0')}/16`, st.bars, -2);
    } else if (S.recs.master && !idleView()) {
      const st = updateFrame(t);
      sand.setEnergy(S.Eb);
      if (S.playing && st) { const steps = Math.max(1, Math.round(dt)); for (let k = 0; k < steps; k++) sand.step(st.loud, Math.floor(255 * (t / (duration() || 1)))); }
      if (S.tab !== 'export') $('#hud-l').textContent = S.playing ? `playing · ${S.source === 'original' ? 'original' : S.source === 'lofi' ? 'lo-fi pressing' : 'from the record'}` : 'paused';
      if (S.recording) { busyProgress('', (t - S.clip.a) / (S.clip.b - S.clip.a || 1)); if (t >= S.recording.until) stopRealtimeVideo(); }
      if (ro && st) {
        const r = rec(), off = st.i * C.NS; let top = 0; for (let s = 1; s < C.NS; s++) if (r.sandP[off + s] > r.sandP[off + top]) top = s;
        const k = C.SAND_BINS[top];
        setReadout([S.playing ? 'play' : 'pause', S.source === 'original' ? 'orig' : S.source === 'lofi' ? 'lo-fi' : 'record'], pad(st.i, 5), 'picture',
          `(${C.MODES[k].join(',')}) ${Math.round(C.binFreq(k + 1))} hz`, bandsOf(r.sandP, off, S.playing ? Math.min(1, st.loud) : 0.25), -2);
      }
    } else {
      if (!reduceMotion.matches) { const st = idleEnergy(); sand.setEnergy(S.Eb); sand.step(st.loud, st.color); }
      if (ro) {
        const { k, ph } = S.tone, env = ph < 0.75 ? Math.max(0.15, 1 - ph * 0.9) : 0.05;
        setReadout(['tone', 'plate', '64²'], pad(toneHz(k)), 'hz', `mode ${C.MODES[IDLE_BINS[k] - 1].join(',')}`, Array.from({ length: 8 }, (_, i) => (i === k ? env : 0)), k);
      }
    }
    sand.render(bctx, PS);
    composite(pctx, base, 0, 0, PS, PS);
    drawDisc(t); drawTimeline(t); drawClock(t); drawPreview();
  } else drawTimeline(now());
  requestAnimationFrame(loop);
}

// ---------- wiring ----------
$('#btn-play').addEventListener('click', () => (S.playing ? stopAudio() : startAudio()));
$$('#source button').forEach((b) => b.addEventListener('click', () => setSource(b.dataset.src)));
function pick(kind = 'any') {
  $('#file').accept = kind === 'record' ? '.png,.zip,image/png,application/zip' : kind === 'audio' ? 'audio/*,.flac,.wav,.mp3,.m4a,.aac,.ogg,.opus' : 'audio/*,.flac,.png,.zip';
  $('#file').click();
}
$('#btn-open').addEventListener('click', () => pick());
$('#btn-clicks').addEventListener('click', () => { set.clicks = !set.clicks; save(); syncClicks(); });
$('#file').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openBytes(f.name, new Uint8Array(await f.arrayBuffer())); });
$('#btn-how').addEventListener('click', () => $('#how').showModal());
$('#how-close').addEventListener('click', () => $('#how').close());
let dragDepth = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('#drop').hidden = false; });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', async (e) => { e.preventDefault(); dragDepth = 0; $('#drop').hidden = true; const f = e.dataTransfer.files[0]; if (f) openBytes(f.name, new Uint8Array(await f.arrayBuffer())); });
const GO_KEYS = { a: 'press', b: 'play', c: 'listen', d: 'demo' };
addEventListener('keydown', (e) => {
  const el = e.target instanceof Element ? e.target : document.body;
  if (e.key === 'Escape') { if (S.listening) stopListening(false); else if (!$('#listen').hidden) closeListen(); if (S.exporting) S.exporting.cancel(); if (S.recording) stopRealtimeVideo(false); return; }
  if (el.closest('input, textarea, select, dialog, [role="slider"]') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (S.tab === 'home') {
    const g = GO_KEYS[e.key.toLowerCase()]; if (g && !e.repeat) { flashKey($(`.pk[data-go="${g}"]`)); go(g); return; }
  }
  if (S.tab === 'make' && e.code === 'Space' && !el.closest('button')) { e.preventDefault(); jam.playing ? stopJam() : startJam(); return; }
  if (!S.recs.master || S.exporting) return;
  if (e.code === 'Space' && !el.closest('button')) { e.preventDefault(); S.playing ? stopAudio() : startAudio(); }
  else if (e.code === 'ArrowRight') seek(now() + 5);
  else if (e.code === 'ArrowLeft') seek(now() - 5);
  else if (e.key === 'i' || e.key === 'I') { showTab('export'); setClip(now(), Math.max(S.clip.b, now() + 1), 'a'); }
  else if (e.key === 'o' || e.key === 'O') { showTab('export'); setClip(Math.min(S.clip.a, now() - 1), now(), 'b'); }
});
addEventListener('resize', () => { sizeCanvas(discC); sizeCanvas(tl); clockText = ''; });
// The display band holds the square plate and, when there is room beside it,
// the readout. Measured here rather than with CSS container units, which some
// browsers resolve wrongly. Phones stack everything at full width.
const narrow = matchMedia('(max-width: 860px)');
function fitScreen() {
  const wrap = $('.screen-wrap'), bz = $('.bezel'), ro = $('#readout');
  if (narrow.matches) { bz.style.removeProperty('--sq'); ro.hidden = false; ro.style.removeProperty('--ro'); return; }
  const cs = getComputedStyle(wrap), gap = parseFloat(cs.columnGap) || 18;
  const w = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), h = wrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const room = Math.min(300, w - h - gap), side = room >= 170;
  ro.hidden = !side; ro.style.setProperty('--ro', `${side ? Math.floor(room) : 0}px`);
  bz.style.setProperty('--sq', `${Math.max(120, Math.floor(side ? h : Math.min(w, h)))}px`);
}
new ResizeObserver(fitScreen).observe($('.screen-wrap'));
narrow.addEventListener('change', fitScreen);

buildLooks(); buildKnobs(); applyLook(); syncClicks(); buildSeq(); jamChanged(); sizeCanvas(discC); sizeCanvas(tl); updateSourceButtons(); updatePlay(); syncStudio(); syncClip();
if (!reduceMotion.matches) $('#device').classList.add('power');
requestAnimationFrame(loop);
jamFromHash();

// dev/test hook: ?src=<url> loads a file on start
const src = new URLSearchParams(location.search).get('src');
if (src && new URL(src, location.href).origin === location.origin) fetch(src).then((r) => r.arrayBuffer()).then((b) => openBytes(decodeURIComponent(src.split('/').pop()), new Uint8Array(b)));
window.__sr1 = { go, ringTone, startListening, stopListening, startJam, stopJam, jam, get J() { return J; }, actx, outGain, S, sand, seek, startAudio, stopAudio, setSource, run, openBytes, studio, showTab, setClip, exportVideo, settleAt, now };
