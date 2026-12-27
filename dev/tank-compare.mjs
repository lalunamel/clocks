// Is the one-digit tank (?tank=digit) like the full one? node dev/tank-compare.mjs [runs] [set] [digit=set] [--reuse]
// The same digits, 1 then 2 then 8, formed through the slug controller in both tanks. In the full tank every digit place
// that shows the digit is one sample (all four for 1 and 2, the second and fourth of 18:48 for 8), over `runs` jittered
// runs (3): that is the full tank's own spread. The one-digit tank gets the same number of runs. When the slugs are done
// the coil currents are frozen for 8 s (the sway), then the controller has them again until the fluid is still.
//   set: for both tanks, as for tools/check.mjs --set; digit=...: for the one-digit tank only (digit='poolHeight=7.9');
//   --reuse: take the full tank's rows from the last run (dev/out/tank-compare.json) and run only the one-digit tank.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
import { openApp, parseSet } from '../tools/harness/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2).filter(a => a !== '--reuse'), reuse = process.argv.includes('--reuse');
const only = argv.find(a => a.startsWith('digit=')), digitSet = parseSet(only?.slice(6));
const [runsArg = 3, setArg = ''] = argv.filter(a => a !== only), runs = +runsArg, extra = parseSet(setArg);
const OUT = path.join(root, 'dev/out/tank-compare.json'), last = reuse ? JSON.parse(fs.readFileSync(OUT)) : null;
const TANKS = {
  full: { set: {}, steps: [['1', '11:11', [0, 1, 2, 3]], ['2', '22:22', [0, 1, 2, 3]], ['8', '18:48', [1, 3]]] },
  digit: { set: { tank: 'digit' }, steps: [['1', '00:01', [0]], ['2', '00:02', [0]], ['8', '00:08', [0]]] },
};

// in the page: the digit at place d of the display (its columns of magnets, half a pitch either side, above the pool)
const PAGE = `window.TC = async () => {
  const c = await import('/src/config.js'), L = await import('/src/layout.js'), { NX, NY, DX, COLS, PITCH, magX, magY } = c;
  const places = L.BOXES.filter(([a, b]) => a !== b);
  const bottom = magY(L.POOLSIDE - 1) - 9;
  const box = d => {
    const [a, b] = places[d], x0 = magX(a) - PITCH / 2, x1 = magX(b) + PITCH / 2;
    return { a, b, i0: Math.max(0, Math.round(x0 / DX + NX / 2)), i1: Math.min(NX, Math.round(x1 / DX + NX / 2)), j1: Math.round(NY / 2 - bottom / DX) };
  };
  const centre = (h, B) => {
    let v = 0, mx = 0, my = 0;
    for (let j = 0; j < B.j1; j++) for (let i = B.i0; i < B.i1; i++) { const z = h[j * NX + i]; if (z > 0.35) { v += z; mx += z * i; my += z * j; } }
    return v ? [mx / v * DX, -my / v * DX] : [0, 0];
  };
  const cellsOf = (B) => { const out = []; for (let r = 0; r < L.POOLSIDE; r++) for (let k = B.a; k <= B.b; k++) out.push(r * COLS + k); return out; };
  return {
    box, centre, cellsOf,
    measure: async digits => {
      await __ff.drain();
      const h = await app.solver.readHeight(), v = await __ff.orig.readVolumes(), lit = new Set(app.clock.targetCells()), V = app.clock.options.volumePerBlob;
      // the pool: mean height of the bottom rows across the width, as the level it would stand at
      let pool = 0; for (let j = NY - 60; j < NY; j++) for (let i = 0; i < NX; i++) pool += h[j * NX + i];
      return digits.map(d => {
        const B = box(d), cells = cellsOf(B), on = cells.filter(i => lit.has(i)), off = cells.filter(i => !lit.has(i));
        const vols = on.map(i => v[i]);
        let rough = 0, n = 0, maxH = 0;
        for (let j = 4; j < B.j1; j++) for (let i = Math.max(4, B.i0); i < Math.min(NX - 4, B.i1); i++) {
          const k = j * NX + i; maxH = Math.max(maxH, h[k]);
          if ([k, k - 4, k + 4, k - 4 * NX, k + 4 * NX, k - 3 * NX - 3, k - 3 * NX + 3, k + 3 * NX - 3, k + 3 * NX + 3].some(q => h[q] < 1)) continue;
          const d4 = s => h[k - 2 * s] - 4 * h[k - s] + 6 * h[k] - 4 * h[k + s] + h[k + 2 * s];
          const r = (d4(1) + d4(NX)) / 16; rough += r * r; n++;
        }
        return {
          blob: vols.reduce((a, b) => a + b, 0) / vols.length, blobMin: Math.min(...vols), blobMax: Math.max(...vols),
          total: cells.reduce((s, i) => s + v[i], 0),
          // fluid in the digit's unlit cells (overhang of the strokes and anything left standing)
          unlit: off.reduce((s, i) => s + v[i], 0), thin: on.filter(i => v[i] < 0.6 * V).length,
          left: off.filter(i => v[i] > 0.3 * V).length,
          rough: n > 50 ? 1000 * Math.sqrt(rough / n) : 0, maxH, pool: pool / (60 * NX),
        };
      });
    },
    // from a change: run until every slug is in place; sway the fluid under frozen currents; then settle
    change: async (digits, time) => {
      const t0 = __ff.frame, B = digits.map(box);
      // (the first digit: the app itself starts its clock 0.6 s after the page)
      if (time) app.setTime(time);
      await __ff.run(time ? 30 : 60);
      while (app.clock.state.moving && __ff.frame - t0 < 60 * 30) await __ff.run(6);
      const slugs = (__ff.frame - t0) / 60;
      const own = app.clock.update, held = Float32Array.from(app.clock.currents);
      app.clock.update = () => held;
      const track = digits.map(() => []);
      for (let k = 0; k <= 80; k++) {
        const h = await app.solver.readHeight();
        B.forEach((b, n) => track[n].push(centre(h, b)));
        await __ff.run(6);
      }
      app.clock.update = own;
      // until no magnet cell of the digit changes by more than 8 mm3 in a second
      let still = 0, was = await __ff.orig.readVolumes();
      const last = digits.map(() => slugs + 8.1);
      while (still < 3 && __ff.frame - t0 < 60 * 40) {
        await __ff.run(60);
        const v = await __ff.orig.readVolumes();
        let any = false;
        B.forEach((b, n) => { if (cellsOf(b).some(i => Math.abs(v[i] - was[i]) > 8)) { last[n] = (__ff.frame - t0) / 60; any = true; } });
        still = any ? 0 : still + 1; was = v;
      }
      const sway = track.map(t => {
        const p2p = (from, to, axis) => { const w = t.slice(from, to + 1).map(p => p[axis]); return Math.max(...w) - Math.min(...w); };
        // first second (from the frozen start) after which the sideways sway stays under 0.1 mm a second
        let calm = 8; while (calm > 0 && p2p((calm - 1) * 10, calm * 10, 0) < 0.1) calm--;
        return { sway0: p2p(0, 10, 0), sway2: p2p(20, 30, 0), sway6: p2p(60, 70, 0), rise0: p2p(0, 10, 1), calm };
      });
      const m = await window.tc.measure(digits);
      return m.map((r, n) => ({ ...r, slugs, stillAt: last[n], ...sway[n] }));
    },
  };
};`;

let cdp = await connect('tank-compare');
const server = await serve(root, path.join(root, 'dev/snapshots'));
const rows = [], wall = {};
try {
  for (const [tank, { set, steps }] of Object.entries(TANKS)) {
    if (reuse && tank === 'full') { rows.push(...last.rows.filter(r => r.tank === 'full')); wall.full = last.wall.full; continue; }
    wall[tank] = { s: 0, sim: 0 };
    for (let run = 0, tries = 0; run < runs; run++) {
      const before = rows.length;
      try {
      const page = await openApp(cdp, server, { set: { ...set, ...extra, ...(tank === 'digit' ? digitSet : {}) }, time: steps[0][1], jitterSeed: run || undefined });
      await page.eval(PAGE);
      await page.eval('(async () => { window.tc = await TC(); })()');
      const t0 = Date.now();
      for (const [k, [digit, time, places]] of steps.entries()) {
        const got = await page.eval(`tc.change(${JSON.stringify(places)}, ${k ? JSON.stringify(time) : 'null'})`);
        got.forEach((m, n) => rows.push({ tank, run, digit, place: places[n], ...m }));
      }
      wall[tank].s += (Date.now() - t0) / 1000; wall[tank].sim += await page.eval('__ff.frame / 60');
      if (page.problems.length) console.log('problems:', page.problems);
      await page.close();
      console.log(`${tank} run ${run}: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      } catch (e) {
        // (the GPU device is now and then lost in a long run: that run again, in a new browser)
        if (++tries > 2) throw e;
        console.log(`${tank} run ${run} failed (${e.message.split('\n')[0]}): again`);
        rows.length = before; run--; cdp.close({ discard: true }); cdp = await connect('tank-compare');
      }
    }
  }
  fs.mkdirSync(path.join(root, 'dev/out'), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ rows, wall }));
  const METRICS = { blob: ['blob volume, mean mm3', 0], blobMin: ['smallest blob mm3', 0], blobMax: ['largest blob mm3', 0], total: ['fluid in the digit mm3', 0],
    unlit: ['fluid in unlit cells mm3', 0], left: ['unlit cells left full', 1], thin: ['thin cells', 1], rough: ['roughness um', 1], maxH: ['height max mm', 2], pool: ['pool mean h mm', 2],
    slugs: ['slugs done s', 2], stillAt: ['fluid still s', 1], sway0: ['frozen sway, 0-1 s mm', 3], sway2: ['frozen sway, 2-3 s mm', 3], sway6: ['frozen sway, 6-7 s mm', 3], rise0: ['frozen rise, 0-1 s mm', 3], calm: ['sway under 0.1 mm after s', 1] };
  for (const digit of ['1', '2', '8']) {
    console.log(`\ndigit ${digit}${' '.repeat(22)}full tank: mean [min .. max] (n)        one-digit tank: mean [min .. max]   inside the full spread?`);
    for (const [key, [label, p]] of Object.entries(METRICS)) {
      const of = tank => rows.filter(r => r.tank === tank && r.digit === digit).map(r => r[key]);
      const stat = a => ({ mean: a.reduce((s, x) => s + x, 0) / a.length, min: Math.min(...a), max: Math.max(...a), n: a.length });
      const f = stat(of('full')), d = stat(of('digit'));
      const text = s => `${s.mean.toFixed(p)} [${s.min.toFixed(p)} .. ${s.max.toFixed(p)}]`;
      console.log(`  ${label.padEnd(28)} ${`${text(f)} (${f.n})`.padEnd(38)} ${text(d).padEnd(34)} ${d.mean >= f.min - 1e-9 && d.mean <= f.max + 1e-9 ? 'yes' : 'NO'}`);
    }
  }
  console.log('\nsimulated s per wall s (with the readbacks of this measurement): ' + Object.entries(wall).map(([t, w]) => `${t} ${(w.sim / w.s).toFixed(2)}`).join(', '));
} catch (e) { console.error(e.message); process.exitCode = 1; }
server.close(); cdp.close(); process.exit();
