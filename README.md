# 24 clocks

A browser recreation of a wall clock made of 24 small analogue clocks that dance between minutes. After ClockClock 24
by Humans since 1982; not affiliated with them.

    node tools/serve.mjs 8160     # then http://localhost:8160
    tools/check                   # syntax, node tests, a headless Chrome smoke test
    tools/check --quick           # without the browser

No dependencies, no build. Needs WebGL2. Move the pointer for the controls; `d` dances now.

`node tools/shot.mjs <url> --size 1600x1000 --until window.app --eval 'app.still(12)' --out f.png` takes a picture of
the pose 12 s from now. What was measured and what was guessed: `SPEC.md`.
