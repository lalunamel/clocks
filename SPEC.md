# Ferrofluid clock: architecture and physics contract

A real-time WebGPU simulation of a Ferrolic/Fetch-style clock: black ferrofluid in a thin vertical tank of clear liquid, held as
digits by a grid of electromagnets behind the back glass. **Spikes must emerge from the physics (Rosensweig normal-field
instability). No procedural/noise/stamped spikes anywhere, in solver or renderer.** Target: 60 fps on a base M1 (7-core GPU),
frame budget ~8 ms solver + ~6 ms render. Plain ES modules + WGSL, no build step, no dependencies, no network fetches.

## Reference look (from photos of the real thing)
Brushed-aluminium box frame with mitred corners; luminous off-white rear panel, slightly warm; glossy near-black fluid. Digits are
chains of fat blobs, one per magnet, bridged by thin necks. Active blobs have a ring of sharp spikes splaying outward round the
silhouette (like a spiky leaf), following field lines, plus spikes pointing at the viewer. Moving blobs stretch and trail thin filaments.
A black pool lies along the bottom. Blobs cast soft shadows on the white panel. Front glass has faint reflections.

## Geometry (shared, `src/config.js`)
World units mm. x right, y up, z toward viewer. Origin = panel centre, z=0 = inner face of back glass, front glass inner face z=D=10.
Grid NX=640, NY=320, DX=0.42 mm -> panel 268.8 x 134.4. Cell (i,j): x=(i+.5-NX/2)*DX, y=(NY/2-(j+.5))*DX (**j=0 is the TOP row**).
Magnets: COLS=19, ROWS=9, PITCH=14 mm, centred on panel. idx = r*COLS+c, r=0 top. Pole face at z=-2 mm, radius 5 mm.
Digits are 3x5 on rows 1-5, at cols 1-3, 5-7, 11-13, 15-17; colon col 9 rows 2 and 4. Row 8 is above the resting pool.

## Physics model
The fluid is a single-valued layer 0<z<h(x,y,t) on the back glass: magnets are behind it, so attraction holds it there and spikes point
outward. State: h and in-plane momentum. Work in SI inside the solver (or a documented consistent rescaling).

    dh/dt + div(h u) = 0                       (exactly conservative, finite volume, h >= 0)
    rho_eff du/dt = -grad(p) - c_drag u + visc (rho_eff includes the added mass of the carrier liquid)

p is the variational derivative of the free energy, so statics are right by construction:

    p = drho*g*y                               buoyancy-reduced gravity along the vertical panel
      - P_a(x,y,h)                             applied field: mu0 * Integral_0^H M(H') dH' at z=h, Langevin
      - (mu0/2) M * L[M h] * mu_fac            self-field (demagnetising) => this is what makes spikes
      - sigma * div( grad h / sqrt(1+|grad h|^2) )   full nonlinear curvature
      + p_contact(h)                           disjoining pressure / precursor: fluid does not wet the glass
      + p_glass(h)                             steep penalty as h -> D (front glass)

* Langevin: M = Ms(coth xi - 1/xi), P_a = mu0 Ms H/xi * ln(sinh xi / xi), xi = a H. Use overflow-safe forms and the small-xi series.
* L = |k|, the half-space Dirichlet-to-Neumann operator, kernel 1/(2 pi r^3). A bump concentrates flux in its tip, which lowers
  pressure there, which pulls in more fluid. Linear dispersion on a uniform layer in a uniform gradient G = mu0 M |dH/dz| + ...:
      p_k/h_k = G + sigma k^2 - mu_fac mu0 M^2 k / 2,   mu_fac = 2 mu_r/(1+mu_r)
  whose threshold is exactly Cowley-Rosensweig: k_c = sqrt(G/sigma), M_c^2 = (2/mu0)(1+1/mu_r) sqrt(G sigma).
* L on GPU: octave pyramid. |k| ~ sum_i w_i (1 - Ghat_i(k)) with blur scales s_i spaced by 2 (fit the w_i, incl. the finest octaves,
  against the ACTUAL discrete transfer functions; <=5% error for wavelengths 5 cells..60 cells). Magnetic charge sits at
  height, so for finite amplitude use d_i = (Mh) - G_i(Mh) with the point-charge saturation d/(1+(d/(M s_i))^2)^{3/2}-like
  factor per octave; this (and normal rotation, M_n^2 = M^2/(1+|grad h|^2)) is what limits the spike height.
* Magnet field: each electromagnet = uniformly charged pole disc (softened point/ring charge is fine) at z=-2 plus the opposite pole ~25 mm
  behind. Superpose for H vector. Evaluate into a coarse (e.g. 160x80) texture at several z slices whenever currents change, each texel
  summing only nearby magnets, and interpolate. Magnets are iron-cored so currents may be 0..1.3.
* Orders of magnitude: EFH1-like Ms~32 kA/m, rho 1210, carrier ~1050, drho*g ~1500 N/m^3, sigma ~0.02 N/m, M at an active
  magnet ~13-18 kA/m, |dB/dz| ~8-20 T/m. Tune within plausible ranges so that at full current the
  spike wavelength over a blob is ~3-3.8 mm (8-9 cells), a blob is ~11-13 mm across, 2.5-6 mm tall, and shows ~7-15 clear sharp spikes. With current off: smooth, spike-free drop.
* Threshold behaviour must be visible: ramping current slowly up gives smooth dome -> sudden spikes; ramping down removes them.

### Numerics guidance
Explicit surface tension limits dt ~ dx^2, far too small. Equilibria depend only on p, so filter the *acceleration*, not p:
u += -dt/rho * S grad p with S ~ (1 - a lap)^-1 (or a similar SPD smoother, a few Jacobi/Chebyshev sweeps, a chosen per dt so the
stiffest mode is stable). Equilibrium stays exact, only fast capillary ripples are slowed. Overdamped mobility or implicit variants are
acceptable if better. Upwind/limited fluxes; outflow limiter so h never goes negative; pressure must not see NaN.
Contact line: a precursor film h* (~0.1 mm) below the render threshold; motion over dry glass must be free (no grid pinning), the film
must not slowly drain the drops, and droplets must not show grid anisotropy (use 9-point isotropic Laplacians, isotropic blurs).
As built, S is a binomial blur (zero at the grid scale) plus a floor EPS = 0.005. The floor sets how fast the 2-3 cell modes
are; at 0.03 the self-field, re-evaluated only every few substeps, pumped them and moving fluid came out dotted (nothing
physical lives below 4 cells). `dev/ripple.sh` measures it: high-passed height in moving slugs 350 um rms then, 5 um now.
It changes only dynamics, so equilibria and volume are untouched.

## The substep
Three sparse passes over the active tiles: `pressure`, `momentum` (face accelerations, their smoothing, the velocity
update) and `flux` (one more per extra `fluxSteps`). `momentum` was four passes with three textures between them: it
loads h and p once for the tile and the 2 to 3 cells around it into workgroup memory and works the accelerations of those
cells out again. In a tile that is not simulated no acceleration is taken (its pressure is out of date; the four passes
read the accelerations it had when it was last simulated, and that is the only way the results differ: bit for bit the
same with those cleared). A 60 Hz step takes 10 to 17 % less time on an M1 while everything moves (two solvers interleaved
in one page), 4 to 7 % with the settled clock resting, 40 % on an RTX 4080 with WebGPU validation on. Merging velocity
with flux, or pressure into the momentum pass, did not pay (nor did loading velocity's window into workgroup memory once the three passes before it were one).

## Cost of the self-field (M1, the former standard look at 20:08 settled, 1500 active tiles)
It is evaluated every `selfEvery` = 7 substeps, twice a frame. Two things that change no result kept it from being the
largest part of the step (a 60 Hz step went from 8.7 to 6.3 ms of GPU wall time):
* The fine pass writes the force alone. The energy density (`Lf.y`), which only `energy()` reads, is worked out by a
  second build of the shader (`selfFieldE`): beside the force in one shader it cost the pass six times as much
  (1.15 against 0.2 ms; presumably the compiler running short of registers).
* The pyramid's `down` loads each 8 x 8 group's 20 x 20 window once and filters it along x, then y (0.32 to 0.14 ms).
Elsewhere the same change can go the other way: the far correction (`farCorr`) got 2.3 times slower without its energy
term. Measure every such change on the GPU.

## Steep surfaces (on in the app; `?feedback=off` for comparisons)
The clock's parameters set `PARAMS.farField` (`?feedback=far` or `off` forces it in any page). The demos' film, sensing and
smoothing scenes have it; magnet shape and front glass, set up without it, do not. The solver's base values leave it off, so
dev pages that do not take the clock's parameters (rosensweig, solver-test) are without it unless the URL asks.
The self-field takes the fluid's surface charge as M per projected area at height h(x) (vertical magnetisation). Its
vertical field at x from the charge at x', r apart and D = h(x) - h(x') higher, is exactly proportional to
D / (r^2 + D^2)^1.5: no small-slope assumption. |k| is its small-D limit D / r^3. The default uses the full form only up
to r = 3..5 mm (the near and mid stencils) and the linear one beyond. Peaks and troughs of the benchmark's lattice are
about 6 mm apart and up to 9 mm different in height, where the linear form is several times too strong. The correction adds
    sum_r w(r) D ((1 + D^2/r^2)^-1.5 - 1) / (2 pi r^3)
from there to 20 mm (tapering from 15) on the quarter grid, with its energy, so the pressure stays a gradient. It is cubic
in D for small D: onset and wavelength are those of the default. It does not solve for a non-uniform magnetisation inside
the fluid; that, the gate and the strength of the induced term stay approximations.

Flat-layer benchmark (dev/rosensweig, amplitude in mm, rising field; onset 17.24 mT both ways, theory 17.22):

    mT                 17.6   18    18.5  19    20.1  21
    default, induced 0 1.98   2.98  4.09  5.45  8.80  (not steady, 15)
    far,     induced 0 1.79   2.50  3.34  4.06  5.41  6.44
    default, induced 1 2.88   4.10  5.61  7.44  diverges
    far,     induced 1 2.37   3.25  4.16  4.98  6.61  7.97

The experiment has about 5 mm at 20.1 mT. With it, half the time step or a 0.75x mesh move that point by under
0.15 mm; the default changes with the mesh (its full kernel reaches 12 cells, fewer mm on a finer grid) and diverges at
0.75x. At induced 3 both run away. ("far" in the table: with the correction.) In the clock: +0.4 ms of solver time per frame on an M1; Ferrolic looks the same,
slightly plumper.

## The drawn surface (`src/render/shaders.js`; drawing only, nothing goes back to the solver)
* A height field z(x, y) over the back glass, so it cannot fold: merged blobs are one body. (The renderer used to lean the
  mesh along the field tilt, made for spikes; between two magnets the sheet folded and intersected itself. The solver still
  writes the tilt; nothing draws with it.)
* Once per frame three compute passes make (s, L) from h (`shapeWGSL`): inside a body s is the solver's h; near an outline
  h is smoothed over a few cells (Gaussian, sigma 1.5) and the outline is taken at s = L = 0.7 mm. The solver's h jumps
  from 0 to 1-2 mm in one cell at a contact line, and its level set moved in steps (ridges along the pool's edge). Thin
  features get a light smoothing and L = 0.3; a gap with fluid both sides is left open. Continuous in h.
* The cubic B-spline of (s, L) is lifted into a rounded meniscus, rounded off (radius 1.8 mm) where it meets the side walls,
  floor and ceiling, and flattened softly onto the front glass.

## The room (`src/render/room.js`; what the glossy surfaces mirror)
A quiet living room around the clock, all procedural: a box (walls, floor, ceiling, in metres from the clock) with a tall
window and sheer curtain in the facing wall, to the viewer's left, a narrow window in the left wall, a light cove in the
ceiling, a warm floor lamp on the right, and a sofa, picture, doorway, rug, boards, shelves and cabinet, softly drawn.
The main light is from above and the left, as the shadows on the back panel have it.
- **Built once per device** into an rgba16float cube map, 256 texels a face, 7 levels; each level is the one above under a
  Gaussian of about half a texel, taken in direction space, so faces do not show seams.
- **Fluid**: one `textureSampleGrad` (trilinear, anisotropy 4). The gradients are how far the reflected ray turns across
  `BLUR` = 0.5 pixel footprints, from the normal of the surface that far along x and along y (second derivatives of the
  spline, so no neighbouring pixels are needed). Tight curvature (ripples, small drops) reads a coarse level: no sparkle.
- **Others**, at a fixed level: the neighbour's second bounce in the tank (3), the front glass, faintly (2), the metal
  behind the panel (4), the frame (4.5, seven samples across the brushing), the open backdrop (5).

## Module contracts
`src/config.js` constants above + physical params object `PARAMS` (mutable, plain numbers).

`src/solver.js`
    const s = await createSolver(device, {fluid?: initial blobs})
    s.setCurrents(Float32Array(COLS*ROWS))        // 0..1.3, slew-limited by caller
    s.setHand({x,y,strength})                     // mm; a hand-held magnet in FRONT/behind, strength 0 = off
    s.step(encoder, dtSeconds)                    // records all substeps; dt clamped; never blocks
    s.stateTexture                                // rgba16float NX x NY, TEXTURE_BINDING: r = h (mm), g,b = field tilt Hx/Hz, Hy/Hz (y up) at mid-height smoothly
                                                  // going to 0 where field is weak, clamped to |1.2|; a = M/Ms
    s.reset(blobs)                                // blobs [{x,y,volume(mm^3)}] or null for pool only (default pool at the bottom)
    s.readVolumes() -> Promise<Float32Array>      // mm^3 per magnet cell (pitch x pitch), async, non-blocking, reuse mapped buffers
    s.stats() -> Promise<{volume,maxH,maxSpeed,nan}>
`src/renderer.js`
    const r = await createRenderer(device, canvas, format)
    r.render(encoder, targetView, {stateTexture, currents:Float32Array, camera:{yaw,pitch,dist,fov,...}, xray:0..1, time, quality})
    r.resize(w,h)
`src/clock.js`  (no GPU, unit-testable in node)
    const c = createClock({volumePerBlob}); c.setTime('12:34'); c.update(dt, volumes|null) -> Float32Array currents
`src/main.js` + `index.html`: device, loop, input, UI.

## Tools
`node tools/serve.mjs [port]` static server. `node tools/shot.mjs <url> --out x.png --until 'expr' --wait ms --eval 'expr' --size WxH`
runs real WebGPU in headless Chrome and prints console output. Use your own port. Kill what you start. Look at your screenshots with Read.
The machine is a shared M1: keep GPU runs short. No package installs, no downloads. Put dev pages in `dev/`, scratch images in `dev/out/`.

## Render quality (`src/main.js`, Settings > View; `?quality=auto|high|max`, `localStorage 'ferrofluid.quality'`)
The canvas always has the display's own resolution (up to 2x, at most 8.3 Mpx; 15 for Maximum). The ladder lowers the
resolution the picture is rendered at, as a share of that, and the renderer enlarges it (Catmull-Rom); effects go first
and last. Auto does not go under 1.5 device pixels per CSS pixel on a 2x display (its last rung, for under 35 fps,
excepted); High and Maximum never lower the resolution. Once coils, fluid per magnet, view and settings have not changed
for 1.2 s, the picture is rendered at full resolution with a sub-pixel jitter and averaged over 16 frames, then renewed
every fourth frame. Frames of a still picture do not count towards the ladder.

## The clock's parameters (`src/styles.js`)
`STYLE`, after a filmed Ferrolic clock: physical parameters and controller options that the app and the demos put over the
solver's base values (`config.PARAMS`, which dev pages that do not ask for them run on). Ms 9.5 kA/m, sigma 19 mN/m,
induced 1.2, pole radius 7 mm with no return ring (a broad field, so neighbouring magnets' blobs join into strokes), pool
8.5 mm, 230 mm^3 per magnet. `PARAMS.poleR/poleRet` are runtime values; the solver rebuilds its disc table when they change.
An earlier second look ("Spiky", one blob per magnet with its own transport) was removed; it was saved with is discarded (below).

## Slug transport (`src/slug.js`, `createClock()`)
* A slug is up to 5 cells' worth of fluid on two neighbouring coils. Every 0.48 s the coil ahead switches to 1.3; the tail is let
  go over 0.75..1 of the step.
* Planning: the newly lit cells of each digit are cut into unbroken chains (highest first), one slug per chain, routed from
  the pool through the digit and on along the chain. Coils of the chain that the head has passed stay on, so the slug pours out
  along the stroke, round corners. Departures are spaced so that no two slugs come within a cell of each other.
* Draw: the row-8 coil for one step, then row 7 takes over at a metered current (`DRAW` table: mm^3 -> the two currents,
  measured with `dev/draw.sh`). The yield climbs steeply and depends on what is around, so each draw is weighed in rows 7-5
  and the next one asks for more or less by the learnt ratio. That also covers other settings of Ms and sigma.
* Changes: cells going dark that hold fluid are walked through, rolling it up, and it is poured into newly lit cells of that
  digit; only the shortfall comes from the pool, and surplus is carried down and let go.
* The total regulates itself (measured: rows 1-7; row 8 and the pool's humps in it do not count). A digit that already
  holds 0.7 of its share gets nothing from the pool: cells next to its strokes are switched on and fluid flows into them.
  With 12 % too much, a drain slug leaves the bottom of a stroke and is carried into the pool (row-7 coil at 0.65: at 1 or
  more it would pull fluid up instead), and dark fluid is let fall before new cells are offered to it.
* Closed loop: each coil of a stroke is trimmed by its volume against the stroke's mean (fluid levels through the necks); a
  cell below 0.4 of its share is fed by another slug if its stroke is short (or it is below 0.25); strays go to the pool.
  Retries are bounded. The trim follows the volumes closely only while slugs move; afterwards it follows slowly
  (`restRate`): a quick trim hunts against the fluid's late answer and rocks a stroke about once a second.
* Remnants: the far field of lit digits can hold any amount of fluid just above the pool. A cell there that is not wanted
  and has held fluid for 1.5 s, with no slug near, is pulled down by the coils under it (also during a change).
* Long runs: `dev/long.sh 12:34 40` (one line per change: per-cell min/median/max, total over target). Over 40 changes the
  median stays 183-251 mm^3 for a target of 230, total 0.97-1.25; single cells still reach 800 now and then.
* Filming it against the reference: `dev/gif-compare.sh name 'every=0.14&t0=2.2&n=15'`; other checks `dev/fer.sh start|change|run`.

## Contact line and induced term
* Contact term: a disjoining pressure on the mobile film, p = A (m/mc) exp(1-m/mc), m = h - h*, A = sigma(1-cos theta)/(e mc),
  mc = `contactM` 80 um, theta 65 deg. The earlier x^2(1-x) form on h*/h peaked below a droplet's Laplace pressure, so drops
  drained into the precursor film.
* **Pinning.** A range of 80 um on a 420 um grid makes the edge a step in one cell, and a step is held by the grid: with
  the coils off, a drop of 200 mm^3 does not move under a tenth of the buoyant gravity and a 30 mm hole in the pool is
  still 16..24 mm after 20 s (`dev/wetting.html`). A free edge would slide at about 60 mm/s times the share of gravity.
  A wider range frees it (200 um: within 20 % of free for drops of 50 mm^3 and more) but lets small drops drain into the
  film (10 mm^3 at 200 um), and in the clock doubles the film and the coils do not come to rest. So the glass above the
  pool keeps 80 um: **small drops there, under about 5 mm^3, can still stick.**
* **The wetted floor** (`pressureWet`; `floorBand`, `floorWet`, `floorRange`). Within 3 mm of the floor, fading out over
  the upper half, the energy of wetting a unit of glass goes from S = sigma (1 - cos theta) to -S, and the range from
  80 to 400 um. There the pool's edge is free: a hole closes within a second, a heap spreads across the floor in 12..20 s,
  and the pool stays one level body through the draws instead of several lumps with bare floor. The band depends only on
  the cell's height, so the pressure is still the gradient of an energy. It holds the pool a little, so draws are asked
  with 3 % more current and a digit needs 0.75 (not 0.7) of its share to be given nothing from the pool; drains start at a quarter too much (not an eighth), so that the coils come to rest
  about as often as before (`slug.js`).
  `?wetting=old` is the contact line and the controller as they were, bit for bit.
  A lone colon dot over 1.8 magnets' fluid is still let down whatever the total (`fatDot`): at 31x15 it stood at 370 mm^3 for 130.
* The induced-magnetisation term is gated to where the applied M/Ms at the glass exceeds 0.6..0.85 (a holding coil). Ungated, it
  froze columns into needles in weak far fields and stopped blobs following the next coil.
* Known limits: 2 mm^3 droplets thin away into a sub-threshold film; some drops stay levitated as needles by the far field of
  lit coils.
* Measuring: `dev/bench.sh drop|hop|draw|seq|col|probe|group|lift|start|change|run` (deterministic, no renderer).

## Free drops (`src/drops.js`; `?drops=old` leaves them out)
* The grid's contact line is narrower than a cell, so a small body off the pool could stay where it was, in any shape.
  Ten times a second of fluid time the bodies are labelled on a half grid (a GPU pass and a 0.2 MB readback). One that
  is off the pool, 0.25..40 mm^3, drawn (0.45 mm high somewhere), nearly in the same place as at the last look, not over
  the face of a driven coil and not by a coil whose current has just changed, is taken off the grid (its volume summed
  there) and carried on the CPU as a drop.
* No pop: the heights it had are kept (a 96 x 96 patch each) and drawn in the frame it is taken; they give way over
  0.075 s to a cap of the same width and elongation, which over 0.25 s rounds into the drop, the volume kept throughout.
* It sets off with the body's own velocity and gathers speed gently (0.15 s) to what drag allows the pull of gravity
  and the applied field, at most 62 mm/s (about the grid's own fluid). When it reaches fluid it flows into it over
  0.6 s, bringing a little of its momentum.
* The output pass lays drops over the height the renderer reads; the solver's volumes, stats and height readbacks
  include them.
* Only the app asks for them (`createSolver(device, {drops: true})`); tools that test the grid do not.
* Test: `dev/drops-test.html` (in `tools/check.mjs full`), which includes the no-pop check. To film them:
  `node dev/film.mjs <look> <times>`.

## Tank depth (`config.DEPTH`, Settings > Tank; `?depth=`)
* 4..20 mm between the glasses, default 10. Read once at module load (URL, then `localStorage['ferrofluid.tank']`); the
  settings panel stores it and reloads the page, carrying mode, time, view and panel over in `sessionStorage`.
* It sets: the front-glass penalty (starts `GLASS_GAP` = min(1.5, 0.15 D) mm before the glass, stiffened in proportion),
  the friction zone under it (`GLASS_ZONE` = min(2, 0.2 D) mm), the pool's thickness (`POOL_FILL`), the renderer and picking.
* Two walls: fluid in that zone gets 12 nu / D^2 on top of the old glass friction, counted relative to 10 mm (so 10 mm is
  exactly as before): +13 1/s at 4 mm, -2 1/s at 20 mm. Spikes flatten against the glass through the penalty.
* **A thin tank is an approximation.** The model is a height field grown from the back glass: it has no film on the front
  glass, no bridge between the glasses as a separate surface and no Hele-Shaw flow profile. Below about 6 mm the shapes are
  indicative only. Deep tanks show another limit: a drop held up by the far field of lit coils stands as a long needle.
* Calibration (measured with `dev/bench.sh start|change`): pool level raised by 0.7 mm per mm under 10 and lowered by 0.15
  per mm over (`POOL_SHIFT`); first guess of a draw's yield `DRAW_PRIOR`; draws made gentler above 12 mm (`DRAW_GAIN`).
  Every depth from 4 to 20 forms digits; per-cell spread is widest at the two ends (worst cell about 2.6 times the target).
* Deep tanks (over 14 mm) and remnants: a draw can leave a lot of fluid hanging below a digit, where the far field of the
  lit coils holds it and the self-field draws it out into slabs reaching the front glass. The slug controller takes these
  down with real taps of the coil below (`slug.js`: any amount in the row above the pool, at fetch current; smaller remnants
  than usual in the rows above). This is a repair, a few seconds after a change: slabs can be seen until then, mostly at
  start-up. Up to 14 mm nothing differs.
* Under 10 mm, fluid pressed on the front glass is slowed (dynamics only, `solver/shaders.wgsl.js` `wetw`): the penalty is
  stiffer than a substep can follow and left grid-scale grain on the flattened colon dots (140-240 um, now under 25).

## Magnet grids (`config.GRIDS`, Settings > Tank; `?grid=`)
13x6 (pitch 20 mm, freeform only), 19x9 (14, default), 25x12 (10.5), 31x15 (8.6). The geometry section above describes
19x9. Stored and reloaded like the depth.
* **Scaling** (`SCALE` = pitch / 14): geometrically similar magnets at the same pole strength. Pole radius, standoff, return
  pole, cup ring, drawn coil, hover ring and the field's lateral cut-off are in proportion to the pitch. The solver looks the
  14 mm disc table up at distances divided by `SCALE` (the cubic-in-height fit stays within 0.4 kA/m on the finest grid). The
  hand magnet does not change.
* Climb speed in mm/s is kept: travel time per magnet times `SCALE`. Fluid per magnet goes with area (`SCALE`^2) times `fill`
  (1.25 on 25x12, 1.5 on 31x15): capillarity does not scale, and thinner strokes beaded and broke within half a minute.
  The settings show the values for the grid in use; what is stored is the 14 mm value.
* **Layouts** (`src/layout.js`): 3x5 digits on 19x9, 4x7 on 25x12, 5x9 on 31x15 (the same strokes stretched). Rows from
  `POOLSIDE` down are passed through only. Under 17 columns there is no clock: Clock is disabled.
* Checks: `dev/clock-test.mjs` runs the transport tests per grid; `dev/bench.sh start|change|run` and `dev/long.html` take
  `grid=`. Grids finer than 31x15 were not offered: a pitch much under 8 mm is badly resolved on the 0.42 mm grid.

## Field view (Field button, key G; off by default; `localStorage 'ferrofluid.field'`, `?field=1`)
Drawn on the back panel, behind the fluid, from the solver's own field buffer (`solver.field`: coils and hand magnet).
* Colour: |H| 3 mm above the back glass (between the samples at 2 and 4 mm), light to dark over 0-40 kA/m.
* Strokes: the in-plane part of H, on a fixed lattice; a dot where the field stands square to the glass.
* Red line: where the magnetisation normal to the glass reaches Rosensweig's critical value,
  M_n^2 = (2/mu0)(1 + 1/muR) sqrt(G sigma), G = drho g + mu0 M dH/dz (field and gradient between 2 and 4 mm). It follows the
  fluid's Ms, muR, sigma and density. It is the flat-film linear criterion applied point by point: it ignores film thickness,
  finite drops and the glasses. In the weak field between digits the gradient is small, so loops can appear where there is no
  fluid to spike.
* Cost: the picture is baked into a texture (5 texels/mm) when the field or a parameter changes, at most every other frame.
  At 2048x1536: about 0.2 ms of GPU unchanged, 0.55 ms redrawn every frame, nothing when off.

## Magnet shapes and polarity (`src/magnets.js`, Settings > Tank: pole shape; polarity has no row; `?p={"magShape":"ring"}`)
"Style default" is the style's own disc and return ring. The others (plain rod, pot, wide square, narrow tip, ring, bars)
are uniform surface charge on the pole face at the same strength `H0`, radial ones by table, rectangles in closed form
(2D table, `fieldCoarseRect`). Lateral sizes are for the 14 mm pitch and scale with it. Polarity "alternate" flips the sign
in a checkerboard, in the field shader only (controller currents stay positive). The default shader text is kept word for
word (the Metal compiler's arithmetic depends on it); variants are separate pipelines. The fluid's own magnetisation still
uses |H| and treats M as normal to the glass, so where the field lies in the plane (checkerboard) it is overstated.

**Digits with the bars** (`DRIVE` in `slug.js`: what the controller does differently by pole shape; a shape not listed is
driven as the default). A bar is 13 x 5 mm on the 14 mm pitch: 1 mm from its neighbour one way, 9 mm the other.
* Strokes are only made in the bar's long direction (rows for barH, columns for barV). A slug claims cells joined that way
  and hops the other gaps, which the two coils of a slug do (the app's limit of 1.3 is enough).
* The bars lift far less from the pool than the default pole at the same current: each has its own `DRAW` table, asked
  with 1.3 times the current for a fluid weaker than the clock's own.
* barH only: a slug climbs in the free column beside the digit and comes in along the row (every row of a digit holds a
  stroke that would take it in). The strokes it passes are turned down to 0.4 meanwhile. Span stays 2 (a longer train
  breaks apart), hops are 1.15 times longer, lone cells are tried up to 6 times. The colon is two slugs.
* barV only: hops are 1.25 times longer (for the thick looks).
* Changing the shape under a shown time starts the draw learning and the retries afresh.
* Leftover drops (`tidy`, 12 mm^3; 3 on a side wall): once nothing is being fetched, any unlit cell above the pool rows
  with that much is seen to, three times at most. Off the end of a stroke: both coils on, the drop's lets go first. Across
  the 9 mm gap: the stroke's coil is turned up for 1.8 s. Next to no stroke: walked down, as for the default pole.
* Over-full strokes and lone cells (`bleedJobs`): over 1.5 of its share, one gives fluid up, down to about 1.1. A slug
  leaves from its end (barV: its bottom cell) for the pool, or into a stroke straight below (barV). Its own coil is held
  near its usual current (0.6..1.25, lower the fuller it is) for one hop (barH two, along a path a magnet longer: the fluid
  has to get that far before the neck parts), then cut to the trim. No stroke is turned down for it. A cell bleeds 2
  times (barH) or 3 (barV) at most, and no bleed begins more than 20 s after the first.
* A stroke or lone cell under 0.55 of its share as a whole gets more at its emptiest cell, once. barV retries a cell up to
  5 times.
* Neither is done with more drag than 30 1/s (honey): the parted fluid came to rest between magnets as droplets.
* Over 14 times shown after an empty start, the former standard look and smooth: 94..96 % of blobs end between 0.6 and 1.6 of their share
  (lowest 0.4, highest 2.5), an occasional cell empty. All digits are there after 5..55 s; corrections go on for up to
  about 45 s after a change. A drop too small to show in the cell volumes can stay.

## Settings (`src/settings.js`)
The panel has few controls: Look; Fluid: magnetism, surface tension, thickness; Movement: speed, slug length, blob size;
Tank: depth, magnet grid, pole shape, total fluid; View: render quality. Under them lie the physical and controller values
(`RAW`), which have no rows: `set()` takes them (test tools, console) and the URL overrides (`?p=`, `?c=`, `?vol=`,
`?hop=`) still win. Changing a slider or choosing a look drops values set that way under it.

The **combined sliders** (`KNOBS`) move the values under them relative to the chosen look; in the middle the look is
exactly as it comes (the values are not recomputed).

| slider | moves | range | what sets the ends |
|---|---|---|---|
| Magnetism | particle concentration, and with it Ms, muR, density, viscosity (`src/fluid.js`); below the middle the magnets' strength too (to 65 %) | -100..100: from the look's to 0.3 or 2.5 vol % (bar poles: 2.1) | above 2.5 vol % the spikes are a few cells wide and come out as grid-scale crumbs; below, digits no longer form |
| Surface tension | sigma (not the wetting angle: raised with it, the colon's dots got no fluid) | 30..300 % | above 150 % needs shorter substeps (up to 1.41 times as many at 300 %); in a strong fluid it goes down less far (not below 100 % from 2.3 vol %) |
| Thickness | drag in proportion, viscosity with its square root, at most 27 mm2/s | 20..500 % | nothing found: both ends stable; thick fluid is only slow |
| Speed | time speed (at most 1.15: each substep costs the same) and travel time per magnet, current ramp, delay between slugs when slow | 10..300 % | a change of time takes about 13 times as long at 10 % and 0.4 times as long at 300 % |
| Slug length | span and fluid per slug | -1..4 steps | 1 coil; 7 coils |
| Blob size | fluid per magnet (one value) | 80..500 mm3 | at the top the 8.5 mm pool runs short: strokes are thin, repairs stop |
| Total fluid | pool level (one value) | 4..24 mm | at 4 mm there is too little for the digits |

Tension, thickness and speed run geometrically each way from 100 % in the middle of the track. Far out digits may be
spiky, thin, slow or unreadable; the ends are where the simulation still survives:
`SURVIVE=1 TANK=full node dev/settings-ends.mjs preset 'label:magnetism=100&tension=30'` moves the values in the middle of a
change, runs on, resets and checks for NaN, volume drift, grid-scale ripple, console errors and that the digits come back.
The strict mode (without `SURVIVE`: every lit cell fed, at most ten thin) holds within magnetism -100..0, tension
80..130 %, thickness 70..150 %, speed 50..120 %, slug 0..2, blob 200..265, total fluid 8.5..13. `dev/settings-overlap.mjs`
measures which values do nearly the same thing. Of the pole shapes, style default, wide square and the two bars keep
digits; the row says so for the others.

**Saved choices and VERSION.** `config.VERSION` is stored (`ferrofluid.version`) beside everything remembered: settings
(`ferrofluid.store`: the look, and per look what was changed; total fluid is shared), tank depth and grid, render quality,
field view, 12/24 hour. A missing or different version discards all of it at load; within one version it survives a reload.
**Bump VERSION with every change that reaches the user.** URL options win and are not stored. `ferrofluid.dev` holds the
test harness's values (`tools/harness/app.mjs`); the app never writes it.

## Presets (`src/presets.js`, Settings > Look; `?preset=name`)
A preset is a set of values over the clock's own (`styles.js`); `smooth` is the default, first in the list. Choosing applies live. What
the user changes while a preset is chosen is kept under that preset's name, so switching loses nothing; reset goes back to
the preset as it comes. No preset needs a rebuild or a refill. Judge new values with `node dev/preset-eval.mjs name
'preset=smooth'` and by eye: viscosity near 30 mm2/s and above is numerically unstable, ring, pot, rod and tip poles
do not form digits, and fast hops with a thin fluid bring grid-scale grain while it moves.

**Colon dots in weak fluid** (`slug.js`, `evenDots`). The colon is formed by one slug that drops the lower dot in passing.
Below the clock's magnetic strength that slug comes out several times too big (surface tension holds it together) and
nearly all of it ended in the upper dot (up to 975 mm^3 for 230), which no drain could reach. Metering at the pool does
not work (a lone column comes up big or not at all). Instead, once the slugs are done, the coil between the dots draws a
bridge, which parts in the middle, and an overfull lower dot drains to the pool. Only under 9.5 kA/m: the clock's own
strength (`styles.js`) is untouched.

## Fluid recipe (`src/fluid.js`)
Concentration (nominal 2.1 vol %) moves Ms, muR, density and viscosity; surfactant (1 = usual dose)
moves surface tension and wetting angle. Both are exact at the clock's own values (`styles.js`). The values they set can then be set one
by one. `poolHeight` is shown as "Total fluid" and applies on refill.

## Demos (`demos.html`, `src/demos/`; linked from the settings footer)
Five scenes on one solver, always in the 19x9, 10 mm tank: film and sleeping tiles, magnet shape, volume sensing, front
glass stiffness, acceleration smoothing. Only the chosen scene is simulated. `createSolver(device, {demo: true})` adds
`options.sleep` and `options.smoother` ('normal' | 'floor' | 'off'); the defaults are the simulation as it is.
`dev/identity.html` checks that the default simulation is unchanged bit for bit.

## Resting (on; `?rest=0` simulates everything)
Fluid that has stopped is left alone, body by body. A resting 8 x 8 tile is taken off the active list exactly as a dry one
is (below the pyramid: its surface charge still counts, so it keeps acting on moving neighbours), and keeps its state,
velocities included, as if time stood still for it. Once no tile is left, `solver.step` records no work and main.js stops
redrawing while camera, coils and view are unchanged (only the dither would differ). `createSolver(device, {rest: true})`
asks for it; tools and dev pages that do not are unaffected.

**Calm** (`classify`, every self-field interval). Heights only: at rest the fluid keeps currents of several mm/s along its
contact lines that move nothing, so speed says nothing. Contact lines also breathe (up to about 80 um, periods of a second
or two). So for the first `restLearn` (2 s of fluid time) after a tile moved, each of its cells notes the range of heights
it passes through (a range over 0.2 mm, 20 x `restMove`, starts it again); from then on a cell that goes `restMove`
(10 um) beyond its range has moved. A tile rests after `restTime` (4 s) without that, so creep faster than about 5 um/s
(the 2 s after the learning) is seen.

**Bodies** (`compact`). Two tiles are linked where fluid deeper than 40 um touches their shared edge, and a group of
linked tiles is simulated while any of them, or a tile next to one, is not calm (the least `calm` travels through the
group, a tile per interval, 0.4 m/s). So a face between a resting and a simulated tile has no fluid on either side that
could cross it: nothing about how moving fluid moves is changed, and volume is exact. Closing faces inside a body, however
calm, was tried: the standing currents run through them, their water piled up and woke the tiles again and again.

**Waking.** A coil whose current changes by more than 0.001 wakes every tile its field reaches (`stir`, 42 mm x `SCALE`,
before that frame's substeps); a parameter, the hand magnet (for as long as it is held), a reset, a written height or the
switch itself wakes all; fluid arriving (a slug, a landing drop) moves the heights and links the bodies. Waking cannot
jump: the state is where it was. The clock's trim and the other side of the panel are not woken by a change of one digit.

**What it saves** (M1, solver ms per frame, rest off and on interleaved over the minute after a change, median): during
the change nothing (5.5..6.6 either way); from about 10 s the digits come to rest one by one, and from 40 s 75..87 % of the
tiles rest (2.1..2.4 ms against 5.1..6.3). Over the whole minute, mean: the former standard look 3.4 against 5.5, smooth 3.1 against 6.3,
honey 3.2 against 5.2, jelly 3.0 against 6.1, flow 2.9 against 5.9. What is left is the whole-panel work (classify, the
surface charge and its pyramid, the output pass) and the pool, about 200 tiles, which is still levelling 4 minutes after a
change (the same with resting off), so the whole tank does not come to rest between two minutes of the clock.

**What it can freeze:** motion slower than about 5 um/s, and breathing within a range a contact line had when it was
learnt. Measured: switching resting off after 59 s of it, the next 30 s move the surface as much as in a run that never
rested.
