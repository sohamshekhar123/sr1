// Heavy lifting off the main thread. Holds the records it has played so the
// artwork and the frames ZIP are made from exactly what was read back.
import * as C from './codec.js';
import { buildSongImage } from './songimage.js';

const cache = {};      // key → { q, depth, T, cells, sandP }
let original = null;   // mono PCM of the source song, for fidelity numbers

const send = (id, type, data = {}, transfer = []) => self.postMessage({ id, type, ...data }, transfer);

// Read a record (PNG) or a frames ZIP and play it. Uses nothing but the bytes.
async function playBytes(bytes, progress) {
  let q, depth, T, song = false;
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (isZip) {
    progress('Unpacking frames', 0);
    const files = (await C.unzip(bytes)).filter((f) => /\.png$/i.test(f.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
    if (!files.length) throw new Error('That ZIP has no PNG frames in it.');
    T = files.length; q = new Uint16Array(T * C.TILE);
    for (let t = 0; t < T; t++) {
      const img = await C.decodePNG(files[t].data);
      if (img.width !== C.G || img.height !== C.G || img.colorType !== 0) throw new Error(`${files[t].name} is not a ${C.G}×${C.G} grey frame.`);
      if (depth && depth !== img.depth) throw new Error('Frames have mixed bit depths.');
      depth = img.depth; q.set(img.pixels, t * C.TILE);
      if ((t & 63) === 0) progress('Unpacking frames', t / T);
    }
  } else {
    progress('Reading the grooves', 0);
    const img = await C.decodePNG(bytes);
    if (!img.song && img.colorType !== 0) throw new Error("That PNG is a picture, not a record. Load a Nodal song image (the file saved with Song image), a grey master or a lo-fi pressing.");
    if (img.width !== img.height) throw new Error('A record is square; this PNG is not.');
    const g = C.readGrooves(img.pixels, img.width);
    if (!g.T) throw new Error('No grooves found on that record.');
    q = g.q; depth = img.depth; T = g.T; song = !!img.song;
  }
  const out = C.play(q, depth, T, (f) => progress('Playing it back from the pictures', f));
  return { q, depth, T, song, cells: C.cellsFor(T), ...out };
}

self.onmessage = async ({ data }) => {
  const { id, cmd } = data;
  const progress = (stage, f) => send(id, 'progress', { stage, f });
  try {
    if (cmd === 'engrave') {
      original = data.pcm;
      const e = C.engrave(original, (f) => progress('Engraving the plate, picture by picture', f));
      progress('Pressing the record', 0.2);
      const m = C.pressRecord(e.q16, e.T, 16);
      const master = await C.encodePNG(m.S, m.S, m.img, 16, 0);
      // Everything from here on comes from the PNG bytes alone.
      const r = await playBytes(master, progress);
      cache.master = r;
      const snr = C.snrDb(original, r.pcm);
      const q = r.q.slice();
      send(id, 'done', { T: r.T, depth: 16, cells: r.cells, size: m.S, bytes: master, pcm: r.pcm, sandP: r.sandP, q, snr },
        [master.buffer, r.pcm.buffer, q.buffer]);
      r.pcm = null;
    } else if (cmd === 'play') {
      original = null;
      const r = await playBytes(data.bytes, progress);
      cache.master = r;
      const q = r.q.slice();
      send(id, 'done', { T: r.T, depth: r.depth, song: r.song, cells: r.cells, pcm: r.pcm, sandP: r.sandP, q }, [r.pcm.buffer, q.buffer]);
      r.pcm = null;
    } else if (cmd === 'lofi') {
      const src = cache.master; if (!src) throw new Error('No record loaded.');
      progress('Pressing an 8-bit copy', 0);
      const top = src.depth === 16 ? 65534 : 254, q8 = new Uint8Array(src.q.length);
      for (let i = 0; i < q8.length; i++) q8[i] = 1 + Math.round(((src.q[i] - 1) / top) * 254);
      const p = C.pressRecord(q8, src.T, 8);
      const bytes = await C.encodePNG(p.S, p.S, p.img, 8, 0);
      const r = await playBytes(bytes, progress);
      cache.lofi = r;
      const snr = original ? C.snrDb(original, r.pcm) : null;
      const q = r.q.slice();
      send(id, 'done', { T: r.T, depth: 8, cells: r.cells, bytes, pcm: r.pcm, sandP: r.sandP, q, snr }, [bytes.buffer, r.pcm.buffer, q.buffer]);
      r.pcm = null;
    } else if (cmd === 'art') {
      const r = cache[data.key || 'master']; if (!r) throw new Error('No record loaded.');
      progress('Printing the artwork', 0.5);
      const rgba = C.renderArt(r.sandP, r.T, r.cells, data.size, data.opts || {});
      send(id, 'done', { rgba, size: data.size }, [rgba.buffer]);
    } else if (cmd === 'songimage') {
      const r = cache.master; if (!r) throw new Error('No record loaded.');
      const a = Math.max(0, Math.min(r.T - 1, data.a ?? 0)), b = Math.max(a + 1, Math.min(r.T, data.b ?? r.T));
      const out = await buildSongImage(r, a, b, data.opts, progress);
      send(id, 'done', { bytes: out.bytes, W: out.W, H: out.H, T: out.T }, [out.bytes.buffer]);
    } else if (cmd === 'master') {
      const r = cache.master; if (!r) throw new Error('No record loaded.');
      progress('Pressing the grey master', 0.3);
      let q = r.q; if (r.depth === 8) q = Uint16Array.from(q, (v) => (v ? 1 + Math.round(((v - 1) / 254) * 65534) : 0));
      const m = C.pressRecord(q, r.T, 16), bytes = await C.encodePNG(m.S, m.S, m.img, 16, 0);
      send(id, 'done', { bytes }, [bytes.buffer]);
    } else if (cmd === 'frames') {
      const r = cache[data.key || 'master']; if (!r) throw new Error('No record loaded.');
      const files = [];
      for (let t = 0; t < r.T; t++) {
        const tile = r.q.subarray(t * C.TILE, (t + 1) * C.TILE);
        const px = r.depth === 16 ? tile : Uint8Array.from(tile);
        files.push({ name: `frame_${String(t).padStart(6, '0')}.png`, data: await C.encodePNG(C.G, C.G, px, r.depth, 0) });
        if ((t & 63) === 0) progress('Saving every picture', t / r.T);
      }
      files.push({ name: 'README.txt', data: new TextEncoder().encode(
        `Nodal frames\n\n${r.T} pictures, ${C.FPS.toFixed(4)} per second (one every ${C.HOP} samples at ${C.SR} Hz).\n` +
        `Each is a ${C.G}x${C.G} ${r.depth}-bit grey height map of the plate. Value 0 means no groove; mid-grey is a flat plate.\n` +
        `Drop this ZIP back into Nodal to play the song from these pictures.\n`) });
      send(id, 'done', { blob: C.zipStore(files) });
    } else throw new Error('Unknown command ' + cmd);
  } catch (err) {
    send(id, 'error', { message: err.message || String(err) });
  }
};
