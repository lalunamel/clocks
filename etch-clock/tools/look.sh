#!/bin/sh
# Pictures of the running page (npm-free): tools/look.sh name time colour seconds ['az:0,el:0,zoom:2'] [size]
# seconds counts from the moment the sheet starts to sink; after 9 s it is let go, so 9.4 is mid-release.
cd "$(dirname "$0")/.." && mkdir -p out
node tools/shot.mjs http://localhost:${PORT:-8150}/ --until window.app --wait 0 --size "${6:-1211x908}" --out "out/$1.png" --eval "(async()=>{
 app.manual(true); app.settings.keep=false; app.settings.colour='$3'; await app.run(25); app.time('2026-01-01T$2:03'); app.settings.keep=true; app.camera.set({${5:-}});
 await app.run(Math.min($4,9)); if($4>9){app.settings.keep=false; await app.run(5.0); await app.run($4-9)}
 document.getElementById('bar').style.display='none'; app.redraw(); app.tick(0); await app.device.queue.onSubmittedWorkDone(); return app.clock.text})()"
