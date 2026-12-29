// GPU cost per step and live frame rate.
export default async ({ page, ev, log, sleep }) => {
  await page();
  if (process.env.V) await ev(`__ink.use(${+process.env.V})`);
  await ev(`__ink.restart(new Date().setHours(10, 8, 0, 0))`);
  for (const [name, at] of [['forming', 6], ['stirred', 46]]) {
    await ev(`__ink.advance(${at} - __ink.state().u)`);
    log(name, await ev(`(async () => { const t = performance.now(); await __ink.advance(5, 1 / 60); return ((performance.now() - t) / 300).toFixed(2) + ' ms per step'; })()`));
  }
  log(JSON.stringify(await ev('__ink.state().size')));
  for (const q of ['', '?speed=12']) {
    await page('http://localhost:8190/' + q);
    if (q) await ev(`(() => { const b = document.getElementById('speed'); b.click(); b.click(); })()`);
    await sleep(4000);
    log(q || 'live', await ev(`new Promise(r => { const d = []; let last = performance.now(); const f = t => { d.push(t - last); last = t; if (d.length < 240) requestAnimationFrame(f); else { d.sort((a, b) => a - b); r('median ' + d[120].toFixed(1) + ' ms, 95th ' + d[228].toFixed(1) + ' ms'); } }; requestAnimationFrame(f); })`), JSON.stringify(await ev('__ink.state()').then(s => [s.clock, s.u])));
  }
  await ev(`localStorage.clear()`);
};
