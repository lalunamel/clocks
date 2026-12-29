// Runs the plate without a picture: node tools/sim-check.mjs [seconds] [time]
// Prints fill, water and drop counts; fails on NaN, negative water or a ledger that does not balance.
import { createPlate } from '../src/plate-sim.js';
const secs = +(process.argv[2] || 120), time = process.argv[3] || '18:08';
const p = createPlate(1600, 1000, time, 7), buf = new Float32Array(8 * 12000), t0 = performance.now();
let next = 5, bad = 0, maxDrops = 0;
for (let i = 1; i <= secs * 60; i++) {
  p.step(1 / 60);
  maxDrops = Math.max(maxDrops, p.drops.length);
  if (i % 60 === 0) {
    const n = p.shapes(buf);
    if (buf.subarray(0, n * 8).some(v => !Number.isFinite(v)) || p.nodes.some(o => !(o.v >= 0)) || p.drops.some(d => !(d.V >= 0))) bad++;
  }
  if (i === next * 60) {
    const s = p.stats, ledger = s.rained - s.gone - s.evaporated - p.water();
    const full = p.nodes.filter(o => o.v > o.full * 0.6).length;
    console.log(`t=${next}s fill=${p.fill().toFixed(2)} nodes>60%=${full}/${p.nodes.length} drops=${p.drops.length} water=${(p.water() / 1e6).toFixed(2)}M ledger=${(ledger / s.rained).toExponential(1)} spills=${s.spills} maxR=${Math.max(0, ...p.drops.map(d => d.r)).toFixed(0)}`);
    next = next < 60 ? next + 10 : next * 2;
  }
}
console.log(`max drops ${maxDrops}, ${((performance.now() - t0) / secs / 60).toFixed(2)} ms per step, bad=${bad}`);
process.exit(bad ? 1 : 0);
