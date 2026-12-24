// The in-page half of the perf harness: plain browser JavaScript the harness evaluates in the
// window it measures (webview.ts), so it needs nothing from the app. It reads the page as a user
// sees it (rows, the title, the composer) and never the app's own state.
(() => {
  if (globalThis.__perf) return;
  /** Calls back once the next frame is painted: after its animation callbacks, style and layout. */
  const painted = (done) =>
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => done(performance.now());
      channel.port2.postMessage(0);
    });
  const conversation = () => document.querySelector('section[aria-label="Conversation"]');
  const scroller = () => conversation()?.firstElementChild ?? null;
  const field = () => document.querySelector("textarea");
  const rowOf = (title) =>
    [...document.querySelectorAll("[data-row]")].find((r) => r.textContent.includes(title));
  /** Resolves with the time of the first painted frame in which `ready` holds. */
  const when = (ready) =>
    new Promise((resolve) => {
      const look = () => (ready() ? painted(resolve) : requestAnimationFrame(look));
      look();
    });

  /** Whether the rows on screen fill the view: a gap is a frame that showed blank space. */
  const covered = (box) => {
    const view = box.getBoundingClientRect();
    let top = Number.POSITIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const row of box.querySelectorAll("[data-index]")) {
      const r = row.getBoundingClientRect();
      if (r.top < top) top = r.top;
      if (r.bottom > bottom) bottom = r.bottom;
    }
    // The column's own padding: 32 px above, 24 px below, and the "older" control.
    return top <= view.top + 80 && bottom >= view.bottom - 32;
  };

  let frames = null;
  let keys = null;
  let largest = 0;
  /** WebKit has only some of these. */
  const knows = (type) => PerformanceObserver.supportedEntryTypes.includes(type);
  const observe = (type, options, seen) => {
    if (knows(type)) new PerformanceObserver(seen).observe({ type, ...options });
  };
  observe("largest-contentful-paint", { buffered: true }, (list) => {
    largest = list.getEntries().at(-1).startTime;
  });
  const events = [];
  const long = [];
  observe("event", { durationThreshold: 16 }, (list) => {
    for (const e of list.getEntries()) if (e.interactionId) events.push(e);
  });
  observe("long-animation-frame", {}, (list) => {
    for (const e of list.getEntries())
      long.push({
        ms: e.duration,
        blocking: e.blockingDuration,
        at: e.startTime,
        scripts: e.scripts.map((s) => ({
          ms: Math.round(s.duration),
          layout: Math.round(s.forcedStyleAndLayoutDuration),
          by: `${s.invokerType}:${s.invoker}`,
          fn: `${s.sourceFunctionName}@${s.sourceURL.split("/").pop()}:${s.sourceCharPosition}`,
        })),
      });
  });

  addEventListener(
    "keydown",
    (e) => {
      if (!keys) return;
      const mine = keys;
      painted((at) => mine.push(at - e.timeStamp));
    },
    { capture: true },
  );

  globalThis.__perf = {
    /**
     * Once the window has settled on its first page: when it first painted anything, and when the
     * largest text on it showed (a thread's message or reply), from the start of the page's load.
     */
    async started() {
      await when(() => document.querySelector("[data-row]") && field());
      await new Promise((r) => setTimeout(r, 1500));
      const first = performance.getEntriesByName("first-contentful-paint")[0].startTime;
      return { first, largest };
    },
    /** How long a fixed bit of work takes here, in ms: the quickest of five tries. */
    work() {
      const once = () => {
        const start = performance.now();
        let x = 1;
        for (let i = 0; i < 2e7; i++) x = (x * 31 + i) | 0;
        return performance.now() - start + (x === 0.5 ? 1 : 0); // x is used, so the loop runs
      };
      return Math.min(...Array.from({ length: 5 }, once));
    },
    current: (title) => !!rowOf(title)?.getAttribute("aria-current"),
    /** Clicks a sidebar row and times until that thread's rows and composer are painted. */
    async open(title) {
      const row = rowOf(title);
      if (!row) throw new Error(`no sidebar row "${title}"`);
      const start = performance.now();
      row.click();
      // Its row is the current one, and its own conversation is mounted with something in it.
      const old = conversation();
      const at = await when(
        () =>
          rowOf(title)?.getAttribute("aria-current") &&
          conversation() !== old &&
          conversation()?.querySelector("[data-index]") &&
          field(),
      );
      return at - start;
    },
    startKeys() {
      field().focus();
      events.length = 0;
      keys = [];
    },
    /** Per key: until the main thread painted it, and Event Timing's own keypress-to-frame, if it has one. */
    async stopKeys() {
      await new Promise((r) => setTimeout(r, 250));
      const main = keys;
      keys = null;
      const byKey = new Map();
      for (const e of events)
        byKey.set(e.interactionId, Math.max(byKey.get(e.interactionId) ?? 0, e.duration));
      const slow = knows("event") ? [...byKey.values()] : null;
      return { main, slow, text: field().value.length };
    },
    startFrames() {
      const mine = { times: [], blank: 0 };
      frames = mine;
      const tick = (at) => {
        if (frames !== mine) return;
        mine.times.push(at);
        // Once it's painted, when looking at the rows costs the frame no layout of its own.
        painted(() => {
          const box = scroller();
          if (box && !covered(box)) mine.blank += 1;
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    stopFrames() {
      const { times, blank } = frames;
      frames = null;
      return { gaps: times.slice(1).map((t, i) => t - times[i]), blank };
    },
    /** Long animation frames since the last call, for finding what to fix. */
    long: () => long.splice(0),
    center() {
      const r = scroller().getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    },
    /** Loads every older page, as scrolling to the very top would. Wheel up once first. */
    async loadAll() {
      const start = performance.now();
      const more = () =>
        [...conversation().querySelectorAll("button")].some((b) => /older/.test(b.textContent));
      while (more()) {
        scroller().scrollTop = 0;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return performance.now() - start;
    },
    jump() {
      const button = [...conversation().querySelectorAll("button")].find((b) =>
        /Jump to latest/.test(b.textContent),
      );
      button.click();
    },
    clear() {
      const box = field();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, "");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    },
    /** Opens the Usage page from the sidebar and times until its history is painted. */
    async openUsage() {
      // The sidebar's row, which also shows today's spend.
      const button = [...document.querySelectorAll("aside button")].find((b) =>
        b.textContent.startsWith("Usage"),
      );
      const start = performance.now();
      button.click();
      return (await when(() => document.querySelector("dl dd"))) - start;
    },
    /** Picks another range and times until its answer replaced the dimmed one. */
    async usageRange(label) {
      document.querySelector('[aria-label^="History range"]').click();
      await when(() => document.querySelector('[role^="menuitem"]'));
      const item = [...document.querySelectorAll('[role^="menuitem"]')].find(
        (m) => m.textContent.trim() === label,
      );
      const start = performance.now();
      item.click();
      await when(() => document.querySelector("[data-dimmed]"));
      return (await when(() => !document.querySelector("[data-dimmed]"))) - start;
    },
  };
})();
