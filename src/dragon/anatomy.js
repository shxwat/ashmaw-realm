/**
 * Emberwyrm anatomy: spine layout, body profile, wing-beat curve, palette
 * and wing rig proportions. Pure numbers, shared by geometry and the rig.
 */


/* ── layout ──────────────────────────────────────────────────────────── */

export const SPINE = 36;
export const SKULL_END = 3;      // nodes 0..3 sit inside the skull
export const NECK_BASE = 11;
export const CHEST = 14;         // the node the animator drives directly
export const HIP = 18;

/** Rest distance of each node from the snout, in body units. */
export const NODE_D = [];
{
  let d = 0;
  for (let i = 0; i < SPINE; i++) {
    NODE_D.push(d);
    d += i < 3 ? 1.6 : i < NECK_BASE ? 1.75 : i < 19 ? 1.8 : 1.7;
  }
}
export const BODY_LEN = NODE_D[SPINE - 1];

/** Cross-section keys: [distance, half-width, height above spine, depth below]. */
export const PROFILE = [
  [4.8, 1.35, 1.30, 1.30],
  [6.5, 1.25, 1.35, 1.30],
  [10.0, 1.30, 1.45, 1.40],
  [14.0, 1.70, 1.80, 1.85],
  [17.0, 2.40, 2.25, 2.60],
  [19.5, 3.90, 3.10, 3.90],
  [22.0, 4.55, 3.72, 4.30],
  [24.5, 4.35, 3.44, 3.95],
  [27.0, 3.70, 3.03, 3.30],
  [29.5, 3.00, 2.65, 2.95],
  [31.5, 3.25, 2.80, 2.95],
  [33.5, 2.75, 2.40, 2.40],
  [37.0, 1.95, 1.85, 1.65],
  [42.0, 1.30, 1.30, 1.15],
  [48.0, 0.80, 0.82, 0.72],
  [54.0, 0.46, 0.48, 0.42],
  [58.0, 0.28, 0.30, 0.26],
  [60.4, 0.10, 0.10, 0.09],
];

/** Smooth (Catmull-Rom) lookup into a key table; `col` picks the channel. */
export function keyed(table, x, col) {
  const n = table.length;
  if (x <= table[0][0]) return table[0][col];
  if (x >= table[n - 1][0]) return table[n - 1][col];
  let i = 0;
  while (i < n - 2 && table[i + 1][0] < x) i++;
  const a = table[i], b = table[i + 1];
  const p = table[Math.max(0, i - 1)], q = table[Math.min(n - 1, i + 2)];
  const t = (x - a[0]) / (b[0] - a[0]);
  const m0 = (b[col] - p[col]) / (b[0] - p[0]) * (b[0] - a[0]);
  const m1 = (q[col] - a[col]) / (q[0] - a[0]) * (b[0] - a[0]);
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * a[col] + (t3 - 2 * t2 + t) * m0
       + (-2 * t3 + 3 * t2) * b[col] + (t3 - t2) * m1;
}

const WING_K = 0.22;
const WING_NORM = 1.08;
export function wingBeat(phase) {
  return (Math.sin(phase) + WING_K * Math.sin(2 * phase)) / WING_NORM;
}
export function wingBeatVel(phase) {
  return (Math.cos(phase) + 2 * WING_K * Math.cos(2 * phase)) / WING_NORM;
}

export const gauss = (x) => Math.exp(-x * x);
export const spow = (v, e) => Math.sign(v) * Math.pow(Math.abs(v), e);
export const hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

/* ── palette (linear) ────────────────────────────────────────────────── */

export const C_DORSAL = [0.020, 0.019, 0.023];
export const C_FLANK  = [0.036, 0.033, 0.036];
export const C_BELLY  = [0.105, 0.052, 0.034];
export const C_HORN0  = [0.045, 0.036, 0.032];
export const C_HORN1  = [0.210, 0.151, 0.100];
export const C_TOOTH0 = [0.125, 0.084, 0.045];
export const C_TOOTH1 = [0.385, 0.315, 0.215];
export const C_CLAW   = [0.022, 0.020, 0.020];
export const C_MOUTH  = [0.045, 0.011, 0.011];
/* ── wing rig constants ──────────────────────────────────────────────── */

export const FINGERS = [      // length, plan angle (0 = straight out, + = back), curl
  { len: 36, phi: 0.20, curl: 0.42 },
  { len: 32, phi: 0.74, curl: 0.26 },
  { len: 29, phi: 1.20, curl: 0.16 },
  { len: 26, phi: 1.62, curl: 0.06 },
];
export const FSEG = 4;
export const HUMERUS = 11.5, FOREARM = 16.5;
export const INNER_COLS = 10, PANEL_COLS = 6, WING_V = 13;
export const WING_U = INNER_COLS + 3 * PANEL_COLS;
export const PRO_N = 5;
