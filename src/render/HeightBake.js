/**
 * Height bake.
 *
 * `world/Heightfield.js` stays the single source of truth for where the ground
 * is — placement, camera collision and the dragon's ground clearance all call
 * its analytic `height(x, z)`. The renderer cannot call JavaScript per pixel,
 * so that same function is sampled once at boot into two textures the
 * raymarcher reads:
 *
 *   field (RGBA32F)  R  height in metres
 *                    G  height blurred over ~30 m   (concavity → ambient occlusion,
 *                                                    and a stable downhill direction)
 *                    B  signed distance to molten rock (negative inside)
 *                    A  signed distance to fresh water (negative inside)
 *
 *   bounds (R32F)    maximum ground height per 16 × 16 terrain cells
 *
 *   mask  (RGBA8)    R  how much procedural relief the shader may add here
 *                    G  coarse slope, 0 flat … 1 vertical
 *                    B  distance from the main vent, normalised
 *                    A  ocean-connected water or a receiving stretch of the river
 *
 * The shader resolves the bilinear ground exactly and adds sub-texel relief
 * in its surface normal, keeping contact with structures and water stable.
 */
import * as THREE from 'three';
import {
  WORLD, LAVA_PATH, RIVER_PATH, RIVER_WIDTH, height, distToPath, fallsFeederDistance,
} from '../world/Heightfield.js';

export const FIELD = {
  size: 1024,
  extent: 1280,          // half-width of the baked square, metres
  seaLevel: 2.5,
  lavaHalfWidth: 9.0,
  craterPool: 30,
};

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Signed distance to anything molten. */
export function lavaDistance(x, z) {
  const ch = distToPath(LAVA_PATH, x, z);
  // The channel is widest at the vent and narrows as it cools downstream.
  const w = FIELD.lavaHalfWidth * (0.75 + 0.5 * Math.sin(ch.along * 3.14159));
  let d = ch.dist - w;
  const L = WORLD.lavaLake;
  d = Math.min(d, Math.hypot(x - L.x, z - L.z) - L.radius * 0.86);
  const V = WORLD.volcano;
  d = Math.min(d, Math.hypot(x - V.x, z - V.z) - FIELD.craterPool);
  return d;
}

export function waterDistance(x, z) {
  let d = distToPath(RIVER_PATH, x, z).dist - RIVER_WIDTH * 0.55;
  const P = WORLD.pool;
  d = Math.min(d, Math.hypot(x - P.x, z - P.z) - P.radius * 0.9);
  if (x > WORLD.falls.lip - 32 && x < WORLD.falls.source + 32 && Math.abs(z - WORLD.falls.z) < 62) {
    d = Math.min(d, fallsFeederDistance(x, z));
  }
  return d;
}

function blur(src, n, radius, passes) {
  let a = src, b = new Float32Array(n * n);
  const inv = 1 / (radius * 2 + 1);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < n; y++) {            // horizontal
      let acc = 0;
      const row = y * n;
      for (let i = -radius; i <= radius; i++) acc += a[row + Math.min(n - 1, Math.max(0, i))];
      for (let x = 0; x < n; x++) {
        b[row + x] = acc * inv;
        acc += a[row + Math.min(n - 1, x + radius + 1)] - a[row + Math.max(0, x - radius)];
      }
    }
    for (let x = 0; x < n; x++) {            // vertical
      let acc = 0;
      for (let i = -radius; i <= radius; i++) acc += b[Math.min(n - 1, Math.max(0, i)) * n + x];
      for (let y = 0; y < n; y++) {
        a[y * n + x] = acc * inv;
        acc += b[Math.min(n - 1, y + radius + 1) * n + x] - b[Math.max(0, y - radius) * n + x];
      }
    }
  }
  return a;
}

/**
 * Sample the landscape. Yields between row batches so the loading bar moves.
 * @returns {Promise<{field:THREE.DataTexture, mask:THREE.DataTexture, bounds:THREE.DataTexture, maxHeight:number}>}
 */
export async function bakeField({ size = FIELD.size, onProgress, yieldFn } = {}) {
  const n = size;
  const ext = FIELD.extent;
  const step = (ext * 2) / n;
  const H = new Float32Array(n * n);
  const field = new Float32Array(n * n * 4);
  const mask = new Uint8Array(n * n * 4);

  let last = performance.now();
  let maxH = 0;
  for (let j = 0; j < n; j++) {
    const z = -ext + (j + 0.5) * step;
    for (let i = 0; i < n; i++) {
      const x = -ext + (i + 0.5) * step;
      const k = j * n + i;
      const h = height(x, z);
      H[k] = h;
      if (h > maxH) maxH = h;
      field[k * 4 + 2] = Math.max(-200, Math.min(600, lavaDistance(x, z)));
      field[k * 4 + 3] = Math.max(-200, Math.min(600, waterDistance(x, z)));
    }
    if (yieldFn && performance.now() - last > 40) {
      onProgress?.(j / n);
      await yieldFn();
      last = performance.now();
    }
  }

  // A bilinear patch cannot exceed its four corner heights. Include the
  // shared outer row and column of each tile so grazing rays can skip all
  // empty space above it without missing the next ridge.
  const tileCells = 16;
  const tiles = Math.ceil((n - 1) / tileCells);
  const bounds = new Float32Array(tiles * tiles);
  for (let z = 0; z < tiles; z++) {
    for (let x = 0; x < tiles; x++) {
      let hi = -Infinity;
      for (let j = z * tileCells; j <= Math.min(n - 1, (z + 1) * tileCells); j++) {
        for (let i = x * tileCells; i <= Math.min(n - 1, (x + 1) * tileCells); i++) {
          hi = Math.max(hi, H[j * n + i]);
        }
      }
      bounds[z * tiles + x] = hi;
    }
  }
  const boundsTex = new THREE.DataTexture(bounds, tiles, tiles, THREE.RedFormat, THREE.FloatType);
  boundsTex.minFilter = boundsTex.magFilter = THREE.NearestFilter;
  boundsTex.needsUpdate = true;

  // A depression below sea level is only an ocean inlet if water can reach
  // it from the coast. The meltwater stream can feed its own inland basins.
  // Reuse mask alpha for both and leave the active lava channel dry.
  const queue = new Int32Array(n * n);
  let read = 0, write = 0;
  const flood = k => {
    const alpha = k * 4 + 3;
    if (mask[alpha] || H[k] > FIELD.seaLevel || field[k * 4 + 2] <= 2.0) return;
    mask[alpha] = 255;
    queue[write++] = k;
  };
  for (let i = 0; i < n; i++) {
    flood(i); flood((n - 1) * n + i); flood(i * n); flood(i * n + n - 1);
  }
  for (const [x, z] of RIVER_PATH) {
    flood(Math.floor((z + ext) / step) * n + Math.floor((x + ext) / step));
  }
  while (read < write) {
    const k = queue[read++], x = k % n;
    if (x > 0) flood(k - 1);
    if (x < n - 1) flood(k + 1);
    if (k >= n) flood(k - n);
    if (k + n < H.length) flood(k + n);
  }

  const B = blur(Float32Array.from(H), n, Math.round(14 / step) || 1, 2);

  const V = WORLD.volcano;
  const flats = [WORLD.village, WORLD.castle, WORLD.temple];
  for (let j = 0; j < n; j++) {
    const z = -ext + (j + 0.5) * step;
    for (let i = 0; i < n; i++) {
      const x = -ext + (i + 0.5) * step;
      const k = j * n + i;
      const h = H[k];
      field[k * 4] = h;
      field[k * 4 + 1] = B[k];

      const iL = Math.max(0, i - 1), iR = Math.min(n - 1, i + 1);
      const jD = Math.max(0, j - 1), jU = Math.min(n - 1, j + 1);
      const gx = (H[j * n + iR] - H[j * n + iL]) / ((iR - iL) * step);
      const gz = (H[jU * n + i] - H[jD * n + i]) / ((jU - jD) * step);
      const slope = 1 - 1 / Math.sqrt(1 + gx * gx + gz * gz);

      // Relief budget. Built ground and channel floors must stay where the
      // analytic function says they are; open slopes are free to break up.
      let amp = 0.22 + 0.78 * smooth(0.03, 0.34, slope);
      amp *= 0.35 + 0.65 * smooth(0, 60, h);                    // beaches stay smooth
      for (const f of flats) {
        const d = Math.hypot(x - f.x, z - f.z);
        amp *= smooth(f.radius * 0.5, f.radius * 1.5, d);
      }
      amp *= smooth(-4, 46, field[k * 4 + 2]);
      amp *= smooth(-2, 30, field[k * 4 + 3]);
      amp *= smooth(-14, 6, h);                                 // nothing under the sea

      mask[k * 4] = Math.round(Math.min(1, amp) * 255);
      mask[k * 4 + 1] = Math.round(Math.min(1, slope * 1.6) * 255);
      mask[k * 4 + 2] = Math.round(Math.min(1, Math.hypot(x - V.x, z - V.z) / 1024) * 255);
    }
  }

  const fieldTex = new THREE.DataTexture(field, n, n, THREE.RGBAFormat, THREE.FloatType);
  fieldTex.wrapS = fieldTex.wrapT = THREE.ClampToEdgeWrapping;
  fieldTex.minFilter = fieldTex.magFilter = THREE.LinearFilter;
  fieldTex.generateMipmaps = false;
  fieldTex.needsUpdate = true;

  const maskTex = new THREE.DataTexture(mask, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  maskTex.wrapS = maskTex.wrapT = THREE.ClampToEdgeWrapping;
  maskTex.minFilter = maskTex.magFilter = THREE.LinearFilter;
  maskTex.generateMipmaps = false;
  maskTex.needsUpdate = true;

  onProgress?.(1);
  return { field: fieldTex, mask: maskTex, bounds: boundsTex, maxHeight: maxH };
}

/**
 * Tileable 3-D noise for the volumetrics: R = soft value fbm, G = inverted
 * Worley fbm (the cauliflower billow of an ash column), B = a higher-frequency
 * Worley for edge erosion, A = fine value noise. 64³ is ~1 MB and builds in a
 * fraction of a second; trilinear filtering and repeat wrapping do the rest.
 */
export function buildNoise3D(n = 64) {
  const data = new Uint8Array(n * n * n * 4);
  let seed = 1234567;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

  const lattice = (cells) => {
    const g = new Float32Array(cells * cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    return g;
  };
  const points = (cells) => {
    const p = new Float32Array(cells * cells * cells * 3);
    for (let i = 0; i < p.length; i++) p[i] = rnd();
    return p;
  };
  const fade = (t) => t * t * (3 - 2 * t);
  const value = (g, c, x, y, z) => {
    const fx = x * c, fy = y * c, fz = z * c;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
    const tx = fade(fx - x0), ty = fade(fy - y0), tz = fade(fz - z0);
    const at = (i, j, k) => g[((k % c) * c + (j % c)) * c + (i % c)];
    const l = (a, b, t) => a + (b - a) * t;
    return l(
      l(l(at(x0, y0, z0), at(x0 + 1, y0, z0), tx), l(at(x0, y0 + 1, z0), at(x0 + 1, y0 + 1, z0), tx), ty),
      l(l(at(x0, y0, z0 + 1), at(x0 + 1, y0, z0 + 1), tx), l(at(x0, y0 + 1, z0 + 1), at(x0 + 1, y0 + 1, z0 + 1), tx), ty),
      tz);
  };
  const worley = (p, c, x, y, z) => {
    const fx = x * c, fy = y * c, fz = z * c;
    const cx = Math.floor(fx), cy = Math.floor(fy), cz = Math.floor(fz);
    let best = 9;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const ix = cx + dx, iy = cy + dy, iz = cz + dz;
      const w = ((((iz % c) + c) % c) * c + (((iy % c) + c) % c)) * c + (((ix % c) + c) % c);
      const px = ix + p[w * 3] - fx, py = iy + p[w * 3 + 1] - fy, pz = iz + p[w * 3 + 2] - fz;
      const d = px * px + py * py + pz * pz;
      if (d < best) best = d;
    }
    return 1 - Math.min(1, Math.sqrt(best));
  };

  const v4 = lattice(4), v8 = lattice(8), v16 = lattice(16), v32 = lattice(32);
  const w3 = points(3), w6 = points(6), w12 = points(12), w24 = points(24);

  let k = 0;
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n, v = y / n, w = z / n;
    const val = value(v4, 4, u, v, w) * 0.5 + value(v8, 8, u, v, w) * 0.28 + value(v16, 16, u, v, w) * 0.22;
    const wl = worley(w3, 3, u, v, w) * 0.56 + worley(w6, 6, u, v, w) * 0.28 + worley(w12, 12, u, v, w) * 0.16;
    const wh = worley(w6, 6, u, v, w) * 0.5 + worley(w12, 12, u, v, w) * 0.3 + worley(w24, 24, u, v, w) * 0.2;
    const fine = value(v16, 16, u, v, w) * 0.6 + value(v32, 32, u, v, w) * 0.4;
    data[k++] = Math.round(val * 255);
    data[k++] = Math.round(wl * 255);
    data[k++] = Math.round(wh * 255);
    data[k++] = Math.round(fine * 255);
  }

  const tex = new THREE.Data3DTexture(data, n, n, n);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
