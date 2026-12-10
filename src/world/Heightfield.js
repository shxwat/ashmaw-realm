/**
 * The canonical landscape.
 *
 * Everything spatial in the realm derives from `height(x,z)` — the terrain
 * mesh, prop placement, the walk controller's feet, lava channel depth, water
 * level, camera collision. One analytic function, no baked texture, so it can
 * be sampled at any resolution and always agrees with itself.
 *
 * Layout (top-down, +x east, +z south):
 *
 *          N
 *      ▲ Ashmaw (main volcano)          ▲ Cinderhorn
 *            ╲ lava
 *   ▓ Castle   ╲                    ▉ cliff wall
 *   ruins       ● lava lake            ⌐ waterfall
 *        ══ bridge ══     ⌂⌂⌂ village    ~ river
 *              ▲▲ forest ▲▲    ⛩ temple ruins
 *          S
 */
import { noise } from '../utils/Noise.js';
import { clamp, smoothstep, lerp } from '../utils/MathX.js';

export const WORLD = {
  size: 2400,
  half: 1200,

  volcano:  { x: -300, z: -470, radius: 470, height: 392, craterR: 84, craterDepth: 54, rim: 26 },
  volcano2: { x:  580, z: -700, radius: 300, height: 236, craterR: 48, craterDepth: 30, rim: 16 },

  village:  { x:  180, z:  330, radius: 150, y: 36 },
  castle:   { x: -350, z:  240, radius: 135, y: 116 },
  temple:   { x: -140, z:  540, radius:  80, y: 26 },
  lavaLake: { x:  -70, z:  160, radius:  98, y: 14 },
  pool:     { x:  480, z:  150, radius:  72, y: 18 },
  falls:    { x:  556, z:  108, top: 196, lip: 654, source: 735 },
  plaza:    { x:  180, z:  330 },
};

/** Molten channel: crater → lake → southern overflow. Shared with LavaRivers. */
export const LAVA_PATH = [
  [-300, -470], [-286, -382], [-262, -300], [-232, -214], [-190, -128],
  [-152,  -44], [-124,   36], [ -96,  104], [ -70,  160],
  [ -52,  228], [ -22,  296], [  14,  366], [  44,  452], [  40,  566], [  16,  700],
];

/** Meltwater river: falls pool → south, past the village's east flank. */
export const RIVER_PATH = [
  [480, 150], [452, 224], [416, 300], [382, 378], [352, 462], [336, 556], [344, 660], [330, 780],
];

export const VILLAGE_LANES = [0.4, 2.1, 4.0];

export const LAVA_WIDTH  = 26;
export const RIVER_WIDTH = 22;

/** The upland stream drops toward the west and widens over the rock lip. */
export function fallsFeeder(x) {
  const f = WORLD.falls;
  const along = x - f.lip;
  return {
    z: f.z - 16 * Math.sin(along * 0.021) * smoothstep(0, 36, along),
    y: f.top + along * 0.36 + along * along * 0.00055,
    width: lerp(10.6, 6.3, smoothstep(0, f.source - f.lip, along)),
  };
}

export function fallsFeederDistance(x, z) {
  const f = WORLD.falls;
  const { z: center, width } = fallsFeeder(clamp(x, f.lip, f.source));
  return Math.max(Math.abs(z - center) - width, f.lip - x, x - f.source);
}

/* ── polyline helpers ─────────────────────────────────────────────────── */

/** Squared distance from (x,z) to a polyline, plus the parametric position along it. */
export function distToPath(path, x, z) {
  let best = Infinity, bestT = 0, acc = 0, total = 0, bestAcc = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const [ax, az] = path[i], [bx, bz] = path[i + 1];
    total += Math.hypot(bx - ax, bz - az);
  }
  for (let i = 0; i < path.length - 1; i++) {
    const [ax, az] = path[i], [bx, bz] = path[i + 1];
    const dx = bx - ax, dz = bz - az;
    const len2 = dx * dx + dz * dz;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (len2 || 1), 0, 1);
    const px = ax + dx * t, pz = az + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) { best = d; bestT = t; bestAcc = acc + Math.sqrt(len2) * t; }
    acc += Math.sqrt(len2);
  }
  return { dist: best, along: bestAcc / (total || 1), t: bestT, total };
}

export function pathPoint(path, u) {
  const segs = [];
  let total = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const l = Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]);
    segs.push(l); total += l;
  }
  let target = clamp(u, 0, 1) * total, acc = 0;
  for (let i = 0; i < segs.length; i++) {
    if (acc + segs[i] >= target || i === segs.length - 1) {
      const t = (target - acc) / (segs[i] || 1);
      return [
        lerp(path[i][0], path[i + 1][0], t),
        lerp(path[i][1], path[i + 1][1], t),
        Math.atan2(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]),
      ];
    }
    acc += segs[i];
  }
  return [path[0][0], path[0][1], 0];
}

/* ── the height function ──────────────────────────────────────────────── */

function volcanoCone(v, x, z) {
  const d = Math.hypot(x - v.x, z - v.z);
  if (d > v.radius * 1.45) return 0;

  // Concave (logarithmic) flank profile: steep dramatic upper cone, wide apron at the base.
  const k = clamp(1 - d / v.radius, 0, 1);
  let h = v.height * Math.pow(k, 1.65);

  const ang = Math.atan2(z - v.z, x - v.x);

  /**
   * Barrancas — the radial erosion gullies that are *the* signature of a
   * stratovolcano.
   *
   * The shape of these matters more than their depth. Water leaving a summit
   * runs straight down the fall line, so the channels are (a) strictly radial,
   * (b) V-shaped rather than sinusoidal, and (c) deepest at mid-flank, dying
   * out near the rim (no catchment yet) and near the base (the apron buries
   * them). The previous version used `max(0, simplex(...))` which zeroed
   * roughly half the circumference and left broad soft swells where the other
   * half should have been sharp channels — the mountain read as a sand dune.
   *
   * `1 - |cos|` gives a periodic V with cusps at the channel floors. Sampling
   * the *count* jitter from angle-space noise stops them being evenly spaced.
   */
  const chanJitter = noise.simplex2(Math.cos(ang * 3.0) * 2.2, Math.sin(ang * 3.0) * 2.2);
  // On the older flanks, erosion follows the edges of overlapping flows.
  // The channels bend and widen as they descend onto the lower apron.
  const bend = (d / v.radius) * (0.3 + 0.86 * Math.sin(ang * 2.0 + 0.7));
  // Gullies meander a little down the fall line instead of being ruled lines.
  const wander = noise.simplex2(Math.cos(ang) * 1.3 + d * 0.006, Math.sin(ang) * 1.3 - d * 0.004) * 0.55;
  const chanPhase = ang * 7.0 + chanJitter * 0.85 + bend + wander;
  const veeMain = smoothstep(0.0, 1.0, 1.0 - Math.abs(Math.cos(chanPhase)));
  // Lower down, catchments are larger and tributaries join: a second, denser
  // set of channels appears on the lower flank and merges into the main ones,
  // which reads as branching rather than as evenly ruled corrugation.
  const tribPhase = ang * 13.0 + chanJitter * 1.7 - bend * 1.4 + wander * 1.6 + 1.3;
  const veeTrib = smoothstep(0.0, 1.0, 1.0 - Math.abs(Math.cos(tribPhase)));
  const lower = smoothstep(0.62, 0.30, k);
  const vee = Math.max(veeMain, veeTrib * 0.72 * lower);
  const veeSharp = vee;

  // Depth envelope: channels head some way *below* the rim (no catchment
  // above them), peak at mid-flank and are buried by the apron at the base.
  // Running them up to the rim sawed the crater edge into a crown of teeth.
  const flank = smoothstep(0.05, 0.40, k) * smoothstep(0.80, 0.56, k);
  // Each gully has its own depth, and it waxes and wanes along its length.
  const chanVary = 0.35 + 0.65 * (noise.fbm2(x * 0.0035, z * 0.0035, 3) * 0.5 + 0.5)
    * (0.6 + 0.4 * (noise.simplex2(chanPhase * 0.31, d * 0.011) * 0.5 + 0.5));
  h -= veeSharp * 27 * flank * chanVary;

  // The interfluves (ridges between channels) stand proud — same signal
  // inverted, weaker, and gone well before the rim so the summit stays a
  // smooth shoulder rising to the crater lip.
  const ridge = Math.pow(1.0 - veeMain, 1.8);
  h += ridge * 7 * smoothstep(0.10, 0.50, k) * smoothstep(0.80, 0.62, k) * chanVary;

  // Fine radial corrugation, one octave up, keeps the flanks from reading as
  // smooth ruled surfaces between the big channels.
  //
  // Angular frequency has to stay low enough that the *arc length* of one
  // period is comfortably wider than a terrain quad even on the upper cone,
  // where the radius — and therefore the arc length — is small. At ang*27 the
  // period shrank to ~23 m near the summit against a 9 m grid, which aliased
  // into jagged creases rather than corrugation.
  const fine = 1.0 - Math.abs(Math.cos(ang * 17.0 + chanJitter * 3.0 + wander * 2.0));
  h -= fine * 2.0 * smoothstep(0.08, 0.42, k) * smoothstep(0.74, 0.5, k);

  // Terraced basalt strata: stepped ledges from successive flow units.
  const stepH = 16.0;
  const stepVal = Math.sin(h / stepH * Math.PI * 2.0);
  const terrace = smoothstep(-0.2, 0.6, stepVal) * 1.2 * smoothstep(0.2, 0.6, k) * smoothstep(0.86, 0.7, k);
  const bedrock = noise.fbm2(x * 0.013 + 7.3, z * 0.013, 3);
  h += terrace + bedrock * 15 * flank;
  h += 38 * Math.exp(-((x - v.x + 175) ** 2 / 16500 + (z - v.z - 40) ** 2 / 39000)) * flank;
  h -= 20 * Math.exp(-((x - v.x - 140) ** 2 / 25000 + (z - v.z - 96) ** 2 / 18000)) * flank;

  // 4. Parasitic Flank Vent (Cinder Cone on shoulder)
  if (v === WORLD.volcano) {
    const pd = Math.hypot(x - (v.x + 140), z - (v.z - 110));
    if (pd < 110) {
      const pk = clamp(1 - pd / 110, 0, 1);
      let ph = 65 * Math.pow(pk, 1.5);
      if (pd < 22) ph -= 28 * smoothstep(22, 5, pd);
      h += ph * 0.85;
    }
  }

  // 5. Summit crater: asymmetric rim, breached on one side, magmatic throat.
  if (d < v.craterR * 2.5) {
    /**
     * A real summit crater is never an even ring. One sector is always lower —
     * blown out by a lateral blast or collapsed and then drained by a lava
     * flow — and that breach is what makes a volcano read as a volcano rather
     * than as a hill with a dimple. The old rim was a uniform ridge plus
     * high-frequency `ridged2` spikes, which is why the summit looked like a
     * crown of loose black teeth stuck onto a cone.
     *
     * BREACH_DIR points the notch south-east, down toward the lava channel
     * that LAVA_PATH already runs from the crater, so the geology agrees with
     * the molten river leaving it.
     */
    const BREACH_DIR = v === WORLD.volcano
      ? Math.atan2(LAVA_PATH[1][1] - v.z, LAVA_PATH[1][0] - v.x)
      : -0.9;
    let dA = ang - BREACH_DIR;
    dA = Math.atan2(Math.sin(dA), Math.cos(dA));            // wrap to [-π, π]
    const breach = Math.exp(-Math.pow(dA / 0.62, 2));       // 1 inside the notch

    // Rim height: broad asymmetry from low-frequency angular noise, not spikes.
    const rimWave = noise.simplex2(Math.cos(ang * 2.0) * 1.8, Math.sin(ang * 2.0) * 1.8);
    const rimHeight = (v.rim + rimWave * 15) * (1 - breach * 0.92);
    const rimWeight = Math.exp(-Math.pow((d - v.craterR) / (v.craterR * 0.44), 2));
    h += rimHeight * rimWeight;

    // Stepped inner bowl dropping into the vent throat.
    if (d < v.craterR * 1.15) {
      const craterDepthRatio = smoothstep(v.craterR * 1.15, v.craterR * 0.1, d);
      const innerTerrace = Math.floor((1 - d / v.craterR) * 4.0) * 6.0;
      h -= (v.craterDepth + innerTerrace) * craterDepthRatio;

      // Central magmatic vent drop.
      if (d < v.craterR * 0.35) {
        h -= 35 * smoothstep(v.craterR * 0.35, 0, d);
      }
    }

    // Carry the breach downslope as a spillway, so the notch drains somewhere
    // instead of stopping dead at the rim.
    h -= breach * 26 * smoothstep(v.craterR * 0.9, v.craterR * 2.4, d)
                     * smoothstep(v.craterR * 3.2, v.craterR * 1.6, d);
  }

  return h;
}

/** Eastern escarpment — the cliff wall the waterfall pours off. */
function escarpment(x, z) {
  const fallsDist = Math.abs(z - WORLD.falls.z);
  const worn = smoothstep(32, 125, fallsDist);
  // A narrow, hard sill feeds the waterfall. Away from the notch, a broader
  // talus apron meets an upper basalt bench at a different inclination.
  const lip = 560 + noise.simplex2(z * 0.0035, 11.7) * 70 + noise.simplex2(z * 0.011, 4.2) * 22;
  const outcrop = 560 + noise.simplex2(z * 0.0025, 11.7) * 48 + noise.simplex2(z * 0.006, 4.2) * 13;
  const edge = lerp(lip, outcrop, worn);
  const wall = smoothstep(edge - 46, edge + 90, x);
  const talus = smoothstep(edge - 108, edge + 72, x);
  const bench = smoothstep(edge + 9, edge + 121, x);
  const profile = lerp(wall, 0.58 * talus + 0.42 * bench, worn);
  const top = 210 + noise.fbm2(x * 0.004, z * 0.004, 4) * lerp(70, 48, worn);
  const notch = Math.exp(-Math.pow((z - WORLD.falls.z) / 62, 2)) * smoothstep(edge + 120, edge - 40, x);
  return profile * top * (1 - notch * 0.72);
}

/** North-west massif: jagged ridges, keeps the horizon interesting. */
function massif(x, z) {
  // The massif's ridged crest must stop at the volcano's foot. Overlapping
  // the cone it stacked pinnacle noise onto the summit, and the crater rim
  // read as a crown of rock teeth instead of a single breached lip.
  const V = WORLD.volcano;
  const onCone = smoothstep(V.radius * 0.95, V.radius * 0.45, Math.hypot(x - V.x, z - V.z));
  const t = smoothstep(-260, -820, z) * smoothstep(240, -520, x) * (1 - onCone);
  if (t <= 0) return 0;
  // A broad bedrock crest slopes into fractured spurs. Putting the entire
  // mountain height into six equally steep ridge octaves made every small
  // outcrop a narrow pinnacle.
  const bend = noise.simplex2(x * 0.0015 + 3.1, z * 0.0015 + 8.7) * 0.20;
  const crest = noise.ridged2(x * 0.00195 + 3.3 + bend, z * 0.00225 - 1.1, 3, 2.0, 0.40);
  const shoulder = noise.fbm2(x * 0.003 + 3.5, z * 0.002 - 1.1, 3);
  const scree = noise.fbm2(x * 0.009, z * 0.008, 3) * 9;
  return t * (108 + crest * 129 + shoulder * 42 + scree);
}

/** A steep-sided mesa for the ruined castle. */
function castleSpur(x, z) {
  const c = WORLD.castle;
  const d = Math.hypot(x - c.x, z - c.z);
  const wob = noise.simplex2(x * 0.01, z * 0.01) * 16;
  const t = smoothstep(c.radius * 2.15 + wob, c.radius * 0.72, d);
  return t * c.y * 0.92;
}

function flattenTo(h, x, z, spot, inner = 0.55, outer = 1.25, targetY = spot.y) {
  const d = Math.hypot(x - spot.x, z - spot.z);
  const w = smoothstep(spot.radius * outer, spot.radius * inner, d);
  return lerp(h, targetY, w);
}

/** Carve a channel: returns the (negative) depth to add and the bank shoulder. */
function carve(path, width, x, z, depth, bank) {
  const { dist } = distToPath(path, x, z);
  if (dist > width * 4.5) return 0;
  const cut = smoothstep(width * 2.4, width * 0.35, dist) * depth;
  const shoulder = Math.exp(-Math.pow((dist - width * 1.9) / (width * 1.1), 2)) * bank;
  return shoulder - cut;
}

// The south coast is cut by two bays. Basalt headlands between them
// retain steep faces and a rough shelf as the ocean floor drops away.
function coastHeight(inland, x, z, radial) {
  const ux = x / radial, uz = z / radial;
  const coastNoise = noise.simplex2(ux * 3.6 + 12.1, uz * 3.6 - 5.7);
  const fractures = noise.simplex2(x * 0.013 + 8.2, z * 0.012 - 6.1);
  const southBay = Math.exp(-((ux - 0.06) ** 2 + (uz - 1.0) ** 2) * 17.0);
  const eastBay = Math.exp(-((ux - 1.0) ** 2 + (uz - 0.07) ** 2) * 20.0);
  const headland = smoothstep(0.43, 0.82, noise.simplex2(ux * 2.2 - 3, uz * 2.5 + 7) * 0.5 + 0.5);
  const coast = 1005 + 91 * coastNoise + 16 * fractures + headland * 48
    - 128 * southBay - 72 * eastBay;
  const distance = coast - radial;
  const cliff = headland * (1 - southBay * 0.94) * (1 - eastBay * 0.86);
  const shelf = 1.6 + Math.tanh(distance / 67) * 17
    + (noise.simplex2(x * 0.023, z * 0.021) * 1.9 + fractures * 2.7)
      * (1 - smoothstep(35, 115, Math.abs(distance)));
  const rockFace = smoothstep(-11, 36, distance) * (23 + headland * 33);
  const foreshore = shelf + cliff * rockFace - 37 * smoothstep(15, 154, -distance);
  return lerp(foreshore, inland, smoothstep(50, 194, distance));
}

const SEA_STACKS = [
  [-792, 763, 22, 54], [-814, 783, 15, 49], [-762, 832, 25, 61],
  [826, 752, 18, 44], [855, 771, 22, 65], [743, -883, 24, 64],
];

export function height(x, z) {
  // Rolling base with domain warp so the low ground never looks like fbm.
  let h = 22 + noise.warp2(x * 0.00085, z * 0.00085, 0.9) * 46;
  h += noise.fbm2(x * 0.0042, z * 0.0042, 4) * 13;
  h += noise.fbm2(x * 0.019, z * 0.019, 3) * 3.2;

  h += volcanoCone(WORLD.volcano, x, z);
  h += volcanoCone(WORLD.volcano2, x, z);
  h += escarpment(x, z);
  h += massif(x, z);
  h += castleSpur(x, z);

  // Southern forest basin sits low and wet.
  h -= smoothstep(300, 760, z) * 16;

  const radial = Math.hypot(x, z);
  if (radial > 720) {
    h = lerp(h, coastHeight(h, x, z, radial), smoothstep(720, 805, radial));
    for (const [cx, cz, radius, summit] of SEA_STACKS) {
      const dx = x - cx, dz = z - cz;
      const r = Math.hypot(dx + dz * 0.31, dz * 1.22);
      if (r > radius * 2.65) continue;
      const cleavage = 1 + noise.simplex2(x * 0.044, z * 0.048) * 0.19;
      const spire = summit * (1 - smoothstep(radius * 0.36, radius * 2.5, r / cleavage));
      h += spire;
    }
  }

  // Channels.
  h += carve(LAVA_PATH,  LAVA_WIDTH,  x, z, 20, 7);
  // Continue the floor of the main vent through its breached rim. A short
  // downhill spillway connects the pool to the existing channel; otherwise
  // the lava texture climbs the intact inner wall before reaching the slope.
  const [ventX, ventZ] = LAVA_PATH[0];
  const [rimX, rimZ] = LAVA_PATH[1];
  const fromVent = z - ventZ;
  if (fromVent > 0 && z < rimZ) {
    const u = fromVent / (rimZ - ventZ);
    const axisX = lerp(ventX, rimX, u);
    const channel = 1 - smoothstep(8, 29, Math.abs(x - axisX));
    const throat = WORLD.volcano.height - WORLD.volcano.craterDepth - 2;
    const grade = throat - fromVent * 0.16;
    h = lerp(h, Math.min(h, grade), channel * smoothstep(0, 7, fromVent)
      * (1 - smoothstep(85, rimZ - ventZ, fromVent)));
  }
  h += carve(RIVER_PATH, RIVER_WIDTH, x, z, 16, 5);

  // Basins & platforms.
  h = flattenTo(h, x, z, WORLD.lavaLake, 0.5, 1.35, WORLD.lavaLake.y - 7);
  h = flattenTo(h, x, z, WORLD.pool,     0.5, 1.3,  WORLD.pool.y - 9);
  h = flattenTo(h, x, z, WORLD.village,  0.52, 1.4);
  h = flattenTo(h, x, z, WORLD.temple,   0.5, 1.5);
  h = flattenTo(h, x, z, WORLD.castle,   0.34, 0.85, WORLD.castle.y);

  const falls = WORLD.falls;
  if (x > falls.lip - 6 && x < falls.source + 6 && Math.abs(z - falls.z) < 43) {
    const feed = fallsFeeder(x);
    const bank = smoothstep(feed.width * 0.83, feed.width + 14, Math.abs(z - feed.z));
    const end = smoothstep(falls.lip - 6, falls.lip + 1, x)
              * (1 - smoothstep(falls.source - 6, falls.source + 6, x));
    const bed = feed.y - 2.1 + bank * 2.8;
    h = lerp(h, bed, (1 - bank) * end);
  }

  return h;
}

/* ── derived queries ─────────────────────────────────────────────────── */

export function normalAt(x, z, e = 2.5) {
  const hL = height(x - e, z), hR = height(x + e, z);
  const hD = height(x, z - e), hU = height(x, z + e);
  const nx = hL - hR, nz = hD - hU, ny = 2 * e;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

/** 0 = flat, 1 = vertical. */
export function slopeAt(x, z, e = 3) {
  return 1 - normalAt(x, z, e)[1];
}

export const lavaProximity = (x, z) => {
  const d = distToPath(LAVA_PATH, x, z).dist;
  const lake = Math.hypot(x - WORLD.lavaLake.x, z - WORLD.lavaLake.z) - WORLD.lavaLake.radius;
  return Math.max(
    smoothstep(LAVA_WIDTH * 3.2, LAVA_WIDTH * 0.8, d),
    smoothstep(180, 0, lake),
  );
};

export const isOnLava = (x, z) =>
  distToPath(LAVA_PATH, x, z).dist < LAVA_WIDTH * 1.1 ||
  Math.hypot(x - WORLD.lavaLake.x, z - WORLD.lavaLake.z) < WORLD.lavaLake.radius;

export const isOnWater = (x, z) =>
  distToPath(RIVER_PATH, x, z).dist < RIVER_WIDTH * 1.15 ||
  Math.hypot(x - WORLD.pool.x, z - WORLD.pool.z) < WORLD.pool.radius ||
  (x >= WORLD.falls.lip && x <= WORLD.falls.source && fallsFeederDistance(x, z) <= 0);

export const inVillage = (x, z, pad = 0) =>
  Math.hypot(x - WORLD.village.x, z - WORLD.village.z) < WORLD.village.radius + pad;

/** Where trees are allowed: not molten, not paved, not vertical, not too high. */
export function canPlant(x, z) {
  const h = height(x, z);
  if (h < 6 || h > 210) return false;
  if (slopeAt(x, z, 6) > 0.42) return false;
  if (lavaProximity(x, z) > 0.35) return false;
  if (isOnWater(x, z)) return false;
  if (inVillage(x, z, 16)) return false;
  return true;
}

/** Where a building can sit: flat-ish and dry. */
export function canBuild(x, z) {
  if (slopeAt(x, z, 8) > 0.2) return false;
  if (isOnLava(x, z) || isOnWater(x, z)) return false;
  return true;
}
