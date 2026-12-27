// Films the free drops (src/drops.js) being made, merging, and the grid's own droplets splitting off, and measures how
// much what is drawn changes from one 60 Hz frame to the next.
//   node dev/film.mjs [look] [times] ['key=value&...']
// Every frame the drawn heights (the state texture the renderer reads) are read and kept; pictures are only made for the
// frames around an event. dev/out/film/<look>-{convert,merge,split}.png: one event per row, 24 frames at 60 Hz, 24 mm
// wide at 10 px/mm, the event at the 7th. A line `FILM {json}` with the largest changes per frame.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs'; import { serve } from '../tools/harness/server.mjs'; import { openApp, parseSet } from '../tools/harness/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), out = path.join(root, 'dev/out/film');
fs.mkdirSync(out, { recursive: true });
const [look = 'standard', times = '12:34,20:08,23:45,10:17,07:52,19:56', set = ''] = process.argv.slice(2);

const RUN = async (times) => {
  const { NX, NY, DX } = await import('/src/config.js'), D = app.solver.drops, dev = app.device, N = NX * NY;
  const PRE = 6, LEN = 24, RING = 40, PX = 10, MM = 24;
  const row = Math.ceil(NX * 8 / 256) * 256, rb = dev.createBuffer({ size: row * NY, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const ring = Array.from({ length: RING }, () => dev.createTexture({ size: [NX, NY], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }));
  const half = v => { const e = (v >> 10) & 31, m = v & 1023; return (v & 0x8000 ? -1 : 1) * (e ? (1 + m / 1024) * 2 ** (e - 15) : m / 16384); };
  const X = i => (i + 0.5 - NX / 2) * DX, Y = j => (NY / 2 - j - 0.5) * DX;
  const read = async f => {
    const enc = dev.createCommandEncoder();
    enc.copyTextureToTexture({ texture: app.solver.stateTexture }, { texture: ring[f % RING] }, [NX, NY]);
    enc.copyTextureToBuffer({ texture: app.solver.stateTexture }, { buffer: rb, bytesPerRow: row }, [NX, NY]);
    dev.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const u = new Uint16Array(rb.getMappedRange()), h = new Float32Array(N);
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const v = u[j * row / 2 + i * 4]; if (v > 0x2800) h[j * NX + i] = half(v); }
    rb.unmap(); return h;
  };
  // drawn bodies: cells over 0.15 mm, joined; area (mm^2), peak (mm), centre of the volume
  const bodies = h => {
    const label = new Int32Array(N), st = [], out = [];
    for (let k0 = 0; k0 < N; k0++) {
      if (label[k0] || !(h[k0] > 0.15)) continue;
      const id = out.length + 1; let n = 0, v = 0, x = 0, y = 0, peak = 0, pool = false; label[k0] = id; st.push(k0);
      while (st.length) {
        const k = st.pop(), i = k % NX, j = (k / NX) | 0, z = h[k]; n++; v += z; x += z * X(i); y += z * Y(j); if (z > peak) peak = z; if (j >= NY - 4) pool = true;
        for (const m of [i > 0 ? k - 1 : -1, i < NX - 1 ? k + 1 : -1, k - NX, k + NX]) if (m >= 0 && m < N && !label[m] && h[m] > 0.15) { label[m] = id; st.push(m); }
      }
      out.push({ area: n * DX * DX, vol: v * DX * DX, x: x / v, y: y / v, peak, pool });
    }
    return { label, out };
  };
  const bodyAt = (b, x, y) => {
    const i0 = Math.round(x / DX + NX / 2 - 0.5), j0 = Math.round(NY / 2 - y / DX - 0.5);
    for (let r = 0; r < 5; r++) for (let b_ = -r; b_ <= r; b_++) for (let a = -r; a <= r; a++) { const l = b.label[(j0 + b_) * NX + i0 + a]; if (l) return b.out[l - 1]; }
    return null;
  };
  const lost = [], frames = [], events = [], done = [], known = new Set(), merging = new Set(), ids = new Map();
  const picture = (f, x, y) => {
    const canvas = document.getElementById('view'), enc = dev.createCommandEncoder(), a = __ff.renderArgs;
    const cam = { yaw: 0, pitch: 0, fov: 26 * Math.PI / 180, dist: canvas.height / PX / 2 / Math.tan(13 * Math.PI / 180), target: [x, y, 0] };
    __ff.orig.render(enc, canvas.getContext('webgpu').getCurrentTexture().createView(), { ...a, stateTexture: ring[f % RING], camera: cam, still: false });
    dev.queue.submit([enc.finish()]);
    return canvas.toDataURL('image/png');
  };
  const ordinary = { area: [], peak: [], pos: [] }, stroke = { merge: [], calm: [] }, conv = { before: [], at: [], after: [] };
  let prev = null, f = 0;
  const delta = (a, b) => ({ area: Math.abs(a.area - b.area), peak: Math.abs(a.peak - b.peak), pos: Math.hypot(a.x - b.x, a.y - b.y) });
  for (const t of times) {
    app.setTime(t);
    for (let k = 0; k < 420; k++, f++) {
      await __ff.run(1);
      const h = await read(f), b = bodies(h), drops = D.list.map(d => ({ d, x: d.x, y: d.y, v: d.v, s: D.morph(d), giving: d.giving > 0 }));
      frames[f] = { h: null, b, drops }; frames[f].h = h; if (f >= RING) frames[f - RING] = null;
      for (const q of drops) {
        if (!known.has(q.d)) { known.add(q.d); ids.set(q.d, known.size); events.push({ kind: 'convert', f, x: q.x, y: q.y, v: q.v, d: q.d, t }); }
        if (q.giving && !merging.has(q.d)) { merging.add(q.d); events.push({ kind: 'merge', f, x: q.x, y: q.y, v: q.v, d: q.d, t }); }
      }
      if (prev) {
        // the grid's own droplets: how they change from frame to frame, and when one comes off a body
        for (const c of b.out) {
          if (c.pool || c.vol > 40 || drops.some(q => Math.hypot(q.x - c.x, q.y - c.y) < 4)) continue;
          const i = Math.round(c.x / DX + NX / 2 - 0.5), j = Math.round(NY / 2 - c.y / DX - 0.5), l = prev.b.label[j * NX + i];
          const p = l ? prev.b.out[l - 1] : null;
          if (p && p.vol < 1.4 * c.vol + 1 && Math.hypot(p.x - c.x, p.y - c.y) < 3) {
            const d = delta(c, p); if (d.pos > 0.05) for (const key in d) ordinary[key].push(d[key]);
          } else if (p && p.vol > 3 * c.vol && c.vol > 2 && !events.some(e => e.kind === 'split' && f - e.f < 30)) events.push({ kind: 'split', f, x: c.x, y: c.y, v: c.vol, t });
        }
      }
      prev = frames[f];
      // an event's frames are all there: measure it and take its pictures
      for (let n = events.length - 1; n >= 0; n--) {
        const e = events[n]; if (f < e.f + LEN - PRE - 1) continue;
        events.splice(n, 1);
        const from = Math.max(e.f - PRE, 0);
        let x = e.x, y = e.y;
        if (e.kind === 'convert') {
          let last = null;
          for (let g = from; g < from + LEN && frames[g]; g++) {
            const q = frames[g].drops.find(q => q.d === e.d);
            if (q?.giving) break;                              // (from here it is a merge)
            const c = bodyAt(frames[g].b, q ? q.x : last?.x ?? e.x, q ? q.y : last?.y ?? e.y);
            if (!c || c.pool || (last && c.vol > 1.5 * last.vol + 2)) { if (g <= e.f) lost.push({ g: g - e.f, v: +e.v.toFixed(1), c: c && [+c.vol.toFixed(1), c.pool], peak: +Math.max(...[...Array(25).keys()].map(n => frames[g].h[(Math.round(NY / 2 - e.y / DX - 0.5) + (n / 5 | 0) - 2) * NX + Math.round(e.x / DX + NX / 2 - 0.5) + n % 5 - 2])).toFixed(2) }); if (g >= e.f) break; last = null; continue; }
            if (last) conv[g < e.f ? 'before' : g === e.f ? 'at' : 'after'].push(delta(c, last));
            last = c;
          }
        }
        if (e.kind === 'merge') for (let g = from + 1; g < from + LEN && frames[g] && frames[g - 1]; g++) {
          // the largest change of height in a frame, in the body it flows into (cells already over 1 mm) outside the drop itself
          let m = 0; const i0 = Math.round(e.x / DX + NX / 2), j0 = Math.round(NY / 2 - e.y / DX), a = frames[g - 1].h, c = frames[g].h;
          const own = [frames[g - 1], frames[g]].map(q => q.drops.find(q => q.d === e.d)).filter(Boolean), R = 1.3 * Math.cbrt(e.v) + 0.8;
          for (let j = j0 - 16; j <= j0 + 16; j++) for (let i = i0 - 16; i <= i0 + 16; i++) {
            const k = j * NX + i; if (!(a[k] > 1) || own.some(q => Math.hypot(X(i) - q.x, Y(j) - q.y) < R)) continue;       // (not the drop itself)
            m = Math.max(m, Math.abs(c[k] - a[k]));
          }
          stroke[g < e.f ? 'calm' : 'merge'].push(m);
        }
        if (done.filter(d => d.kind === e.kind).length < 4) {
          const pics = [];
          for (let g = from; g < from + LEN; g++) pics.push(picture(g, x, y));
          done.push({ kind: e.kind, t: e.t, v: +e.v.toFixed(1), x: +x.toFixed(1), y: +y.toFixed(1), pics });
        }
      }
    }
  }
  const sheets = {};
  const load = async e => { e.pics = await Promise.all(e.pics.map(async u => createImageBitmap(await (await fetch(u)).blob(), (640 - MM * PX) / 2, (360 - MM * PX) / 2, MM * PX, MM * PX))); };
  for (const e of done) await load(e);
  for (const kind of ['convert', 'merge', 'split']) {
    const list = done.filter(d => d.kind === kind); if (!list.length) continue;
    const s = MM * PX, c = document.createElement('canvas'); c.width = 12 * (s + 2); c.height = list.length * 2 * (s + 2) + list.length * 8;
    const g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, c.width, c.height);
    list.forEach((e, n) => e.pics.forEach((p, k) => g.drawImage(p, (k % 12) * (s + 2), n * (2 * (s + 2) + 8) + ((k / 12) | 0) * (s + 2))));
    sheets[kind] = c.toDataURL('image/png');
  }
  const max = a => a.length ? +Math.max(...a).toFixed(3) : null, p99 = a => a.length ? +a.slice().sort((x, y) => x - y)[Math.floor(0.99 * (a.length - 1))].toFixed(3) : null;
  const col = (l, k) => l.map(q => q[k]);
  const sum = {
    conversions: D.stats.taken, merges: D.stats.returned,
    convert: Object.fromEntries(['before', 'at', 'after'].map(w => [w, { n: conv[w].length, area: max(col(conv[w], 'area')), peak: max(col(conv[w], 'peak')), pos: max(col(conv[w], 'pos')) }])),
    ordinary: { n: ordinary.pos.length, area: [p99(ordinary.area), max(ordinary.area)], peak: [p99(ordinary.peak), max(ordinary.peak)], pos: [p99(ordinary.pos), max(ordinary.pos)] },
    stroke: { calm: max(stroke.calm), merge: max(stroke.merge), calm99: p99(stroke.calm), merge99: p99(stroke.merge) },
  };
  return { sum, sheets, events: done.map(({ pics, ...e }) => e), raw: { conv, stroke }, lost };
};

const server = await serve(root, path.join(root, 'dev/snapshots')), cdp = await connect('film ' + look);
try {
  const page = await openApp(cdp, server, { set: { ...(look === 'standard' ? {} : { preset: look }), ...parseSet(set) }, time: '11:11', width: 640, height: 360 });
  await page.eval('__ff.settle({min: 3, max: 20})');
  const r = await page.eval(`(${RUN})(${JSON.stringify(times.split(','))})`);
  for (const [k, v] of Object.entries(r.sheets)) fs.writeFileSync(path.join(out, `${look}-${k}.png`), Buffer.from(v.split(',')[1], 'base64'));
  fs.writeFileSync(path.join(out, look + '.json'), JSON.stringify({ sum: r.sum, events: r.events, raw: r.raw }));
  console.log(`FILM ${JSON.stringify(r.sum)}`);
  console.log('lost', JSON.stringify(r.lost.slice(0, 12)));
  for (const e of r.events) console.log(JSON.stringify(e));
  if (page.problems.length) console.log('problems:', page.problems);
  await page.close();
} catch (e) { console.error(e.message); process.exitCode = 1; }
server.close(); cdp.close(); process.exit();
