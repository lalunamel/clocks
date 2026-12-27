// Thin-layer ferrofluid solver (WebGPU). See SPEC.md. Pressure is the variational derivative of the free energy; the
// spikes are the Rosensweig instability of that pressure. No procedural detail anywhere.
import { NX, NY, DX, DEPTH, POOL_FILL, GLASS_GAP, GLASS_ZONE, H as PANEL_H, NMAG, PARAMS, FEEDBACK } from './config.js';
import { geometry, radialTable, rectTable, RADIAL, RECT } from './magnets.js';
import * as W from './solver/shaders.wgsl.js';
import { createDrops, stampOutput } from './drops.js';

const MU0 = 4e-7 * Math.PI;
export async function createSolver(device, opts = {}) {
  const cell = opts.dx ?? DX;      // mm; another value only for resolution studies under a uniform field (dev/rosensweig)
  const tex = (w, h, format, label) => device.createTexture({ label, size: [w, h], format,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC });
  const buf = (size, usage) => device.createBuffer({ size, usage });
  const S = [tex(NX, NY, 'rgba32float', 'S0'), tex(NX, NY, 'rgba32float', 'S1')];
  const F = tex(NX, NY, 'rg32float', 'F');
  const D = [1, 2, 3, 4, 5, 6].map(k => tex(NX >> k, NY >> k, 'r32float', 'D' + k));
  const V = [1, 2, 3, 4, 5, 6].map(k => tex(NX >> k, NY >> k, 'r32float', 'V' + k));
  const Lf = tex(NX, NY, 'rg32float', 'Lf');
  // half grid: far part of its own |k| (Wb), induced source q and |k| q, mid-range field
  const Wb = [2, 3, 4, 5, 6].map(k => tex(NX >> k, NY >> k, 'r32float', 'W' + k));
  const Q = tex(NX >> 1, NY >> 1, 'r32float', 'Q'), AQ = tex(NX >> 1, NY >> 1, 'r32float', 'AQ'), Mid = tex(NX >> 1, NY >> 1, 'rg32float', 'Mid');
  const Cq = tex(NX >> 2, NY >> 2, 'rg32float', 'Cq');      // the steep-surface correction (PARAMS.farField)
  // (asked at every evaluation: the demos switch it between scenes; both pipelines are built at the start)
  const farOn = () => FEEDBACK ? FEEDBACK === 'far' : !!PARAMS.farField;
  let farUsed = false;
  const P = tex(NX, NY, 'r32float', 'P');
  const A = [0, 1, 2].map(k => tex(NX, NY, 'rg32float', 'A' + k));
  const Pc = tex(NX, NY, 'rgba32float', 'Pc'), Mc = tex(NX, NY, 'rgba32float', 'Mc');
  const out = tex(NX, NY, 'rgba16float', 'state');
  const ubo = buf(W.UNIFORMS.length * 4, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const discB = buf(RADIAL.nr * RADIAL.nd * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const rectB = buf(RECT.n * RECT.n * RECT.nd * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const curB = buf(NMAG * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const hB = buf(W.CNX * W.CNY * 4 * 16, GPUBufferUsage.STORAGE);
  const cB = buf(W.CNX * W.CNY * 3 * 16, GPUBufferUsage.STORAGE);
  const volB = buf(NMAG * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  const statB = buf(NY * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  // resting tiles (shaders.wgsl.js): intervals each tile has been calm, the heights it is compared with, the coils as last looked at
  const calmB = buf(W.TX * W.TY * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC), refB = buf(NX * NY * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const coilB = buf(NMAG * 4, GPUBufferUsage.STORAGE);
  const groupB = buf(W.TX * W.TY * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST), nextB = buf(W.TX * W.TY * 4, GPUBufferUsage.STORAGE);
  const NT = W.TX * W.TY;
  const flagB = buf(NT * 4, GPUBufferUsage.STORAGE), prevB = buf(NT * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  const listB = buf(NT * 4, GPUBufferUsage.STORAGE), deadB = buf(NT * 4, GPUBufferUsage.STORAGE);
  const clistB = buf(NT, GPUBufferUsage.STORAGE);
  const argB = buf(40, GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC);
  const enB = buf(NY * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  // the pole tables: round poles in discB (the hand magnet keeps the style's disc there when the grid's poles are square)
  let poleKey = '', rectangular = false, backK = 1;
  const poles = () => {
    const key = [PARAMS.magShape, PARAMS.poleR, PARAMS.poleRet, PARAMS.polarity].join();
    if (key === poleKey) return false;
    poleKey = key;
    const g = geometry(PARAMS.magShape, PARAMS.poleR, PARAMS.poleRet);
    rectangular = g.kind === 'rect'; backK = g.back;
    if (rectangular) device.queue.writeBuffer(rectB, 0, rectTable(g.a, g.b));
    device.queue.writeBuffer(discB, 0, radialTable(rectangular ? geometry('style', PARAMS.poleR, PARAMS.poleRet).rings : g.rings));
    return true;
  };

  const floor = PARAMS.floorBand > 0 ? { band: PARAMS.floorBand, k: PARAMS.floorWet, range: PARAMS.floorRange } : null;
  device.pushErrorScope('validation');
  // opts.mirror (benchmark only): the self-field sees the panel mirrored in its walls, as a tile of an endless layer,
  // instead of nothing beyond them
  const walls = c => opts.mirror ? c.replace(/if \(all\(q >= vec2i\(0\)\) && all\(q < n\)\) (\{[^}]*?textureLoad\(\w+, )q,/g, '$1min(max(q, -1 - q), 2*n - 1 - q),') : c;
  const mk = async (code, label) => device.createComputePipelineAsync({ label, layout: 'auto', compute: { module: device.createShaderModule({ code: walls(code), label }), entryPoint: 'main' } });
  const code = { fieldCoarse: W.fieldCoarse, fieldCoarseOther: W.fieldCoarseOther, fieldCoarseRect: W.fieldCoarseRect, fieldCoefSigned: W.fieldCoefSigned, fieldCoef: W.fieldCoef, fieldFull: W.fieldFull, classify: W.classify, argsReset: W.argsReset,
    compact: W.compact, retire: W.retire, stir: W.stir, latch: W.latch, keepGroups: W.keepGroups, fpass: W.fpass, down: W.down, selfField: W.selfField, midField: W.midField, bandField: W.bandField, compactCoarse: W.compactCoarse, pressure: floor ? W.pressureWet(floor) : W.pressure, accel: W.accel,
    blurX: W.blur('x'), blurY: W.blur('y'), velocity: W.velocity, flux: W.flux, output: W.output, volumes: W.volumes, stats: W.stats, energy: floor ? W.energyWet(floor) : W.energy };
  [1, 2, 3, 4, 5, 6].forEach(l => code['collapse' + l] = W.collapse(W.FARW[l - 1], l < 6));
  [1, 2, 3, 4, 5].forEach(l => code['band' + l] = W.collapse(W.BAND.w[l - 1], l < 5));
  // for the demos page: the smoother with the floor it used to have (moving fluid came out dotted with it)
  if (opts.demo) code.blurYfloor = W.blur('y', 0.03);
  Object.assign(code, { midFieldFar: W.midFieldFar, farCorr: W.farCorr, selfFieldE: W.selfFieldE });
  // opts.drops (the clock): small bodies off the pool are carried as free drops (drops.js)
  const free = opts.drops ? await createDrops(device, { S, Pc }) : null;
  if (free) code.output = stampOutput(W.output);
  const pl = Object.fromEntries(await Promise.all(Object.entries(code).map(async ([n, c]) =>
    [n, await mk(c, n)])));
  const bg = (p, res) => device.createBindGroup({ layout: pl[p].getBindGroupLayout(0),
    entries: res.map((r, i) => r && ({ binding: i, resource: r instanceof GPUBuffer ? { buffer: r } : r instanceof GPUTexture ? r.createView() : r })).filter(Boolean) });
  const U = ubo;
  const two = f => [0, 1].map(f);
  const dropsB = free?.buffers;
  const G = {
    fieldCoarse: bg('fieldCoarse', [U, discB, curB, hB]), fieldCoarseRect: bg('fieldCoarseRect', [U, discB, curB, hB, rectB]), fieldCoef: bg('fieldCoef', [U, hB, cB]), fieldCoarseOther: bg('fieldCoarseOther', [U, discB, curB, hB]), fieldCoefSigned: bg('fieldCoefSigned', [U, hB, cB]), fieldFull: bg('fieldFull', [null, cB, Pc, Mc]),
    classify: two(i => bg('classify', [U, S[i], flagB, calmB, refB])),
    stir: bg('stir', [U, curB, coilB, calmB]), latch: bg('latch', [null, curB, coilB]), argsReset: bg('argsReset', [argB]),
    compact: bg('compact', [U, flagB, prevB, listB, deadB, argB, calmB, groupB, nextB]), keepGroups: bg('keepGroups', [nextB, groupB]), retire: two(i => bg('retire', [S[i], S[1 - i], deadB])),
    fpass: two(i => bg('fpass', [U, S[i], Mc, F])),
    down: D.map((d, k) => bg('down', [k ? D[k - 1] : F, d])),
    collapse: [1, 2, 3, 4, 5, 6].map(l => bg('collapse' + l, [D[l - 1], V[l - 1], l < 6 ? V[l] : null])),
    selfField: bg('selfField', [U, F, Mid, Lf, AQ, listB]), selfFieldE: bg('selfFieldE', [U, F, Mid, Lf, AQ, listB]),
    midField: bg('midField', [U, D[0], Wb[0], Mid, Q, V[0], clistB, Mc]),
    midFieldFar: bg('midFieldFar', [U, D[0], Wb[0], Mid, Q, V[0], clistB, Mc, Cq]),
    farCorr: bg('farCorr', [U, D[1], Cq]),      // (run while D[1] still holds the surface charge)
    bandField: bg('bandField', [U, Q, Wb[0], AQ, clistB]),
    downQ: bg('down', [Q, D[1]]),
    band: [1, 2, 3, 4, 5].map(l => bg('band' + l, [D[l], Wb[l - 1], l < 5 ? Wb[l] : null])),
    compactCoarse: bg('compactCoarse', [prevB, clistB, argB]),
    pressure: two(i => bg('pressure', [U, S[i], Lf, Pc, P, listB])),
    accel: two(i => bg('accel', [U, S[i], P, A[0], listB])),
    blurX: bg('blurX', [A[0], A[1], null, listB]), blurY: bg('blurY', [A[1], A[2], A[0], listB]),
    velocity: two(i => bg('velocity', [U, S[i], A[2], S[1 - i], listB])),
    flux: two(i => bg('flux', [U, S[i], S[1 - i], listB, prevB])),
    output: two(i => bg('output', [U, S[i], Mc, cB, out, ...(opts.drops ? [dropsB.dropB, dropsB.nearB, dropsB.patchB] : [])])),
    volumes: two(i => bg('volumes', [U, S[i], volB])),
    stats: two(i => bg('stats', [U, S[i], statB])),
    energy: two(i => bg('energy', [U, S[i], Lf, Pc, prevB, enB])),
  };
  if (opts.demo) {
    G.blurYfloor = bg('blurYfloor', [A[1], A[2], A[0], listB]);
    G.velocityRaw = two(i => bg('velocity', [U, S[i], A[0], S[1 - i], listB]));      // the acceleration unsmoothed
  }
  const err = await device.popErrorScope(); if (err) throw new Error(err.message);

  // experiments (demos page); the defaults are the simulation as it is. smoother: 'normal' | 'floor' | 'off' (with opts.demo)
  // rest: fluid that has stopped is left alone, body by body (SPEC.md, "Resting"), and once none is left, step() records
  // no work at all until something changes. A resting tile keeps its state, velocities included (as if time stood still
  // for it), and no fluid touches the edges it shares with simulated ones, so volume is exact and waking cannot jump.
  // restTime: for how long (s of fluid time) a whole body and what is next to it must have been calm to rest. In the
  // first restLearn of it each cell's range of heights is noted (contact lines breathe; a range of 20 restMove is too
  // much); after that a tile is calm while no cell goes more than restMove (mm) beyond its range.
  const options = { sleep: true, smoother: 'normal', rest: opts.rest ?? false, restMove: opts.restMove ?? 0.01, restTime: opts.restTime ?? 4, restLearn: opts.restLearn ?? 2 };
  const currents = new Float32Array(NMAG);
  let cur = 0, fieldDirty = true, uniformField = null, hand = { x: 0, y: 0, strength: 0 }, lastKey = '';
  const uArr = new Float32Array(W.UNIFORMS.length);
  // the whole tank: idle counts the looks in a row that found no tile to simulate. stirAll: every tile is to be woken.
  const still = { resting: false, idle: 0, since: 0, epoch: 0, pending: false, active: -1, tiles: 0, why: '', cache: {} };
  let stirAll = false, coilsDirty = true, restWas = options.rest, peek = 0;
  const atWake = new Float32Array(NMAG), uWas = new Float32Array(W.UNIFORMS.length);
  let stepped = false;
  const timeless = new Set(['dt', 'fluxDt', 'umax', 'stir', 'restN'].map(n => W.UNIFORMS.indexOf(n)));   // (these follow the frame rate, or are this file's own)
  // all: whatever changed is not something the GPU can see in the heights or the coils, so every tile is woken
  function wake(why, all = true) {
    Object.assign(still, { resting: false, idle: 0, since: 0, why, cache: {} });
    still.epoch++;
    atWake.set(currents);
    if (all) stirAll = true;
  }
  function watch(dt) {
    if ((still.since += dt) < 0.25 || still.pending) return;
    still.since = 0; still.pending = true;
    const epoch = still.epoch;
    readback((enc, dst) => enc.copyBufferToBuffer(argB, 0, dst, 0, 40), 40).then(d => {
      still.pending = false;
      const n = new Uint32Array(d.buffer);
      still.active = n[0]; still.tiles = n[9];
      if (epoch !== still.epoch) return;
      still.idle = n[0] === 0 ? still.idle + 1 : 0;
      if (still.idle >= 2) still.resting = true;
    }).catch(() => { still.pending = false; });
  }

  function writeUniforms(dt, linear = 0) {
    const p = PARAMS, fluxDt = dt / p.fluxSteps;
    const muFac = 2 * p.muR / (1 + p.muR);
    const v = {
      nx: NX, ny: NY, dx: cell * 1e-3, dt, rho: p.rho + p.addedMass * p.rhoCarrier, sigma: p.sigma,
      drhog: (p.rho - p.rhoCarrier) * p.g, selfK: 0.5 * MU0 * muFac * (p.selfScale ?? 1), hstar: p.hFilm, contactC: p.sigma * (1 - Math.cos(p.contactAngle * Math.PI / 180)) / (Math.E * p.contactM), contactM: p.contactM, indLo: p.indLo, indHi: p.indHi,
      glassH: (DEPTH - GLASS_GAP) * 1e-3, glassZ: GLASS_ZONE * 1e-3, glassA: p.glassA * 1.5 / GLASS_GAP,   // (stiffer where there is less room)
      // Hele-Shaw: fluid touching both glasses, 12 nu / gap^2, counted from the 10 mm tank the other drag terms were set in
      hsDrag: 12 * p.nu * 1e6 * (1 / (DEPTH * DEPTH) - 1 / 100), drag0: p.drag, filmNu: p.filmNu, nu: p.nu,
      umax: 0.23 * DX * 1e-3 / fluxDt, invMb2: 1 / (p.mbFrac * p.Ms * cell * 1e-3) ** 2, mb: p.mbFrac * p.Ms, s0: p.indSat,
      kap: MU0 * (p.mbFrac * p.Ms) ** 2 * p.muR * (p.muR - 1) / (2 * (p.muR + 1) ** 2) * p.induced / (2 * 2 * Math.PI / p.lambdaC) * (p.selfScale ?? 1), mref: p.wetRef, Ms: p.Ms, lang: 3 * (p.muR - 1) / p.Ms,
      backK, alt: p.polarity === 'alternate' ? 1 : 0, allAwake: options.sleep ? 0 : 1, 
      restN: options.rest ? Math.round(options.restTime / (p.dtSub * p.selfEvery)) : 0, restEps: options.restMove * 1e-3, restBig: options.restMove * 20e-3,
      restLearn: Math.round(options.restLearn / (p.dtSub * p.selfEvery)),
      stir: stirAll || hand.strength ? 1 : 0, peek,
      H0: p.H0, handS: hand.strength, handX: hand.x, handY: hand.y, linear, fluxDt, deepH: p.deepH,
    };
    W.UNIFORMS.forEach((n, i) => uArr[i] = v[n] || 0);
    device.queue.writeBuffer(ubo, 0, uArr);
  }
  const run = (pass, p, group, x = Math.ceil(NX / 8), y = Math.ceil(NY / 8)) => { pass.setPipeline(pl[p]); pass.setBindGroup(0, group); pass.dispatchWorkgroups(x, y); };
  const sparse = (pass, p, group, off = 0) => { pass.setPipeline(pl[p]); pass.setBindGroup(0, group); pass.dispatchWorkgroupsIndirect(argB, off); };
  const mip = (pass, p, group, t) => run(pass, p, group, Math.ceil(t.width / 8), Math.ceil(t.height / 8));

  function recordField(pass) {
    if (uniformField) return;
    const x = Math.ceil(W.CNX / 8), y = Math.ceil(W.CNY / 8);
    const alt = PARAMS.polarity === 'alternate', other = alt || backK !== 1;
    const coarse = rectangular ? 'fieldCoarseRect' : other ? 'fieldCoarseOther' : 'fieldCoarse';
    const coef = alt || PARAMS.magShape !== 'style' ? 'fieldCoefSigned' : 'fieldCoef';
    run(pass, coarse, G[coarse], x, y); run(pass, coef, G[coef], x, y); run(pass, 'fieldFull', G.fieldFull);
  }
  function recordStir(pass) {
    if (!coilsDirty) return;
    coilsDirty = false;
    run(pass, 'stir', G.stir, Math.ceil(W.TX * W.TY / 64), 1); run(pass, 'latch', G.latch, Math.ceil(NMAG / 64), 1);
  }
  function recordTiles(pass) {
    run(pass, 'classify', G.classify[cur], W.TX, W.TY); run(pass, 'argsReset', G.argsReset, 1, 1);
    run(pass, 'compact', G.compact, Math.ceil(W.TX * W.TY / 64), 1); run(pass, 'keepGroups', G.keepGroups, Math.ceil(W.TX * W.TY / 64), 1); run(pass, 'compactCoarse', G.compactCoarse, Math.ceil(W.TX * W.TY / 256), 1);
    sparse(pass, 'retire', G.retire[cur], 12);
  }
  // collapse the pyramid above D[0] (D2..D6) into Wb: the far part of the half-grid |k|
  function recordBand(pass) { for (let l = 5; l >= 1; l--) mip(pass, 'band' + l, G.band[l - 1], Wb[l - 1]); }
  // everything of the self-field that follows F = (f, df/dh). energy: the energy density too (Lf.y, for energy())
  function recordSelfTail(pass, energy) {
    D.forEach((d, k) => mip(pass, 'down', G.down[k], d));
    for (let l = 6; l >= 1; l--) mip(pass, 'collapse' + l, G.collapse[l - 1], V[l - 1]);
    farUsed = farOn();
    if (farUsed) mip(pass, 'farCorr', G.farCorr, Cq);
    const mid = farUsed ? 'midFieldFar' : 'midField';
    recordBand(pass); sparse(pass, mid, G[mid], 24);
    D.slice(1).forEach((d, k) => mip(pass, 'down', k ? G.down[k + 1] : G.downQ, d));
    recordBand(pass); sparse(pass, 'bandField', G.bandField, 24);
    const self = energy ? 'selfFieldE' : 'selfField';
    sparse(pass, self, G[self]);
  }
  // the self-field drives slow (tens of ms) motions: evaluated every few substeps
  function recordSelf(pass, energy) { recordTiles(pass); run(pass, 'fpass', G.fpass[cur]); recordSelfTail(pass, energy); }
  const zeroQ = new Float32Array((NX / 2) * (NY / 2));
  const clearT = () => device.queue.writeTexture({ texture: Q }, zeroQ, { bytesPerRow: NX * 2 }, [NX / 2, NY / 2]);
  function substep(pass) {
    sparse(pass, 'pressure', G.pressure[cur]);
    sparse(pass, 'accel', G.accel[cur]);
    const raw = options.smoother === 'off' && G.velocityRaw;
    if (!raw) { const y = options.smoother === 'floor' && G.blurYfloor ? 'blurYfloor' : 'blurY'; sparse(pass, 'blurX', G.blurX); sparse(pass, y, G[y]); }
    sparse(pass, 'velocity', raw ? G.velocityRaw[cur] : G.velocity[cur]); cur ^= 1;
    for (let k = 0; k < PARAMS.fluxSteps; k++) { sparse(pass, 'flux', G.flux[cur]); cur ^= 1; }
  }

  const pool = [];
  async function readback(record, size) {
    let r = pool.find(b => !b.busy && b.size === size);
    if (!r) { r = { busy: false, size, b: buf(size, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ) }; pool.push(r); }
    r.busy = true;
    const enc = device.createCommandEncoder(); record(enc, r.b); device.queue.submit([enc.finish()]);
    await r.b.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(r.b.getMappedRange().slice(0)); r.b.unmap(); r.busy = false;
    return data;
  }
  const compute = (name, src, size, n) => readback((enc, dst) => {
    const pass = enc.beginComputePass(); run(pass, name, G[name][cur], n, 1); pass.end(); enc.copyBufferToBuffer(src, 0, dst, 0, size);
  }, size);
  // (resting fluid has the same sums every time they are asked for: asked once)
  const reduce = (name, src, size, n) => !still.resting ? compute(name, src, size, n)
    : (still.cache[name] ??= compute(name, src, size, n)).then(d => d.slice());

  const api = {
    stateTexture: out,
    options,
    /** true while step() is doing nothing because nothing moves */
    get resting() { return still.resting; },
    /** true if the last self-field evaluation included the steep-surface correction */
    get farField() { return farUsed; },
    /** for tools: active and resting tiles as of the last look (a quarter of a second old), and what last woke the tank */
    restState: () => ({ resting: still.resting, active: still.active, tiles: still.tiles, woke: still.why }),
    // the applied field itself, for the field view: per node of a COARSE-cell grid (row 0 at the top), one vec4 (Hx, Hy, Hz,
    // |H|) in A/m per sample height ZS, y up. Rewritten only when the coils or the hand magnet change.
    field: { buffer: hB, nx: W.CNX, ny: W.CNY, cell: W.COARSE * DX, z: W.ZS, version: 0 },
    simTime: 0,
    setCurrents(c) {
      let same = true; for (let i = 0; i < NMAG; i++) { const v = c[i] || 0; if (v !== currents[i]) { same = false; currents[i] = v; } }
      if (!same) {
        fieldDirty = coilsDirty = true; device.queue.writeBuffer(curB, 0, currents);
        free?.setCurrents(currents);
        if (currents.some((v, i) => Math.abs(v - atWake[i]) > 1e-3)) wake('coils', false);
      }
    },
    setHand(h) {
      if (h.strength !== hand.strength || h.strength && (h.x !== hand.x || h.y !== hand.y)) wake('hand');
      hand = { ...h }; fieldDirty = true;
    },
    step(encoder, dtSeconds, passDesc) {
      const p = PARAMS;
      const want = Math.min(Math.max(dtSeconds, 0), 1 / 30) * p.timeScale;
      // (rounded up, so that no substep is longer than dtSub: at the lowest time speed 3.5 rounded to 3 made them 17 %
      // longer and the pool edge bulged)
      const n = want > 0 ? Math.max(1, Math.ceil(want / p.dtSub - 0.05)) : 0;
      const dt = n ? want / n : p.dtSub;
      if (poles()) { fieldDirty = true; wake('magnets'); }      // (before the uniforms: they depend on the shape)
      writeUniforms(dt);
      if (n) {
        if (stepped && uArr.some((v, i) => !timeless.has(i) && v !== uWas[i])) { wake('parameters'); writeUniforms(dt); }
        uWas.set(uArr); stepped = true;
      }
      if (restWas !== options.rest) { restWas = options.rest; wake('option'); }
      if (free) {
        // (a drop on its way disturbs nothing until it lands, and then the heights show it)
        if (free.count) wake('drops', false);
        free.update(cur, n * dt);
      }
      if (still.resting) { api.simTime += n * dt; return 0; }
      if (options.rest) watch(n * dt);      // (looks at the tiles as the frames already submitted leave them)
      const key = [p.Ms, p.muR, p.H0].join();
      if (key !== lastKey) { fieldDirty = true; lastKey = key; }
      const pass = encoder.beginComputePass(passDesc);
      if (fieldDirty) { recordField(pass); fieldDirty = false; api.field.version++; }
      if (n) recordStir(pass);
      for (let i = 0; i < n; i++) { if (i % p.selfEvery === 0) recordSelf(pass); substep(pass); }
      if (n) stirAll = false;
      run(pass, 'output', G.output[cur]);
      pass.end();
      api.simTime += n * dt;
      return n;
    },
    // blobs: [{x, y (mm), volume (mm^3)}]; null = the resting pool only
    reset(blobs) {
      const d = new Float32Array(NX * NY * 4), hs = PARAMS.hFilm, poolTop = -PANEL_H / 2 + PARAMS.poolHeight;
      for (let j = 0; j < NY; j++) {
        const y = (NY / 2 - (j + 0.5)) * DX;
        for (let i = 0; i < NX; i++) {
          const x = (i + 0.5 - NX / 2) * DX; let h = 0;
          if (y < poolTop) h = POOL_FILL * 1e-3;
          for (const b of blobs || []) {
            const R = Math.cbrt(b.volume / (0.2 * Math.PI)), r2 = (x - b.x) ** 2 + (y - b.y) ** 2;  // paraboloid, height 0.4 R
            if (r2 < R * R) h += 0.4 * R * (1 - r2 / (R * R)) * 1e-3;
          }
          // thermal-like roughness, so that the pattern a drop picks is chosen by the physics, not by the grid's symmetry
          if (h > 0) h += 3e-4 * ((Math.imul(j * NX + i + 1, 2654435761) >>> 0) / 4294967296 - 0.5);
          d[(j * NX + i) * 4] = hs + Math.max(h, 0);
        }
      }
      for (const s of S) device.queue.writeTexture({ texture: s }, d, { bytesPerRow: NX * 16 }, [NX, NY]);
      cur = 0; fieldDirty = true; api.simTime = 0; clearT(); wake('reset'); free?.clear();
      writeUniforms(PARAMS.dtSub);
    },
    /** the free drops (drops.js), or null */
    drops: free,
    flushDrops() { free?.flush(cur); },
    async readVolumes() {
      const list = free?.snapshot();
      const v = await reduce('volumes', volB, NMAG * 4, NMAG);
      return free ? free.addVolumes(v, list) : v;
    },
    async stats() {
      const list = free?.snapshot();
      const d = await reduce('stats', statB, NY * 16, NY);
      let v = 0, mh = 0, mv = 0, bad = 0;
      for (let j = 0; j < NY; j++) { v += d[4 * j]; mh = Math.max(mh, d[4 * j + 1]); mv = Math.max(mv, d[4 * j + 2]); bad += d[4 * j + 3]; }
      return { volume: v * 1000 * cell * cell + (free ? free.volume(list) : 0), maxH: mh * 1000, maxSpeed: mv * 1000, nan: bad > 0 };  // mm^3, mm, mm/s
    },
    // ---- diagnostics used by dev/ pages ----
    async readHeight() {   // Float32Array NX*NY of h - h* in mm
      const d = await readback((enc, dst) => enc.copyTextureToBuffer({ texture: S[cur] }, { buffer: dst, bytesPerRow: NX * 16 }, [NX, NY]), NX * NY * 16);
      const h = new Float32Array(NX * NY); for (let k = 0; k < h.length; k++) h[k] = (d[4 * k] - PARAMS.hFilm) * 1000;
      return free ? free.addHeight(h) : h;
    },
    // the whole state: per cell h (m, with h*), u, v (m/s, v downward), unused
    readState: () => readback((enc, dst) => enc.copyTextureToBuffer({ texture: S[cur] }, { buffer: dst, bytesPerRow: NX * 16 }, [NX, NY]), NX * NY * 16),
    writeHeight(hmm) {
      const d = new Float32Array(NX * NY * 4); for (let k = 0; k < NX * NY; k++) d[4 * k] = PARAMS.hFilm + Math.max(hmm[k], 0) * 1e-3;
      for (const s of S) device.queue.writeTexture({ texture: s }, d, { bytesPerRow: NX * 16 }, [NX, NY]);
      cur = 0; clearT(); wake('height'); free?.clear();
    },
    // artificially uniform applied field: magnetisation M (A/m), restoring gradient G (Pa/m). null restores the magnets.
    setUniformField(f) {
      uniformField = f; fieldDirty = true; wake('field');
      if (!f) return;
      for (const [t, v] of [[Pc, [0, -f.G * 1e-3, 0, 0]], [Mc, [f.M, 0, 0, 0]]]) {
        const d = new Float32Array(NX * NY * 4); for (let k = 0; k < NX * NY; k++) d.set(v, 4 * k);
        device.queue.writeTexture({ texture: t }, d, { bytesPerRow: NX * 16 }, [NX, NY]);
      }
    },
    // the self-field's share of the pressure for the present height (it is subtracted), Pa per cell
    async selfPressure() {
      peek = 1; writeUniforms(PARAMS.dtSub); peek = 0;
      const d = await readback((enc, dst) => {
        const pass = enc.beginComputePass(); recordSelf(pass); pass.end();
        enc.copyTextureToBuffer({ texture: Lf }, { buffer: dst, bytesPerRow: NX * 8 }, [NX, NY]);
      }, NX * NY * 8);
      return d.filter((_, i) => !(i & 1));
    },
    // apply the discrete |k| (linear, 1/m) to a real field of NX*NY values
    async applyOperator(f) {
      const d = new Float32Array(NX * NY * 2); for (let k = 0; k < NX * NY; k++) { d[2 * k] = f[k]; d[2 * k + 1] = 1; }
      device.queue.writeTexture({ texture: F }, d, { bytesPerRow: NX * 8 }, [NX, NY]);
      peek = 1; writeUniforms(PARAMS.dtSub, 1); peek = 0;
      const r = await readback((enc, dst) => {
        const pass = enc.beginComputePass(); recordTiles(pass); recordSelfTail(pass); pass.end();
        enc.copyTextureToBuffer({ texture: Lf }, { buffer: dst, bytesPerRow: NX * 8 }, [NX, NY]);
      }, NX * NY * 8);
      return r.filter((_, i) => !(i & 1));
    },
    // free energy in microjoules, whose gradient drives the flow: {pot (surface, gravity, applied, contact, glass), self, kin, total}
    async energy() {
      peek = 1; writeUniforms(PARAMS.dtSub); peek = 0;
      const d = await readback((enc, dst) => {
        const pass = enc.beginComputePass(); recordSelf(pass, true); run(pass, 'energy', G.energy[cur], NY, 1); pass.end();
        enc.copyBufferToBuffer(enB, 0, dst, 0, NY * 16);
      }, NY * 16);
      let pot = 0, self = 0, kin = 0;
      for (let j = 0; j < NY; j++) { pot += d[4 * j]; self += d[4 * j + 1]; kin += d[4 * j + 2]; }
      return { pot: pot * 1e6, self: self * 1e6, kin: kin * 1e6, total: (pot + self) * 1e6 };
    },
    /** one flag per 8 x 8 tile (row 0 at the top): 1 where the last step simulated it */
    async tileFlags() {
      const d = await readback((enc, dst) => enc.copyBufferToBuffer(prevB, 0, dst, 0, NT * 4), NT * 4);
      return new Uint32Array(d.buffer);
    },
    /** one count per tile: self-field intervals since it last moved (SPEC.md, "Resting") */
    async tileCalm() {
      const d = await readback((enc, dst) => enc.copyBufferToBuffer(calmB, 0, dst, 0, NT * 4), NT * 4);
      return new Uint32Array(d.buffer);
    },
    async activeTiles() {
      const d = await readback((enc, dst) => enc.copyBufferToBuffer(argB, 0, dst, 0, 36), 36);
      return new Uint32Array(d.buffer)[0];
    },
  };
  poles();
  api.reset(opts.fluid ?? null);
  return api;
}
