#!/bin/sh
# long.sh from [n] [clock json]: dev/long.html, one line per change, then the repair counts
C=$3; [ -n "$C" ] || C='{}'
PORT=$((8800 + $$ % 100))
tools/run.sh $PORT "http://localhost:$PORT/dev/long.html?from=$1&n=${2:-14}&c=$(node -p 'encodeURIComponent(process.argv[1])' "$C")" --until 'window.done' --wait 100 --timeout ${TMO:-110000} --size 300x200 --eval 'window.res.rows.join(";")+";"+window.res.repairs+" nan "+window.res.nan' 2>&1 | tail -1 | tr ';' '\n' | tr -d '\\"'
