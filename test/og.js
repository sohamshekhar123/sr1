// Dev tool: draws the 1200×630 social card (assets/og.png) from the live plate.
// In the running app's console: (await import('/test/og.js')).og() → returns a PNG Blob.
import { pixelSVG } from '../js/pixfont.js';

export async function og() {
  const W = 1200, H = 630, c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  const sans = '"Helvetica Neue", Helvetica, Arial, sans-serif', mono = 'ui-monospace, Menlo, monospace';
  const bg = x.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#dadad7'); bg.addColorStop(1, '#c4c4c1');
  x.fillStyle = bg; x.fillRect(0, 0, W, H);

  // the display band with the live plate
  x.fillStyle = '#0b0b0b'; x.beginPath(); x.roundRect(48, 48, 534, 534, 10); x.fill();
  x.drawImage(document.querySelector('#plate'), 60, 60, 510, 510);

  // faceplate and grille
  x.fillStyle = '#f3f3f1'; x.beginPath(); x.roundRect(626, 48, 526, 250, 10); x.fill();
  x.fillStyle = '#a0a09d'; x.fillRect(1012, 48, 140, 250);
  x.fillStyle = '#2c2c2c';
  for (let yy = 62; yy < 292; yy += 13) for (let xx = 1024; xx < 1146; xx += 13) { x.beginPath(); x.arc(xx, yy, 3.6, 0, 7); x.fill(); }
  x.fillStyle = '#262626'; x.font = `200 104px ${sans}`; x.fillText('SR-1', 656, 160);
  x.fillStyle = '#ff4d00'; x.font = '400 26px "Hiragino Sans", sans-serif'; x.fillText('ノーダル', 662, 205);
  x.fillStyle = '#5d5d59'; x.font = `300 21px ${sans}`; x.fillText('SAND RECORD PRESS', 660, 270);

  // pixel headline
  const svg = pixelSVG('PRESS_A_SONG\nINTO_SAND').replace('fill="currentColor"', 'fill="#161616"').replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
  const img = new Image(); img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`; await img.decode();
  const u = Math.floor(526 / img.width); x.imageSmoothingEnabled = false;
  x.drawImage(img, 626, 336, img.width * u, img.height * u);

  // orange key and address
  x.fillStyle = '#ff4d00'; x.fillRect(626, 500, 82, 82);
  x.fillStyle = '#fff'; x.font = `600 15px ${mono}`; x.fillText('>>>', 670, 522);
  x.font = `500 13px ${sans}`; x.fillText('PRESS', 636, 558); x.fillText('A SONG', 636, 574);
  x.fillStyle = '#4f4f4a'; x.font = `500 18px ${mono}`; x.fillText('sr1.sohamshekhar.com', 730, 546);
  x.fillStyle = '#86867f'; x.font = `400 15px ${sans}`; x.fillText('Press a song into sand. Play it back from the pictures.', 730, 574);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}
