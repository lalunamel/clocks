#!/bin/sh
# run.sh <port> <shot args...>: serve, shoot, stop
P=$1; shift; node "$(dirname "$0")/serve.mjs" $P >/dev/null & S=$!; sleep 0.5; node "$(dirname "$0")/shot.mjs" "$@"; kill $S
