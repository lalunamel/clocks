# 24 clocks

A browser recreation of a wall clock made of 24 small analogue clocks that dance between minutes. After ClockClock 24
by Humans since 1982; not affiliated with them.

    node tools/serve.mjs 8160     # then http://localhost:8160
    tools/check                   # syntax, node tests, a headless Chrome smoke test
    tools/check --quick           # without the browser

No dependencies, no build. Needs WebGL2. Move the pointer for the controls; `d` dances now.

`node tools/shot.mjs <url> --size 1600x1000 --until window.app --eval 'app.still(12)' --out f.png` takes a picture of
the pose 12 s from now. What was measured and what was guessed: `SPEC.md`.

## Inspiration
**ClockClock 24** by Humans since 1982, the Stockholm studio of Per Emanuelsson and Bastian Bischoff: 24 analogue clocks in
one panel whose hands turn in choreographed patterns, then line up to spell the time in digits. It grew out of their student
idea of using clocks as a moving typeface, first shown as the larger ClockClock.
[ClockClock 24, black](https://www.humanssince1982.com/en-us/products/clockclock-24-black) ·
[Video](https://vimeo.com/174226879) ·
[Studio](https://www.humanssince1982.com/studio) ·
[The original ClockClock, Dezeen 2009](https://www.dezeen.com/2009/05/17/the-clock-clock-by-humans-since-1982/)
