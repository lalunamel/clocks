#!/bin/sh
tools/run.sh 8299 "http://localhost:8299/dev/sheet.html?n=$1" --wait 500 --size ${2:-1900x1130} --out dev/out/sheet.png
