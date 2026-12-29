# Ink clock

A clock made of ink in water. Each minute the time is written by drops of one pigment falling into a tank of the
last one. The strokes curl and fray, the rain thickens, and by the end of the minute the tank is solid in the new
colour. Then the next time is written on top in a contrasting one.

One minute, from the first drops to the next time:

![cycle](shots/cycle.png)

## Inspiration

An original idea, not a recreation: ink dropped into water, where the slow blurring itself shows the minute passing.

## Run

```bash
node tools/serve.mjs 8190
```

Open <http://localhost:8190> in a browser with WebGPU. No dependencies and no build step.

## Versions

Pick with the first button or V (or `?v=1`…`4`). Switching starts the minute again on a plain tank.

| | | |
|---|---|---|
| 1 | Ink drops | The first version: many small drops of covering ink; heavy rain fills the tank. |
| 2 | Food colour | The default. Fewer drops, thin water; the dye spreads until it colours the whole tank, with no more drops. |
| 3 | Big drops | Fewer and larger still, livelier, harder to read. |
| 4 | Poured | A dropper draws each stroke once; most readable at first, then it billows. |

In 2–4 each drop is concentrated dye: what colours the water is the amount at each spot, and a little goes a long
way. The amount is conserved well enough that the tank ends solid from what was poured. The strength of the tint
rises over the second half of the minute, and in the last 10 s any water still pale is topped up: both are hidden
help. Their water is a little larger than the window, so the walls are out of sight.

The sections "One minute" and "The hidden help" below describe version 1.

## Controls

Controls (they hide when the mouse rests): **Next change** (N) fast-forwards to the next time, **Live / 4× / 12×**
(S), **12 h / 24 h** (H), **Full screen** (F). After running ahead, the middle button reads **Back to now**.

`?t=10:07:50` starts at that time. `?manual` stops the clock for the check scripts.

## One minute

The next digits start 3 s before the minute turns. Seconds below count from then.

| Seconds | What happens |
|---|---|
| 0–9 | drops fall along the strokes; the water is settling |
| 9–30 | readable; slow curls, a few fresh drops |
| 30–45 | currents rise, rain starts across the whole tank |
| 45–59 | heavy rain, stirring and diffusion until the tank is one colour |

Colours in order: porcelain, sumi black, saffron, indigo, shell pink, viridian, then round again.

## How it works

- `src/shaders.js`, `src/sim.js`: a 2D fluid (stable fluids with a pressure solve) carrying six pigment shares,
  advected with a MacCormack step so filaments stay sharp. The shares always sum to one, so colour cannot drift.
  Each drop paints a ragged disc, pushes the water aside and stirs small vortices at its rim.
- `src/schedule.js`: version 1's drops and water. `src/versions.js`: the list of versions and the other three.
- `src/pigment.js`: each ink is a reflectance spectrum; mixes use Kubelka-Munk, with lightness pulled toward
  the plain share of each ink so that pale inks cover as well as dark ones.
- `src/digits.js`: rounded digit skeletons and their layout (two rows on a tall window).

## The hidden help

Real ink never gathers into numbers. Here:

1. Drops land on the strokes of the digits.
2. The water is kept calm while they are read.
3. A slow flow along (not toward) each stroke draws the blots into filaments.
4. In the last 8 s any remaining pale patches take up the new ink, unevenly. It is small, but it is a fade.

An inward pull toward the strokes was tried and removed: it also copies ink elsewhere and leaves flat patches.

## Guessed

Drop sizes, timing, current strengths, diffusion rates, the colours and the lightness/hue balance in mixing were
all set by eye. None of it is measured from real ink, and the tank is flat: there is no depth or falling plume.

## Checks

```bash
node tools/drive.mjs tools/strip.mjs   # T=10:07:57 AT=8,30,46,59.9 OUT=dir STATS=1
node tools/drive.mjs tools/soak.mjs    # FROM=0 CYCLES=10
node tools/drive.mjs tools/perf.mjs
```

They need Chrome and the server on port 8190.
