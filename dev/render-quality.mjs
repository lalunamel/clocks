// The picture against a supersampled reference, from one frozen state (a settled 12:34 snapshot), on a 2x display:
//   node dev/render-quality.mjs [zoom]     -> dev/out/quality-zoomN.png and, per variant, error and GPU ms
// reference: rendered at twice the display's resolution, 16 samples, averaged down. old: what the canvas of the previous
// ladder held (at most 3.6 Mpx), stretched by the browser. moving: the rungs of Auto now. still: the refined picture.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { connect } from '../tools/harness/daemon-client.mjs';
import { serve } from '../tools/harness/server.mjs';
import { openSettled } from '../tools/harness/snapshot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const zoom = +(process.argv[2] ?? 1), CW = +(process.argv[3] ?? 1440), CH = +(process.argv[4] ?? 900);
const cdp = await connect('render-quality'), server = await serve(root, path.join(root, 'dev/snapshots'));
try {
  const { page } = await openSettled(cdp, server, root, {});
  const r = await page.eval(`(async (cw, ch, zoom) => {
    const canvas = document.getElementById('view'), W = cw * 2, H = ch * 2;
    const keep = __ff.renderArgs;
    app.renderer.resize(W, H); canvas.width = W; canvas.height = H;
    const base = { ...keep, camera: { ...keep.camera, zoom: 1, target: [0, 0, 0], yaw: 0, pitch: 0.06 } };
    base.camera.dist = app.renderer.fitDistance(base.camera.fov, cw / ch) / zoom;
    if (zoom > 1) base.camera.target = [-134.4 + 40 / zoom * 3, 67.2 - 25 / zoom * 3, 0];
    const draw = (args, n) => { for (let k = 0; k < n; k++) { const enc = app.device.createCommandEncoder();
      __ff.orig.render(enc, canvas.getContext('webgpu').getCurrentTexture().createView(), args); app.device.queue.submit([enc.finish()]); } };
    const shot = async (w, h, args, n = 1) => {
      canvas.width = w; canvas.height = h; app.renderer.resize(w, h);
      draw({ ...args, still: false }, 1); draw(args, n);
      const url = canvas.toDataURL('image/png'); const img = new Image(); img.src = url; await img.decode();
      const out = new OffscreenCanvas(W, H), g = out.getContext('2d'); g.imageSmoothingQuality = w > W ? 'high' : 'low'; g.drawImage(img, 0, 0, W, H);
      return g.getImageData(0, 0, W, H);
    };
    const time = async args => { await app.device.queue.onSubmittedWorkDone(); draw(args, 2); await app.device.queue.onSubmittedWorkDone();
      const t = performance.now(); draw(args, 12); await app.device.queue.onSubmittedWorkDone(); return (performance.now() - t) / 12; };
    const ref = await shot(W * 2, H * 2, { ...base, quality: 2, scale: 1, still: true }, 15);
    const s36 = Math.min(1, Math.sqrt(3.6e6 / (W * H)));
    const variants = [
      ['old level 0', Math.round(W * s36), Math.round(H * s36), { quality: 2, scale: 1 }],
      ['old level 3 (1x)', cw, ch, { quality: 1, scale: 1 }],
      ['moving 1.0', W, H, { quality: 2, scale: 1 }], ['moving 0.85', W, H, { quality: 2, scale: 0.85 }],
      ['moving 0.75', W, H, { quality: 1, scale: 0.75 }], ['still (16)', W, H, { quality: 2, scale: 1, still: true }],
    ];
    const lum = (d, k) => (d[k] * 2 + d[k + 1] * 5 + d[k + 2]) / 8;
    const edge = new Uint8Array(W * H); let ne = 0;
    for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) { const k = (y * W + x) * 4;
      if (Math.abs(lum(ref.data, k) - lum(ref.data, k + 4)) + Math.abs(lum(ref.data, k) - lum(ref.data, k + W * 4)) > 24) { edge[y * W + x] = 1; ne++; } }
    const err = d => { let a = 0, e = 0; for (let p = 0; p < W * H; p++) { const k = p * 4; let q = 0; for (let c = 0; c < 3; c++) q += (d.data[k + c] - ref.data[k + c]) ** 2 / 3; a += q; if (edge[p]) e += q; }
      return [Math.sqrt(a / (W * H)), Math.sqrt(e / ne)]; };
    // crops: the frame's inner top left corner (or the middle of a zoomed view)
    const p = app.renderer.project(-134.4, 67.2, 6, base.camera), k = W / canvas.width;
    const cx = Math.max(0, Math.min(W - 160, Math.round(p.x * k - 50))), cy = Math.max(0, Math.min(H - 110, Math.round(p.y * k - 45)));
    const fluid = [Math.round(W * (zoom > 1 ? 0.55 : 0.17)), Math.round(H * (zoom > 1 ? 0.55 : 0.33))];
    const all = [['reference', ref]], info = [];
    for (const [name, w, h, o] of variants) {
      const img = await shot(w, h, { ...base, still: false, ...o }, o.still ? 15 : 1);
      const [a, e] = err(img), ms = await time({ ...base, still: false, ...o });
      info.push(name.padEnd(18) + ' ' + w + 'x' + h + (o.scale < 1 ? ' x' + o.scale : '') + '  rms ' + a.toFixed(2) + '  rms on edges ' + e.toFixed(2) + '  render ' + ms.toFixed(1) + ' ms');
      all.push([name + '  ' + e.toFixed(1), img]);
    }
    const cv = document.createElement('canvas'); cv.width = all.length * 484; cv.height = 2 * 360; const g = cv.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height); g.imageSmoothingEnabled = false;
    for (let i = 0; i < all.length; i++) {
      const full = new OffscreenCanvas(W, H); full.getContext('2d').putImageData(all[i][1], 0, 0);
      g.drawImage(full, cx, cy, 120, 85, i * 484, 0, 480, 340); g.drawImage(full, fluid[0], fluid[1], 120, 85, i * 484, 360, 480, 340);
      g.fillStyle = '#ff0'; g.font = '18px sans-serif'; g.fillText(all[i][0], i * 484 + 6, 356);
    }
    __ff.renderArgs = keep;
    return { info, png: cv.toDataURL('image/png') };
  })(${CW}, ${CH}, ${zoom})`);
  console.log(`${CW}x${CH} css at 2x, zoom ${zoom}: error against the reference, 0-255\n  ` + r.info.join('\n  '));
  fs.mkdirSync(path.join(root, 'dev/out'), { recursive: true });
  fs.writeFileSync(path.join(root, `dev/out/quality-zoom${zoom}.png`), Buffer.from(r.png.split(',')[1], 'base64'));
  if (page.problems.length) console.log('problems:', page.problems.slice(0, 5));
  await page.close();
} catch (e) { console.error(e.message); process.exitCode = 1; }
server.close(); cdp.close(); process.exit();
