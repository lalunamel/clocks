// Metrics of a reading against the baseline's. Every comparison is one-sided: only worse is a regression.
// The allowance for each is what calibration measured (run-to-run spread under timing jitter), never below the floor here.
export const FLOORS = {
  missing: 1, bad: 2, strays: 1, strayVolume: 40, blobMin: 25, blobMed: 12, blobMax: 50,
  drift: 0.05, roughness: 6, roughMoving: 6, settle: 2, stepMs: 0, renderMs: 0,
};
// name, value of a reading, how it may not move
export const METRICS = {
  missing: [m => m.missing.length, 'up'], bad: [m => m.missing.length + m.thin.length, 'up'],
  strays: [m => m.strays, 'up'], strayVolume: [m => m.strayVolume, 'up'],
  blobMin: [m => m.blobMin, 'down'], blobMed: [m => m.blobMed, 'both'], blobMax: [m => m.blobMax, 'up'],
  drift: [m => Math.abs(m.drift), 'up'], roughness: [m => m.roughness, 'up'], roughMoving: [m => m.roughMoving, 'up'],
  settle: [m => m.settle, 'up'], stepMs: [m => m.stepMs, 'up'], renderMs: [m => m.renderMs, 'up'],
};
// GPU time depends on what else the machine is doing (the app in another window, say), so it gets a wide margin
const RATIO = { stepMs: 1.5, renderMs: 1.7 };

export function allowance(name, base, tol) {
  if (RATIO[name]) return base * (RATIO[name] - 1);
  return Math.max(FLOORS[name], tol?.[name] ?? 0, name === 'roughness' || name === 'roughMoving' ? 0.4 * base : 0);
}

/** regressions of reading m against {m: base metrics, tol} */
export function regressions(m, base) {
  const out = [];
  for (const [name, [value, way]] of Object.entries(METRICS)) {
    const now = value(m), was = value(base.m);
    if (now == null || was == null || Number.isNaN(was)) continue;
    const a = allowance(name, was, base.tol);
    if ((way !== 'down' && now > was + a) || (way !== 'up' && now < was - a)) out.push(`${name} ${+now.toFixed(2)} (baseline ${+was.toFixed(2)} ${way === 'down' ? '-' : way === 'up' ? '+' : '+-'}${+a.toFixed(2)})`);
  }
  return out;
}
/** things that are wrong whatever the baseline says */
export function broken(m) {
  const out = [];
  if (m.nan) out.push('NaN in the fluid');
  if (Math.abs(m.drift) > 0.5) out.push(`volume drifted ${m.drift.toFixed(2)} %`);
  if (m.problems?.length) out.push(`console: ${m.problems.slice(0, 3).join(' | ').slice(0, 300)}`);
  return out;
}
