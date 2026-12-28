// Injected into the app's page before its own scripts (tools/harness). The app is not changed: its frame() is called from
// here, with a made-up 60 Hz clock, as fast as the GPU allows. A config object `__ffCfg` is defined just before this runs.
//   latency, jitterSeed : frames between a volume readback's request and its arrival (the app sees it before that frame)
//   storage             : localStorage entries set before the app loads (settings, as a user would have them)
//   realtime            : leave requestAnimationFrame alone and only record what the app does
(() => {
  const CFG = window.__ffCfg ?? {};
  try { for (const [k, v] of Object.entries(CFG.storage ?? {})) localStorage.setItem(k, v); } catch { /* about:blank */ }

  // every texture and buffer the solver makes can be read and written: that is the whole of its GPU state
  const resources = [];
  if (window.GPUDevice) {
    for (const [name, kind, copy] of [['createTexture', 'tex', () => GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST],
      ['createBuffer', 'buf', () => GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST]]) {
      const orig = GPUDevice.prototype[name];
      GPUDevice.prototype[name] = function (d) {
        const stack = new Error().stack;
        // (not the free drops' buffers: that state is given back to the grid before a snapshot)
        const solver = /\/src\/solver\.js/.test(stack) && !/\/src\/drops\.js/.test(stack) && !(kind === 'buf' && (d.usage & (GPUBufferUsage.MAP_READ | GPUBufferUsage.MAP_WRITE)));
        const r = orig.call(this, solver ? { ...d, usage: d.usage | copy() } : d);
        if (solver) resources.push({ kind, r });
        return r;
      };
    }
  }

  const realRAF = window.requestAnimationFrame.bind(window);
  let callback = null, stopAt = Infinity;
  if (CFG.realtime) {
    window.requestAnimationFrame = f => realRAF(now => {
      if (!solver && window.app?.solver) hook();      // before the app's very first frame
      if (ff.steps >= stopAt) return; ff.now = now; f(now);
    });
  } else {
    window.requestAnimationFrame = f => { callback = f; return 1; };
    window.cancelAnimationFrame = () => { callback = null; };
  }

  const yieldTask = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
  const frameTime = k => 1000 + k * 16.6666;       // (16 frames between readbacks: just over the app's 250 ms)
  let seed = CFG.jitterSeed ?? 0;
  const latency = () => {
    if (!CFG.jitterSeed) return CFG.latency ?? 1;
    seed = seed * 16807 % 2147483647;
    return 1 + seed % 3;
  };

  const ff = window.__ff = {
    frame: 0, steps: 0, now: 0,
    record: [],          // volume readbacks as the app got them: {asked, at (frame index it was there for), data}
    frameLog: [],        // realtime: [now, dt] per step
    currents: null,      // what the solver was last given
    replay: null, renderArgs: null, draw: false, gpuMs: [], timing: false,
  };
  let solver = null, renderer = null, device = null, pending = [], inflight = [], orig = {}, query = null;

  async function deliver(k) {
    while (pending.length && pending[0].at <= k) {
      const p = pending.shift(), data = await p.data;
      ff.record.push({ asked: p.asked, at: k, data: Array.from(data) });
      p.resolve(data);
      await yieldTask();
    }
  }

  function hook() {
    solver = app.solver; renderer = app.renderer; device = app.device;
    orig = { step: solver.step.bind(solver), setCurrents: solver.setCurrents.bind(solver), readVolumes: solver.readVolumes.bind(solver), stats: solver.stats.bind(solver), render: renderer.render.bind(renderer) };
    solver.setCurrents = c => { ff.currents = Float32Array.from(c); if (!ff.replay) orig.setCurrents(c); };
    solver.step = (encoder, dt, passDesc) => {
      ff.steps++;
      if (ff.replay) return 0;
      if (CFG.realtime) ff.frameLog.push([ff.now, dt]);
      else if (ff.frameLog.length) ff.frameLog.at(-1)[1] = dt;
      if (ff.timing && device.features.has('timestamp-query') && query && !query.busy && ff.steps % 8 === 0) {
        const q = query; q.busy = true;
        const n = orig.step(encoder, dt, { timestampWrites: { querySet: q.set, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } });
        encoder.resolveQuerySet(q.set, 0, 2, q.resolve, 0);
        encoder.copyBufferToBuffer(q.resolve, 0, q.read, 0, 16);
        queueMicrotask(async () => {      // (after the app has submitted)
          await q.read.mapAsync(GPUMapMode.READ);
          const t = new BigInt64Array(q.read.getMappedRange()); ff.gpuMs.push(Number(t[1] - t[0]) / 1e6); q.read.unmap(); q.busy = false;
        });
        return n;
      }
      return orig.step(encoder, dt, passDesc);
    };
    solver.readVolumes = () => {
      if (CFG.realtime) {
        const asked = ff.steps;
        return orig.readVolumes().then(data => { ff.record.push({ asked: asked - 1, at: ff.steps, data: Array.from(data) }); return data; });
      }
      return new Promise(resolve => {
        const asked = ff.frame;
        if (ff.replay) {
          const rec = ff.replay.shift();
          if (rec) pending.push({ asked, at: rec.at, data: Float32Array.from(rec.data), resolve });
          return;
        }
        const at = CFG.schedule ? CFG.schedule.find(s => s.asked === asked)?.at ?? asked + 2 : asked + latency();
        pending.push({ asked, at: Math.max(asked + 1, at), data: orig.readVolumes(), resolve });
      });
    };
    solver.stats = () => ff.replay ? Promise.resolve({ nan: false }) : orig.stats();
    if (!CFG.realtime) renderer.render = (encoder, view, args) => { ff.renderArgs = args; };
    ff.orig = orig;
    if (device.features.has('timestamp-query')) {
      query = { set: device.createQuerySet({ type: 'timestamp', count: 2 }), busy: false,
        resolve: device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
        read: device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }) };
    }
  }

  /** Waits for the app to be set up, then takes over. */
  ff.ready = async () => {
    for (let i = 0; i < 1200; i++) {
      if (window.app?.solver && app.renderer && (callback || CFG.realtime)) { if (!solver) hook(); return true; }
      await new Promise(r => setTimeout(r, 25));
    }
    throw new Error('the app did not start: ' + (document.getElementById('message')?.textContent ?? ''));
  };

  /** n frames of the app, at most two in the GPU queue (as the app itself allows). schedule: the `now` of each frame. */
  ff.run = async (n, times) => {
    for (let i = 0; i < n; i++) {
      if (inflight.length >= 2) await inflight.shift();
      await deliver(ff.frame);
      const f = callback;
      if (!f) throw new Error('the app stopped its frame loop: ' + (document.getElementById('message')?.textContent || 'no message'));
      const before = ff.steps;
      if (times) ff.frameLog.push([times[ff.frame], 0]);
      f(times ? times[ff.frame] : frameTime(ff.frame));
      // the app skips a call while two frames are still in the GPU queue, and changes nothing: call again, as rAF would
      for (let again = 0; ff.steps === before; again++) {
        if (again > 2000) throw new Error(`frame ${ff.frame} did not step: ${document.getElementById('message')?.textContent || 'no message'}`);
        await device.queue.onSubmittedWorkDone(); await yieldTask();
        callback(times ? times[ff.frame] : frameTime(ff.frame));
      }
      ff.frame++;
      inflight.push(device.queue.onSubmittedWorkDone());
    }
  };
  ff.drain = async () => { while (inflight.length) await inflight.shift(); };

  /** realtime: let the app run until it has stepped n times, then stop it */
  ff.runReal = async n => {
    stopAt = n;
    while (ff.steps < n) await new Promise(r => setTimeout(r, 50));
    await device.queue.onSubmittedWorkDone();
  };
  ff.stopAt = n => { stopAt = n; };      // (to be set before frame n)

  // ------------------------------------------------------------ state
  const BPP = { rgba32float: 16, rg32float: 8, r32float: 4, rgba16float: 8 };
  async function readResource({ kind, r }) {
    const enc = device.createCommandEncoder();
    let size, row, pad;
    if (kind === 'tex') { row = r.width * BPP[r.format]; pad = Math.ceil(row / 256) * 256; size = pad * r.height; } else size = r.size;
    const dst = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    if (kind === 'tex') enc.copyTextureToBuffer({ texture: r }, { buffer: dst, bytesPerRow: pad }, [r.width, r.height]);
    else enc.copyBufferToBuffer(r, 0, dst, 0, size);
    device.queue.submit([enc.finish()]);
    await dst.mapAsync(GPUMapMode.READ);
    const all = new Uint8Array(dst.getMappedRange());
    let out;
    if (kind === 'tex') { out = new Uint8Array(row * r.height); for (let j = 0; j < r.height; j++) out.set(all.subarray(j * pad, j * pad + row), j * row); }
    else out = all.slice();
    dst.destroy();
    return out;
  }
  function writeResource({ kind, r }, data) {
    if (kind === 'tex') device.queue.writeTexture({ texture: r }, data, { bytesPerRow: r.width * BPP[r.format] }, [r.width, r.height]);
    else device.queue.writeBuffer(r, 0, data);
  }

  /** Saves the whole state: the solver's textures and buffers, and what is needed to rebuild the controller. */
  ff.save = async (name, meta) => {
    await ff.drain();
    while (pending.length && ff.replay) pending.shift();
    solver.flushDrops?.();
    const blobs = [];
    for (const res of resources) blobs.push(await readResource(res));
    const head = new TextEncoder().encode(JSON.stringify({ frame: ff.frame, currents: Array.from(ff.currents), record: ff.record, sizes: blobs.map(b => b.length), meta }));
    const len = new Uint32Array([head.length]);
    const r = await fetch('/__snap/' + name, { method: 'PUT', body: new Blob([len, head, ...blobs]) });
    if (!r.ok) throw new Error('snapshot not written');
    return { bytes: blobs.reduce((s, b) => s + b.length, 0) };
  };

  /** A freshly loaded app is brought to the saved state. The controller (and the app's own bookkeeping) is rebuilt by running
   *  the app's frames with the GPU left out and the recorded readbacks fed back in: exact, since it is a function of them. */
  ff.restore = async name => {
    const res = await fetch('/__snap/' + name);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer()), n = new DataView(bytes.buffer).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n)));
    if (head.sizes.length !== resources.length) throw new Error('snapshot does not fit this solver');
    ff.replay = head.record.map(r => ({ ...r }));
    await ff.run(head.frame);
    await ff.drain();
    const same = head.currents.every((v, i) => v === ff.currents[i]);
    ff.replay = null;
    if (!same) throw new Error('the replayed controller does not agree with the snapshot');
    // readbacks asked for but not yet delivered are asked again of the restored state: same data, same arrival
    const open = pending; pending = [];
    let off = 4 + n;
    for (let i = 0; i < resources.length; i++) { writeResource(resources[i], bytes.slice(off, off + head.sizes[i])); off += head.sizes[i]; }
    orig.setCurrents(ff.currents);
    ff.record = head.record;
    for (const p of open) pending.push({ ...p, data: orig.readVolumes() });
    return head.meta;
  };

  // ------------------------------------------------------------ measurement
  let C = null;
  const cfg = async () => C ??= await import('/src/config.js');

  // connected components of h > thr mm (dev/bench.html)
  function components(h, thr, NX, NY, DX) {
    const seen = new Uint8Array(NX * NY), out = [], st = new Int32Array(NX * NY);
    for (let k0 = 0; k0 < NX * NY; k0++) {
      if (seen[k0] || !(h[k0] > thr)) continue;
      let v = 0, mx = 0, my = 0, j1 = 0, sp = 0; st[sp++] = k0; seen[k0] = 1;
      while (sp) {
        const k = st[--sp], i = k % NX, j = (k / NX) | 0, z = h[k]; v += z; mx += z * i; my += z * j; j1 = Math.max(j1, j);
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const a = i + di, b = j + dj, m = b * NX + a; if (a >= 0 && a < NX && b >= 0 && b < NY && !seen[m] && h[m] > thr) { seen[m] = 1; st[sp++] = m; } }
      }
      out.push({ x: (mx / v + 0.5 - NX / 2) * DX, y: (NY / 2 - (my / v + 0.5)) * DX, vol: v * DX * DX, pool: j1 >= NY - 2 });
    }
    return out;
  }
  // grid-scale ripple of the height, um rms (dev/ripple.html): 4th differences in x and y over fluid well inside a blob
  function ripple(h, NX, NY) {
    let sum = 0, cnt = 0;
    for (let j = 4; j < NY - 24; j++) for (let i = 4; i < NX - 4; i++) {
      const k = j * NX + i;
      if (h[k] < 1 || h[k - 4] < 1 || h[k + 4] < 1 || h[k - 4 * NX] < 1 || h[k + 4 * NX] < 1 || h[k - 3 * NX - 3] < 1 || h[k - 3 * NX + 3] < 1 || h[k + 3 * NX - 3] < 1 || h[k + 3 * NX + 3] < 1) continue;
      const d4 = s => h[k - 2 * s] - 4 * h[k - s] + 6 * h[k] - 4 * h[k + s] + h[k + 2 * s];
      const r = (d4(1) + d4(NX)) / 16; sum += r * r; cnt++;
    }
    return cnt > 50 ? 1000 * Math.sqrt(sum / cnt) : 0;
  }
  ff.roughness = async () => { const { NX, NY } = await cfg(); return ripple(await solver.readHeight(), NX, NY); };

  const litCells = () => app.mode === 'freeform' ? [...app.coils].flatMap((v, i) => v > 0 ? [i] : []) : app.clock.targetCells();

  /** The tank as it is now. */
  ff.measure = async () => {
    await ff.drain();
    const c = await cfg(), { NX, NY, DX, COLS, SCALE, magX, magY } = c;
    const h = await solver.readHeight(), v = await ff.orig.readVolumes(), st = await ff.orig.stats();
    const lit = litCells(), V = app.clock.options.volumePerBlob;     // (by hand too: the clock's fluid per magnet)
    const name = i => `${(i / COLS) | 0}.${i % COLS}`;
    const vols = lit.map(i => v[i]).sort((a, b) => a - b);
    const strays = components(h, 0.35, NX, NY, DX).filter(k => !k.pool && k.vol > 1 && !lit.some(i => Math.hypot(k.x - magX(i % COLS), k.y - magY((i / COLS) | 0)) < 8 * SCALE));
    return {
      lit: lit.length, target: V,
      missing: lit.filter(i => v[i] < 0.4 * V).map(name),
      thin: lit.filter(i => v[i] >= 0.4 * V && v[i] < 0.6 * V).map(name),
      strays: strays.length, strayVolume: strays.reduce((s, k) => s + k.vol, 0),
      drops: strays.map(k => ({ x: +k.x.toFixed(1), y: +k.y.toFixed(1), vol: Math.round(k.vol) })),
      blobMin: vols[0] ?? 0, blobMed: vols[vols.length >> 1] ?? 0, blobMax: vols.at(-1) ?? 0,
      roughness: ripple(h, NX, NY), volume: st.volume, maxH: st.maxH, nan: st.nan,
    };
  };

  /** Runs until the controller has been quiet for `quiet` s (at least `min` s, at most `max` s of simulated time).
   *  Samples the roughness on the way: moving fluid is where numerical grain shows. */
  ff.settle = async ({ quiet = 4, min = 2, max = 30, sample = 0.75 } = {}) => {
    const t0 = ff.frame;
    let last = t0, rough = 0, k = 0;
    const every = Math.round(sample * 60 / 15);
    for (;;) {
      await ff.run(15);
      const moving = app.mode === 'clock' && app.clock.state.moving;
      if (moving) last = ff.frame;
      if (++k % every === 0) rough = Math.max(rough, await ff.roughness());
      const t = (ff.frame - t0) / 60;
      if (t >= max || (t >= min && ff.frame - last >= quiet * 60)) break;
    }
    return { settle: (last - t0) / 60, simulated: (ff.frame - t0) / 60, settled: (ff.frame - t0) / 60 < max, roughMoving: rough };
  };

  /** A picture of the tank as it is (does not advance the simulation). */
  ff.picture = async () => {
    await ff.drain();
    const canvas = document.getElementById('view'), enc = device.createCommandEncoder();
    ff.orig.render(enc, canvas.getContext('webgpu').getCurrentTexture().createView(), { ...ff.renderArgs, still: false });
    device.queue.submit([enc.finish()]);
    return canvas.toDataURL('image/png');
  };
  /** GPU ms: the solver's pass (timestamps of the frames run while ff.timing) and one render (timed over several) */
  ff.renderMs = async (n = 12) => {
    await ff.drain();
    const canvas = document.getElementById('view');
    const once = async () => { const enc = device.createCommandEncoder(); ff.orig.render(enc, canvas.getContext('webgpu').getCurrentTexture().createView(), { ...ff.renderArgs, still: false }); device.queue.submit([enc.finish()]); };
    await once(); await device.queue.onSubmittedWorkDone();
    const t0 = performance.now();
    for (let i = 0; i < n; i++) await once();
    await device.queue.onSubmittedWorkDone();
    return (performance.now() - t0) / n;
  };
  ff.stepMs = () => { const a = [...ff.gpuMs].sort((x, y) => x - y); ff.gpuMs = []; return a.length ? a[a.length >> 1] : null; };

  // height field, for comparisons: to the server and back
  ff.saveHeight = async name => { await ff.drain(); await fetch('/__snap/' + name, { method: 'PUT', body: await solver.readHeight() }); };
})();
