// Looks for the plate. A theme sets the plate surface and a default way of
// colouring the sand; every value can be overridden in the controls.
export const PALETTES = {
  dusk:     { name: 'Dusk',     stops: [[0, [240, 228, 204]], [0.28, [236, 176, 92]], [0.55, [226, 112, 86]], [0.8, [176, 104, 186]], [1, [112, 140, 222]]] },
  spectrum: { name: 'Spectrum', stops: [[0, [255, 222, 120]], [0.25, [255, 122, 70]], [0.5, [255, 64, 120]], [0.75, [64, 192, 255]], [1, [120, 255, 196]]] },
  ember:    { name: 'Ember',    stops: [[0, [120, 26, 0]], [0.35, [255, 82, 20]], [0.75, [255, 192, 72]], [1, [255, 248, 228]]] },
  acid:     { name: 'Acid',     stops: [[0, [44, 84, 12]], [0.5, [198, 255, 61]], [1, [246, 255, 214]]] },
  ocean:    { name: 'Ocean',    stops: [[0, [18, 70, 160]], [0.5, [64, 196, 236]], [1, [236, 252, 255]]] },
  ice:      { name: 'Ice',      stops: [[0, [70, 88, 116]], [0.6, [196, 222, 255]], [1, [255, 255, 255]]] },
  ink:      { name: 'Ink',      stops: [[0, [120, 116, 108]], [0.6, [40, 38, 34]], [1, [6, 6, 6]]] },
};

export const THEMES = {
  salt:   { name: 'Salt',      plate: [14, 14, 14],    edge: [4, 4, 4],       rim: [44, 44, 44],    noise: 1.5, mode: 'mono', grain: [246, 246, 242], palette: 'ice',      glow: 0.25 },
  signal: { name: 'Signal',    plate: [12, 11, 10],    edge: [2, 2, 2],       rim: [36, 34, 32],    noise: 1,   mode: 'heat', grain: [255, 90, 30],   palette: 'ember',    glow: 0.55 },
  prism:  { name: 'Prism',     plate: [12, 12, 14],    edge: [2, 2, 3],       rim: [36, 36, 40],    noise: 1,   mode: 'time', grain: [255, 255, 255], palette: 'spectrum', glow: 0.35 },
  paper:  { name: 'Paper',     plate: [238, 237, 232], edge: [222, 220, 213], rim: [186, 184, 176], noise: 2,   mode: 'mono', grain: [18, 18, 18],    palette: 'ink',      glow: 0 },
  cyan:   { name: 'Cyanotype', plate: [22, 62, 116],   edge: [10, 32, 72],    rim: [44, 86, 140],   noise: 2,   mode: 'mono', grain: [234, 244, 255], palette: 'ice',      glow: 0.3 },
  acid:   { name: 'Acid',      plate: [9, 9, 9],       edge: [0, 0, 0],       rim: [32, 32, 32],    noise: 1,   mode: 'heat', grain: [198, 255, 61],  palette: 'acid',     glow: 0.5 },
  brass:  { name: 'Brass',     plate: [26, 24, 22],    edge: [12, 11, 10],    rim: [48, 44, 39],    noise: 2.5, mode: 'time', grain: [236, 222, 196], palette: 'dusk',     glow: 0.2 },
};

export const DEFAULTS = { theme: 'salt', mode: 'mono', palette: 'ice', grain: [246, 246, 242], glow: 0.25, grains: 90000, size: 1, bounce: 1, grip: 1, drift: 1 };

export function themeSettings(key, prev = {}) {
  const t = THEMES[key];
  return { ...prev, theme: key, mode: t.mode, palette: t.palette, grain: t.grain.slice(), glow: t.glow };
}

export const hex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
export const rgbOf = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const isLight = (rgb) => rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 > 140;
