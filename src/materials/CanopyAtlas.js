import * as THREE from 'three';
import { makeRng } from '../utils/Noise.js';

// Two small, shared cutout silhouettes. Generated once, kept on the GPU;
// thousands of trees reuse these rather than adding branch draw calls.
export function makeCanopyAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 512;
  const g = canvas.getContext('2d');
  const rng = makeRng(0x7392);
  g.lineCap = 'round';
  const line = (x, y, ex, ey, width, color) => {
    g.strokeStyle = color; g.lineWidth = width;
    g.beginPath(); g.moveTo(x, y); g.lineTo(ex, ey); g.stroke();
  };
  line(128, 502, 128, 10, 3, '#706247');
  // Leave sky between branching whorls. Each twig hangs under its bough
  // before its growing tip turns back toward the light.
  for (let row = 0; row < 27; row++) {
    const t = row / 27;
    const y = 18 + t * 387 + rng() * 11;
    const spread = 9 + Math.sin(t * 1.64) * 98;
    for (const side of [-1, 1]) {
      const span = spread * (0.55 + 0.45 * rng());
      const drop = 7 + 29 * t + rng() * 12;
      const by = u => y + drop * (u + 0.52 * Math.sin(Math.PI * u));
      for (let k = 1; k <= 13; k++) {
        const u = k / 13, x = 128 + side * span * u;
        line(x - side * span / 13, by(u - 1 / 13), x, by(u), 1.6, '#554835');
        const len = (5 + 15 * (1 - u)) * (0.55 + rng());
        const endX = x + side * len * 0.79, endY = by(u) + len * 0.85;
        line(x, by(u), endX, endY, 1.8, '#415039');
        for (let n = 0; n < 12; n++) {
          const v = n / 12, px = x + (endX-x)*v, py = by(u) + (endY-by(u))*v;
          const tone = Math.floor(54 + 39*v + rng()*18);
          line(px, py, px + side*(2+rng()*5), py - 3 + rng()*8, 1.25,
            `rgb(${Math.floor(tone*.76)},${tone},${Math.floor(tone*.67)})`);
        }
      }
    }
  }
  // Open broadleaf canopy: clusters with visible gaps, twigs and a broken edge.
  for (let b = 0; b < 16; b++) {
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(rng());
    const x = 384 + Math.cos(a) * r * 105;
    const y = 200 + Math.sin(a) * r * 150;
    line(384, 470, x, y, 2.3, '#6a6048');
    for (let k = 0; k < 230; k++) {
      const angle = rng() * Math.PI * 2;
      const radius = Math.sqrt(rng()) * 45;
      const lx = x + Math.cos(angle) * radius;
      const ly = y + Math.sin(angle) * radius * 0.85;
      if (lx < 262 || lx > 506 || ly < 12) continue;
      const tone = 36 + Math.floor(rng() * 63);
      g.fillStyle = `rgb(${Math.floor(tone * 0.86)},${tone},${Math.floor(tone * 0.58)})`;
      g.beginPath(); g.ellipse(lx, ly, 2 + rng() * 4, 1.5 + rng() * 2, rng() * 3, 0, Math.PI * 2); g.fill();
    }
  }
  // An individual branch seen from above. Keep the spaces between
  // lateral shoots transparent so neighbouring branches remain legible.
  line(768, 498, 786, 15, 4, '#66563b');
  for (let i = 0; i < 20; i++) {
    const t = i / 20;
    const y = 454 - 413 * t;
    const x = 770 + Math.sin(t * 6) * 14;
    for (const side of [-1, 1]) {
      const span = (21 + 173 * Math.sin(Math.PI * (0.14 + t * 0.85))) * (0.68 + 0.32 * rng());
      const rise = 29 + 40 * rng();
      const startY = y + rng() * 19;
      line(x, startY, x + side * span, startY - rise, 2.5, '#515438');
      for (let j = 1; j <= 29; j++) {
        const u = j / 30;
        const px = x + side * span * u;
        const py = startY - rise * u;
        const length = (7 + 24 * Math.sin(Math.PI * u)) * (0.6 + 0.4 * rng());
        const value = Math.floor(45 + 40 * u + 20 * rng());
        const color = `rgb(${Math.round(value * 0.70)},${value},${Math.round(value * 0.66)})`;
        line(px, py, px + side * length * 0.35, py - length, 2 + rng() * 2.2, color);
        line(px, py, px + side * length * 0.63, py + length * 0.67, 2 + rng() * 2.2, color);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
