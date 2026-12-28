// Injected into pages that are used in real time (dev/ui-test.js): the app runs as it always does, on the browser's own
// requestAnimationFrame, until a test asks for simulated time to pass. __warp(seconds, until) then calls the app's frame()
// itself with a 60 Hz clock, as fast as the GPU allows and without drawing, and hands the loop back. The clock the app sees
// only ever goes forwards: what was warped is added to every real frame's time after it.
// With window.__every set, the app gets only one in that many of the browser's frames: for pages that run
// beside each other and where no check is of speed, so that they leave the GPU to whichever is warping.
(() => {
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
  const queue = new Map();          // id -> {f, real: the browser's handle}
  let next = 0, offset = 0, warping = false;
  window.__every ??= 1;                    // real frames: one in this many of the browser's (read as each is asked for)
  const arm = (id, e, wait = window.__every) => { e.real = raf(now => { if (wait > 1) return arm(id, e, wait - 1); queue.delete(id); e.f(now + offset); }); };
  window.requestAnimationFrame = f => {
    const id = ++next, e = { f };
    queue.set(id, e);
    if (!warping) arm(id, e, id === 1 ? 1 : window.__every);      // (the first at once: the page is not ready before it)
    return id;
  };
  window.cancelAnimationFrame = id => { const e = queue.get(id); if (e) { caf(e.real); queue.delete(id); } };
  const yieldTask = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });

  /** Stops the app's loop (dev/ui-test.js: a page kept for a frame rate check must not take GPU time meanwhile). */
  window.__pause = () => { warping = true; for (const e of queue.values()) caf(e.real); };
  window.__resume = () => { if (!warping) return; warping = false; for (const [id, e] of queue) arm(id, e); };

  /** Lets `seconds` of the app's (or the demos page's) simulated time pass, or less once until() is true. */
  window.__warp = async (seconds, until, { fluid = true } = {}) => {
    const demos = !window.app && window.demos;
    const device = () => demos ? null : window.app.device;
    // fluid: false, for waits on the controls and the view alone: the fluid is not stepped, which leaves the GPU almost idle
    const solver = window.app?.solver, step = solver?.step;
    let held = 0;
    if (!fluid) solver.step = () => { held++; return 0; };
    const at = () => demos ? window.demos.frames : fluid ? window.app.solver.simTime : held;
    const renderer = window.app?.renderer, render = renderer?.render;
    warping = true;
    for (const e of queue.values()) caf(e.real);
    if (renderer) renderer.render = () => {};
    let now = performance.now() + offset, stepped = 0, idle = 0;
    const inflight = [];
    let last = performance.now();
    try {
      while (stepped < Math.round(seconds * 60) && !(until && await until())) {
        const d = device();
        if (inflight.length >= 2) await inflight.shift();
        const before = at(), batch = [...queue.values()];
        queue.clear();
        now += 1000 / 60;
        for (const e of batch) e.f(now);
        if (d) inflight.push(d.queue.onSubmittedWorkDone()); else await new Promise(r => setTimeout(r, 0));
        await yieldTask();
        // (the app skips a frame while the GPU is behind: only frames that simulated count)
        if (at() !== before) { stepped++; last = performance.now(); } else if (performance.now() - last > 10000) throw new Error(`the frame loop is not stepping (page ${document.visibilityState})`);
      }
      await Promise.all(inflight);
    } finally {
      offset = now - performance.now();
      warping = false;
      if (renderer) renderer.render = render;
      if (!fluid) solver.step = step;
      for (const [id, e] of queue) arm(id, e, 1);
    }
    // two real frames, so that the picture is that of this state
    await new Promise(r => raf(() => raf(r)));
  };
})();
