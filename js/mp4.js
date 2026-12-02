// A small MP4 (ISO BMFF) writer: one H.264 video track and one optional AAC
// audio track, as produced by WebCodecs. Writes ftyp + moov + mdat with the
// index up front ("fast start"), samples interleaved by time.
//
// video: { width, height, fps, avcC: Uint8Array, samples: [{ data, key }] }
// audio: { sampleRate, channels, asc: Uint8Array, samples: [{ data }] }  (1024 samples per AAC frame)

const u8 = (v) => [v & 255];
const u16 = (v) => [(v >> 8) & 255, v & 255];
const u24 = (v) => [(v >> 16) & 255, (v >> 8) & 255, v & 255];
const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const str = (s) => [...s].map((c) => c.charCodeAt(0));
const zeros = (n) => new Array(n).fill(0);
const MATRIX = [...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];

function flat(parts) {
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function box(type, ...parts) {
  const body = flat(parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p))));
  return flat([Uint8Array.from([...u32(body.length + 8), ...str(type)]), body]);
}
const full = (type, version, flags, ...parts) => box(type, [...u8(version), ...u24(flags)], ...parts);

function runs(values) { // run-length list [[count, value], ...]
  const out = [];
  for (const v of values) { const last = out[out.length - 1]; if (last && last[1] === v) last[0]++; else out.push([1, v]); }
  return out;
}
function stbl(entry, deltas, sizes, offsets, keys) {
  const stts = runs(deltas);
  const parts = [
    full('stsd', 0, 0, u32(1), entry),
    full('stts', 0, 0, u32(stts.length), stts.flatMap(([c, d]) => [...u32(c), ...u32(d)])),
  ];
  if (keys) parts.push(full('stss', 0, 0, u32(keys.length), keys.flatMap((k) => u32(k))));
  parts.push(
    full('stsc', 0, 0, u32(1), [...u32(1), ...u32(1), ...u32(1)]),
    full('stsz', 0, 0, u32(0), u32(sizes.length), sizes.flatMap((s) => u32(s))),
    full('stco', 0, 0, u32(offsets.length), offsets.flatMap((o) => u32(o))),
  );
  return box('stbl', ...parts);
}
function trak(id, kind, timescale, duration, movieDur, w, h, entry, deltas, sizes, offsets, keys) {
  const vid = kind === 'vide';
  return box('trak',
    full('tkhd', 0, 3, zeros(8), u32(id), zeros(4), u32(movieDur), zeros(8), u16(0), u16(0), u16(vid ? 0 : 0x0100), zeros(2), MATRIX, u32(w << 16), u32(h << 16)),
    box('mdia',
      full('mdhd', 0, 0, zeros(8), u32(timescale), u32(duration), u16(0x55c4), zeros(2)),
      full('hdlr', 0, 0, zeros(4), str(kind), zeros(12), str(vid ? 'Nodal video\0' : 'Nodal sound\0')),
      box('minf',
        vid ? full('vmhd', 0, 1, zeros(8)) : full('smhd', 0, 0, zeros(4)),
        box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
        stbl(entry, deltas, sizes, offsets, keys))));
}
function desc(tag, body) { return [tag, body.length, ...body]; } // descriptor lengths < 128 here

export function muxMP4({ video, audio }) {
  const vts = video.fps * 1000, vDelta = 1000;
  const vDur = video.samples.length * vDelta;
  const aDur = audio ? audio.samples.length * 1024 : 0;
  const movieMs = Math.max(Math.round((vDur / vts) * 1000), audio ? Math.round((aDur / audio.sampleRate) * 1000) : 0);

  // interleave by time
  const order = video.samples.map((s, i) => ({ t: i / video.fps, track: 0, i, s }));
  if (audio) audio.samples.forEach((s, i) => order.push({ t: (i * 1024) / audio.sampleRate, track: 1, i, s }));
  order.sort((a, b) => a.t - b.t || a.track - b.track);

  const avc1 = box('avc1', zeros(6), u16(1), zeros(16), u16(video.width), u16(video.height), u32(0x480000), u32(0x480000), zeros(4), u16(1), zeros(32), u16(0x18), u16(0xffff),
    box('avcC', video.avcC));
  const mp4a = audio && box('mp4a', zeros(6), u16(1), zeros(8), u16(audio.channels), u16(16), zeros(4), u32(audio.sampleRate << 16),
    full('esds', 0, 0, desc(3, [...u16(0), 0, ...desc(4, [0x40, 0x15, ...u24(0), ...u32(256000), ...u32(160000), ...desc(5, [...audio.asc])]), ...desc(6, [2])])));

  const build = (offV, offA) => box('moov',
    full('mvhd', 0, 0, zeros(8), u32(1000), u32(movieMs), u32(0x10000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(audio ? 3 : 2)),
    trak(1, 'vide', vts, vDur, movieMs, video.width, video.height, avc1, video.samples.map(() => vDelta), video.samples.map((s) => s.data.length), offV,
      video.samples.flatMap((s, i) => (s.key ? [i + 1] : []))),
    ...(audio ? [trak(2, 'soun', audio.sampleRate, aDur, movieMs, 0, 0, mp4a, audio.samples.map(() => 1024), audio.samples.map((s) => s.data.length), offA, null)] : []));

  const ftyp = box('ftyp', str('isom'), u32(512), str('isomiso2avc1mp41'));
  const zeroV = video.samples.map(() => 0), zeroA = audio ? audio.samples.map(() => 0) : [];
  const moovLen = build(zeroV, zeroA).length;
  const offV = new Array(video.samples.length), offA = audio ? new Array(audio.samples.length) : [];
  let p = ftyp.length + moovLen + 8, mdatLen = 8;
  for (const o of order) { (o.track ? offA : offV)[o.i] = p; p += o.s.data.length; mdatLen += o.s.data.length; }
  const parts = [ftyp, build(offV, offA), Uint8Array.from([...u32(mdatLen), ...str('mdat')]), ...order.map((o) => o.s.data)];
  return new Blob(parts, { type: 'video/mp4' });
}
