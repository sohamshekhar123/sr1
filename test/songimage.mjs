// Song image round trip: audio → record → poster PNG (art + grooves in the low bits) → bytes → audio.
// Usage: node test/songimage.mjs <audio> [outDir] [seconds]
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import * as C from '../js/codec.js';
import { buildSongImage } from '../js/songimage.js';

const [file, outDir = '.', secs] = process.argv.slice(2);
const args = ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(C.SR), '-f', 'f32le'];
if (secs) args.push('-t', secs);
const buf = execFileSync('ffmpeg', [...args, '-'], { maxBuffer: 1 << 30 });
const pcm = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4).slice();
const e = C.engrave(pcm), master = C.play(e.q16, 16, e.T);
const rec = { q: e.q16, depth: 16, sandP: master.sandP, T: e.T };
mkdirSync(outDir, { recursive: true });
for (const [a, b] of [[0, e.T], [Math.floor(e.T * 0.3), Math.floor(e.T * 0.3) + Math.round(20 * C.FPS)]]) {
  const t0 = performance.now();
  const img = await buildSongImage(rec, a, b, { title: 'Test', artist: '', look: { mode: 'mono', grain: [246, 246, 242] }, bg: 'light' });
  const t1 = performance.now();
  writeFileSync(`${outDir}/song-${a}-${b}.png`, img.bytes);
  const d = await C.decodePNG(img.bytes), g = C.readGrooves(d.pixels, d.width), out = C.play(g.q, 16, g.T);
  const same = g.T === b - a && g.q.every((v, i) => v === e.q16[a * C.TILE + i]);
  const ref = pcm.subarray(a * C.HOP, a * C.HOP + out.pcm.length);
  console.log(`frames ${a}..${b}: ${img.W}×${img.H} (record ${img.S}), ${(img.bytes.length / 1e6).toFixed(1)} MB, built in ${((t1 - t0) / 1000).toFixed(1)} s; ` +
    `song=${d.song}; tiles identical: ${same}; whole-song SNR vs master playback: ${a === 0 ? C.snrDb(master.pcm, out.pcm).toFixed(1) + ' dB (vs original ' + C.snrDb(pcm, out.pcm).toFixed(1) + ')' : 'n/a'}`);
}
