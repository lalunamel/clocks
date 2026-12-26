(async()=>{const out=[];const D=app.device,q=D.queue,t0=performance.now();let gpu=[],n=0;const os=q.submit.bind(q);
q.submit=b=>{const t=performance.now();os(b);n++;q.onSubmittedWorkDone().then(()=>gpu.push(performance.now()-t))};
for(let k=0;k<17;k++){gpu=[];n=0;const a=performance.now();await new Promise(r=>setTimeout(r,2000));const w=performance.now()-a;gpu.sort((x,y)=>x-y);
let tiles=null;try{const r=await app.solver.activeTiles();tiles=typeof r==="number"?r:(r.length??JSON.stringify(r).slice(0,60))}catch(e){tiles=e.message}
out.push([Math.round((performance.now()-t0)/1000),+(n/w*1000).toFixed(0),+(gpu[gpu.length>>1]||0).toFixed(1),app.quality.level,tiles].join(' '))}return out})()
