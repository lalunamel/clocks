#!/bin/sh
# ripple.sh ['params json'] [extra query]
enc(){ node -p 'encodeURIComponent(process.argv[1])' "$1"; }
P=$1; [ -n "$P" ] || P='{}'
PORT=$((8800 + $$ % 90))
tools/run.sh $PORT "http://localhost:$PORT/dev/ripple.html?p=$(enc "$P")&$2" --until 'window.done' --wait 50 --timeout 100000 --size 300x200 --eval 'window.res' | grep -v 404 | tr -d ' \n'; echo " $1 $2"
