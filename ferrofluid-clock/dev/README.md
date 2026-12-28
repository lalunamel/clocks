# Testing

    node tools/check.mjs              # quick: about a minute, plus the ui groups that the changed files call for
    node tools/check.mjs full         # everything, ending with a real-time frame rate check
    node tools/check.mjs --only depth-4,magnet-ring          # some scenarios or tests (--list names them)
    node tools/check.mjs --only default --set 'depth=20&grid=31x15&magShape=pot&conc=4'
    node tools/check.mjs full --baseline                     # keep these results as the last good ones
    node tools/check.mjs full --calibrate 3                  # the same, with tolerances measured from 3 jittered runs
    node tools/harness/daemon.mjs status | stop              # the shared browser
    node tools/harness/prove.mjs                             # is fast-forward still the same as the app?
    node tools/ff.mjs --change 12:35 --out f.png             # one quick look
    node dev/ui-test.js mouse settings        # groups of the ui test: freeform mouse settings tank field quality demos
    node tools/check.mjs --ui mouse,tank      # the same through check; --since <ref> moves the point quick compares with

Exit status is nonzero on a regression against `tools/baseline.json`, a NaN, volume drift over 0.5 %, a console error
or a new test failure. Results: `dev/out/check/summary.txt`, `sheet.png` (one picture per reading), `results.json`.

`--set` takes `depth`, `grid`, `p={...}`, `c={...}`, every slider of the settings panel by its key (`magnetism`,
`tension`, `thickness`, `speed`, `slug`, `volumePerBlob`, `poolHeight`, `magShape`) and every value under them (`conc`,
`surfactant`, `span`, `slew`, `hopTime`, `polarity`, ...; `RAW` in `src/settings.js`, with their units).
A page that writes the app's storage itself must also write `ferrofluid.version` (`config.VERSION`), or it is discarded.
**Bump `VERSION` with every change that reaches the user** (SPEC.md, "Settings").
With `--set`, readings are compared with a baseline made with the same `--set`, if there is one.
`feedback=off` turns the steep-surface correction off (the app has it on).

`full` also runs `rosensweig`: the solver against a published experiment on a flat layer (critical field, spike height,
volume). The whole study is `node dev/rosensweig.mjs 'job=threshold' 'job=curve&induced=1' ...`; set-up, field
conversion and the other jobs are at the top of `dev/rosensweig.html`.

solver-test cases c, f and g fail today. They are listed as KNOWN FAILURE, never as passes.

The app rests calm fluid (SPEC.md, "Resting"); `?rest=0`, or `app.solver.options.rest = false` in a page (switching wakes
everything), simulates everything, which is the comparison to make after a change to the solver. Dev pages that call
`createSolver` themselves are without resting unless they ask. `app.solver.restState()` and `tileCalm()` say what sleeps;
solver-test (h) covers rest, waking, volume and a creeping drop.

## How it works

- **Fast-forward**: the app is loaded unchanged; `tools/harness/page.js` holds `requestAnimationFrame` and calls the
  app's own `frame()` with a made-up 60 Hz clock, skipping the render. Volume readbacks arrive one frame later, as they
  mostly do live. About twice real time (the solver's GPU time is the limit).
- **Snapshots** (`dev/snapshots`, ignored by git, about 25 MB each, newest 24 kept): the settled 12:34 per build and
  settings. The key hashes every file under `src/` except the renderer and the demos, the harness's page script and the
  Chrome version. `--fresh` ignores them.
- **One browser**: a daemon holds one headless Chrome, one job at a time, and exits after 10 idle minutes. A new scratch
  page or checkout needs nothing special: each job serves its own checkout on a port in 8900-8999.
- To use the harness from another script: `tools/harness/` `connect()`, `serve()`, `openSettled()`.

## The one-digit tank

`?tank=digit` builds a small tank: one digit, a column of magnets either side of it (5 x 9 on the 19x9 grid), 192 x 320
cells (80.6 mm wide). Cells, time step, magnets, depth and resting pool level are the full tank's, and the wall is 26 mm
from the digit's outer magnets (the full tank's end digits: 22 mm). It is a build option like depth and grid (19x9,
25x12, 31x15), not offered in the app. It shows the last digit of the time: `00:08` is an 8, through the slug controller.
It runs about 3.4 times as fast as the full tank (6.7 against 2 simulated s per wall s): it is 3.3 times narrower.

    node tools/check.mjs --only tank1                     # forms 1, changes to 2, then 8
    node tools/ff.mjs --set tank=digit --digits 1,2,8 --sets 'drag=15;drag=25;p.indSat=4;c.settleTime=2'
    node dev/remnants.mjs name 'tank=digit' 40            # stuck fluid
    node dev/tank-compare.mjs 3                           # is it still like the full tank? (about 3 minutes)

Use it for: stuck fluid, the sway after a change, slug transport within a digit, the fluid recipe, magnet shapes, solver
changes. Then confirm what you found in the full tank.

Do **not** use it for: anything between digits (a neighbour's far field, the colon, fluid wandering between digits,
freeform patterns wider than one digit), pool-wide flow and sloshing, how four digits share the pool, the controller's
learning over many draws, or the full clock's frame rate and GPU time.

How alike (3 runs each, 1 -> 2 -> 8): blob volumes, thin cells, roughness, fluid left in unlit cells, slug times and the
sway from 2 s on are mostly within the spread of the full tank's own digit places. Differences:
- After forming, the pool stands a little higher (one digit takes less than four per mm of width; up to 0.4 mm of mean
  height after a 2). `--set poolHeight=7.9` for this tank alone matches the full face's level better.
- In the first second after a change to 2, the frozen sway is outside the full spread in some runs (sideways often less,
  up and down up to twice as much).
- A small tank's run is one sample: it has one digit place where the full tank has four, and jittered runs of it often
  come out almost alike. Thin and missing cells in particular flip with timing. Compare parameter sets over several
  changes, not one.

## The ui test

About a minute for all of it (`--times` shows each check). Simulated waits are fast-forwarded (`tools/harness/warp.js`),
blocks run side by side in pages of their own with their apps at one frame a second, and the frame rate checks come last
with nothing else running. `full` runs every group; `quick` picks them from `git diff` against where the branch left
`main`, plus uncommitted files (`UI_FILES` in `tools/check.mjs`; a source file not listed there runs all). A new check
that depends on real frames going by (something happening, or not, during a real sleep) sets `window.__every = 1` first.

## Looking at particular things

    node dev/liquid.mjs name 'preset=smooth'        # pool pieces and bare floor, loose drops, slivers, thin cells
    node dev/wetting.mjs 'jobs=slide,level'        # is the contact line free? drops under gravity, a pool with a hole
    node dev/par.mjs jobs.txt 6                    # such jobs side by side, a browser each
    node dev/settings-ends.mjs smooth 'fast:speed=120' 'weak:magnetism=-100&tension=130'   # is it still a decent clock?
    SURVIVE=1 TANK=full node dev/settings-ends.mjs smooth 'far:tension=300&speed=300'   # does the simulation survive the far ends?
    node dev/settings-overlap.mjs run smooth 0 6   # (then `report smooth`) which values do nearly the same
    node dev/preset-eval.mjs name 'preset=smooth'   # settling, thin cells, colon and grain over many changes, with pictures
    node dev/remnants.mjs name 'conc=1' 8     # fluid left standing where no coil is lit, over many changes
    node dev/wobble.mjs 'only=frozen' 14      # how motion dies out after a change (live and/or frozen currents)
    node dev/render-quality.mjs 3             # the picture at each quality rung against a supersampled reference

## Limits

- One run is one timing. A frame of difference in when a readback arrives moves which cells come out thin (by a few, on
  the same build), so small changes in `thin`, `blob` or `strays` mean nothing; the tolerances allow for it.
- Not covered: how the picture looks (read the contact sheet), pointer and UI behaviour beyond ui-test, long runs
  (hours), the hand magnet's effect on the fluid, the demos page beyond ui-test.
- quick has no thin or deep tank: a change to the front-glass behaviour needs `--only depth-4,depth-20` or full.
- The GPU device is now and then lost in a long run (seen twice in about 200 scenarios, cause unknown). The job is run
  again in a new browser and the summary says so.
- GPU times and frame rates move with whatever else uses the GPU, including the app open in another window.
- `tools/shot.mjs` and the older `dev/*.sh` scripts start their own Chrome and do not take the lock.

## On a Windows PC
The harness also runs there (Node and Chrome, nothing else; over SSH too). The browser's lock is a named pipe; jobs given different
`FERRO_SOCKET` names (`\\.\pipe\anything`) get a browser each and run side by side, which a large GPU has room for. Results are close to, but not
bit-identical with, another GPU's: compare before and after on one machine.

`FERRO_FLAGS` adds Chrome flags (split on spaces; none by default), taking effect when a browser starts (a daemon already
running keeps its own). On a fast GPU the WebGPU validation on one CPU core is what limits a run: for sweeps,
`FERRO_FLAGS=--enable-dawn-features=skip_validation` is several times faster with the same readings. Leave validation on for
anything that tests code: shader or pipeline changes, the ui test, `full`, baselines and the bit-identity proof.
