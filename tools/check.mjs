// node tools/check.mjs [port]   Needs Chrome and a running server. About 20 s; the parts run at the same time.
import { spawn } from 'node:child_process'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { createClock, digitsOf, maskOf } from '../src/clock.js'; import { buildCavities } from '../src/sheet.js'; import { GRID, SHEET } from '../src/config.js';
const here = path.dirname(fileURLToPath(import.meta.url)), port = process.argv[2] || 8150; let bad = 0;
const ok = (name, pass, note = '') => { if (!pass) bad++; console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${note !== '' ? '  ' + note : ''}`); };

// --- clock, without a browser
const at = s => new Date('2026-01-01T' + s);
ok('digits', digitsOf(at('16:53'), true) === '1653' && digitsOf(at('16:53'), false) === ' 453' && digitsOf(at('00:07'), false) === '1207' && digitsOf(at('00:07'), true) === '0007');
{
  let ms = +at('16:53:10'); const c = createClock({ keep: false, h24: true }, () => new Date(ms)), shown = []; let was = false, dark = 0;
  for (let i = 0; i < 60 * 120; i++) { c.advance(1 / 60); ms += 1000 / 60; const on = c.pressure.some(p => p > 0); if (on && !was) shown.push(c.text + '@' + new Date(ms).getSeconds()); if (!on) dark++; was = on; }
  ok('shows every 30 s', shown.join() === '1653@10,1653@30,1654@0,1654@30,1655@0', shown.join(' ')); ok('blank most of the time', dark / 7200 > 0.6, (dark / 72).toFixed(0) + ' %');
}
{
  let now = at('09:59:58'); const c = createClock({ keep: true, h24: true }, () => now), old = maskOf('0959'), next = maskOf('1000'); let both = 0;
  for (let i = 0; i < 180; i++) c.advance(1 / 60); now = at('10:00:00');
  for (let i = 0; i < 240; i++) { c.advance(1 / 60); let a = 0, b = 0; c.pressure.forEach((p, k) => { if (old & ~next & 1 << k) a = Math.max(a, p); if (next & ~old & 1 << k) b = Math.max(b, p); }); both = Math.max(both, Math.min(a, b)); }
  ok('old and new digits do not overlap', both < 0.04 && c.pressure.every((p, k) => p === (next >> k & 1)), both.toFixed(3));
}
{ const { seg } = buildCavities(); const n = new Set(seg); ok('28 segments and the plate', n.size === 29); }

// --- the page
const page = (expr, size = '900x900') => new Promise(done => {
  const c = spawn('node', [path.join(here, 'shot.mjs'), `http://localhost:${port}/`, '--until', 'window.app', '--wait', '0', '--size', size, '--timeout', '80000', '--eval', `(async()=>{${lib};${expr}})()`]);
  let s = ''; c.stdout.on('data', d => s += d); c.stderr.on('data', d => s += d); c.on('close', () => { const i = s.search(/^[{[]\s*$/m); let r = null; try { r = JSON.parse(s.slice(i)); } catch {} done({ r, noise: r ? s.slice(0, i).trim() : s }); });
});
// brightness of the digit area, seen from the front; the same measure was taken from the video
const lib = `const cv=document.createElement('canvas');cv.width=240;cv.height=300;const g=cv.getContext('2d',{willReadFrequently:true}),src=document.getElementById('view');
 const look=()=>{const S=src.width;g.drawImage(src,S*.33,S*.28,S*.34,S*.44,0,0,240,300);const d=g.getImageData(0,0,240,300).data;return Float32Array.from({length:72000},(_,i)=>d[4*i+1])};
 const diff=(a,b)=>a.reduce((s,x,i)=>s+Math.abs(x-b[i]),0)/a.length;
 app.manual(true);app.camera.set({az:0,el:0.03});app.settings.keep=false;await app.run(25,1/30);app.redraw();app.tick(0);const flat=look();
 app.time('2026-01-01T08:28:03');const go=()=>{app.settings.keep=true};`;
const VIDEO = { sink: [[.1, .15], [.2, .35], [.3, .54], [.4, .68], [.5, .78], [.6, .85], [.8, .94], [1, .98]],
  release: [[.2, .87], [.4, .73], [.6, .62], [.75, .55], [.85, .40], [.95, .23], [1.05, .16], [1.2, .07], [1.5, 0]] };
const motion = page(`go();const up=[],down=[];for(let i=1;i<=240;i++){app.tick(1/60);if(i<=72||i==240)up.push(diff(look(),flat))}
 app.settings.keep=false;while(app.clock.mask)app.tick(1/60);for(let i=1;i<=110;i++){app.tick(1/60);down.push(diff(look(),flat))}
 await app.run(1);const h=await app.sheet.read(app.sheet.state[0]);return {up,down,left:h.reduce((a,x)=>Math.max(a,Math.abs(x)),0)}`);
const still = page(`go();await app.run(4);const h=await app.sheet.read(app.sheet.state[0]),f=app.sheet.floor;let over=0,max=0,nan=0,down=0,n=0;
 h.forEach((x,i)=>{if(!(x===x))nan++;max=Math.max(max,x);over=Math.max(over,x-f[i]);if(f[i]===${SHEET.cavity}){n++;if(x>f[i]-0.6)down++}});
 const colours={};for(const c of ['peacock','grey','red']){app.settings.colour=c;app.settings.keep=true;await app.run(3);app.redraw();app.tick(0);const on=look();
  app.settings.keep=false;await app.run(12,1/30);app.settings.keep=false;app.redraw();app.tick(0);const off=look();
  const s=Array.from(off).map((x,i)=>x-on[i]).sort((a,b)=>a-b);colours[c]={dark:s[Math.floor(s.length*.98)],light:-s[Math.floor(s.length*.02)]}}
 return {max,over,nan,floor:down/n,colours}`);
const [m, d] = await Promise.all([motion, still]);
for (const [n, p] of [['motion', m], ['stills', d]]) ok(`${n}: page runs without errors`, p.r && !p.r.error && !p.noise, p.noise || p.r?.error || '');
if (m.r?.up) {
  const full = m.r.up.at(-1), pick = (a, t) => a[Math.round(t * 60) - 1] / full;
  for (const [k, a] of [['sink', m.r.up], ['release', m.r.down]]) {
    const e = VIDEO[k].map(([t, v]) => pick(a, t) - v);
    ok(`${k} follows the video`, Math.max(...e.map(Math.abs)) < 0.1, VIDEO[k].map(([t, v]) => `${t}s ${pick(a, t).toFixed(2)}/${v}`).join('  '));
  }
  ok('sink never steps back', m.r.up.slice(0, 72).every((x, i, a) => !i || x > a[i - 1] - 0.05)); ok('flat afterwards', m.r.left < 0.01, m.r.left.toFixed(4) + ' mm');
}
if (d.r && !d.r.error) { ok('depth', d.r.max > SHEET.cavity * 0.98 && !d.r.nan, d.r.max.toFixed(2) + ' mm'); ok('stays in front of the plate', d.r.over < 1e-4); ok('lies on or near the cavity floors', d.r.floor > 0.6, (100 * d.r.floor).toFixed(0) + ' %'); }
for (const [n, c] of Object.entries(d.r?.colours ?? {})) ok(`${n} is readable`, c.dark > 25 && c.light > 8, `${c.dark} darker, ${c.light} lighter, of 255`);
console.log(bad ? `${bad} failed` : 'all passed'); process.exit(bad ? 1 : 0);
