#!/bin/sh
# fer.sh test [extra query]: bench.sh with the Ferrolic style (params and slug transport). Tests: start | change | run | lift
P=$(node -e "import('./src/styles.js').then(m=>{const {poleR,poleRet,...p}=m.STYLES.ferrolic.params;console.log(JSON.stringify({...p,POLE_R:poleR,POLE_RET:poleRet}))})")
V=$(node -e "import('./src/styles.js').then(m=>console.log(m.STYLES.ferrolic.clock.volumePerBlob))")
NAME=${NAME:-fer_$1} TMO=${TMO:-110000} sh dev/bench.sh $1 "$P" '{"mode":"slug"}' "vol=$V&$2"
