// What check.mjs runs. A scenario gets `t` (see check.mjs):
//   t.settled(set)            the app with 12:34 formed and settled under these overrides (from a snapshot when there is one);
//                             records the metrics of that start as the reading "start"
//   t.change(page, label, t)  sets the time, runs until settled, records the reading
//   t.hold(page, label, s)    runs s seconds as it is, records the reading
import { PRESETS, DEFAULT_PRESET } from '../../src/presets.js';

const freeform = (name, set) => async t => {
  const page = await t.settled({}, { silent: true });
  await page.eval(`app.setMode('freeform')`);           // the magnets that hold the digits stay on
  for (const [k, v] of Object.entries(set)) await page.eval(`app.settings.set('${k}', ${JSON.stringify(v)})`);
  await t.hold(page, name, 4);
};
/** change settings while the digits stand, change the time; then put the defaults back and change it again */
const extreme = set => async t => {
  const page = await t.settled({}, { silent: true });
  for (const [k, v] of Object.entries(set)) await page.eval(`app.settings.set('${k}', ${v})`);
  await t.change(page, 'change', '12:35', { max: 40 });
  await page.eval('app.settings.reset()');
  await t.change(page, 'recovery', '12:36', { max: 40 });
};
const build = set => async t => { const page = await t.settled(set); await t.change(page, 'change', '12:35'); };

// a preset from the pool, then two changes of time
const preset = name => async t => {
  const page = await t.settled({ preset: name });
  await t.change(page, '12:35', '12:35');
  await t.change(page, '20:08', '20:08');
};

// the one-digit tank (?tank=digit): 1, then 2, then 8, through the slug controller
const oneDigit = async t => {
  const page = await t.settled({ tank: 'digit' }, { time: '00:01' });
  await t.change(page, '2', '00:02', { max: 40 });
  await t.change(page, '8', '00:08', { max: 40 });
};

// a bar shape, which the controller drives in its own way: formed from the pool, then changes of time
const bars = magShape => async t => {
  const page = await t.settled({ magShape });
  await t.hold(page, 'formed', 30);      // (barH is still forming when the start is read)
  await t.change(page, '12:35', '12:35', { max: 45 });
  await t.change(page, '20:08', '20:08', { max: 45 });
};

const SHAPES = ['style', 'rod', 'pot', 'wide', 'tip', 'ring', 'barH', 'barV'];

export const QUICK = {
  default: async t => { const page = await t.settled({}); await t.change(page, '12:35', '12:35'); await t.change(page, '20:08', '20:08'); },
  'grid-31x15': async t => { await t.settled({ grid: '31x15' }); },
  'magnet-pot': freeform('freeform', { magShape: 'pot' }),
};
export const FULL = {
  default: QUICK.default,
  tank1: oneDigit,
  'grid-25x12': build({ grid: '25x12' }),
  'grid-31x15': build({ grid: '31x15' }),
  'grid-13x6': async t => {
    // no digits on this grid: a stroke painted up from the pool by hand
    const page = await t.open({ grid: '13x6' });
    await page.eval('__ff.run(60)');
    await page.eval(`for (const [r, c] of [[5, 6], [4, 6], [3, 6], [3, 7], [3, 8], [2, 4]]) app.coils[r * 13 + c] = 1;`);
    await t.hold(page, 'painted', 8);
  },
  'depth-4': build({ depth: '4' }),
  'depth-20': build({ depth: '20' }),
  ...Object.fromEntries(SHAPES.map(s => [`magnet-${s}`, freeform('freeform', { magShape: s })])),
  'digits-barH': bars('barH'),
  'digits-barV': bars('barV'),
  'magnet-alternate': freeform('freeform', { polarity: 'alternate' }),
  'move-sharp': extreme({ hopTime: 0.3, slew: 5, span: 1, fallFrom: 0, maxClaim: 1 }),
  'move-long': extreme({ hopTime: 1.2, slew: 605, span: 6, fallFrom: 2, maxClaim: 12, launchGap: 2 }),
  'fluid-weak': extreme({ conc: 0.5 }),
  'fluid-strong': extreme({ conc: 8 }),
  'fluid-surfactant-0': extreme({ surfactant: 0 }),
  'fluid-surfactant-5': extreme({ surfactant: 5 }),
  'fluid-little': build({ poolHeight: '4' }),
  'fluid-much': build({ poolHeight: '24' }),
  // the presets (the one the clock opens with, DEFAULT_PRESET, is `default`)
  ...Object.fromEntries(Object.keys(PRESETS).filter(p => p !== DEFAULT_PRESET).map(p => [`preset-${p}`, preset(p)])),
};
export const SOLVER_KNOWN_FAIL = ['c', 'f', 'g'];
