// Long run: CYCLES colour cycles (FROM = first cycle index) at a coarse step, checking the tank at the end of each.
export default async ({ page, ev, log, shot }) => {
  const e = process.env, from = +(e.FROM || 0), n = +(e.CYCLES || 10);
  await page();
  if (e.V) await ev(`__ink.use(${+e.V})`);
  await ev(`__ink.restart(new Date(2026, 0, 1, 0, 0, 0).getTime() + ${from} * 60000, ${from % 6})`);
  const t0 = Date.now();
  let worst = 1, worstKm = 0, bad = 0;
  for (let c = 0; c < n; c++) {
    await ev(`__ink.advance(${c ? 60 : 59.9}, 1 / 15)`);
    const s = await ev('__ink.stats()'), st = await ev('__ink.state()');
    worst = Math.min(worst, s.inkP1); bad += s.nan + s.badSum + st.errors.length; worstKm = Math.max(worstKm, s.maxSpeed);
    log(`cycle ${from + c} ${st.clock} ink ${st.ink}: mean ${s.inkMean.toFixed(4)} p1 ${s.inkP1} nan ${s.nan} badSum ${s.badSum}`);
    if (Date.now() - t0 > +(e.BUDGET || 80) * 1000) break;
  }
  log(`worst p1 ${worst}, problems ${bad}, max speed ${worstKm.toFixed(3)}`);
  if (e.OUT) await shot(`${e.OUT}/soak-end-${from}.png`, 0.5);
};
