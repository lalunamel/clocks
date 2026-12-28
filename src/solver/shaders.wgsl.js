// WGSL for the ferrofluid solver. Internal units are SI (h in metres). Texel (i,j): j=0 is the top row, v is +j (downward).
import { NX, NY, DEPTH, COLS, ROWS, PITCH, SCALE, POLE_Z_NOM, POLE_BACK_NOM } from '../config.js';
import { RECT } from '../magnets.js';
export const COARSE = 4, CNX = NX / COARSE, CNY = NY / COARSE;
export const ZS = [0, 2, 4, 7]; // mm: heights at which the applied field is sampled, then fitted by a cubic in h

export const UNIFORMS = ['nx','ny','dx','dt', 'rho','sigma','drhog','selfK', 'hstar','contactC','glassH','glassA',
  'drag0','filmNu','nu','umax', 'satK','mref','Ms','lang', 'w1','w2','w3','w4', 'w5','wlap','H0','handS', 'handX','handY','linear','fluxDt', 'deepH','invMb2','kap','s0', 'mb','contactM','indLo','indHi', 'glassZ','hsDrag', 'backK','alt','allAwake', 'restN','restEps','restBig','restLearn','stir','peek'];

const U = `struct U { ${UNIFORMS.map(n => n + ':f32').join(', ')} };
@group(0) @binding(0) var<uniform> u: U;
const MU0 = 1.2566371e-6;`;

const clampFn = `fn cl(p: vec2i) -> vec2i { return clamp(p, vec2i(0), vec2i(i32(u.nx)-1, i32(u.ny)-1)); }`;

const langevin = `
fn langM(H: f32) -> f32 { let x = u.lang*H; if (x < 0.1) { return u.Ms*(x/3.0 - x*x*x/45.0); } return u.Ms*(1.0/tanh(min(x,20.0)) - 1.0/x); }
fn langP(H: f32) -> f32 { let x = u.lang*H; var l: f32; if (x < 0.1) { l = x*x/6.0 - x*x*x*x/180.0; } else { l = x + log(1.0 - exp(-2.0*x)) - log(2.0*x); } return MU0*u.Ms/u.lang*l; }`;

// cubic in z=h[mm], linear beyond 8 mm
const poly = `
fn poly(c: vec4f, hm: f32) -> f32 {
  let z = min(hm, 8.0); var r = c.x + z*(c.y + z*(c.z + z*c.w));
  if (hm > 8.0) { r += (hm - 8.0)*min(c.y + 16.0*c.z + 192.0*c.w, 0.0); }
  return r;
}`;

// ---------------- applied field ----------------
const f = v => Number.isInteger(v) ? v.toFixed(1) : String(v);
// Two versions: round poles look up a radial table of (Hr, Hz), rectangular ones a table of (Hx, Hy, Hz) over one quadrant.
// Currents are never negative; the polarity of a magnet (checkerboard) is applied here, as the sign of its charge.
const discLookup = `@group(0) @binding(1) var<storage,read> disc: array<vec2f>;   // (Hr,Hz) of unit pole, r 0..48 step .5, d 1..40 step .5
fn discAt(r: f32, d: f32) -> vec2f {
  let fr = clamp(r*2.0, 0.0, 95.999); let fd = clamp((d-1.0)*2.0, 0.0, 77.999);
  let ir = u32(fr); let id = u32(fd); let t = vec2f(fr - f32(ir), fd - f32(id)); let k = id*97u + ir;
  return mix(mix(disc[k], disc[k+1u], t.x), mix(disc[k+97u], disc[k+98u], t.x), t.y);
}`;
const rectLookup = `@group(0) @binding(4) var<storage,read> rect: array<vec4f>;  // x, y 0..45 step ${RECT.step}, d 1..40 step ${RECT.step}
fn rectAt(p: vec2f, d: f32) -> vec3f {
  let q = vec3f(abs(p.x), abs(p.y), d - 1.0)/${RECT.step};
  let c = clamp(q, vec3f(0.0), vec3f(${RECT.n - 1.001}, ${RECT.n - 1.001}, ${RECT.nd - 1.001}));
  let i = vec3u(c); let t = c - vec3f(i); let k = (i.z*${RECT.n}u + i.y)*${RECT.n}u + i.x;
  let ny = ${RECT.n}u; let nz = ${RECT.n * RECT.n}u;
  let lo = mix(mix(rect[k], rect[k+1u], t.x), mix(rect[k+ny], rect[k+ny+1u], t.x), t.y);
  let hi = mix(mix(rect[k+nz], rect[k+nz+1u], t.x), mix(rect[k+nz+ny], rect[k+nz+ny+1u], t.x), t.y);
  return mix(lo, hi, t.z).xyz * vec3f(sign(p.x), sign(p.y), 1.0);
}`;
// 'plain' is the shader of the default magnets and is kept word for word (the GPU compiler's arithmetic depends on it);
// 'other' round poles add polarity and a missing back pole, 'rect' is the rectangular table.
const coarse = (isRect, other) => `${U}
@group(0) @binding(2) var<storage,read> cur: array<f32>;
@group(0) @binding(3) var<storage,read_write> H: array<vec4f>;
${discLookup}
${isRect ? rectLookup : ''}
const ZS = array<f32,4>(${ZS.map(z => z.toFixed(1)).join(',')});
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= ${CNX}u || g.y >= ${CNY}u) { return; }
  let dxm = u.dx*1000.0;
  let pos = vec2f((f32(g.x)*${COARSE}.0 + ${COARSE / 2}.0 - u.nx*0.5)*dxm, (u.ny*0.5 - (f32(g.y)*${COARSE}.0 + ${COARSE / 2}.0))*dxm);
  var acc: array<vec3f,4>;
  let cc = i32(round(pos.x/${f(PITCH)} + ${f((COLS - 1) / 2)})); let rc = i32(round(${f((ROWS - 1) / 2)} - pos.y/${f(PITCH)}));
  for (var r = max(rc-3, 0); r <= min(rc+3, ${ROWS - 1}); r++) {
    for (var c = max(cc-3, 0); c <= min(cc+3, ${COLS - 1}); c++) {
      ${other ? 'var' : 'let'} I = cur[r*${COLS} + c]; if (I == 0.0) { continue; }
      ${other ? 'if (u.alt > 0.5 && ((r + c) & 1) == 1) { I = -I; }' : ''}
      let d = pos - vec2f((f32(c)-${f((COLS - 1) / 2)})*${f(PITCH)}, (${f((ROWS - 1) / 2)}-f32(r))*${f(PITCH)});
      let rr = length(d); let fade = 1.0 - smoothstep(${f(30 * SCALE)}, ${f(42 * SCALE)}, rr); if (fade <= 0.0) { continue; }
      ${isRect ? '' : 'let dir = d/max(rr, 1e-4);'}
      for (var k = 0; k < 4; k++) {
        // the 14 mm magnet seen at distances divided by SCALE
        let zs = ZS[k]/${f(SCALE)};
        ${isRect ? `let q = d/${f(SCALE)};
        let a = rectAt(q, zs + ${f(-POLE_Z_NOM)}); let b = rectAt(q, zs + ${f(-POLE_Z_NOM + POLE_BACK_NOM)});
        acc[k] += (a - b*u.backK)*(I*fade*u.H0);` : `let rs = rr/${f(SCALE)};
        let a = discAt(rs, zs + ${f(-POLE_Z_NOM)}); let b = discAt(rs, zs + ${f(-POLE_Z_NOM + POLE_BACK_NOM)});
        let v = (a - ${other ? 'b*u.backK' : 'b'})*(I*fade*u.H0);
        acc[k] += vec3f(dir*v.x, v.y);`}
      }
    }
  }
  if (u.handS != 0.0) {
    let d = pos - vec2f(u.handX, u.handY); let rr = length(d); let dir = d/max(rr, 1e-4);
    for (var k = 0; k < 4; k++) {
      // strength>0: magnet held in front of the glass (pole at z=D+4); <0: behind (z=-6)
      let front = u.handS > 0.0;
      let dist = select(ZS[k] + 6.0, ${(DEPTH + 4).toFixed(2)} - ZS[k], front);
      // (the hand magnet keeps the style's round pole whatever the grid's magnets are)
      let v = (discAt(rr, dist) - discAt(rr, dist + 25.0))*(abs(u.handS)*u.H0*2.0);
      acc[k] += vec3f(dir*v.x, select(v.y, -v.y, front));
    }
  }
  for (var k = 0u; k < 4u; k++) { H[(g.y*${CNX}u + g.x)*4u + k] = vec4f(acc[k], length(acc[k])); }
}`;
export const fieldCoarse = coarse(false, false), fieldCoarseOther = coarse(false, true), fieldCoarseRect = coarse(true, true);

// Vandermonde inverse for the 4 sample heights, computed in JS and baked in
function invV() {
  const A = ZS.map((z, i) => [1, z, z * z, z * z * z, ...[0, 1, 2, 3].map(j => +(i === j))]);
  for (let c = 0; c < 4; c++) { const p = A[c][c]; A[c] = A[c].map(v => v / p); for (let r = 0; r < 4; r++) if (r !== c) { const f = A[r][c]; A[r] = A[r].map((v, k) => v - f * A[c][k]); } }
  return A.map(r => r.slice(4)); // coef[i] = sum_j inv[i][j]*sample[j]
}
const IV = invV();
const fit = (name) => IV.map(r => r.map((v, j) => `(${v.toFixed(10)})*${name}[${j}]`).join(' + ')).join(',\n      ');

export const fieldCoef = `${U}${langevin}
@group(0) @binding(1) var<storage,read> H: array<vec4f>;
@group(0) @binding(2) var<storage,read_write> C: array<vec4f>;  // per node: Pcoef, Mcoef, tilt
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= ${CNX}u || g.y >= ${CNY}u) { return; }
  let n = g.y*${CNX}u + g.x;
  var P: array<f32,4>; var M: array<f32,4>;
  for (var k = 0u; k < 4u; k++) { let m = H[n*4u+k].w; P[k] = langP(m); M[k] = langM(m); }
  C[n*3u] = vec4f(${fit('P')});
  C[n*3u+1u] = vec4f(${fit('M')});
  let v = 0.5*(H[n*4u+1u] + H[n*4u+2u]);   // z = 3 mm
  var t = vec2f(v.x, v.y)/max(abs(v.z), 1.0);
  t *= smoothstep(600.0, 4000.0, v.w);
  let l = length(t); if (l > 1.2) { t *= 1.2/l; }
  C[n*3u+2u] = vec4f(t, 0.0, 0.0);
}`;

// For other magnets: where poles of both signs are about, spikes lean with the sign of Hz, and stand straight where it
// crosses zero. (Only the drawn lean differs.)
export const fieldCoefSigned = fieldCoef.replace('var t = vec2f(v.x, v.y)/max(abs(v.z), 1.0);', 'var t = vec2f(v.x, v.y)*v.z/max(v.z*v.z + 0.04*v.w*v.w, 1.0);');

export const fieldFull = `${U}
@group(0) @binding(1) var<storage,read> C: array<vec4f>;
@group(0) @binding(2) var oP: texture_storage_2d<rgba32float,write>;
@group(0) @binding(3) var oM: texture_storage_2d<rgba32float,write>;
fn bs(t: f32) -> vec4f { let t2 = t*t; let t3 = t2*t; return vec4f(1.0-3.0*t+3.0*t2-t3, 4.0-6.0*t2+3.0*t3, 1.0+3.0*t+3.0*t2-3.0*t3, t3)/6.0; }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let x = (f32(g.x)+0.5)/${COARSE}.0 - 0.5; let y = (f32(g.y)+0.5)/${COARSE}.0 - 0.5;
  let ix = i32(floor(x)); let iy = i32(floor(y)); let wx = bs(x - f32(ix)); let wy = bs(y - f32(iy));
  var P = vec4f(0.0); var M = vec4f(0.0);
  for (var b = 0; b < 4; b++) { for (var a = 0; a < 4; a++) {
    let n = clamp(iy+b-1, 0, ${CNY - 1})*${CNX} + clamp(ix+a-1, 0, ${CNX - 1});
    let w = wx[a]*wy[b]; P += w*C[n*3]; M += w*C[n*3+1];
  } }
  textureStore(oP, vec2i(g.xy), P); textureStore(oM, vec2i(g.xy), M);
}`;


// ---------------- active tiles (8x8 cells = one workgroup) ----------------
// Most of the panel is dry precursor film, which cannot move. Only tiles with mobile fluid, dilated by one tile, are processed.
export const TX = NX / 8, TY = NY / 8;
const sparse = (b) => `@group(0) @binding(${b}) var<storage,read> tiles: array<u32>;
fn cellOf(w: vec3u, l: vec3u) -> vec2i { let t = tiles[w.x]; return vec2i(vec2u(t % ${TX}u, t / ${TX}u)*8u + l.xy); }`;
const SPARSE_MAIN = `@compute @workgroup_size(8,8) fn main(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_id) lid: vec3u) {
  let p = cellOf(wid, lid);`;

// flags: 1 = wet; 2,4,8,16 = wet within MARGIN cells of the left, right, top, bottom edge (only then is that neighbour woken)
const MARGIN = 4;
// ---- resting tiles (SPEC.md, "Resting") ----
// Per tile, calm = self-field intervals gone by since it last moved. Height alone tells: resting fluid keeps currents
// along its contact lines that move nothing. Contact lines also breathe (tens of um, a second or two), so for the first
// restLearn intervals after it moved a tile's cells each take note of the range of heights they pass through; from then
// on it moves when a cell goes restEps beyond that range (creep, levelling, anything arriving). A range wider than
// restBig is no breathing: the tile has not stopped.
// A body of fluid rests only as a whole: tiles are linked where fluid touches their shared edge, and a group of linked
// tiles is simulated while any of them, or a tile next to one, has been calm for fewer than restN. So no face between a
// resting tile and a simulated one has fluid on either side: it would carry nothing anyway.
export const classify = `${U}
const LINK = 4.0e-5;
@group(0) @binding(1) var S: texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> flags: array<u32>;
@group(0) @binding(3) var<storage,read_write> calm: array<u32>;
@group(0) @binding(4) var<storage,read_write> range_: array<vec2f>;  // per cell: the lowest and highest it was while the tile learnt
var<workgroup> wet: atomic<u32>;
var<workgroup> off: atomic<u32>;
var<workgroup> was: u32;       // the tile's calm as it was
var<workgroup> anew: u32;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32, @builtin(local_invocation_id) l: vec3u) {
  let t = w.y*${TX}u + w.x;
  if (li == 0u) { was = calm[t]; }
  let c0 = workgroupUniformLoad(&was);
  let h = textureLoad(S, vec2i(g.xy), 0).x; let k = g.y*u32(u.nx) + g.x;
  if (h - u.hstar > 1.0e-5) {   // under 10 um the film is held by drag and wetting; it keeps its volume and wakes when fluid comes near
    var b = 1u;
    if (l.x < ${MARGIN}u) { b |= 2u; } if (l.x >= ${8 - MARGIN}u) { b |= 4u; }
    if (l.y < ${MARGIN}u) { b |= 8u; } if (l.y >= ${8 - MARGIN}u) { b |= 16u; }
    if (h - u.hstar > LINK) {      // deep enough to carry anything across an edge: left, right, top, bottom
      if (l.x == 0u) { b |= 32u; } if (l.x == 7u) { b |= 64u; }
      if (l.y == 0u) { b |= 128u; } if (l.y == 7u) { b |= 256u; }
    }
    atomicOr(&wet, b);
  }
  var m = range_[k];
  if (u.restN > 0.5) {          // (with resting off nothing is noted: switching it on wakes every tile first)
    if (c0 < u32(u.restLearn)) {
      if (u.peek < 0.5) { m = vec2f(min(m.x, h), max(m.y, h)); }    // (diagnostics look without counting: peek)
      if (m.y - m.x > u.restBig) { atomicOr(&off, 1u); }
    } else if (h > m.y + u.restEps || h < m.x - u.restEps) { atomicOr(&off, 1u); }
  }
  workgroupBarrier();
  if (li == 0u) {
    flags[t] = atomicLoad(&wet);
    var c = c0;
    if (u.stir > 0.5 || atomicLoad(&off) != 0u) { c = 0u; } else if (u.peek < 0.5) { c = min(c + 1u, 1000000u); }
    calm[t] = c; anew = select(0u, 1u, c == 0u);
  }
  if (workgroupUniformLoad(&anew) == 1u) { m = vec2f(h); }
  range_[k] = m;
}`;

// Coils: a changed current stirs every tile its field reaches (beyond the fade of the coarse field there is none; the
// margin covers the tile's size and the spline that spreads the coarse grid). latch then keeps the current it was.
const COILS = `
@group(0) @binding(1) var<storage,read> cur: array<f32>;
@group(0) @binding(2) var<storage,read_write> was: array<f32>;`;
const changed = i => `abs(cur[${i}] - was[${i}]) > 1.0e-3`;
export const stir = `${U}${COILS}
@group(0) @binding(3) var<storage,read_write> calm: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let t = g.x; if (t >= ${TX * TY}u) { return; }
  let dxm = u.dx*1000.0;
  let pos = vec2f((f32(t % ${TX}u)*8.0 + 4.0 - u.nx*0.5)*dxm, (u.ny*0.5 - (f32(t / ${TX}u)*8.0 + 4.0))*dxm);
  for (var i = 0u; i < ${COLS * ROWS}u; i++) {
    if (${changed('i')}) {
      let m = vec2f((f32(i % ${COLS}u) - ${f((COLS - 1) / 2)})*${f(PITCH)}, (${f((ROWS - 1) / 2)} - f32(i / ${COLS}u))*${f(PITCH)});
      if (distance(pos, m) < ${f(42 * SCALE + 6)}) { calm[t] = 0u; return; }
    }
  }
}`;
export const latch = `${COILS}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = g.x; if (i >= ${COLS * ROWS}u) { return; }
  if (${changed('i')}) { was[i] = cur[i]; }
}`;

export const argsReset = `
@group(0) @binding(0) var<storage,read_write> args: array<u32>;
@compute @workgroup_size(1) fn main() { for (var i = 0u; i < 9u; i++) { args[i] = select(1u, 0u, i % 3u == 0u); } args[9] = 0u; }`;

export const compact = `${U}
@group(0) @binding(1) var<storage,read> flags: array<u32>;
@group(0) @binding(2) var<storage,read_write> prev: array<u32>;
@group(0) @binding(3) var<storage,read_write> list: array<u32>;
@group(0) @binding(4) var<storage,read_write> dead: array<u32>;
@group(0) @binding(5) var<storage,read_write> args: array<atomic<u32>>;
@group(0) @binding(6) var<storage,read> calm: array<u32>;
@group(0) @binding(7) var<storage,read> group_: array<u32>;       // of the interval before
@group(0) @binding(8) var<storage,read_write> next: array<u32>;
// The calm of the group a tile is in: the least of its own surroundings' and of what its linked neighbours had an interval
// ago, plus that interval. It travels a tile per interval (0.4 m/s), far faster than any fluid.
fn calmOf(c: vec2i) -> u32 {
  var g = 1000000u;
  for (var y = max(c.y - 1, 0); y <= min(c.y + 1, ${TY - 1}); y++) {
    for (var x = max(c.x - 1, 0); x <= min(c.x + 1, ${TX - 1}); x++) { g = min(g, calm[y*${TX} + x]); }
  }
  let t = c.y*${TX} + c.x; let f = flags[t];
  if (c.x > 0 && ((f & 32u) | (flags[t - 1] & 64u)) != 0u) { g = min(g, group_[t - 1] + 1u); }
  if (c.x < ${TX - 1} && ((f & 64u) | (flags[t + 1] & 32u)) != 0u) { g = min(g, group_[t + 1] + 1u); }
  if (c.y > 0 && ((f & 128u) | (flags[t - ${TX}] & 256u)) != 0u) { g = min(g, group_[t - ${TX}] + 1u); }
  if (c.y < ${TY - 1} && ((f & 256u) | (flags[t + ${TX}] & 128u)) != 0u) { g = min(g, group_[t + ${TX}] + 1u); }
  return g;
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let t = g.x; if (t >= ${TX * TY}u) { return; }
  let c = vec2i(i32(t % ${TX}u), i32(t / ${TX}u));
  var a = select(0u, 1u, u.linear > 0.5 || u.allAwake > 0.5);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let q = c + vec2i(x, y); if (q.x < 0 || q.y < 0 || q.x >= ${TX} || q.y >= ${TY}) { continue; }
      var need = 1u;
      if (x < 0) { need |= 4u; } if (x > 0) { need |= 2u; } if (y < 0) { need |= 16u; } if (y > 0) { need |= 8u; }
      if ((flags[q.y*${TX} + q.x] & need) == need) { a = 1u; }
    }
  }
  var group = 1000000u;
  if (a != 0u) {
    group = calmOf(c);
    if (u.restN > 0.5 && u.linear < 0.5 && u.allAwake < 0.5 && group >= u32(u.restN)) { a = 0u; atomicAdd(&args[9], 1u); }
  }
  next[t] = group;
  if (a != 0u) { list[atomicAdd(&args[0], 1u)] = t; }
  else if (prev[t] != 0u) { dead[atomicAdd(&args[3], 1u)] = t; }
  prev[t] = a;
}`;

export const keepGroups = `
@group(0) @binding(0) var<storage,read> next: array<u32>;
@group(0) @binding(1) var<storage,read_write> group_: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { if (g.x < ${TX * TY}u) { group_[g.x] = next[g.x]; } }`;

// half-grid tiles (2x2 fine tiles) for the mid-range field
export const compactCoarse = `
@group(0) @binding(0) var<storage,read> prev: array<u32>;
@group(0) @binding(1) var<storage,read_write> list: array<u32>;
@group(0) @binding(2) var<storage,read_write> args: array<atomic<u32>>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let t = g.x; if (t >= ${TX * TY / 4}u) { return; }
  let c = 2u*(t / ${TX / 2}u)*${TX}u + 2u*(t % ${TX / 2}u);
  if ((prev[c] | prev[c+1u] | prev[c+${TX}u] | prev[c+${TX + 1}u]) != 0u) { list[atomicAdd(&args[6], 1u)] = t; }
}`;

// a tile that goes to sleep must hold the same state in both ping-pong buffers
export const retire = `${sparse(2)}
@group(0) @binding(0) var S: texture_2d<f32>;
@group(0) @binding(1) var o: texture_storage_2d<rgba32float,write>;
${SPARSE_MAIN}
  textureStore(o, p, textureLoad(S, p, 0));
}`;

// ---------------- surface charge f = M(h) (h - h*) and df/dh ----------------
export const fpass = `${U}
@group(0) @binding(1) var S: texture_2d<f32>;
@group(0) @binding(2) var Mc: texture_2d<f32>;
@group(0) @binding(3) var oF: texture_storage_2d<rg32float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let p = vec2i(g.xy);
  let h = textureLoad(S, p, 0).x; let c = textureLoad(Mc, p, 0); let z = h*1000.0; let zc = min(z, 8.0);
  var M = c.x + zc*(c.y + zc*(c.z + zc*c.w));
  var dM = c.y + zc*(2.0*c.z + zc*3.0*c.w);
  if (z > 8.0) { dM = min(c.y + 16.0*c.z + 192.0*c.w, 0.0); M += (z - 8.0)*dM; }
  if (M <= 0.0) { M = 0.0; dM = 0.0; }
  let m = max(h - u.hstar, 0.0);
  textureStore(oF, p, vec4f(M*m, M + 1000.0*dM*m, 0.0, 0.0));
}`;

// ---------------- pyramid. down is exactly the transpose (/4) of the quadratic B-spline up, so every |k| level is symmetric ----
// The 6 x 6 taps of the 64 cells of a workgroup overlap: their 20 x 20 window is loaded once and summed along x, then
// along y (6 loads to a cell instead of 36, several times as fast).
export const down = `
@group(0) @binding(0) var S: texture_2d<f32>;
@group(0) @binding(1) var o: texture_storage_2d<r32float,write>;
var<workgroup> fw: array<f32, 400>;   // the window of S
var<workgroup> hw: array<f32, 160>;   // its 20 rows summed along x, 8 to a row
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_id) lid: vec3u, @builtin(local_invocation_index) li: u32) {
  let n = vec2i(textureDimensions(S)); let org = 2*(vec2i(g.xy) - vec2i(lid.xy)) - 2;
  for (var k = li; k < 400u; k += 64u) {
    let q = org + vec2i(i32(k % 20u), i32(k / 20u));
    var v = 0.0; if (all(q >= vec2i(0)) && all(q < n)) { v = textureLoad(S, q, 0).x; }
    fw[k] = v;
  }
  workgroupBarrier();
  for (var k = li; k < 160u; k += 64u) {
    let c = (k / 8u)*20u + 2u*(k % 8u);
    hw[k] = (fw[c] + fw[c+5u]) + 9.0*(fw[c+1u] + fw[c+4u]) + 22.0*(fw[c+2u] + fw[c+3u]);
  }
  workgroupBarrier();
  let c = lid.y*16u + lid.x;
  let s = (hw[c] + hw[c+40u]) + 9.0*(hw[c+8u] + hw[c+32u]) + 22.0*(hw[c+16u] + hw[c+24u]);
  let m = textureDimensions(o); if (g.x >= m.x || g.y >= m.y) { return; }
  textureStore(o, vec2i(g.xy), vec4f(s/4096.0, 0.0, 0.0, 0.0));
}`;

const upFn = `
fn up(T: texture_2d<f32>, p: vec2i) -> f32 {
  let x = (vec2f(p) + 0.5)*0.5 - 0.5; let i = vec2i(floor(x + 0.5)); let t = x - vec2f(i); let n = vec2i(textureDimensions(T));
  var wx = vec3f(0.5*(0.5-t.x)*(0.5-t.x), 0.75-t.x*t.x, 0.5*(0.5+t.x)*(0.5+t.x));
  var wy = vec3f(0.5*(0.5-t.y)*(0.5-t.y), 0.75-t.y*t.y, 0.5*(0.5+t.y)*(0.5+t.y));
  var s = 0.0;
  for (var b = 0; b < 3; b++) { for (var a = 0; a < 3; a++) {
    let q = i + vec2i(a-1,b-1);
    if (all(q >= vec2i(0)) && all(q < n)) { s += wx[a]*wy[b]*textureLoad(T, q, 0).x; }
  } }
  return s;
}`;

// far part of |k| = sum_l w_l (I - G_l); collapsed coarse to fine: V_l = w_l D_l + up V_(l+1)
export const collapse = (w, hasCoarse) => `${upFn}
@group(0) @binding(0) var D: texture_2d<f32>;
@group(0) @binding(1) var o: texture_storage_2d<r32float,write>;
${hasCoarse ? '@group(0) @binding(2) var V: texture_2d<f32>;' : ''}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let m = textureDimensions(o); if (g.x >= m.x || g.y >= m.y) { return; }
  let p = vec2i(g.xy);
  textureStore(o, p, vec4f(${w.toFixed(6)}*textureLoad(D, p, 0).x${hasCoarse ? ' + up(V, p)' : ''}, 0.0, 0.0, 0.0));
}`;

// ---------------- self-field ----------------
// |k| = near (fine grid, r < 4 cells, nonlinear) + mid (half grid, r < 10 cells, nonlinear) + far (pyramid, linear), windows
// summing to one and fitted together: within 0.2 % for wavelengths 5..60 cells. The half grid is reached through D (the
// pyramid filter) and left through up = 4 D^T, so every piece is the exact gradient of an energy.
// The induced-magnetisation term lives entirely on the half grid (it must be band-limited anyway).
export const NEAR = { r: 5, r0: 2.5, lap: 0.27266 };
export const MID = { r: 6, r0: 7 };                    // r in half-grid cells, r0 (inner edge of the outer window) in cells
export const FARW = [0, 0, 0.03417, 0.03694, 0.02563, 0.02509];   // pyramid levels 1..6
export const BAND = { r: 3, r0: 1, lap: 0.11377, w: [0.36599, 0.18756, 0.08851, 0.03936, 0.04423] };  // |k| on the half grid
const ss = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const win = (r, a, b) => 1 - ss((r - a) / (b - a));
// [i, j, weight (1/cell of that grid), 1/r^2 (r in fine cells)]
function stencil(R, weight, unit = 1) {
  const out = [];
  for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) {
    const r = Math.hypot(i, j); if (!r || r >= R) continue;
    const c = weight(r, i, j); if (c) out.push([i, j, c, 1 / (r * r * unit * unit)]);
  }
  return out;
}
const lap = (w, i, j) => Math.abs(i) <= 1 && Math.abs(j) <= 1 ? w * (i && j ? 1 / 6 : 2 / 3) : 0;
const nearSt = stencil(NEAR.r, (r, i, j) => win(r, NEAR.r0, NEAR.r) / (2 * Math.PI * r ** 3) + lap(NEAR.lap, i, j));
// coarse cell area is 4 fine cells; r is in fine cells
const midSt = stencil(MID.r, r => 4 * (win(2 * r, MID.r0, 2 * MID.r) - win(2 * r, NEAR.r0, NEAR.r)) / (2 * Math.PI * (2 * r) ** 3), 2);
const bandSt = stencil(BAND.r, (r, i, j) => win(r, BAND.r0, BAND.r) / (2 * Math.PI * r ** 3) + lap(BAND.lap, i, j));
const sum = a => a.reduce((x, y) => x + y, 0);
const load = (tex, halo) => `let side = ${8 + 2 * halo}u;
  let n = vec2i(textureDimensions(${tex})); let org = p - vec2i(lid.xy) - ${halo};
  for (var k = lid.y*8u + lid.x; k < side*side; k += 64u) {
    let q = org + vec2i(i32(k % side), i32(k / side));
    var v = 0.0; if (all(q >= vec2i(0)) && all(q < n)) { v = textureLoad(${tex}, q, 0).x; }
    fw[k] = v;
  }
  workgroupBarrier();
  let c = i32((lid.y + ${halo}u)*side + lid.x + ${halo}u);`;
const at = (halo, i, j) => `fw[c + (${j * (8 + 2 * halo) + i})]`;
const fwDecl = halo => `var<workgroup> fw: array<f32, ${(8 + 2 * halo) ** 2}>;`;
// sparse over the half-grid tile list (stored after the fine list)
const coarseSparse = b => `@group(0) @binding(${b}) var<storage,read> tiles: array<u32>;
fn cellOf(w: vec3u, l: vec3u) -> vec2i { let t = tiles[w.x]; return vec2i(vec2u(t % ${TX / 2}u, t / ${TX / 2}u)*8u + l.xy); }`;

// half grid, pass 1: mid-range self-field (nonlinear) and the source q = psi'(a), a = |k| zeta, of the induced term
export const midField = `${U}${upFn}${coarseSparse(6)}
@group(0) @binding(1) var D1: texture_2d<f32>;
@group(0) @binding(2) var VB: texture_2d<f32>;    // far part of the half-grid |k| of D1
@group(0) @binding(3) var oM: texture_storage_2d<rg32float,write>;   // (mid |k| f, energy densities)
@group(0) @binding(4) var oQ: texture_storage_2d<r32float,write>;
@group(0) @binding(5) var Y: texture_2d<f32>;
@group(0) @binding(7) var Mc: texture_2d<f32>;    // applied magnetisation at the glass, c.x
${fwDecl(MID.r)}
${SPARSE_MAIN}
  ${load('D1', MID.r)}
  let f = fw[c]; let dx = u.dx; let kq = select(u.invMb2, 0.0, u.linear > 0.5);
  var L = 0.0; var e = 0.0; var d = 0.0; var t = 0.0; var B = 0.0;
  ${midSt.map(([i, j, w, ir2]) => `d = f - ${at(MID.r, i, j)}; t = inverseSqrt(1.0 + d*d*kq*${ir2.toFixed(8)}); L += ${w.toFixed(8)}*d*t*t*t; e += ${w.toFixed(8)}*d*d*t*t/(1.0+t);`).join('\n  ')}
  ${bandSt.map(([i, j, w]) => `B += ${w.toFixed(8)}*(f - ${at(MID.r, i, j)});`).join('\n  ')}
  let a = (B + ${sum(BAND.w).toFixed(6)}*f - up(VB, p))/(2.0*dx)/u.mb;
  // psi is convex (one-sided): the term only ever destabilises tips, so evaluating it every few substeps cannot pump ripples
  let ap = max(a, 0.0); let r = sqrt(u.s0); var psi = u.s0*(ap - r*atan(ap/r));
  // only where a coil holds the fluid near saturation: in a weak far field the term would freeze trailing columns into
  // needles. It depends on position alone, so E3 = -kap sum g psi stays an energy.
  let g_ = smoothstep(u.indLo, u.indHi, textureLoad(Mc, p*2, 0).x/u.Ms);
  psi *= g_;
  textureStore(oQ, p, vec4f(g_*ap*ap/(1.0 + ap*ap/u.s0), 0.0, 0.0, 0.0));
  // mid |k| f minus the fine-level far part (both live on this grid); -(mu0 muF/4) e is the energy per fine cell
  textureStore(oM, p, vec4f(L/dx - textureLoad(Y, p, 0).x/dx, -0.5*u.selfK*e/dx - u.kap*psi, 0.0, 0.0));
}`;

// ---------------- ?feedback=far: the saturated kernel beyond the mid range (SPEC.md, "Steep surfaces") ----------------
// The far part of |k| is linear in the height difference D. The surface charge's exact kernel is D/(r^2+D^2)^1.5, as used
// inside the mid window; this adds what is missing from there to FARC.r cells, on the quarter grid:
// sum w (D t^3 - D), and its energy. It is cubic in D for small D, so onset and wavelength are untouched.
export const FARC = { r: 48, r0: 36 };      // fine cells
const farSt = stencil(FARC.r / 4, (r) => 16 * (1 - win(4 * r, MID.r0, 2 * MID.r)) * win(4 * r, FARC.r0, FARC.r) / (2 * Math.PI * (4 * r) ** 3), 4);
const FH = FARC.r / 4;
export const farCorr = `${U}
@group(0) @binding(1) var D2: texture_2d<f32>;      // surface charge on the quarter grid
@group(0) @binding(2) var o: texture_storage_2d<rg32float,write>;
${fwDecl(FH)}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_id) lid: vec3u) {
  let p = vec2i(g.xy);
  ${load('D2', FH)}
  let f = fw[c]; let kq = select(u.invMb2, 0.0, u.linear > 0.5);
  var L = 0.0; var e = 0.0; var d = 0.0; var t = 0.0;
  ${farSt.map(([i, j, w, ir2]) => `d = f - ${at(FH, i, j)}; t = inverseSqrt(1.0 + d*d*kq*${ir2.toFixed(8)}); L += ${w.toFixed(10)}*d*(t*t*t - 1.0); e += ${w.toFixed(10)}*d*d*(t*t/(1.0+t) - 0.5);`).join('\n  ')}
  textureStore(o, p, vec4f(L, e, 0.0, 0.0));
}`;
// the mid pass, taking that in: up from the quarter grid here, and on to the fine grid with the rest of it
export const midFieldFar = midField
  .replace('var<workgroup> fw', `@group(0) @binding(8) var Cq: texture_2d<f32>;
fn up2(p: vec2i) -> vec2f {
  let x = (vec2f(p) + 0.5)*0.5 - 0.5; let i = vec2i(floor(x + 0.5)); let t = x - vec2f(i); let n = vec2i(textureDimensions(Cq));
  var wx = vec3f(0.5*(0.5-t.x)*(0.5-t.x), 0.75-t.x*t.x, 0.5*(0.5+t.x)*(0.5+t.x));
  var wy = vec3f(0.5*(0.5-t.y)*(0.5-t.y), 0.75-t.y*t.y, 0.5*(0.5+t.y)*(0.5+t.y));
  var s = vec2f(0.0);
  for (var b = 0; b < 3; b++) { for (var a = 0; a < 3; a++) {
    let q = i + vec2i(a-1,b-1);
    if (all(q >= vec2i(0)) && all(q < n)) { s += wx[a]*wy[b]*textureLoad(Cq, q, 0).xy; }
  } }
  return s;
}
var<workgroup> fw`)
  .replace('let a = (B + ', 'let far = up2(p); L += far.x; e += far.y;\n  let a = (B + ');

// half grid, pass 2: |k| q, which completes the exact gradient of E3 = -kap sum psi(|k| zeta). This is the hexagon-selecting
// part of the second-order theory for a permeable fluid (induced magnetisation): without it the model is symmetric under
// peaks <-> troughs and forms ridges and holes instead of spikes.
export const bandField = `${U}${upFn}${coarseSparse(4)}
@group(0) @binding(1) var Q: texture_2d<f32>;
@group(0) @binding(2) var VB: texture_2d<f32>;
@group(0) @binding(3) var o: texture_storage_2d<r32float,write>;
${fwDecl(BAND.r)}
${SPARSE_MAIN}
  ${load('Q', BAND.r)}
  let q0 = fw[c]; var L = 0.0;
  ${bandSt.map(([i, j, w]) => `L += ${w.toFixed(8)}*(q0 - ${at(BAND.r, i, j)});`).join('\n  ')}
  textureStore(o, p, vec4f((L + ${sum(BAND.w).toFixed(6)}*q0 - up(VB, p))/(2.0*u.dx), 0.0, 0.0, 0.0));
}`;

// fine grid: near field, and everything gathered into the pressure contribution. The energy density (Lf.y) is read by the
// energy() diagnostic alone, and working it out beside the force made this pass, the dearest of the self-field, six times
// as slow (M1): so only selfFieldE, which energy() runs, has it.
const selfFieldOf = energy => `${U}${upFn}${sparse(5)}
@group(0) @binding(1) var F: texture_2d<f32>;
@group(0) @binding(2) var M: texture_2d<f32>;
@group(0) @binding(3) var o: texture_storage_2d<rg32float,write>;
@group(0) @binding(4) var AQ: texture_2d<f32>;
${fwDecl(NEAR.r)}
${SPARSE_MAIN}
  ${load('F', NEAR.r)}
  let f = fw[c]; let dfdh = textureLoad(F, p, 0).y;
  let kq = select(u.invMb2, 0.0, u.linear > 0.5);
  var L = 0.0; var e = 0.0; var d = 0.0; var t = 0.0;
  ${nearSt.map(([i, j, w, ir2]) => `d = f - ${at(NEAR.r, i, j)}; t = inverseSqrt(1.0 + d*d*kq*${ir2.toFixed(8)}); L += ${w.toFixed(8)}*d*t*t*t;${energy ? ` e += ${w.toFixed(8)}*d*d*t*t/(1.0+t);` : ''}`).join('\n  ')}
  let w0 = ${sum(FARW).toFixed(6)};
  let Lf = (L + w0*f)/u.dx + up(M, p);
  if (u.linear > 0.5) { textureStore(o, p, vec4f(Lf, 0.0, 0.0, 0.0)); return; }
  ${energy ? 'let en = textureLoad(M, p/2, 0).y - 0.5*u.selfK*(e + w0*f*f)/u.dx;' : 'let en = 0.0;'}
  textureStore(o, p, vec4f(dfdh*(u.selfK*Lf + u.kap/u.mb*up(AQ, p)), en, 0.0, 0.0));
}`;
export const selfField = selfFieldOf(false), selfFieldE = selfFieldOf(true);

// ---------------- pressure = dE/dh of surface, gravity, applied field, contact line, glass, self-field ----------------
export const pressure = `${U}${clampFn}${poly}${sparse(5)}
@group(0) @binding(1) var S: texture_2d<f32>;
@group(0) @binding(2) var Lf: texture_2d<f32>;
@group(0) @binding(3) var Pc: texture_2d<f32>;
@group(0) @binding(4) var oP: texture_storage_2d<r32float,write>;
// one of the four 2x2 blocks around the node: b, c axial neighbours, d diagonal. Area energy sqrt(1+|grad h|^2),
// with |grad h|^2 = 2/3 axial + 1/3 diagonal differences (isotropic, penalises the checkerboard).
fn blk(a: f32, b: f32, c: f32, d: f32, i2: f32) -> f32 {
  let A = 0.5*((b-a)*(b-a) + (d-c)*(d-c) + (c-a)*(c-a) + (d-b)*(d-b));
  let D = 0.5*((d-a)*(d-a) + (c-b)*(c-b));
  let s = sqrt(1.0 + (2.0*A + D)*i2/3.0);
  return (2.0*((a-b) + (a-c)) + (a-d))/(3.0*s);
}
${SPARSE_MAIN}
  let dx = u.dx; let i2 = 1.0/(dx*dx);
  let h  = textureLoad(S, p, 0).x;
  let hE = textureLoad(S, cl(p+vec2i(1,0)),0).x;  let hW = textureLoad(S, cl(p+vec2i(-1,0)),0).x;
  let hS = textureLoad(S, cl(p+vec2i(0,1)),0).x;  let hN = textureLoad(S, cl(p+vec2i(0,-1)),0).x;
  let hSE = textureLoad(S, cl(p+vec2i(1,1)),0).x; let hSW = textureLoad(S, cl(p+vec2i(-1,1)),0).x;
  let hNE = textureLoad(S, cl(p+vec2i(1,-1)),0).x; let hNW = textureLoad(S, cl(p+vec2i(-1,-1)),0).x;
  let cap = 0.5*u.sigma*i2*(blk(h,hE,hS,hSE,i2) + blk(h,hW,hS,hSW,i2) + blk(h,hE,hN,hNE,i2) + blk(h,hW,hN,hNW,i2));
  let y = (u.ny*0.5 - (f32(p.y)+0.5))*dx;
  // disjoining pressure of the non-wetted glass: films thinner than a drop are pushed back into it
  let x = max(h - u.hstar, 0.0)/u.contactM;
  let e = max(h - u.glassH, 0.0)*1000.0;
  let P = u.drhog*y - poly(textureLoad(Pc, p, 0), h*1000.0) - textureLoad(Lf, p, 0).x + cap + u.contactC*x*exp(1.0 - x) + u.glassA*e*e;
  textureStore(oP, p, vec4f(P, 0.0, 0.0, 0.0));
}`;

// ---------------- the wetted floor (SPEC.md, "Contact line"; ?wetting=old leaves it out) ----------------
// The glass along the bottom of a real tank has stood under the pool for years and stays wet. Within `band` mm of the floor
// (fading over its upper half) the energy of wetting a unit of glass goes from the clock's S = sigma (1 - cos theta) to
// -k S, and the range of the disjoining pressure from contactM to `range`. There the pool's edge finds no barrier, is drawn
// over bare glass and leaves a layer behind when pulled from. Both energies keep their gradient: (S, range) depend only on
// the height of the cell above the floor. `o` = {band (mm), k, range (m)}, written into the shader.
const floorFn = o => `fn floorAt(j: i32) -> vec2f {   // (energy of wetting per area over contactC e contactM, range)
  let up = (u.ny - f32(j) - 0.5)*u.dx*1000.0;
  let w = 1.0 - smoothstep(${(o.band / 2).toFixed(4)}, ${o.band.toFixed(4)}, up);
  return vec2f(mix(1.0, ${(-o.k).toFixed(6)}, w), mix(u.contactM, ${o.range.toExponential(6)}, w));
}
`;
const put = (code, was, is) => { if (!code.includes(was)) throw new Error('shader text changed: ' + was); return code.replace(was, is); };
export const pressureWet = o => put(put(put(pressure,
  '// one of the four 2x2 blocks', floorFn(o) + '// one of the four 2x2 blocks'),
  'let x = max(h - u.hstar, 0.0)/u.contactM;', `let fl = floorAt(p.y); let x = max(h - u.hstar, 0.0)/fl.y;`),
  'u.contactC*x*exp(1.0 - x)', 'u.contactC*(fl.x*u.contactM/fl.y)*x*exp(1.0 - x)');

// diagnostic: the free energy (J) per row, whose gradient is the pressure above, plus the kinetic energy
export const energy = `${U}${clampFn}
@group(0) @binding(1) var S: texture_2d<f32>;
@group(0) @binding(2) var Lf: texture_2d<f32>;
@group(0) @binding(3) var Pc: texture_2d<f32>;
@group(0) @binding(4) var<storage,read> active_: array<u32>;
@group(0) @binding(5) var<storage,read_write> r: array<vec4f>;
fn intP(c: vec4f, z: f32) -> f32 {
  let a = min(z, 8.0); var s = a*(c.x + a*(c.y/2.0 + a*(c.z/3.0 + a*c.w/4.0)));
  if (z > 8.0) { let d = z - 8.0; s += d*(c.x + 8.0*(c.y + 8.0*(c.z + 8.0*c.w))) + 0.5*d*d*min(c.y + 16.0*c.z + 192.0*c.w, 0.0); }
  return 0.001*s;
}
fn h_(p: vec2i) -> f32 { return textureLoad(S, cl(p), 0).x; }
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) g: vec3u) {
  var pot = 0.0; var slf = 0.0; var kin = 0.0;
  for (var i = 0; i < i32(u.nx); i++) {
    let p = vec2i(i, i32(g.x)); let c = textureLoad(S, p, 0); let h = c.x; let hs = u.hstar;
    let a = h; let b = h_(p+vec2i(1,0)); let cc = h_(p+vec2i(0,1)); let d = h_(p+vec2i(1,1));
    let A = 0.5*((b-a)*(b-a) + (d-cc)*(d-cc) + (cc-a)*(cc-a) + (d-b)*(d-b));
    let Q = (2.0*A + 0.5*((d-a)*(d-a) + (cc-b)*(cc-b)))/(3.0*u.dx*u.dx);
    pot += u.sigma*Q/(sqrt(1.0+Q) + 1.0);
    if (active_[u32(p.y/8)*${TX}u + u32(p.x/8)] != 0u) { slf += textureLoad(Lf, p, 0).y; }
    let m = h - hs; if (abs(m) < 1.0e-9) { continue; }
    let y = (u.ny*0.5 - (f32(p.y)+0.5))*u.dx;
    let pc = textureLoad(Pc, p, 0);
    let x = max(m, 0.0)/u.contactM;
    let contact = u.contactC*u.contactM*2.7182818*(1.0 - (1.0 + x)*exp(-x));
    let e = max(h - u.glassH, 0.0);
    pot += u.drhog*y*m - (intP(pc, h*1000.0) - intP(pc, hs*1000.0)) + contact + u.glassA*1.0e6*e*e*e/3.0;
    let w2 = min(1.0, u.deepH/max(m, 1.0e-6))*smoothstep(0.0, u.mref, m);
    if (w2 > 0.0) { kin += 0.5*u.rho*max(m, 0.0)*dot(c.yz, c.yz)/w2; }
  }
  r[g.x] = vec4f(pot, slf, kin, 0.0)*u.dx*u.dx;
}`;

// ---------------- wet faces ----------------
// Face weight of the smoother. The sqrt(deepH/h) factor is the finite-depth correction of the wave speed (a deep column does
// not move as a whole: omega^2 ~ k tanh(kh), not h k^2), which also bounds the stiffness. Statics do not depend on it.
// Thin tanks press the fluid flat on the front glass, where the penalty is stiffer than a substep can follow (Courant number
// near 5: grid-scale grain). The same kind of factor holds it to about 1 there; it too leaves statics alone.
const wet = `fn wetw(a: f32, b: f32) -> f32 { let m = max(a, b) - u.hstar; var w = smoothstep(0.0, u.mref, m)*sqrt(min(1.0, u.deepH/max(m, 1e-6)));${DEPTH < 10 ? `
  let e = max(max(a, b) - u.glassH, 0.0);
  w /= 1.0 + 0.5*u.glassA*1.0e6*e*min(max(m, 0.0), u.deepH)*u.dt*u.dt/(u.rho*u.dx*u.dx);` : ''}
  return w; }`;

// ---------------- momentum: face accelerations, their smoothing S = W G W, the velocity update ----------------
// One pass: none of the three needs a neighbour's result of the next. h and p are loaded once for the tile and the cells
// around it that the smoother reaches; the accelerations of the 2 cells around the tile are worked out again here (less
// than passing them on in textures costs, with the dispatches and barriers: SPEC.md, "The substep").
// Smoother S: binomial [1 4 6 4 1]/16 per axis (transfer cos^4(k dx/2): 0.8 at 10 cells, 0.73 at 8, zero at the grid scale)
// plus a floor EPS that keeps S positive definite, so that no pressure mode is ever frozen. Statics do not depend on S.
// The floor also sets how fast the 2-3 cell modes are. At 0.03 they were fast enough to be pumped by the self-field, which
// is re-evaluated only every few substeps, and moving fluid came out dotted (dev/ripple.sh: 350 um rms, now 5).
export const EPS = 0.005;
// eps: the floor; null = no smoothing at all (the demos page)
export const momentum = (eps = EPS) => `${U}${clampFn}${sparse(4)}${wet}
@group(0) @binding(1) var S: texture_2d<f32>;
@group(0) @binding(2) var P: texture_2d<f32>;
@group(0) @binding(3) var o: texture_storage_2d<rgba32float,write>;
@group(0) @binding(5) var<storage,read> active_: array<u32>;
// In a tile that is not simulated the pressure is out of date (or was never written): no acceleration is taken from there.
fn live(q: vec2i) -> bool { return active_[u32(q.y/8)*${TX}u + u32(q.x/8)] != 0u; }
var<workgroup> hw: array<f32, 169>;     // h and p: the tile, 2 cells before it and 3 after, each way
var<workgroup> pw: array<f32, 169>;
var<workgroup> aw: array<vec2f, 144>;   // accelerations: the tile and 2 cells around it
var<workgroup> xw: array<vec2f, 96>;    // those smoothed along x: the tile's columns, 2 rows above and below
// bilinear sample of component c of the state at array coordinate q
fn smp(q: vec2f, c: u32) -> f32 {
  let i = vec2i(floor(q)); let t = q - floor(q);
  let a = textureLoad(S, cl(i), 0)[c]; let b = textureLoad(S, cl(i+vec2i(1,0)), 0)[c];
  let d = textureLoad(S, cl(i+vec2i(0,1)), 0)[c]; let e = textureLoad(S, cl(i+vec2i(1,1)), 0)[c];
  return mix(mix(a,b,t.x), mix(d,e,t.x), t.y);
}
@compute @workgroup_size(8,8) fn main(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_id) lid: vec3u, @builtin(local_invocation_index) li: u32) {
  let p = cellOf(wid, lid);
  let org = p - vec2i(lid.xy) - 2;
  for (var k = li; k < 169u; k += 64u) {
    let q = cl(org + vec2i(i32(k % 13u), i32(k / 13u)));
    hw[k] = textureLoad(S, q, 0).x; pw[k] = textureLoad(P, q, 0).x;
  }
  workgroupBarrier();
  for (var k = li; k < 144u; k += 64u) {
    let q = cl(org + vec2i(i32(k % 12u), i32(k / 12u))); let j = q - org; let i = j.y*13 + j.x;    // (beyond a wall: the wall's cell)
    let e = select(i, i + 1, q.x < i32(u.nx) - 1); let s = select(i, i + 13, q.y < i32(u.ny) - 1);
    let h = hw[i]; let P0 = pw[i];
    let ax = -(pw[e] - P0)/(u.dx*u.rho) * wetw(h, hw[e]);
    let ay = -(pw[s] - P0)/(u.dx*u.rho) * wetw(h, hw[s]);
    aw[k] = select(vec2f(0.0), vec2f(ax, ay), live(q));
  }
  workgroupBarrier();
${eps === null ? `  let a = aw[(lid.y + 2u)*12u + lid.x + 2u];` : `  for (var k = li; k < 96u; k += 64u) {
    let i = (k / 8u)*12u + k % 8u + 2u;
    let x = (6.0*aw[i] + 4.0*(aw[i+1u] + aw[i-1u]) + aw[i+2u] + aw[i-2u])/16.0;
    xw[k] = select(vec2f(0.0), x, live(cl(org + vec2i(i32(k % 8u) + 2, i32(k / 8u)))));
  }
  workgroupBarrier();
  let i = (lid.y + 2u)*8u + lid.x;
  let a = (6.0*xw[i] + 4.0*(xw[i+8u] + xw[i-8u]) + xw[i+16u] + xw[i-16u])/16.0 + aw[(lid.y + 2u)*12u + lid.x + 2u]*${eps};`}
  let c = textureLoad(S, p, 0); let E = textureLoad(S, cl(p+vec2i(1,0)),0); let So = textureLoad(S, cl(p+vec2i(0,1)),0);
  let W = textureLoad(S, cl(p+vec2i(-1,0)),0); let N = textureLoad(S, cl(p+vec2i(0,-1)),0);
  var out = vec2f(0.0);
  for (var k = 0u; k < 2u; k++) {
    let nb = select(So.x, E.x, k == 0u);
    let w = wetw(c.x, nb);
    let edge = select(p.y >= i32(u.ny)-1, p.x >= i32(u.nx)-1, k == 0u);
    if (w <= 0.0 || edge) { continue; }
    // velocity vector at this face (the other component is the 4-point average)
    var vel: vec2f;
    if (k == 0u) { vel = vec2f(c.y, 0.25*(c.z + E.z + N.z + textureLoad(S, cl(p+vec2i(1,-1)),0).z)); }
    else { vel = vec2f(0.25*(c.y + W.y + So.y + textureLoad(S, cl(p+vec2i(-1,1)),0).y), c.z); }
    let q = vec2f(p) - vel*(u.dt/u.dx);
    var v = smp(q, k + 1u);
    let lap = E[k+1u] + W[k+1u] + N[k+1u] + So[k+1u] - 4.0*c[k+1u];
    v += u.dt*(a[k]*w + u.nu*lap/(u.dx*u.dx));
    let m = max(max(c.x, nb) - u.hstar, 0.0) + 1.0e-4;
    // fluid touching the front glass as well (the pool) has friction on two walls
    let both = smoothstep(u.glassH - u.glassZ, u.glassH, max(c.x, nb));
    let drag = u.drag0 + min(3.0*u.filmNu/(m*m), 4000.0) + (80.0 + u.hsDrag)*both;
    out[k] = clamp(v/(1.0 + u.dt*drag), -u.umax, u.umax);
    // a face whose donor cell is dry carries nothing: do not let a velocity build up there
    if (select(nb, c.x, out[k] > 0.0) - u.hstar < 1.0e-7) { out[k] = 0.0; }
  }
  textureStore(o, p, vec4f(c.x, out, 0.0));
}`;

// exactly conservative MUSCL finite volume on the mobile thickness m = h - h*
export const flux = `${U}${clampFn}${sparse(3)}
@group(0) @binding(1) var S: texture_2d<f32>;
@group(0) @binding(2) var o: texture_storage_2d<rgba32float,write>;
@group(0) @binding(4) var<storage,read> active_: array<u32>;
// A sleeping tile is not updated, so a face shared with one must carry nothing, or volume would leak there.
fn awake(l: u32, at: u32, t: u32) -> f32 { if (l != at) { return 1.0; } return select(0.0, 1.0, active_[t] != 0u); }
fn mm(a: f32, b: f32) -> f32 { if (a*b <= 0.0) { return 0.0; } return select(b, a, abs(a) < abs(b)); }
// flux through the face between cells 1 and 2 of the four collinear values
fn face(h0: f32, h1: f32, h2: f32, h3: f32, v: f32) -> f32 {
  let hs = u.hstar;
  if (v > 0.0) { let m = max(h1 - hs, 0.0); return v*(m + 0.5*mm(m - max(h0-hs,0.0), max(h2-hs,0.0) - m)); }
  let m = max(h2 - hs, 0.0); return v*(m - 0.5*mm(m - max(h1-hs,0.0), max(h3-hs,0.0) - m));
}
${SPARSE_MAIN}
  let c = textureLoad(S, p, 0);
  let W = textureLoad(S, cl(p+vec2i(-1,0)),0); let N = textureLoad(S, cl(p+vec2i(0,-1)),0);
  let hE = textureLoad(S, cl(p+vec2i(1,0)),0).x; let hEE = textureLoad(S, cl(p+vec2i(2,0)),0).x; let hWW = textureLoad(S, cl(p+vec2i(-2,0)),0).x;
  let hS = textureLoad(S, cl(p+vec2i(0,1)),0).x; let hSS = textureLoad(S, cl(p+vec2i(0,2)),0).x; let hNN = textureLoad(S, cl(p+vec2i(0,-2)),0).x;
  let t = tiles[wid.x]; let tx = t % ${TX}u; let ty = t / ${TX}u;
  let fE = awake(lid.x, 7u, select(t, t + 1u, tx < ${TX - 1}u))*face(W.x, c.x, hE, hEE, c.y);
  let fW = awake(lid.x, 0u, select(t, t - 1u, tx > 0u))*select(0.0, face(hWW, W.x, c.x, hE, W.y), p.x > 0);
  let fS = awake(lid.y, 7u, select(t, t + ${TX}u, ty < ${TY - 1}u))*face(N.x, c.x, hS, hSS, c.z);
  let fN = awake(lid.y, 0u, select(t, t - ${TX}u, ty > 0u))*select(0.0, face(hNN, N.x, c.x, hS, N.z), p.y > 0);
  let h = c.x - (u.fluxDt/u.dx)*((fE - fW) + (fS - fN));
  textureStore(o, p, vec4f(h, c.y, c.z, 0.0));
}`;

// ---------------- outputs ----------------
export const output = `${U}${clampFn}${poly}
@group(0) @binding(1) var S: texture_2d<f32>;
@group(0) @binding(2) var Mc: texture_2d<f32>;
@group(0) @binding(3) var<storage,read> C: array<vec4f>;
@group(0) @binding(4) var o: texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let p = vec2i(g.xy);
  let h = textureLoad(S, p, 0).x;
  let x = (f32(g.x)+0.5)/${COARSE}.0 - 0.5; let y = (f32(g.y)+0.5)/${COARSE}.0 - 0.5;
  let ix = i32(floor(x)); let iy = i32(floor(y)); let tx = x - floor(x); let ty = y - floor(y);
  var t = vec2f(0.0);
  for (var b = 0; b < 2; b++) { for (var a = 0; a < 2; a++) {
    let n = clamp(iy+b, 0, ${CNY - 1})*${CNX} + clamp(ix+a, 0, ${CNX - 1});
    t += C[n*3+2].xy * select(1.0-tx, tx, a == 1) * select(1.0-ty, ty, b == 1);
  } }
  let M = max(poly(textureLoad(Mc, p, 0), h*1000.0), 0.0)/u.Ms;
  textureStore(o, p, vec4f(max(h - u.hstar, 0.0)*1000.0, t, M));
}`;

export const volumes = `${U}
@group(0) @binding(1) var S: texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> r: array<f32>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) g: vec3u) {
  let c = i32(g.x % ${COLS}u); let rw = i32(g.x / ${COLS}u);
  let dxm = u.dx*1000.0;
  let cx = (f32(c)-${f((COLS - 1) / 2)})*${f(PITCH)}; let cy = (${f((ROWS - 1) / 2)}-f32(rw))*${f(PITCH)};
  let i0 = i32(ceil((cx-${f(PITCH / 2)})/dxm + u.nx*0.5 - 0.5)); let i1 = i32(ceil((cx+${f(PITCH / 2)})/dxm + u.nx*0.5 - 0.5));
  let j0 = i32(ceil(u.ny*0.5 - 0.5 - (cy+${f(PITCH / 2)})/dxm)); let j1 = i32(ceil(u.ny*0.5 - 0.5 - (cy-${f(PITCH / 2)})/dxm));
  var s = 0.0;
  for (var j = max(j0,0); j < min(j1, i32(u.ny)); j++) { for (var i = max(i0,0); i < min(i1, i32(u.nx)); i++) {
    s += max(textureLoad(S, vec2i(i,j), 0).x - u.hstar, 0.0);
  } }
  r[g.x] = s*1000.0*dxm*dxm;
}`;

export const stats = `${U}
@group(0) @binding(1) var S: texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> r: array<vec4f>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) g: vec3u) {
  var s = 0.0; var mh = 0.0; var mv = 0.0; var bad = 0.0;
  for (var i = 0; i < i32(u.nx); i++) {
    let c = textureLoad(S, vec2i(i, i32(g.x)), 0);
    let b = bitcast<vec3u>(c.xyz) & vec3u(0x7f800000u);
    if (any(b == vec3u(0x7f800000u)) || c.x < 0.0) { bad += 1.0; continue; }
    s += c.x - u.hstar; mh = max(mh, c.x); mv = max(mv, length(c.yz));
  }
  r[g.x] = vec4f(s, mh, mv, bad);
}`;

export const energyWet = o => put(put(put(energy,
  'fn h_(p: vec2i)', floorFn(o) + 'fn h_(p: vec2i)'),
  'let x = max(m, 0.0)/u.contactM;', 'let fl = floorAt(p.y); let x = max(m, 0.0)/fl.y;'),
  'u.contactC*u.contactM*2.7182818*', 'u.contactC*u.contactM*fl.x*2.7182818*');
