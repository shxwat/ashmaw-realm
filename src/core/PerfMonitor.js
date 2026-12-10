/**
 * Adaptive resolution.
 *
 * The goal is an even 60 fps first and the sharpest image that allows second.
 * Where the browser exposes GPU timer queries, the decision is made on the
 * measured GPU cost of a frame, so spare GPU time is spent on resolution
 * (up to the panel's native density) and a heavy shot gives some back before
 * it ever misses a vsync. Without timers, missed vsyncs drive it instead.
 *
 * A change reallocates every render target, which costs one long frame, so
 * changes are queued and applied by the app at a camera cut.
 */
const SCALES = [1.6, 1.4, 1.22, 1.08, 1, 0.90, 0.81, 0.72, 0.64, 0.56];
const NATIVE = SCALES.indexOf(1);

/** GPU budget for one frame: 60 fps, leaving room for CPU and compositor. */
const BUDGET_MS = 12.5;

export class PerfMonitor {
  constructor(renderer, startReduced = false) {
    this.renderer = renderer;
    this.adaptive = true;
    this.onScale = null;
    this.maxScale = SCALES[0];
    this._initGpuTimer(renderer.getContext());
    this.reset(startReduced);

    this.dom = {
      fps: document.getElementById('fps'),
      calls: document.getElementById('drawcalls'),
      tris: document.getElementById('tris'),
    };
  }

  reset(startReduced = false) {
    this.fps = 60;
    this._level = NATIVE + (startReduced ? 1 : 0);
    this.scale = SCALES[this._level];
    this._acc = 0;
    this._frames = 0;
    this._slow = 0;
    this._fastTime = 0;
    this._strikes = 0;
    this._patience = 3;
    this._pending = undefined;
    this._pendingAge = 0;
    this._probe = null;
    this._noDropUntil = 0;
    this._missRate = 0;
  }

  /* ── GPU timing ─────────────────────────────────────────────────────── */

  _initGpuTimer(gl) {
    this.gl = gl;
    this.timer = gl?.getExtension?.('EXT_disjoint_timer_query_webgl2') ?? null;
    this._queries = [];
    this._open = null;
    this.gpuMs = 0;
    this._gpuSamples = 0;
    this._window = [];
    this._settleUntil = performance.now() + 3500;
  }

  beginGpu() {
    if (!this.timer || this._open || this._queries.length > 5) return;
    const q = this.gl.createQuery();
    this.gl.beginQuery(this.timer.TIME_ELAPSED_EXT, q);
    this._open = q;
  }

  endGpu() {
    const gl = this.gl;
    if (this._open) {
      gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      this._queries.push(this._open);
      this._open = null;
    }
    while (this._queries.length) {
      const q = this._queries[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const disjoint = gl.getParameter(this.timer.GPU_DISJOINT_EXT);
      const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(q);
      this._queries.shift();
      if (disjoint || !(ms > 0) || ms > 200) continue;
      // Boot, shader warm-up and render-target reallocation all produce a
      // few absurd frames; let the pipeline settle before believing it.
      if (performance.now() < this._settleUntil) continue;
      const w = this._window;
      w.push(ms);
      if (w.length > 40) w.shift();
      // Median of the recent frames: robust to a single hitch either way.
      const sorted = w.slice().sort((a, b) => a - b);
      this.gpuMs = sorted[sorted.length >> 1];
      this._gpuSamples++;
    }
  }

  get timed() { return !!this.timer && this._window.length >= 24; }

  _settle(seconds = 2.5) {
    this._settleUntil = performance.now() + seconds * 1000;
    this._window.length = 0;
  }

  /* ── decision ───────────────────────────────────────────────────────── */

  update(dt, target = 1 / 60) {
    // A tab suspension or debugger pause isn't a workload sample.
    if (document.hidden || dt > 0.5) {
      this._acc = this._frames = this._slow = this._fastTime = 0;
      return;
    }

    this._acc += dt;
    this._frames++;
    // A frame is late when it missed its vsync slot, whatever the refresh rate.
    if (dt > target * 1.5) this._slow++;
    if (this._pending !== undefined) this._pendingAge += dt;
    if (this._acc < 0.65) return;

    const windowTime = this._acc;
    const slow = this._slow / this._frames;
    this.fps = this._frames / windowTime;
    const rate = this.fps * target;
    this._acc = this._frames = this._slow = 0;

    const info = this.renderer.info.render;
    if (this.dom.fps) this.dom.fps.textContent = Math.round(this.fps);
    if (this.dom.calls) this.dom.calls.textContent = info.calls;
    if (this.dom.tris) this.dom.tris.textContent = formatCount(info.triangles);
    if (!this.adaptive) return;

    const level = this._pending ?? this._level;
    const scale = SCALES[level];
    // GPU cost scales with pixel count, i.e. with the square of the scale.
    const costAt = (s) => this.gpuMs * (s / scale) ** 2;
    // Once the GPU is saturated, timer queries on ANGLE/Metal also count the
    // time a frame waits behind the previous one, so a high reading proves
    // nothing. Missed vsyncs are the ground truth for falling; a low reading
    // is trustworthy and is what proves there is headroom to climb.
    const missing = rate < 0.94 && slow > 0.08;
    this._missRate = (this._missRate ?? slow) * 0.6 + slow * 0.4;
    const now = performance.now();

    // Did the last drop actually help? Hitches from the main thread, the
    // compositor or the driver do not go away with fewer pixels; if the miss
    // rate did not fall, take the resolution back and stop trading sharpness
    // for nothing for a while.
    const probe = this._probe;
    if (probe && now > probe.until) {
      this._probe = null;
      if (this._missRate > probe.before * 0.6 && this._pending === undefined) {
        this._noDropUntil = now + 45000;
        this._patience = 3;
        this._setLevel(probe.from);
        return;
      }
    }

    if (missing && now < (this._noDropUntil ?? 0)) {
      this._fastTime = 0;
      return;
    }

    if (missing) {
      this._fastTime = 0;
      // A queued drop has not taken effect yet, so the misses it is meant to
      // fix are still arriving; they are no reason to queue a deeper one.
      // Only one step at a time, judged after it is applied.
      if (this._pending !== undefined || this._probe) return;
      if (++this._strikes >= 2 || slow > 0.3) {
        this._strikes = 0;
        // Each fall makes the next climb more cautious, so the resolution
        // does not oscillate between a level that fits and one that doesn't.
        this._patience = Math.min(24, this._patience * 2);
        this._setLevel(Math.min(SCALES.length - 1, level + 1));
      }
      return;
    }
    this._strikes = 0;

    const up = level - 1;
    const fits = up >= 0 && SCALES[up] <= this.maxScale &&
      rate > 0.97 && slow < 0.02 && (!this.timed || costAt(SCALES[up]) < BUDGET_MS);
    if (fits) {
      this._fastTime += windowTime;
      if (this._fastTime >= this._patience && this._pending === undefined) {
        this._fastTime = 0;
        this._setLevel(up);
      }
    } else {
      this._fastTime = 0;
    }
  }

  _setLevel(level) {
    if (level === this._level && this._pending === undefined) return;
    this._pending = level;
    this._pendingAge = 0;
  }

  get pending() { return this._pending !== undefined; }

  flush() {
    if (this._pending === undefined) return;
    const level = this._pending;
    this._pending = undefined;
    if (level === this._level) return;
    if (level > this._level) {
      this._probe = { from: this._level, before: Math.max(this._missRate ?? 0.1, 0.08), until: performance.now() + 5000 };
    }
    this._level = level;
    this.scale = SCALES[level];
    this._settle();
    this.onScale?.(this.scale);
  }

  dispose() {
    for (const q of this._queries) this.gl.deleteQuery(q);
    this._queries.length = 0;
  }
}

const formatCount = (n) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : `${n}`;
