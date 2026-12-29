// Controls, a resize to a tall window, and the colour changes not covered by strip.mjs.
export default async ({ page, ev, log, shot, sleep }) => {
  const out = process.env.OUT;
  await page('http://localhost:8190/');
  await sleep(2500);
  const s = () => ev(`[__ink.state().clock, __ink.state().u.toFixed(1), __ink.state().ink, document.getElementById('speed').textContent, document.getElementById('hours').textContent]`);
  log('load', await s());
  await ev(`document.getElementById('next').click()`); await sleep(5000); log('next', await s()); await shot(`${out}/next.png`, 0.5);
  await ev(`document.getElementById('speed').click()`); await sleep(1500); log('back', await s());
  await ev(`document.getElementById('speed').click()`); await sleep(500); log('4x', await s());
  await ev(`document.getElementById('hours').click()`); await sleep(500); log('12h', await s(), await ev(`localStorage.getItem('ink-clock')`));
  await ev(`localStorage.setItem('ink-clock', JSON.stringify({ version: 'old', speed: 12 }))`);
  await page('http://localhost:8190/'); await sleep(1000); log('old version discarded', await s(), await ev(`localStorage.getItem('ink-clock')`));
  // the last two inks: shell -> viridian on screen, then porcelain on viridian, and the change itself
  await page();
  await ev(`__ink.restart(new Date().setHours(11, 10, 57, 0), 4)`);
  let done = 0;
  for (const [n, u] of [['v-hold', 16], ['solid', 59.9], ['turn', 60.6], ['porcelain', 74]]) {
    await ev(`__ink.advance(${u - done})`); done = u; await shot(`${out}/${n}.png`, 0.5);
  }
  await ev(`localStorage.clear()`);
};
