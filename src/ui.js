// The few controls both pages share: which clock, which time, again, faster.
export function controls({ onTime, onAgain }) {
  const $ = id => document.getElementById(id);
  const now = () => new Date().toTimeString().slice(0, 5);
  const q = new URLSearchParams(location.search);
  const ui = { time: q.get('t') || now(), live: !q.get('t'), speed: 1 };
  const input = $('time');
  input.value = ui.time.padStart(5, '0');
  input.onchange = () => { if (!input.value) return; ui.time = input.value; ui.live = false; onTime(ui.time); };
  $('now').onclick = () => { ui.time = now(); ui.live = true; input.value = ui.time; onTime(ui.time); };
  $('again').onclick = () => onAgain();
  $('fast').onclick = e => { ui.speed = ui.speed === 1 ? 4 : 1; e.target.setAttribute('aria-pressed', ui.speed > 1); };
  // the bar gets out of the way when the pointer is still
  let t; const bar = $('bar');
  const wake = () => { bar.classList.remove('idle'); clearTimeout(t); t = setTimeout(() => bar.matches(':hover, :focus-within') || bar.classList.add('idle'), 3500); };
  addEventListener('pointermove', wake); addEventListener('pointerdown', wake); wake();
  ui.sync = str => { input.value = str; };
  ui.now = now;
  return ui;
}
