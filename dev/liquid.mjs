// Does the fluid behave like a liquid? Over many changes in the full tank:
//   node dev/liquid.mjs name 'preset=honey' [times] [seconds per change] [motion]
// Every 0.5 s: the floor (bare length, pool pieces, evenness of the pool's top), bodies of fluid that no lit cell holds
// (remnants: size, lifetime, speed), thin parts (what a 3 x 3 cell opening removes), film, sway. At the end of each
// change missing / thin cells. One JSON line: SUMMARY {...}. Pictures dev/out/lq-<name>-<HHMM>.png; motion: a time whose
// change is filmed every 0.25 s as lq-<name>-mNN.png.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
import { openApp, parseSet } from '../tools/harness/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [name = 'default', setStr = '', timeStr = '', per = '16', motion = ''] = process.argv.slice(2);
const times = (timeStr || '11:11,12:34,20:08,23:45,10:17,07:52,19:56,00:00').split(',');
const out = path.join(root, 'dev/out'); fs.mkdirSync(out, { recursive: true });

const TRACK = `window.LQ = async () => {
  const c = await import('/src/config.js'), { NX, NY, DX, COLS, SCALE, magX, magY } = c;
  const h = await app.solver.readHeight(), N = NX * NY;
  const wet = new Uint8Array(N); for (let k = 0; k < N; k++) wet[k] = h[k] > 0.35 ? 1 : 0;
  const open = new Uint8Array(N);
  for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const k = j * NX + i; let all = 1;
    for (let b = -1; all && b <= 1; b++) for (let a = -1; a <= 1; a++) if (!wet[k + b * NX + a]) { all = 0; break; }
    if (all) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) open[k + b * NX + a] = 1;
  }
  const lit = app.clock.targetCells();
  const near = (x, y, r) => lit.some(n => Math.abs(x - magX(n % COLS)) < r * SCALE && Math.abs(y - magY((n / COLS) | 0)) < r * SCALE);
  const flood = (mask, seen, k0, f) => { const st = [k0]; seen[k0] = 1; while (st.length) { const k = st.pop(), i = k % NX; f(k, i, (k / NX) | 0);
    for (const m of [i > 0 ? k - 1 : -1, i < NX - 1 ? k + 1 : -1, k - NX, k + NX]) if (m >= 0 && m < N && !seen[m] && mask[m]) { seen[m] = 1; st.push(m); } } };
  const bodies = [], seen = new Uint8Array(N); let inBodies = 0, total = 0;
  for (let k = 0; k < N; k++) total += Math.max(h[k], 0);
  for (let k0 = 0; k0 < N; k0++) {
    if (seen[k0] || !wet[k0]) continue;
    let v = 0, mx = 0, my = 0, j1 = 0, n = 0, core = 0, held = false;
    flood(wet, seen, k0, (k, i, j) => { const z = h[k]; v += z; mx += z * i; my += z * j; j1 = Math.max(j1, j); n++; core += open[k];
      if (!held) held = near((i + .5 - NX / 2) * DX, (NY / 2 - j - .5) * DX, 6); });
    inBodies += v;
    const pool = j1 >= NY - 3, x = (mx / v + .5 - NX / 2) * DX, y = (NY / 2 - (my / v + .5)) * DX;
    if (!pool) bodies.push({ x, y, vol: v * DX * DX, held, sliver: core === 0 });
  }
  // thin parts: wet cells the opening removes, in connected groups of 8 cells or more
  const thinMask = new Uint8Array(N); for (let k = 0; k < N; k++) thinMask[k] = wet[k] && !open[k];
  const thin = [], seen2 = new Uint8Array(N);
  for (let k0 = 0; k0 < N; k0++) {
    if (seen2[k0] || !thinMask[k0]) continue;
    let n = 0, sx = 0, sy = 0;
    flood(thinMask, seen2, k0, (k, i, j) => { n++; sx += i; sy += j; });
    if (n >= 8) thin.push({ x: (sx / n + .5 - NX / 2) * DX, y: (NY / 2 - (sy / n + .5)) * DX, n });
  }
  // the floor
  let bare = 0, pieces = 0, was = false; const tops = [];
  for (let i = 0; i < NX; i++) {
    let on = false; for (let j = NY - 1; j >= NY - 4; j--) on ||= wet[j * NX + i] === 1;
    let top = 0; if (on) { let j = NY - 1; while (j > 0 && (wet[(j - 1) * NX + i] || (j > NY - 4))) j--; top = (NY - j) * DX; }
    if (!on) bare += DX; if (on && !was) pieces++; was = on; tops.push(top);
  }
  // evenness of the pool's top, away from the digits' feet: sd of the height of the connected column, clipped
  const t = tops.map(v => Math.min(v, 20)), mean = t.reduce((a, b) => a + b) / NX, sd = Math.sqrt(t.reduce((a, b) => a + (b - mean) ** 2, 0) / NX);
  return { bare, pieces, sd, level: mean, bodies, thin, film: (total - inBodies) * DX * DX, total: total * DX * DX };
};`;

const cdp = await connect('liquid ' + name), server = await serve(root, path.join(root, 'dev/snapshots'));
try {
  const page = await openApp(cdp, server, { set: parseSet(setStr), time: '09:45' });
  const png = async file => fs.writeFileSync(path.join(out, file), Buffer.from((await page.eval('__ff.picture()')).split(',')[1], 'base64'));
  await page.eval(TRACK);
  await page.eval('__ff.timing = true');
  await page.eval('__ff.settle({min: 3, max: 30})');
  const start = await page.eval('__ff.orig.stats().then(s => s.volume)');
  const series = [], ends = [], tracks = [], done = [];
  let live = [], thinLive = [], frame = 0, T = 0; const thinDone = [];
  let stillMax = 0;
  const dt = 0.5;
  for (const time of times) {
    await page.eval(`app.setTime('${time}')`);
    let last = 0;
    for (let k = 1; k <= +per / dt; k++) {
      const t = k * dt;
      if (time === motion && t <= 10) { await page.eval('__ff.run(15)'); await png(`lq-${name}-m${String(frame++).padStart(2, '0')}.png`); await page.eval('__ff.run(15)'); await png(`lq-${name}-m${String(frame++).padStart(2, '0')}.png`); }
      else await page.eval('__ff.run(30)');
      const s = await page.eval('LQ()'), moving = await page.eval('app.clock.state.moving');
      T += dt;
      if (moving) last = t;
      // loose bodies: under 100 mm^3 of anything a lit cell holds, or unheld of any size
      const loose = s.bodies.filter(b => !b.held);
      const next = [];
      for (const b of loose) {
        const w = live.find(o => !o.taken && Math.hypot(o.x - b.x, o.y - b.y) < 5);
        const moved = w ? Math.hypot(w.x - b.x, w.y - b.y) : 9, still = moved < 0.5 ? w.still + dt : 0; stillMax = Math.max(stillMax, still);
        if (w) { w.taken = true; next.push({ ...b, still, since: w.since, path: w.path + Math.hypot(w.x - b.x, w.y - b.y), peak: Math.max(w.peak, b.vol) }); }
        else next.push({ ...b, still: 0, since: T, path: 0, peak: b.vol });
      }
      for (const o of live) if (!o.taken) done.push({ at: o.since, x: +o.x.toFixed(0), y: +o.y.toFixed(0), now: +o.vol.toFixed(1), life: T - o.since, vol: +o.peak.toFixed(1), speed: +(o.path / Math.max(dt, T - dt - o.since)).toFixed(2), sliver: o.sliver });
      live = next;
      const tn = [];
      for (const b of s.thin) {
        const w = thinLive.find(o => !o.taken && Math.hypot(o.x - b.x, o.y - b.y) < 2);
        if (w) { w.taken = true; tn.push({ ...b, since: w.since }); } else tn.push({ ...b, since: T });
      }
      for (const o of thinLive) if (!o.taken) thinDone.push(T - o.since);
      thinLive = tn;
      series.push({ time, t, moving, bare: s.bare, pieces: s.pieces, sd: s.sd, level: s.level, loose: loose.length, looseVol: loose.reduce((a, b) => a + b.vol, 0),
        slivers: loose.filter(b => b.sliver).length, thin: s.thin.length, film: s.film, total: s.total });
    }
    const m = await page.eval('__ff.measure()');
    const share = await page.eval(`__ff.orig.readVolumes().then(v => { const lit = app.clock.targetCells(); return lit.reduce((a, i) => a + v[i], 0) / (lit.length * app.clock.options.volumePerBlob); })`);
    // cells that should be dark and hold half a magnet's fluid or more
    const dirty = await page.eval(`(async () => { const v = await __ff.orig.readVolumes(), { COLS, ROWS } = await import('/src/config.js'), V = app.clock.options.volumePerBlob, lit = new Set(app.clock.targetCells());
      return [...v].flatMap((x, i) => i < (ROWS - 2) * COLS && !lit.has(i) && x > 0.5 * V ? [((i / COLS) | 0) + '.' + (i % COLS) + ':' + Math.round(x)] : []); })()`);
    // time to level after the last slug: from then, when the floor is first whole and stays so
    const mine = series.filter(q => q.time === time);
    let whole = null; for (let k = mine.length - 1; k >= 0 && mine[k].bare < 3; k--) whole = mine[k].t;
    ends.push({ time, share, dirty, thinAt: m.thin, miss: m.missing.length, thin: m.thin.length, nan: m.nan, drift: 100 * (m.volume / start - 1), slugsDone: last, whole: whole === null ? null : Math.max(0, whole - last), bare: mine.at(-1).bare, maxH: m.maxH });
    await png(`lq-${name}-${time.replace(':', '')}.png`);
  }
  for (const o of live) done.push({ at: o.since, x: +o.x.toFixed(0), y: +o.y.toFixed(0), now: +o.vol.toFixed(1), life: T - o.since, vol: +o.peak.toFixed(1), speed: o.path / Math.max(dt, T - o.since), sliver: o.sliver, still: true });
  for (const o of thinLive) thinDone.push(T - o.since);
  // sway: how long after the slugs the fluid rocks is in preset-eval.mjs
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0, r = (v, d = 1) => +(+v).toFixed(d);
  const after = series.filter(q => !q.moving), moving = series.filter(q => q.moving);
  const long = done.filter(o => o.life >= 3), short = done.filter(o => o.life < 3);
  // what the draws brought up over what was asked, and the fluid in the lit cells over their share
  const draws = (await page.eval('app.clock.stats.events')).map(e => e.match(/^draw asked (\d+) got (\d+)/)).filter(Boolean).map(m => [+m[1], +m[2]]);
  const SUM = { name, changes: times.length, draws: draws.length, asked: r(avg(draws.map(d => d[0]))), got: r(avg(draws.map(d => d[1]))), share: r(avg(ends.map(e => e.share)), 3),
    bareMean: r(avg(series.map(q => q.bare))), bareRest: r(avg(after.map(q => q.bare))), bareEnd: r(avg(ends.map(e => e.bare))), bareMax: r(Math.max(...series.map(q => q.bare))),
    piecesRest: r(avg(after.map(q => q.pieces)), 2), sdRest: r(avg(after.map(q => q.sd)), 2), wholeAfter: ends.map(e => e.whole),
    rem3: long.length, rem8: done.filter(o => o.life >= 8).length, remVol: r(avg(long.map(o => o.vol))), remLife: r(avg(long.map(o => o.life))), remSpeed: r(avg(long.map(o => o.speed)), 2),
    briefDrops: short.length, looseRest: r(avg(after.map(q => q.loose)), 2), looseVolRest: r(avg(after.map(q => q.looseVol))), sliversRest: r(avg(after.map(q => q.slivers)), 2),
    thinRest: r(avg(after.map(q => q.thin)), 2), thinMoving: r(avg(moving.map(q => q.thin)), 2), thin3s: thinDone.filter(a => a >= 3).length,
    film: r(avg(series.map(q => q.film))), miss: ends.reduce((a, e) => a + e.miss, 0), dirtyCells: ends.reduce((a, e) => a + e.dirty.length, 0), thinCells: ends.reduce((a, e) => a + e.thin, 0), nan: ends.some(e => e.nan), drift: r(Math.max(...ends.map(e => Math.abs(e.drift))), 3),
    stillMax, drops: await page.eval('app.solver.drops?.stats ?? null'), slugs: r(avg(ends.map(e => e.slugsDone))), stepMs: await page.eval('__ff.stepMs()') };
  console.log(`SUMMARY ${JSON.stringify(SUM)}`);
  fs.writeFileSync(path.join(out, `lq-${name}.json`), JSON.stringify({ SUM, ends, done, series }));
  if (page.problems.length) console.log('problems:', page.problems);
  await page.close();
} catch (e) { console.error(e.message); process.exitCode = 1; }
server.close(); cdp.close(); process.exit();
