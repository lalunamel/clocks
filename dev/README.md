# Testing

    node tools/check.mjs              # quick: about a minute
    node tools/check.mjs full         # everything, ending with a real-time frame rate check
    node tools/check.mjs --only depth-4,magnet-ring          # some scenarios or tests (--list names them)
    node tools/check.mjs --only default --set 'depth=20&grid=31x15&magShape=pot&conc=4'
    node tools/check.mjs full --baseline                     # keep these results as the last good ones
    node tools/check.mjs full --calibrate 3                  # the same, with tolerances measured from 3 jittered runs
    node tools/harness/daemon.mjs status | stop              # the shared browser
    node tools/harness/prove.mjs                             # is fast-forward still the same as the app?
    node tools/ff.mjs --change 12:35 --out f.png             # one quick look

Exit status is nonzero on a regression against `tools/baseline.json`, a NaN, volume drift over 0.5 %, a console error
or a new test failure. Results: `dev/out/check/summary.txt`, `sheet.png` (one picture per reading), `results.json`.

`--set` takes `depth`, `grid`, `style`, `p={...}`, `c={...}` and every row of the settings panel by its key
(`magShape`, `polarity`, `conc`, `surfactant`, `span`, `slew`, `hopTime`, `poolHeight`, ...), in the panel's units.
With `--set`, readings are compared with a baseline made with the same `--set`, if there is one.

`full` also runs `rosensweig`: the solver against a published experiment on a flat layer (critical field, spike height,
volume). The whole study is `node dev/rosensweig.mjs 'job=threshold' 'job=curve&induced=1' ...`; set-up, field
conversion and the other jobs are at the top of `dev/rosensweig.html`.

solver-test cases c, f and g fail today. They are listed as KNOWN FAILURE, never as passes.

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

## Looking at particular things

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
