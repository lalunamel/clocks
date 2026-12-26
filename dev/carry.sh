#!/bin/sh
# carry.sh 'params|clock' ...
export TMO=60000
for a in "$@"; do p=${a%%|*}; c=${a#*|}; [ "$c" = "$a" ] && c=; echo "== $a $(NAME=carry dev/bench.sh carry "$p" "$c" | python3 -c '
import sys,json; s=sys.stdin.read(); d=json.loads(s[s.index("{\n"):s.rindex("}")+1]); print(d["keep"],d["neighbour"],"hops",d["hops"],"stray",d["strayVol"])')"; done
