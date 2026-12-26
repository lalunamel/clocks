#!/bin/sh
# bench.sh test ['params json'] ['clock json'] [extra query] ; prints results, writes dev/out/bench_$NAME.png
enc(){ node -p 'encodeURIComponent(process.argv[1])' "$1"; }
P=$2; [ -n "$P" ] || P='{}'; C=$3; [ -n "$C" ] || C='{}'
PORT=${PORT:-$((8740 + $$ % 200))}
tools/run.sh $PORT "http://localhost:$PORT/dev/bench.html?t=$1&p=$(enc "$P")&c=$(enc "$C")&$4" --until 'window.done' --wait 50 --timeout ${TMO:-85000} --size 1280x640 --out dev/out/bench_${NAME:-$1}.png --eval 'window.res'
