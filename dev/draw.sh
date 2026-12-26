#!/bin/sh
# draw.sh '[[D8,D7,t7,T0],...]' 'params json'
enc(){ node -p 'encodeURIComponent(process.argv[1])' "$1"; }
PORT=$((8800 + $$ % 90))
tools/run.sh $PORT "http://localhost:$PORT/dev/draw.html?v=$(enc "$1")&p=$(enc "$2")&$3" --until 'window.done' --wait 50 --timeout 110000 --size 400x300 --eval 'window.res'
