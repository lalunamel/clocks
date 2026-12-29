// Screenshots through one or more cycles.
// node tools/drive.mjs tools/strip.mjs   with env: T=12:07:57 CYCLES=1 AT=3,8,16,26,36,46,56,60 OUT=dir SCALE=0.5
export default async ({ page, shot, ev, log }) => {
  const e = process.env;
  const at = (e.AT || '3,8,16,26,36,46,56,59.9').split(',').map(Number);
  await page();
  const [h, m, s = 0] = (e.T || '10:07:57').split(':').map(Number);
  if (e.V) await ev(`__ink.use(${+e.V})`);
  await ev(`__ink.restart(new Date().setHours(${h},${m},${s},0), ${+(e.INK || 0)})`);
  let done = 0;
  for (let c = 0; c < +(e.CYCLES || 1); c++) for (const u of at) {
    const goal = c * 60 + u;
    await ev(`__ink.advance(${goal - done})`);
    done = goal;
    await shot(`${e.OUT}/c${c}-u${String(Math.round(u)).padStart(2, '0')}.png`, +(e.SCALE || 0.5));
    if (e.STATS) log(c, u, JSON.stringify(await ev('__ink.stats()')));
  }
  log(JSON.stringify(await ev('__ink.state()')));
};
