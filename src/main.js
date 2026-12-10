/**
 * ASHMAW — entry point.
 *
 * Deliberately tiny: it owns the boot UI and nothing else. Heavy systems are
 * pulled in with dynamic import() so the browser can stream them in parallel
 * with the first paint (native code-splitting, no bundler required).
 */

const bootEl    = document.getElementById('boot');
const fillEl    = document.getElementById('bootFill');
const statusEl  = document.getElementById('bootStatus');
const retryEl   = document.getElementById('bootRetry');
const previewUrl = new URL(location.href);
const compatibility = previewUrl.searchParams.has('compat');
let bootPhase = 'Loading engine';

retryEl.addEventListener('click', () => location.reload());

const showBootError = (message, error) => {
  statusEl.replaceChildren();
  const title = document.createElement('span');
  title.textContent = 'Could not load Ashmaw';
  const detail = document.createElement('span');
  detail.className = 'boot__error';
  detail.textContent = message;
  statusEl.append(title, detail);
  if (error?.stack) {
    const report = document.createElement('details');
    report.className = 'boot__diagnostics';
    const summary = document.createElement('summary');
    summary.textContent = 'Startup details';
    const trace = document.createElement('pre');
    trace.textContent = error.stack;
    report.append(summary, trace);
    statusEl.append(report);
  }
  retryEl.hidden = false;
};

const setProgress = (t, label) => {
  fillEl.style.width = `${Math.round(Math.min(1, t) * 100)}%`;
  if (label && label !== bootPhase) {
    bootPhase = label;
    statusEl.textContent = label;
  }
};

async function boot() {
  setProgress(0.04, 'Summoning WebGL…');

  // ── capability gate ────────────────────────────────────────────────
  const canvas = document.getElementById('stage');
  const context = canvas.getContext('webgl2', {
    alpha: false, antialias: false, depth: true, stencil: false, powerPreference: compatibility ? 'default' : 'high-performance',
  });
  if (!context) {
    showBootError('WebGL 2 is unavailable in this browser.');
    return;
  }

  try {
    setProgress(0.1, 'Loading engine…');
    const { App } = await import('./core/App.js?v=real3');

    const app = new App({
      canvas, context, compatibility,
      onProgress: setProgress,
    });

    await app.build();

    const reveal = () => {
      bootEl.remove();
      document.getElementById('hud').hidden = false;
    };
    window.ASHMAW = app; // handy console handle
    app.start();
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      reveal();
    } else {
      bootEl.classList.add('is-revealing');
      const curtain = bootEl.querySelector('.boot__curtain--upper');
      const fallback = setTimeout(reveal, 1350);
      curtain.addEventListener('animationend', () => {
        clearTimeout(fallback);
        reveal();
      }, { once: true });
    }
  } catch (err) {
    console.error(err);
    if (!compatibility && /^(Preparing the opening|Rendering the opening|Mounting the lens)$/.test(bootPhase)) {
      statusEl.textContent = 'Retrying with compatibility graphics…';
      previewUrl.searchParams.set('compat', '1');
      location.replace(previewUrl.href);
      return;
    }
    showBootError(`${bootPhase} · ${err.message}`, err);
  }
}

boot();
