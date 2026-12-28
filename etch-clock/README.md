# Membrane clock

A browser recreation of the ETCH clock (etchclock.ch): a blank elastic square whose face sinks in to show the time, then
relaxes. WebGPU, plain modules, no dependencies. Not affiliated with the maker; none of their images, logo or text is used.

    node tools/serve.mjs            # then open http://localhost:8150
    node tools/check.mjs            # with the server running: clock, motion against the video, depth, readability (20 s)
    tools/look.sh held 16:53 red 4  # a picture in out/: name, time, colour, seconds after the start [, camera, size]

The time shows for about 5 s on every full and half minute. Drag to look around, scroll to zoom, double-click to reset.
Settings are kept between visits and discarded when `VERSION` in `src/config.js` changes: bump it with every release.

## Inspiration
The **ETCH Clock** by 42Foundry (Lugano, Switzerland; Johnny Vaccaro, Gilles Caprari and Filippo Riva): a 40 x 40 cm
aluminium-framed square covered by a coloured elastic membrane. Digits press into the blank surface, stay for a moment and
vanish again, so the time is an event rather than a constant display.
[Maker's site](https://www.etchclock.ch/) · [Video](https://vimeo.com/193369450) · [Instagram](https://www.instagram.com/etchclock)

## How it works
- `src/sheet.js`: a damped stretched membrane on a 0.3 mm grid, pulled by suction and resting on a plate with one cavity per
  segment. The shoulders and the ridges between segments follow from that. The visible face is the underside
  smoothed over the rubber's thickness. Tension is constant (no stiffening as the rubber stretches).
- `src/light.js`: for each point in a groove, how much of the room (32 x 8 directions) it can see. Soft shadow and ambient
  occlusion are one sum, without noise.
- `src/renderer.js`: real geometry, 4x MSAA; clock shadow on the backdrop computed once. Nothing is drawn while nothing changes.
- `src/clock.js`: when to show, and the pump. `src/camera.js`, `src/meshes.js`, `src/main.js`: the rest.

## Measured, from the maker's photos and their 24 s video (vimeo.com/193369450)
| | |
|---|---|
| Segments | all move together |
| Sink | half the final contrast after 0.3 s, 85 % after 0.6 s, complete at about 1 s; no overshoot |
| Release | slow at first, to 55 % in 0.75 s, then quick; flat after about 1.4 s in all |
| Digit block | 35 % of the width, 54 % of the height, centred; outlines traced from the close-up |
| Edges | crisp outline, rounded lip, sloping walls, soft flat floor |
| Frame | lip about 2.6 mm, dark gap about 2 mm, about 45 mm deep |

"Contrast" is the mean change in brightness over the digits, which stands in for depth. `check.mjs` measures the page the same way.

## Guessed
- The mechanism. The maker does not publish it; suction into cavities fits the two-stage release and the flat floors.
- Depth (6 mm), wall slope, rubber thickness, small differences in speed between segments.
- Hold time: 5 s. The video holds for about 3 s, and may be cut.
- With "Keep showing", only the segments that differ move when the minute changes; new ones wait until the old ones have let go.
