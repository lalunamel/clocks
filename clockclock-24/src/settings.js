// Three settings. A saved set from another version is thrown away, never migrated.
export const VERSION = '1';
export const CHOICES = {
  mode: ['elaborate', 'medium', 'minimal'],
  format: [24, 12],
  edition: ['black', 'white'],
};
export const DEFAULTS = { mode: 'medium', format: 24, edition: 'black' };
const KEY = 'clockclock24';

export function load(store) {
  try {
    const saved = JSON.parse(store.getItem(KEY));
    if (saved?.version === VERSION) {
      const out = { ...DEFAULTS };
      for (const k in CHOICES) if (CHOICES[k].includes(saved[k])) out[k] = saved[k];
      return out;
    }
    store.removeItem(KEY);
  } catch { /* private mode, or not JSON */ }
  return { ...DEFAULTS };
}

export function save(store, s) {
  try { store.setItem(KEY, JSON.stringify({ version: VERSION, ...s })); } catch { /* full or blocked */ }
}
