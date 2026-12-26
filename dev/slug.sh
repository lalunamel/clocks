#!/bin/sh
# slug.sh name 'js body of f(t)' T dt cols [extra query]; film strip in dev/out/$name.png, volumes on stdout
enc(){ node -p 'encodeURIComponent(process.argv[1])' "$1"; }
PORT=$((8800 + $$ % 90))
tools/run.sh $PORT "http://localhost:$PORT/dev/slug.html?f=$(enc "$2")&T=$3&dt=$4&cols=$5&$6" --until 'window.done' --wait 50 --timeout 100000 --size ${SIZE:-1600x800} --out dev/out/$1.png --eval 'window.res'
