// One run of the app under the harness: a fresh page with the given tank and settings.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';

const PAGE_JS = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'page.js'), 'utf8');
const QUERY_KEYS = ['drops', 'wetting', 'depth', 'grid', 'tank', 'mode', 'p', 'c', 'vol', 'hop', 'time', 'h', 'yaw', 'pitch', 'zoom', 'xray', 'field', 'rest', 'feedback', 'preset'];

/** 'depth=20&grid=31x15&magShape=pot' -> object */
export const parseSet = s => Object.fromEntries(new URLSearchParams(s ?? ''));

/** Splits overrides into what goes in the address and what is a stored setting (the settings panel's rows). */
export function split(set = {}) {
  const query = {}, user = {};
  for (const [k, v] of Object.entries(set)) {
    if (QUERY_KEYS.includes(k)) query[k] = String(v);
    else user[k] = k === 'magShape' || k === 'polarity' ? String(v) : +v;
  }
  return { query, user };
}

export async function openApp(cdp, server, { set = {}, time = '12:34', width = 960, height = 540, realtime = false, latency, jitterSeed, schedule } = {}) {
  const { query, user } = split(set);
  const q = new URLSearchParams({ ui: '0', time, ...query });
  const storage = {};
  if (Object.keys(user).length) {
    // (with a preset in the address, the rows are changes of that preset)
    const entry = query.preset && query.preset !== 'standard' ? query.preset : 'ferrolic';
    storage['ferrofluid.settings.v2'] = JSON.stringify({ user: { [entry]: user } });
  }
  const page = await cdp.newPage({ width, height, init: [`window.__ffCfg=${JSON.stringify({ realtime, latency, jitterSeed, schedule, storage })};`, PAGE_JS] });
  try {
    await page.goto(server.url + '?' + q);
    await page.until('window.__ff && window.app');
    await page.eval('__ff.ready()');
    // a setting the panel does not take would be dropped without a word
    for (const [k, v] of Object.entries(user)) {
      const got = await page.eval(`app.settings.get(${JSON.stringify(k)}) ?? null`);
      if (got !== v && !(typeof v === 'number' && Math.abs(got - v) < 1e-6)) throw new Error(`setting ${k}=${v} was not taken (the app has ${got}): unknown name or out of range`);
    }
    for (const k of ['depth', 'grid', 'tank']) {
      if (!(k in query)) continue;
      const got = await page.eval(`(async () => String((await import('/src/config.js')).${k.toUpperCase()}))()`);
      if (got !== query[k]) throw new Error(`${k}=${query[k]} was not taken (the app has ${got})`);
    }
  } catch (e) { await page.close(); throw e; }
  return page;
}
