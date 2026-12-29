# Rain clock

A clock made by rain, two ways. Plain ES modules and WebGL2, no dependencies, no build.

    node tools/serve.mjs 8200

- http://localhost:8200 — **plate**: drops land on a window with a rainy street behind it; the digits are
  patches of the glass that hold water.
- http://localhost:8200/page.html — **page**: drops soak into a sheet of paper, then it dries.

Controls: time, Now, Start again, Faster (4x). Nothing is saved. Address options: `?t=11:11&seed=3`.
A full-window view reads best in a landscape window.

## Inspiration
An original idea, not a recreation: raindrops gathering on a plate, and rain spotting a page. The plate takes its merging,
rounded strokes from the [ferrofluid clock](../ferrofluid-clock/).

## How it works
**Plate** (`src/plate-sim.js`, on the CPU). Water is a set of round bodies. Rain adds drops at random; touching drops
merge, conserving volume; heavy ones run down, wandering, leaving small drops and a damp film. Each stroke is a chain
of places that hold water: a drop landing there stops, creeps to the middle and grows a bead; beads that touch grow a
neck and level out into one ridge. An overfull stroke lets a drop out, which runs away. `src/plate-render.js` turns
the bodies into a height field and lights it as clear water (refraction, rim, bright crescent, glints, shadow).

**Behind the glass** (`src/plate-scene.js`). A dusk street, painted once, soft and out of focus; each frame adds
falling drops at three depths, splash rings on the road and shimmering lamp reflections. The water on the glass shows
it upside down, like a small lens.

**Page** (`src/paper-sim.js`, on the GPU). Each texel holds water, dissolved size, what has been left behind and a slow
memory of damp. Water wicks only above what the fibres cling to, so a wet patch has an edge; it dries fastest there,
which leaves a tide line. `src/page-rain.js` aims most drops along the strokes. A cycle is about a minute: rain to 34 s,
dry from 43 s. Live, cycles end on the minute. Old rings stay, fainter.

## What is guessed
Nothing is measured from real water or paper. Drop sizes, rain rate, evaporation, wicking speed and all the light are
tuned by eye. The plate's strokes are a model of a wettable patch (a chain of beads), not a fluid solve, so their
outline follows the digit's drawn line closely. The 4x option and the one-minute cycle are far faster than real life.

## Not done
The plate has no change from one time to the next; a new time starts from an empty plate. A window resize that changes
the shape starts again.

## Checks
    node tools/sim-check.mjs 600          # plate without a picture: fill, water, ledger, NaN
    node tools/strip.mjs "http://localhost:8200/?hold&t=18:08&seed=7" /tmp/x 8,30,60    # frame strip (needs Chrome)
