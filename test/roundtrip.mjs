// Round-trip test: audio → engraved pictures → record PNG bytes → decoded PNG → audio.
// Usage: node test/roundtrip.mjs <audio file> [outDir] [seconds]
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import * as C from '../js/codec.js';

const [file, outDir = '.', secs] = process.argv.slice(2);
const args = ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(C.SR), '-f', 'f32le'];
if (secs) args.push('-t', secs);
const buf = execFileSync('ffmpeg', [...args, '-'], { maxBuffer: 1 << 30 });
const pcm = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4).slice();
console.log(`audio: ${(pcm.length / C.SR).toFixed(1)} s mono @ ${C.SR}`);

const t0 = performance.now();
const { T, q16, q8 } = C.engrave(pcm);
const t1 = performance.now();
console.log(`engraved ${T} pictures (${C.FPS.toFixed(2)}/s) in ${((t1 - t0) / 1000).toFixed(2)} s`);

mkdirSync(outDir, { recursive: true });
for (const depth of [16, 8]) {
  const q = depth === 16 ? q16 : q8;
  const rec = C.pressRecord(q, T, depth);
  const png = await C.encodePNG(rec.S, rec.S, rec.img, depth, 0);
  writeFileSync(`${outDir}/record-${depth}bit.png`, png);
  const t2 = performance.now();
  const img = await C.decodePNG(png);              // read back from the file bytes only
  const g = C.readGrooves(img.pixels, img.width);
  const out = C.play(g.q, img.depth, g.T);
  const t3 = performance.now();
  const same = g.T === T && g.q.every((v, i) => v === q[i]);
  console.log(`${depth}-bit record: ${rec.S}×${rec.S}px, ${(png.length / 1e6).toFixed(1)} MB; frames back: ${g.T}, tiles identical: ${same}; ` +
    `decode ${((t3 - t2) / 1000).toFixed(2)} s; SNR vs original: ${C.snrDb(pcm, out.pcm).toFixed(1)} dB`);
  if (depth === 16) {
    const wav = new Int16Array(out.pcm.length); out.pcm.forEach((v, i) => (wav[i] = Math.max(-32768, Math.min(32767, v * 32767))));
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 's16le', '-ar', String(C.SR), '-ac', '1', '-i', '-', `${outDir}/played-back.wav`], { input: Buffer.from(wav.buffer) });
  }
}

// sanity: a pure 440 Hz tone should come back as 440 Hz, and its strongest picture mode should be the one bin 440 Hz maps to
const tone = Float32Array.from({ length: C.SR * 2 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 440 * i / C.SR));
const e = C.engrave(tone), back = C.play(e.q16, 16, e.T);
console.log(`440 Hz tone SNR: ${C.snrDb(tone, back.pcm).toFixed(1)} dB`);
const k = Math.round(440 * C.N / C.SR); console.log(`440 Hz → bin ${k} → plate mode (n,m) = (${C.MODES[k - 1]})`);
