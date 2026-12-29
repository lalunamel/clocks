// Saves runs of frames 1/60 s apart. A repeating pattern would make neighbours differ more than frames 4 apart.
export default async ({ page, ev, shot }) => {
  await page();
  await ev(`__ink.use(${+(process.env.V || 2)})`);
  await ev(`__ink.restart(new Date().setHours(10, 7, 57, 0))`);
  let done = 0;
  for (const u of [20, 36, 46, 52]) {
    await ev(`__ink.advance(${u - done})`); done = u;
    for (let i = 0; i < 6; i++) { await ev(`__ink.advance(1 / 60, 1 / 60)`); await shot(`${process.env.OUT}/u${u}-${i}.png`, 0.5); done += 1 / 60; }
  }
};
