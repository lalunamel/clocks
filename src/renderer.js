// Photoreal WebGPU renderer for the ferrofluid clock (see SPEC.md).
//   const r = await createRenderer(device, canvas, format)
//   r.resize(w, h)                      // backing-store pixels
//   r.render(encoder, targetView, {stateTexture, fieldBuffer, currents, camera:{yaw,pitch,dist,fov}, xray, time, quality, field,
//            scale, still})
//     quality: 2 all effects, 1 fewer reflection steps, 0 fewer still and no bloom
//     scale:   resolution of the picture as a share of the canvas's; under 1 it is enlarged here with a sharp filter
//     still:   nothing has moved for a while: successive frames are sampled at different places within the pixel and
//              averaged (supersampling over time). Any frame without it starts the average over.
//   r.pick(px, py, camera, z=0) -> {x,y} mm | null      (px,py in backing-store pixels, origin top left)
//   r.project(x, y, z, camera) -> {x,y} px | null      (the inverse of pick)
//   r.defaultCamera() / fitDistance(aspect, fov)
// camera: yaw>0 moves the eye right, pitch>0 up (radians); fov is vertical (radians, or degrees if > 3.2);
// dist is from the panel centre in mm (omitted/0 = fit the frame); optional target [x,y,z] moves the orbit centre.
import { NX, NY, DX, W, H, DEPTH, NMAG } from './config.js';
import { shapeWGSL, cullWGSL, geomWGSL, blurWGSL, shadeWGSL, postWGSL, presentWGSL, fieldWGSL, FIELD_PX } from './render/shaders.js';
import { createRoom } from './render/room.js';

export const DEFAULT_FOV = 26 * Math.PI / 180;
const MAX_SUB = 4, CELLS = (NX + 1) * (NY + 1);
const BORDER = 11.5, FRONT_Z = DEPTH + 4, BACK_Z = -34, NEAR = 20, FAR = 4000;

const rad = fov => !fov ? DEFAULT_FOV : fov > 3.2 ? fov * Math.PI / 180 : fov;

/** Camera distance at which the whole frame fits, for any aspect ratio (width/height). */
export function fitDistance(aspect, fov) {
  const t = Math.tan(rad(fov) / 2);
  const hw = W / 2 + BORDER, hh = H / 2 + BORDER;
  return FRONT_Z + Math.max(hh * 1.12 / t, hw * 1.05 / (t * aspect));
}

function basis(camera, aspect) {
  const yaw = camera?.yaw ?? 0, pitch = Math.max(-1.45, Math.min(1.45, camera?.pitch ?? 0));
  const fov = rad(camera?.fov), dist = camera?.dist > 0 ? camera.dist : fitDistance(aspect, fov);
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const back = [sy * cp, sp, cy * cp], right = [cy, 0, -sy], up = [-sy * sp, cp, -cy * sp];
  const tg = camera?.target ?? [0, 0, 0];
  return { eye: back.map((v, k) => v * dist + tg[k]), right, up, fwd: back.map(v => -v), tan: Math.tan(fov / 2), aspect };
}

// frame + tank walls: a profile (o = distance outside the window, z) swept round the rectangle with mitred corners
function frameMesh() {
  const profile = [];
  const seg = (a, b, na, nb = na) => profile.push([a, b, na, nb]);
  const arc = (co, cz, r, a0, a1, n) => {   // angle measured from +o towards +z
    for (let i = 0; i < n; i++) {
      const p = a0 + (a1 - a0) * i / n, q = a0 + (a1 - a0) * (i + 1) / n;
      seg([co + r * Math.cos(p), cz + r * Math.sin(p)], [co + r * Math.cos(q), cz + r * Math.sin(q)],
        [Math.cos(p), Math.sin(p)], [Math.cos(q), Math.sin(q)]);
    }
  };
  const inR = 0.9, outR = 2.0;
  // (from the back panel: a wall reaching behind it is cut off by a per-pixel discard, which leaves that edge jagged)
  seg([0, 0], [0, FRONT_Z - inR], [-1, 0]);                   // tank wall
  arc(inR, FRONT_Z - inR, inR, Math.PI, Math.PI / 2, 4);       // inner bevel
  seg([inR, FRONT_Z], [BORDER - outR, FRONT_Z], [0, 1]);       // face
  arc(BORDER - outR, FRONT_Z - outR, outR, Math.PI / 2, 0, 6); // outer bevel
  seg([BORDER, FRONT_Z - outR], [BORDER, BACK_Z], [1, 0]);     // outer side
  const verts = [];
  const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
  const sideN = [[0, 1], [1, 0], [0, -1], [-1, 0]];
  const pt = (c, o, z) => [c[0] * (W / 2 + o), c[1] * (H / 2 + o), z];
  for (let s = 0; s < 4; s++) {
    const a = corners[s], b = corners[(s + 1) % 4], n = sideN[s];
    for (const [p, q, np, nq] of profile) {
      const nA = [n[0] * np[0], n[1] * np[0], np[1]], nB = [n[0] * nq[0], n[1] * nq[0], nq[1]];
      const v = [[pt(a, ...p), nA], [pt(b, ...p), nA], [pt(b, ...q), nB], [pt(a, ...p), nA], [pt(b, ...q), nB], [pt(a, ...q), nB]];
      for (const [x, m] of v) verts.push(...x, ...m);
    }
  }
  return new Float32Array(verts);
}

export async function createRenderer(device, canvas, format) {
  const roomMade = createRoom(device);      // (compiles beside the rest)
  roomMade.catch(() => {});                 // (its failure is reported where it is awaited)
  const module = code => device.createShaderModule({ code });
  const [cullM, geomM, blurM, shadeM, postM, fieldM, presentM] = [cullWGSL, geomWGSL, blurWGSL, shadeWGSL, postWGSL, fieldWGSL, presentWGSL].map(module);
  const shapeM = shapeWGSL.map(module);
  for (const m of [...shapeM, cullM, geomM, blurM, shadeM, postM, fieldM, presentM]) {
    const info = await m.getCompilationInfo();
    const errs = info.messages.filter(x => x.type === 'error');
    if (errs.length) throw new Error('WGSL: ' + errs.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join('; '));
  }
  const T = GPUTextureUsage, B = GPUBufferUsage;
  const tex = (w, h, fmt, usage, samples = 1) => device.createTexture({ size: [w, h], format: fmt, usage, sampleCount: samples });
  const zmap = tex(NX, NY, 'r16float', T.TEXTURE_BINDING | T.RENDER_ATTACHMENT);
  const zb1 = tex(NX / 2, NY / 2, 'rgba16float', T.TEXTURE_BINDING | T.STORAGE_BINDING);
  const zb2 = tex(NX / 4, NY / 4, 'rgba16float', T.TEXTURE_BINDING | T.STORAGE_BINDING);
  const zb3 = tex(NX / 8, NY / 8, 'rgba16float', T.TEXTURE_BINDING | T.STORAGE_BINDING);
  const lin = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const ubuf = device.createBuffer({ size: 208, usage: B.UNIFORM | B.COPY_DST });
  const curBuf = device.createBuffer({ size: NMAG * 4, usage: B.STORAGE | B.COPY_DST });
  const postBuf = device.createBuffer({ size: 16, usage: B.UNIFORM | B.COPY_DST });

  const comp = m => device.createComputePipelineAsync({ layout: 'auto', compute: { module: m, entryPoint: 'main' } });
  const [cullP, blurP, ...shapeP] = await Promise.all([comp(cullM), comp(blurM), ...shapeM.map(comp)]);
  // the drawn height field (render/shaders.js, shapeWGSL) and its two intermediates
  const [shapeA, shapeB, shape] = [0, 1, 2].map(() => tex(NX, NY, 'rgba16float', T.TEXTURE_BINDING | T.STORAGE_BINDING));
  // wet-cell lists (all, and those in view) and their indirect draw arguments
  const allBuf = device.createBuffer({ size: CELLS * 4, usage: B.STORAGE });
  const visBuf = device.createBuffer({ size: CELLS * 4, usage: B.STORAGE });
  const argBuf = device.createBuffer({ size: 40, usage: B.STORAGE | B.INDIRECT | B.COPY_DST });
  const args = new Uint32Array(10);

  // shared explicit layout for the mesh pipelines
  const geomBGL = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
    { binding: 1, visibility: GPUShaderStage.VERTEX, texture: {} },
    { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
  ] });
  const geomLayout = device.createPipelineLayout({ bindGroupLayouts: [geomBGL] });
  const ms = { count: 4 };
  const depthState = { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' };
  const fluidP = await device.createRenderPipelineAsync({
    layout: geomLayout, multisample: ms, depthStencil: depthState, primitive: { cullMode: 'none' },
    vertex: { module: geomM, entryPoint: 'vs' }, fragment: { module: geomM, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
  });
  const frameP = await device.createRenderPipelineAsync({
    layout: geomLayout, multisample: ms, depthStencil: depthState, primitive: { cullMode: 'none' },
    vertex: { module: geomM, entryPoint: 'vsFrame', buffers: [{ arrayStride: 24, attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] }] },
    fragment: { module: geomM, entryPoint: 'fsFrame', targets: [{ format: 'rgba16float' }] },
  });
  const maxBlend = { color: { operation: 'max', srcFactor: 'one', dstFactor: 'one' }, alpha: { operation: 'max', srcFactor: 'one', dstFactor: 'one' } };
  const topP = await device.createRenderPipelineAsync({
    layout: geomLayout, primitive: { cullMode: 'none' },
    vertex: { module: geomM, entryPoint: 'vsTop' }, fragment: { module: geomM, entryPoint: 'fsTop', targets: [{ format: 'r16float', blend: maxBlend }] },
  });
  const full = (m, vs, fs, fmt, blend) => device.createRenderPipelineAsync({
    layout: 'auto', vertex: { module: m, entryPoint: vs }, fragment: { module: m, entryPoint: fs, targets: [{ format: fmt, blend }] } });
  const addBlend = { color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' }, alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one' } };
  // the finished picture is kept, so that still frames can be averaged into it: new = frame * w + old * (1 - w)
  const meanBlend = { color: { operation: 'add', srcFactor: 'constant', dstFactor: 'one-minus-constant' },
    alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'zero' } };
  const [shadeP, downP, upP, finalP, presentP] = await Promise.all([
    full(shadeM, 'vs', 'fs', 'rgba16float'), full(postM, 'vs', 'down', 'rgba16float'),
    full(postM, 'vs', 'up', 'rgba16float', addBlend), full(postM, 'vs', 'final_', 'rgba16float', meanBlend),
    full(presentM, 'vs', 'fs', format),
  ]);
  const presentBuf = device.createBuffer({ size: 16, usage: B.UNIFORM | B.COPY_DST });

  // the field view's picture of the back panel
  const fieldP = await full(fieldM, 'vs', 'fs', 'rgba16float');
  const fieldTex = tex(Math.round(W * FIELD_PX), Math.round(H * FIELD_PX), 'rgba16float', T.TEXTURE_BINDING | T.RENDER_ATTACHMENT);
  const fieldBGs = new WeakMap();
  let fieldKey = '', fieldAge = 9;

  const room = await roomMade;

  // one index buffer per subdivision level of a cell
  const grids = [];
  for (let n = 1; n <= MAX_SUB; n++) {
    const idx = new Uint16Array(n * n * 6);
    for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
      idx.set([a, c, b, b, c, d], k); k += 6;
    }
    const buffer = device.createBuffer({ size: idx.byteLength + 3 & ~3, usage: B.INDEX | B.COPY_DST });
    device.queue.writeBuffer(buffer, 0, new Uint16Array([...idx, ...(idx.length % 2 ? [0] : [])]));
    grids[n] = { buffer, count: idx.length };
  }
  const fm = frameMesh();
  const fbuf = device.createBuffer({ size: fm.byteLength, usage: B.VERTEX | B.COPY_DST });
  device.queue.writeBuffer(fbuf, 0, fm);

  const bind = (layout, res) => device.createBindGroup({ layout, entries: res.map((r, i) => r && ({ binding: i, resource: r.createView ? r.createView() : r })).filter(Boolean) });
  const blurBG = [[zmap, zb1], [zb1, zb2], [zb2, zb3]].map(([s, d]) => bind(blurP.getBindGroupLayout(0), [s, lin, d]));
  const cullBG = bind(cullP.getBindGroupLayout(0), [{ buffer: ubuf }, shape, { buffer: allBuf }, { buffer: visBuf }, { buffer: argBuf }]);
  const allBG = bind(geomBGL, [{ buffer: ubuf }, shape, { buffer: allBuf }]);
  const visBG = bind(geomBGL, [{ buffer: ubuf }, shape, { buffer: visBuf }]);
  const shadeBGs = new WeakMap(), stateBGs = new WeakMap();
  function shapeGroups(state) {
    let s = stateBGs.get(state);
    if (!s) stateBGs.set(state, s = [[state, shapeA], [shapeA, shapeB], [state, shapeB, shape]].map((r, k) => bind(shapeP[k].getBindGroupLayout(0), r)));
    return s;
  }

  let width = 0, height = 0, targets = null, samples = 0;
  // (two sizes are kept: the picture goes to full resolution when it comes to rest and back when something moves)
  let kept = [];
  const freeTargets = t => { for (const x of t.all) x.destroy(); };
  function destroyTargets() { kept.forEach(freeTargets); kept = []; targets = null; }
  function useTargets(w, h) {
    if (targets?.w === w && targets.h === h) return;
    targets = kept.find(t => t.w === w && t.h === h) ?? makeTargets(w, h);
    kept = [targets, ...kept.filter(t => t !== targets)];
    kept.splice(2).forEach(freeTargets);
    samples = 0;
  }
  function makeTargets(w, h) {
    const RT = T.RENDER_ATTACHMENT | T.TEXTURE_BINDING;
    const g = tex(w, h, 'rgba16float', RT, 4), d = tex(w, h, 'depth32float', RT, 4), hdr = tex(w, h, 'rgba16float', RT);
    const mips = [];
    for (let k = 1; k <= 5; k++) mips.push(tex(Math.max(1, w >> k), Math.max(1, h >> k), 'rgba16float', RT));
    const chain = [hdr, ...mips];
    const downBG = mips.map((_, k) => bind(downP.getBindGroupLayout(0), [chain[k], lin]));
    const upBG = mips.slice(1).map(m => bind(upP.getBindGroupLayout(0), [m, lin]));
    const finalBG = bind(finalP.getBindGroupLayout(0), [hdr, lin, mips[0], { buffer: postBuf }]);
    const ldr = tex(w, h, 'rgba16float', RT);
    const presentBG = bind(presentP.getBindGroupLayout(0), [ldr, lin, { buffer: presentBuf }]);
    return { w, h, g, d, hdr, ldr, mips, downBG, upBG, finalBG, presentBG, all: [g, d, hdr, ldr, ...mips] };
  }
  const halton = (i, b) => { let f = 1, r = 0; for (; i > 0; i = (i / b) | 0) { f /= b; r += f * (i % b); } return r; };

  const u = new Float32Array(52);
  const cur = new Float32Array(NMAG);

  function writeUniforms(cam, o, w, h, jx, jy) {
    const { eye, right, up, fwd, tan, aspect } = cam;
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const sx = 1 / (tan * aspect), sy = 1 / tan, za = FAR / (FAR - NEAR), zb = -NEAR * za;
    // column-major viewProj, depth 0..1
    u.set([
      right[0] * sx, up[0] * sy, fwd[0] * za, fwd[0],
      right[1] * sx, up[1] * sy, fwd[1] * za, fwd[1],
      right[2] * sx, up[2] * sy, fwd[2] * za, fwd[2],
      -dot(right, eye) * sx, -dot(up, eye) * sy, -dot(fwd, eye) * za + zb, -dot(fwd, eye),
    ], 0);
    // shift the whole picture by (jx, jy) in normalised device coordinates
    for (let c = 0; c < 4; c++) { u[c * 4] += jx * u[c * 4 + 3]; u[c * 4 + 1] += jy * u[c * 4 + 3]; }
    u.set([...eye, o.time ?? 0], 16);
    u.set([...right.map(v => v * tan * aspect), 0], 20);
    u.set([...up.map(v => v * tan), 0], 24);
    u.set([...fwd, 0], 28);
    u.set([w, h, 1 / w, 1 / h], 32);
    u.set([Math.max(0, Math.min(1, o.xray ?? 0)), o.quality ?? 2, NEAR, FAR], 36);
    // subdivide wet cells to about 2.5 px per triangle edge at the panel
    const pxPerCell = DX * h / (2 * tan * Math.max(1, Math.hypot(...eye) - 4));
    const sub = Math.max((o.quality ?? 2) < 1.5 ? 1 : 2, Math.min(MAX_SUB, Math.round(pxPerCell / 2.5)));
    u.set([sub, jx, jy, 0], 40);
    const f = o.fieldBuffer && o.field;       // field view: {intensity (0 = off), muR, Ms, sigma, drhog}
    u.set(f && f.intensity > 0 ? [f.intensity, 3 * (f.muR - 1) / f.Ms, f.Ms, 2 / (4e-7 * Math.PI) * (1 + 1 / f.muR)] : [0, 0, 0, 0], 44);
    u.set(f && f.intensity > 0 ? [f.sigma, f.drhog, 0, 0] : [0, 0, 0, 0], 48);
    device.queue.writeBuffer(ubuf, 0, u);
    return sub;
  }

  function pass(encoder, view, pipeline, bg, load = 'clear') {
    const p = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: load, storeOp: 'store' }] });
    p.setPipeline(pipeline); p.setBindGroup(0, bg); p.draw(3); p.end();
  }

  const api = {
    resize(w, h) { width = Math.max(1, Math.round(w)); height = Math.max(1, Math.round(h)); },

    render(encoder, targetView, o) {
      if (!width) api.resize(canvas.width, canvas.height);
      const q = o.quality ?? 2;
      const scale = Math.max(0.25, Math.min(1, o.scale ?? 1));
      const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
      useTargets(w, h);
      if (!o.still) samples = 0;
      const n = samples, s = n % 16;       // the first sample of an average is the pixel's centre
      const jx = s ? (halton(s, 2) - 0.5) * 2 / w : 0, jy = s ? (halton(s, 3) - 0.5) * 2 / h : 0;
      if (o.still) samples++;
      const sub = writeUniforms(basis(o.camera, width / height), o, w, h, jx, jy);
      if (o.currents) { cur.set(o.currents.subarray ? o.currents.subarray(0, NMAG) : o.currents); device.queue.writeBuffer(curBuf, 0, cur); }
      device.queue.writeBuffer(postBuf, 0, new Float32Array([q < 0.5 ? 0 : 0.012, 0, format.endsWith('-srgb') ? 0 : 1, 0]));
      device.queue.writeBuffer(presentBuf, 0, new Float32Array([(o.time ?? 0) % 64, w === width && h === height ? 0 : 1, 1 / width, 1 / height]));

      // redraw the field picture when it is out of date (o.fieldVersion changes with the field), at most every other frame
      fieldAge++;
      if (u[44] > 0) {
        const key = `${o.fieldVersion}|${u.subarray(44, 52).join()}`;
        if ((key !== fieldKey && fieldAge > 1) || o.fieldVersion === undefined) {
          let bg = fieldBGs.get(o.fieldBuffer);
          if (!bg) fieldBGs.set(o.fieldBuffer, bg = bind(fieldP.getBindGroupLayout(0), [{ buffer: ubuf }, { buffer: o.fieldBuffer }]));
          pass(encoder, fieldTex.createView(), fieldP, bg);
          fieldKey = key; fieldAge = 0;
        }
      } else fieldKey = '';

      const sg = shapeGroups(o.stateTexture);
      let shadeBG = shadeBGs.get(targets);
      // zb3 is the widest blur, used for large soft occlusion
      if (!shadeBG) shadeBGs.set(targets, shadeBG = bind(shadeP.getBindGroupLayout(0),
        [{ buffer: ubuf }, targets.g, targets.d, shape, room.view, room.sampler, zmap, zb1, zb3, lin, { buffer: curBuf }, fieldTex]));
      args.set([grids[1].count, 0, 0, 0, 0, grids[sub].count, 0, 0, 0, 0]);
      device.queue.writeBuffer(argBuf, 0, args);
      let c = encoder.beginComputePass();
      shapeP.forEach((p, k) => { c.setPipeline(p); c.setBindGroup(0, sg[k]); c.dispatchWorkgroups(Math.ceil(NX / 8), Math.ceil(NY / 8)); });
      c.setPipeline(cullP); c.setBindGroup(0, cullBG); c.dispatchWorkgroups(Math.ceil((NX + 1) / 8), Math.ceil((NY + 1) / 8)); c.end();

      const top = encoder.beginRenderPass({ colorAttachments: [{ view: zmap.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
      top.setPipeline(topP); top.setBindGroup(0, allBG); top.setIndexBuffer(grids[1].buffer, 'uint16'); top.drawIndexedIndirect(argBuf, 0); top.end();

      c = encoder.beginComputePass();
      c.setPipeline(blurP);
      [[NX / 2, NY / 2], [NX / 4, NY / 4], [NX / 8, NY / 8]].forEach(([x, y], k) => {
        c.setBindGroup(0, blurBG[k]); c.dispatchWorkgroups(Math.ceil(x / 8), Math.ceil(y / 8));
      });
      c.end();

      const g = encoder.beginRenderPass({
        colorAttachments: [{ view: targets.g.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [-1, 0, 0, 0] }],
        depthStencilAttachment: { view: targets.d.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
      });
      g.setBindGroup(0, visBG);
      g.setPipeline(frameP); g.setVertexBuffer(0, fbuf); g.draw(fm.length / 6);
      g.setPipeline(fluidP); g.setIndexBuffer(grids[sub].buffer, 'uint16'); g.drawIndexedIndirect(argBuf, 20);
      g.end();

      pass(encoder, targets.hdr.createView(), shadeP, shadeBG);
      const m = targets.mips;
      if (q >= 0.5) {
        m.forEach((t, k) => pass(encoder, t.createView(), downP, targets.downBG[k]));
        for (let k = m.length - 2; k >= 0; k--) pass(encoder, m[k].createView(), upP, targets.upBG[k], 'load');
      }
      // a plain average of the first 16 samples, then a running one, which lets slow creeping show
      const weight = Math.max(1 / (n + 1), 1 / 16);
      const fin = encoder.beginRenderPass({ colorAttachments: [{ view: targets.ldr.createView(), loadOp: weight < 1 ? 'load' : 'clear', storeOp: 'store' }] });
      fin.setPipeline(finalP); fin.setBindGroup(0, targets.finalBG); fin.setBlendConstant([weight, weight, weight, weight]); fin.draw(3); fin.end();
      pass(encoder, targetView, presentP, targets.presentBG);
    },
    /** size of the picture last rendered, before any enlarging */
    get pictureSize() { return targets ? [targets.w, targets.h] : [width, height]; },

    /** Screen pixel -> point on the plane z (default the rear panel). Null if the ray misses it. */
    pick(px, py, camera, z = 0) {
      const w = width || canvas.width, h = height || canvas.height;
      const { eye, right, up, fwd, tan, aspect } = basis(camera, w / h);
      const nx = (px / w * 2 - 1) * tan * aspect, ny = (1 - py / h * 2) * tan;
      const d = [0, 1, 2].map(k => fwd[k] + right[k] * nx + up[k] * ny);
      const t = (z - eye[2]) / d[2];
      return t > 0 ? { x: eye[0] + d[0] * t, y: eye[1] + d[1] * t } : null;
    },

    /** Point in mm -> screen pixel. Null if it is behind the eye. */
    project(x, y, z, camera) {
      const w = width || canvas.width, h = height || canvas.height;
      const { eye, right, up, fwd, tan, aspect } = basis(camera, w / h);
      const v = [x - eye[0], y - eye[1], z - eye[2]], dot = a => a[0] * v[0] + a[1] * v[1] + a[2] * v[2];
      const f = dot(fwd);
      return f > 0 ? { x: (dot(right) / (f * tan * aspect) + 1) / 2 * w, y: (1 - dot(up) / (f * tan)) / 2 * h } : null;
    },

    fitDistance: (fov, aspect) => fitDistance(aspect ?? (width || canvas.width) / (height || canvas.height), fov),
    defaultCamera(aspect) {
      return { yaw: 0, pitch: 0.06, fov: DEFAULT_FOV, dist: fitDistance(aspect ?? (width || canvas.width) / (height || canvas.height), DEFAULT_FOV) };
    },
    destroy() { destroyTargets(); for (const t of [room.texture, fieldTex, zmap, zb1, zb2, zb3, shapeA, shapeB, shape]) t.destroy(); for (const b of [ubuf, curBuf, postBuf, presentBuf, allBuf, visBuf, argBuf, fbuf, ...grids.slice(1).map(g => g.buffer)]) b.destroy(); },
  };
  return api;
}
