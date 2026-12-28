#!/bin/sh
# drop.sh 'params' ... : compact droplet-fall summary
export TMO=40000
for p in "$@"; do echo "== $p"; dev/bench.sh drop "$p" | python3 -c '
import sys,json; s=sys.stdin.read(); d=json.loads(s[s.index("{\n"):s.rindex("}")+1])
for x in d["drops"]:
  f=x["shape"].split(" | "); print(x["vol"],x["mmPerS"],"|",f[1],"|",f[2],"|",f[3],"|",f[-1])'; done
