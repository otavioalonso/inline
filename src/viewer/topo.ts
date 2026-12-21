// The backdrop behind the pages: topographic contour lines of a noise
// landscape, seeded by the paper (its arXiv id, or the file name), so each
// paper has its own map.

const BACKGROUND: [number, number, number] = [243, 238, 228];
const INK: [number, number, number] = [200, 85, 61];
const LEVELS = 16;

const cache = new Map<string, Promise<string>>();

/** A blob: URL of the contour image for `seed`, sized for the screen. */
export function topoBackground(seed: string): Promise<string> {
  const scale = Math.min(window.devicePixelRatio || 1, 1.5);
  const w = Math.round(Math.min(screen.width, 2560) * scale);
  const h = Math.round(Math.min(screen.height, 1600) * scale);
  const key = `${seed} ${w}x${h}`;
  let url = cache.get(key);
  if (!url) cache.set(key, (url = draw(seed, w, h)));
  return url;
}

async function draw(seed: string, w: number, h: number): Promise<string> {
  const n = noise(hash(seed) ^ 0x51ed27);
  const m = noise(hash(seed) ^ 0x2545f491);
  // The same landscape whatever the resolution: coordinates in units of the width.
  const s = 0.0022 * (1400 / Math.max(w, h));
  const field = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      field[y * w + x] = (n(x * s, y * s) * 0.75 + m(x * s * 2.3, y * s * 2.3) * 0.25) * LEVELS;
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const v = field[i];
      // Distance to the nearest level line, in pixels, from the local gradient.
      const gx = (field[y * w + Math.min(w - 1, x + 1)] - field[y * w + Math.max(0, x - 1)]) * 0.5;
      const gy = (field[Math.min(h - 1, y + 1) * w + x] - field[Math.max(0, y - 1) * w + x]) * 0.5;
      const grad = Math.hypot(gx, gy) || 1e-6;
      const f = v - Math.floor(v);
      const dist = Math.min(f, 1 - f) / grad;
      const major = Math.round(v) % 4 === 0;
      const width = major ? 1.3 : 0.8; // in image pixels
      const a = Math.max(0, 1 - dist / width) * (major ? 0.5 : 0.3);
      const o = i * 4;
      img.data[o] = BACKGROUND[0] * (1 - a) + INK[0] * a;
      img.data[o + 1] = BACKGROUND[1] * (1 - a) + INK[1] * a;
      img.data[o + 2] = BACKGROUND[2] * (1 - a) + INK[2] * a;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
  return blob ? URL.createObjectURL(blob) : canvas.toDataURL();
}

function hash(s: string) {
  let h = 2166136261;
  for (const c of s) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Gradient noise in about [-1, 1]. */
function noise(seed: number) {
  const r = rng(seed);
  const perm = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  const cos = new Float64Array(256);
  const sin = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const a = r() * Math.PI * 2;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
  }
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const d = (i: number, j: number, dx: number, dy: number) => {
      const g = (perm[(xi + i) & 255] + yi + j) & 255;
      return cos[g] * dx + sin[g] * dy;
    };
    const u = fade(xf);
    const v = fade(yf);
    const a = d(0, 0, xf, yf) * (1 - u) + d(1, 0, xf - 1, yf) * u;
    const b = d(0, 1, xf, yf - 1) * (1 - u) + d(1, 1, xf - 1, yf - 1) * u;
    return (a * (1 - v) + b * v) * 1.4;
  };
}
