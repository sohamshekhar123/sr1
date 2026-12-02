// Runs the sand for an offline video on its own thread and hands back one
// bitmap per video frame, a few frames ahead of the page that encodes them.
import { makeRunner } from './runner.js';

let job = null;

function produce() {
  while (job && job.credit > 0 && job.k < job.n) {
    const t = job.a + job.k / job.fps;
    job.runner.advanceSync(t);
    job.runner.sand.render(job.ctx, job.size);
    const bmp = job.canvas.transferToImageBitmap();
    self.postMessage({ type: 'frame', k: job.k, bmp }, [bmp]);
    job.k++; job.credit--;
  }
}

self.onmessage = ({ data }) => {
  try {
    if (data.cmd === 'start') {
      const canvas = new OffscreenCanvas(data.size, data.size);
      const runner = makeRunner(data.rec, data.opts);
      runner.start(data.a); runner.advanceSync(data.a);
      job = { ...data, canvas, ctx: canvas.getContext('2d'), runner, k: 0 };
      self.postMessage({ type: 'ready' });
      produce();
    } else if (data.cmd === 'ack') { if (job) { job.credit++; produce(); } }
    else if (data.cmd === 'stop') job = null;
  } catch (e) { self.postMessage({ type: 'error', message: e.message || String(e) }); }
};
