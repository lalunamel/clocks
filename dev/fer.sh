#!/bin/sh
# fer.sh test [extra query]: bench.sh with the clock's parameters and controller options. Tests: start | change | run | lift
P=$(node -e "import('./src/styles.js').then(m=>{const {poleR,poleRet,...p}=m.STYLE.params;console.log(JSON.stringify({...p,POLE_R:poleR,POLE_RET:poleRet}))})")
V=$(node -e "import('./src/styles.js').then(m=>console.log(m.STYLE.clock.volumePerBlob))")
NAME=${NAME:-fer_$1} TMO=${TMO:-110000} sh dev/bench.sh $1 "$P" '' "vol=$V&$2"
