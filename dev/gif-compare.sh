#!/bin/sh
# gif-compare.sh [name] [extra query]: film the clock as the GIF was filmed; sheet in dev/out/$name.png (5x3, 0.14 s apart).
# Compare with dev/out/gif_a.png (first 15 GIF frames) and gif_b.png (the rest: add t0=2.1).
PORT=${PORT:-$((8800 + $$ % 90))}
tools/run.sh $PORT "http://localhost:$PORT/dev/gif.html?$2" --until 'window.done' --wait 50 --timeout 115000 --size ${SIZE:-1966x1180} --out dev/out/${1:-cmp}.png --eval 'window.res'
