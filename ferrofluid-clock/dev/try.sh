#!/bin/sh
# try.sh name 'solver json' 'clock json' [extra query] [wait ms]
enc(){ node -p 'encodeURIComponent(process.argv[1])' "$1"; }
PORT=$((8210 + $$ % 500))
tools/run.sh $PORT "http://localhost:$PORT/index.html?ui=0&time=12:34&p=$(enc "$2")&c=$(enc "$3")&${4:-instant}" --until 'window.app&&app.ready' --wait ${5:-6000} --size ${SIZE:-1100x620} --out dev/out/$1.png --timeout $((${5:-6000}+20000)) --eval 'app.solver.stats()' | tr -d '\n'; echo " $1"
