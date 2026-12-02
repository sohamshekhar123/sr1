// A sand plate driven through a song at 60 steps a second, independent of the
// live plate. Used for stills (settled sand at one moment) and offline video.
import * as C from './codec.js';
import { Sand, GE } from './sand.js';

const fieldFor = (r, i, out) => C.sandField(r.sandP, Math.min(i, r.T - 1) * C.NS, GE, C.SAND_MAX_N, out);

// rec: { sandP, loud, ref, T } · o: { grains, look, feel: {bounce, grip, drift}, grainSize, dur, floor }
// floor keeps quiet passages moving (stills only).
export function makeRunner(rec, o) {
  const s = new Sand(o.grains);
  s.setLook(o.look); s.size = o.grainSize; s.setFeel(o.feel);
  let E0 = new Float32Array(GE * GE), E1 = new Float32Array(GE * GE);
  const Eb = new Float32Array(GE * GE), dur = o.dur || 1, floor = o.floor || 0;
  let last = -2, tNow = null;
  const stepAt = (tt) => {
    const f = Math.max(0, Math.min(rec.T - 1.0001, tt * C.FPS)), i = Math.floor(f), fr = f - i;
    if (i === last + 1) { const t = E0; E0 = E1; E1 = t; fieldFor(rec, i + 1, E1); last = i; }
    else if (i !== last) { fieldFor(rec, i, E0); fieldFor(rec, i + 1, E1); last = i; }
    for (let q = 0; q < Eb.length; q++) Eb[q] = E0[q] * (1 - fr) + E1[q] * fr;
    s.setEnergy(Eb);
    const L = rec.loud[i] * (1 - fr) + rec.loud[Math.min(i + 1, rec.T - 1)] * fr;
    s.step(Math.max(floor, Math.min(1.6, Math.sqrt(L / rec.ref))), Math.floor(255 * (tt / dur)));
  };
  return {
    sand: s,
    start(t) { tNow = Math.max(0, t - 3); },
    // run the plate from where it was up to time t; onStep may return a promise (to yield)
    async advance(t, onStep) {
      if (tNow == null) tNow = t;
      const steps = Math.max(1, Math.round((t - tNow) * 60)), t0 = tNow;
      for (let k = 1; k <= steps; k++) { stepAt(t0 + ((t - t0) * k) / steps); if (onStep) await onStep(k, steps); }
      tNow = t;
    },
    advanceSync(t) {
      if (tNow == null) tNow = t;
      const steps = Math.max(1, Math.round((t - tNow) * 60)), t0 = tNow;
      for (let k = 1; k <= steps; k++) stepAt(t0 + ((t - t0) * k) / steps);
      tNow = t;
    },
    // let the sound die away on the last picture: the busiest grains keep moving
    // longest, so the sand comes to rest on the quietest lines (how a real plate looks)
    rest(t) {
      const r0 = rec.loud[Math.min(rec.T - 1, Math.floor(t * C.FPS))], L0 = Math.max(0.8, Math.min(1.6, Math.sqrt(r0 / rec.ref)));
      for (let k = 0; k < 150; k++) s.step(L0 * (1 - (k / 150) * 0.55), Math.floor(255 * (t / dur)));
    },
  };
}
