#!/bin/sh
# sweep.sh <query> <wait ms> <sheet size> then name|solver json|clock json ... ; two at a time
Q=$1; W=$2; SZ=$3; shift 3; L=; i=0
for a in "$@"; do n=${a%%|*}; r=${a#*|}; dev/try.sh "$n" "${r%%|*}" "${r#*|}" "$Q" $W & L=$L,$n; i=$((i+1)); [ $((i%2)) = 0 ] && wait; done; wait
dev/sheet.sh ${L#,} $SZ >/dev/null
