import { SIM, INKS } from './config.js';
import * as S from './shaders.js';
import { pigments, TO_RGB, BANDS } from './pigment.js';

const MAX_DROPS = 160, DROP_F = 12, MAX_SEGS = 512;

export async function createSim(canvas) {
  if (!navigator.gpu) throw new Error('This clock needs WebGPU (a recent Chrome, Edge or Safari).');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No GPU adapter is available for WebGPU.');
  const device = await adapter.requestDevice();
  const errors = [];
  device.onuncapturederror = e => { errors.push(e.error.message); console.error(e.error.message); };
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const buf = (size, usage) => device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
  const params = new ArrayBuffer(80), pf = new Float32Array(params), pu = new Uint32Array(params);
  const pbuf = buf(80, GPUBufferUsage.UNIFORM);
  const dropData = new ArrayBuffer(MAX_DROPS * DROP_F * 4), df = new Float32Array(dropData), du = new Uint32Array(dropData);
  const dbuf = buf(dropData.byteLength, GPUBufferUsage.STORAGE);
  const sbuf = buf(MAX_SEGS * 16, GPUBufferUsage.STORAGE);

  const compute = code => {
    const module = device.createShaderModule({ code });
    return device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  };
  const pipe = {
    sdf: compute(S.sdf), advectVel: compute(S.advectVel), divergence: compute(S.divergence),
    jacobi: compute(S.jacobi), project: compute(S.project), advectDye: compute(S.advectDye), correctDye: compute(S.correctDye), correctAmount: compute(S.correctAmount),
  };

  // premultiplied "over": new = drop * alpha + old * (1 - alpha), on both ink textures
  const stampModule = device.createShaderModule({ code: S.stamp });
  const layout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
    { binding: 2, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
  ] });
  const stampPipe = (entryPoint, component) => device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module: stampModule, entryPoint: 'vs' },
    fragment: { module: stampModule, entryPoint, targets: [0, 1].map(() => ({ format: 'rgba16float', blend: { color: component, alpha: component } })) },
    primitive: { topology: 'triangle-strip' },
  });
  const scaleDown = stampPipe('keep', { srcFactor: 'zero', dstFactor: 'one-minus-src' });
  const addInk = stampPipe('fs', { srcFactor: 'one', dstFactor: 'one' });
  const stampBind = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: pbuf } }, { binding: 2, resource: { buffer: dbuf } }] });

  const pourModule = device.createShaderModule({ code: S.pour });
  const add = { srcFactor: 'one', dstFactor: 'one' };
  const pourPipe = device.createRenderPipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    vertex: { module: pourModule, entryPoint: 'vs' },
    fragment: { module: pourModule, entryPoint: 'fs', targets: [0, 1].map(() => ({ format: 'rgba16float', blend: { color: add, alpha: add } })) },
    primitive: { topology: 'triangle-strip' },
  });

  const showModule = device.createShaderModule({ code: S.show });
  const showPipe = device.createRenderPipeline({
    layout: 'auto', vertex: { module: showModule, entryPoint: 'vs' },
    fragment: { module: showModule, entryPoint: 'fs', targets: [{ format }] },
  });

  // display uniforms: ks 6*3 vec4, lab 6, off 6, toRGB 3*3, size/aspect/time 1, ripples 12
  const R = new Float32Array((18 + 6 + 6 + 9 + 1 + 12 + 1) * 4);
  pigments(INKS).forEach((pg, i) => {
    pg.ks.forEach((v, b) => { R[i * 12 + b] = v; });
    R.set(pg.lab, 72 + i * 4); R.set(pg.off, 96 + i * 4);
  });
  TO_RGB.forEach((row, c) => { for (let b = 0; b < BANDS; b++) R[120 + c * 12 + b] = row[b]; });
  const rbuf = buf(R.byteLength, GPUBufferUsage.UNIFORM);

  let tex = null, size = null;
  const U = GPUTextureUsage;
  const make = (w, h, format, extra = 0) => device.createTexture({ size: [w, h], format, usage: U.TEXTURE_BINDING | U.STORAGE_BINDING | U.COPY_SRC | U.COPY_DST | extra });

  function resize(aspect) {
    if (tex) for (const t of Object.values(tex).flat()) t.destroy();
    const vh = SIM.velHeight, vw = Math.round(vh * aspect);
    let dh = SIM.dyeHeight;
    dh = Math.round(Math.min(dh, canvas.height, Math.sqrt(SIM.dyeMaxPixels / aspect)));
    const dw = Math.round(dh * aspect);
    size = { aspect, vw, vh, dw, dh, fw: Math.round(dw / 2), fh: Math.round(dh / 2) };
    tex = {
      vel: [make(vw, vh, 'rgba16float'), make(vw, vh, 'rgba16float')],
      prs: [make(vw, vh, 'r32float'), make(vw, vh, 'r32float')],
      div: make(vw, vh, 'r32float'),
      field: make(size.fw, size.fh, 'rgba16float'),
      a: [0, 1, 2].map(() => make(dw, dh, 'rgba16float', U.RENDER_ATTACHMENT)),
      b: [0, 1, 2].map(() => make(dw, dh, 'rgba16float', U.RENDER_ATTACHMENT)),
    };
    binds.clear();
  }

  const binds = new Map();
  function bind(key, pipeline, resources) {
    let g = binds.get(key);
    if (!g) {
      g = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: resources.map(([binding, r]) => ({ binding, resource: r instanceof GPUTexture ? r.createView() : r instanceof GPUBuffer ? { buffer: r } : r })) });
      binds.set(key, g);
    }
    return g;
  }
  const run = (pass, pipeline, group, w, h) => { pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8)); };

  let vi = 0, pi = 0, ci = 0;   // which buffers are current

  let amount = false, under = 0, over = 1, tint = 1, frame = 0;
  const clearInk = values => {
    const enc = device.createCommandEncoder();
    for (let k = 0; k < 3; k++) [tex.a[k], tex.b[k]].forEach((t, j) => enc.beginRenderPass({ colorAttachments: [{ view: t.createView(), loadOp: 'clear', storeOp: 'store', clearValue: values[j] }] }).end());
    device.queue.submit([enc.finish()]);
  };
  // in amount versions the last ink becomes the water and the next one starts from none
  function pourNext(ink) {
    if (!amount) return;
    under = (ink + 5) % 6; over = ink;
    clearInk([[0, 0, 0, 0], [0, 0, 0, 0]]);
  }

  // fill the whole tank with one ink and stop the water
  function reset(ink, kind) {
    amount = kind === 'amount'; under = over = ink;
    const one = i => [0, 1, 2, 3].map(k => +(!amount && k === i));
    clearInk([one(ink), one(ink - 4)]);
    const zero = new Float32Array(size.vw * size.vh * 2);
    for (const t of tex.vel) device.queue.writeTexture({ texture: t }, zero, { bytesPerRow: size.vw * 8 }, [size.vw, size.vh]);
    for (const t of tex.prs) device.queue.writeTexture({ texture: t }, zero, { bytesPerRow: size.vw * 4 }, [size.vw, size.vh]);
  }

  function setDigits(segs) {
    const data = new Float32Array(MAX_SEGS * 4);
    segs.slice(0, MAX_SEGS).forEach((s, i) => data.set(s, i * 4));
    device.queue.writeBuffer(sbuf, 0, data);
    pf[2] = size.aspect; pu[13] = Math.min(segs.length, MAX_SEGS);
    device.queue.writeBuffer(pbuf, 0, params);
    const enc = device.createCommandEncoder(), pass = enc.beginComputePass();
    run(pass, pipe.sdf, bind('sdf', pipe.sdf, [[0, pbuf], [2, sbuf], [3, tex.field]]), size.fw, size.fh);
    pass.end();
    device.queue.submit([enc.finish()]);
  }

  // one time step: w = water state, list = drops in progress
  function step(dt, time, w, half, ink, list) {
    const n = Math.min(list.length, MAX_DROPS);
    for (let i = 0; i < n; i++) {
      const d = list[i], o = i * DROP_F;
      df[o] = d.x; df[o + 1] = d.y; df[o + 2] = d.rad; df[o + 3] = d.grow;
      df[o + 4] = d.push; df[o + 5] = d.curl; df[o + 6] = d.seed; du[o + 7] = ink;
      df[o + 8] = d.age; df[o + 9] = d.amount;
    }
    pf[0] = dt; pf[1] = time; pf[2] = size.aspect; pf[3] = half;
    pf[4] = w.steer; pf[5] = w.stir; pf[6] = w.fine; pf[7] = w.diffuse;
    pf[8] = w.spread; pf[9] = w.damp; pf[10] = w.settle; pu[11] = ink; pu[12] = n;
    pf[14] = w.vort || 0; pf[15] = w.front || 0; pf[16] = w.maxSpeed || 0.25; pu[17] = frame++;
    tint = w.tint || 1;
    device.queue.writeBuffer(pbuf, 0, params);
    if (n) device.queue.writeBuffer(dbuf, 0, dropData, 0, n * DROP_F * 4);

    const enc = device.createCommandEncoder();
    let pass = enc.beginComputePass();
    const { vw, vh, dw, dh } = size;
    const v0 = tex.vel[vi], v1 = tex.vel[1 - vi];
    run(pass, pipe.advectVel, bind(`av${vi}${ci}`, pipe.advectVel, [[0, pbuf], [1, sampler], [2, v0], [3, v1], [4, dbuf], [5, tex.a[ci]]]), vw, vh);
    run(pass, pipe.divergence, bind('dv' + vi, pipe.divergence, [[0, pbuf], [2, v1], [3, tex.div], [4, dbuf]]), vw, vh);
    for (let k = 0; k < SIM.jacobi; k++) {
      run(pass, pipe.jacobi, bind('j' + pi, pipe.jacobi, [[0, tex.prs[pi]], [1, tex.div], [2, tex.prs[1 - pi]]]), vw, vh);
      pi = 1 - pi;
    }
    run(pass, pipe.project, bind(`pr${vi}${pi}`, pipe.project, [[0, tex.prs[pi]], [1, v1], [2, v0]]), vw, vh);
    // three ink buffers in rotation: current, forward guess, result
    const src = ci, next = (ci + 1) % 3, tmp = (ci + 2) % 3;
    run(pass, pipe.advectDye, bind(`ad${vi}${src}`, pipe.advectDye, [[0, pbuf], [1, sampler], [2, v0], [3, tex.field], [4, tex.a[src]], [5, tex.b[src]], [6, tex.a[tmp]], [7, tex.b[tmp]]]), dw, dh);
    if (amount) run(pass, pipe.correctAmount, bind(`ca${vi}${src}`, pipe.correctAmount, [[0, pbuf], [1, sampler], [2, v0], [3, tex.field], [4, tex.a[src]], [6, tex.a[tmp]], [8, tex.a[next]]]), dw, dh);
    else run(pass, pipe.correctDye, bind(`cd${vi}${src}`, pipe.correctDye, [[0, pbuf], [1, sampler], [2, v0], [3, tex.field], [4, tex.a[src]], [5, tex.b[src]], [6, tex.a[tmp]], [7, tex.b[tmp]], [8, tex.a[next]], [9, tex.b[next]]]), dw, dh);
    pass.end();
    ci = next;
    if (n) {
      const rp = enc.beginRenderPass({ colorAttachments: [tex.a[ci], tex.b[ci]].map(t => ({ view: t.createView(), loadOp: 'load', storeOp: 'store' })) });
      rp.setBindGroup(0, stampBind);
      if (amount) { rp.setPipeline(pourPipe); rp.draw(4, n); }
      // one drop at a time: scale down, then add, so overlapping drops stay a true mix
      else for (let i = 0; i < n; i++) {
        rp.setPipeline(scaleDown); rp.draw(4, 1, 0, i);
        rp.setPipeline(addInk); rp.draw(4, 1, 0, i);
      }
      rp.end();
    }
    device.queue.submit([enc.finish()]);
  }

  function render(time, ripples) {
    R[156] = canvas.width; R[157] = canvas.height; R[158] = size.aspect; R[159] = time;
    R.fill(0, 160, 208);
    R[208] = +amount; R[209] = under; R[210] = over; R[211] = tint;
    ripples.slice(-12).forEach((r, i) => R.set(r, 160 + i * 4));
    device.queue.writeBuffer(rbuf, 0, R);
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(showPipe);
    pass.setBindGroup(0, bind('show' + ci, showPipe, [[0, rbuf], [1, sampler], [2, tex.a[ci]], [3, tex.b[ci]]]));
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);
  }

  // read a texture back (for checks only)
  async function read(t, channels, bytes) {
    const [w, h] = [t.width, t.height], row = Math.ceil(w * bytes / 256) * 256;
    const out = device.createBuffer({ size: row * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: t }, { buffer: out, bytesPerRow: row }, [w, h]);
    device.queue.submit([enc.finish()]);
    await out.mapAsync(GPUMapMode.READ);
    const half = new Uint16Array(out.getMappedRange());
    const f16 = x => { const e = (x >> 10) & 31, m = x & 1023, s = x & 0x8000 ? -1 : 1; return e === 31 ? NaN : s * (e ? (1 + m / 1024) * 2 ** (e - 15) : m * 2 ** -24); };
    const data = new Float32Array(w * h * channels);
    for (let y = 0; y < h; y++) for (let i = 0; i < w * channels; i++) data[y * w * channels + i] = f16(half[y * row / 2 + i]);
    out.destroy();
    return { w, h, data };
  }

  async function stats(ink) {
    if (amount) {
      const a = await read(tex.a[ci], 4, 8), n = a.w * a.h, c = new Float32Array(n);
      let nan = 0, mean = 0;
      for (let i = 0; i < n; i++) { c[i] = a.data[i * 4]; if (!Number.isFinite(c[i])) nan++; else mean += c[i] / n; }
      c.sort();
      const shown = x => 1 - Math.exp(-tint * x);
      return { nan, badSum: 0, maxSpeed: 0, amountMean: mean, inkMean: shown(mean), inkP1: +shown(c[n / 100 | 0]).toFixed(3) };
    }
    const a = await read(tex.a[ci], 4, 8), b = await read(tex.b[ci], 4, 8), v = await read(tex.vel[vi], 4, 8);
    let nan = 0, speed = 0, min = 1, mean = 0, badSum = 0;
    const share = new Array(6).fill(0), n = a.w * a.h;
    for (let i = 0; i < n; i++) {
      const w = [a.data[i * 4], a.data[i * 4 + 1], a.data[i * 4 + 2], a.data[i * 4 + 3], b.data[i * 4], b.data[i * 4 + 1]];
      let s = 0;
      for (let k = 0; k < 6; k++) { if (!Number.isFinite(w[k])) nan++; else { share[k] += w[k] / n; s += w[k]; } }
      if (Math.abs(s - 1) > 0.01) badSum++;
      min = Math.min(min, w[ink]); mean += w[ink] / n;
    }
    for (let i = 0; i < v.data.length; i += 4) {
      const s = Math.hypot(v.data[i], v.data[i + 1]);
      if (!Number.isFinite(s)) nan++; else speed = Math.max(speed, s);
    }
    // 1st percentile of the current ink's share
    const hist = new Array(101).fill(0);
    for (let i = 0; i < n; i++) hist[Math.round(100 * Math.min(1, Math.max(0, ink < 4 ? a.data[i * 4 + ink] : b.data[i * 4 + ink - 4])))]++;
    let p1 = 0; for (let c = 0; p1 < 100 && c + hist[p1] < n * 0.01; p1++) c += hist[p1];
    return { nan, badSum, maxSpeed: speed, inkMean: mean, inkP1: p1 / 100, share };
  }

  return { device, errors, resize, reset, pourNext, setDigits, step, render, stats, size: () => size };
}
