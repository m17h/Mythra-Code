/* Mythra icon family (carried over from round 2): a 16 px grid, 1.5 px strokes, round caps and joins.
 * Media glyphs (play, stop) and status dots are solid; everything else is outlined.
 * The brand mark keeps the brand's own gradients whatever the accent (round 2 weakness 11). */
(function () {
  const dot = (cx, cy, r = 1.1) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor" stroke="none"/>`;

  function gearPath() {
    const pts = [];
    const teeth = 8;
    const step = (Math.PI * 2) / teeth;
    for (let i = 0; i < teeth; i++) {
      const a = i * step - Math.PI / 2;
      [
        [a - step * 0.3, 5.0],
        [a - step * 0.17, 6.6],
        [a + step * 0.17, 6.6],
        [a + step * 0.3, 5.0],
      ].forEach(([ang, r]) => pts.push(`${(8 + r * Math.cos(ang)).toFixed(2)} ${(8 + r * Math.sin(ang)).toFixed(2)}`));
    }
    return `M${pts.join("L")}Z`;
  }

  const claudeRays = (() => {
    let d = "";
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + Math.PI / 8;
      const r2 = i % 2 ? 5.4 : 6.4;
      d += `M${(8 + 1.9 * Math.cos(a)).toFixed(2)} ${(8 + 1.9 * Math.sin(a)).toFixed(2)}L${(8 + r2 * Math.cos(a)).toFixed(2)} ${(8 + r2 * Math.sin(a)).toFixed(2)}`;
    }
    return `<path d="${d}" stroke-width="1.6"/>`;
  })();

  const I = {
    search: `<circle cx="7" cy="7" r="4.25"/><path d="m10.2 10.2 3.3 3.3"/>`,
    compose: `<path d="M13.25 8.75v3.5a1.5 1.5 0 0 1-1.5 1.5h-8a1.5 1.5 0 0 1-1.5-1.5v-8a1.5 1.5 0 0 1 1.5-1.5h3.5"/><path d="M11.6 2.4a1.27 1.27 0 0 1 1.8 1.8L8.2 9.4l-2.4.6.6-2.4z"/>`,
    desk: `<path d="M2.25 9.25h3l.9 1.75h3.7l.9-1.75h3"/><path d="M4.1 3.25h7.8a1 1 0 0 1 .95.68l1.4 4.27V12a1.75 1.75 0 0 1-1.75 1.75H3.5A1.75 1.75 0 0 1 1.75 12V8.2l1.4-4.27a1 1 0 0 1 .95-.68z"/>`,
    sidebar: `<rect x="2" y="2.75" width="12" height="10.5" rx="2"/><path d="M6.25 2.75v10.5"/>`,
    panel: `<rect x="2" y="2.75" width="12" height="10.5" rx="2"/><path d="M9.75 2.75v10.5"/>`,
    "chevron-right": `<path d="M6.25 3.75 10.5 8l-4.25 4.25"/>`,
    "chevron-down": `<path d="M3.75 6.25 8 10.5l4.25-4.25"/>`,
    "chevron-left": `<path d="M9.75 3.75 5.5 8l4.25 4.25"/>`,
    "chevron-up": `<path d="M3.75 9.75 8 5.5l4.25 4.25"/>`,
    play: `<path d="M5 3.4v9.2a.6.6 0 0 0 .9.52l7.6-4.6a.6.6 0 0 0 0-1.03L5.9 2.88A.6.6 0 0 0 5 3.4z" fill="currentColor" stroke="none"/>`,
    stop: `<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none"/>`,
    terminal: `<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="m4.75 6.25 2 1.75-2 1.75M8.5 10h2.75"/>`,
    more: dot(3.5, 8) + dot(8, 8) + dot(12.5, 8),
    branch: `<circle cx="4.75" cy="3.75" r="1.5"/><circle cx="4.75" cy="12.25" r="1.5"/><circle cx="11.25" cy="5" r="1.5"/><path d="M4.75 5.25v5.5M11.25 6.5c0 2.4-1.9 3-3.9 3.3-1.2.2-2.6.6-2.6 1.4"/>`,
    gauge: `<path d="M2.75 11.75a5.25 5.25 0 1 1 10.5 0"/><path d="m8 11.75 2.6-3.4"/>${dot(8, 11.75, 0.95)}`,
    gear: `<path d="${gearPath()}"/><circle cx="8" cy="8" r="2.1"/>`,
    shield: `<path d="M8 1.75 13 3.6v4.2c0 3-2.05 5.25-5 6.45-2.95-1.2-5-3.45-5-6.45V3.6z"/>`,
    "shield-check": `<path d="M8 1.75 13 3.6v4.2c0 3-2.05 5.25-5 6.45-2.95-1.2-5-3.45-5-6.45V3.6z"/><path d="m5.75 8 1.6 1.6 3-3.1"/>`,
    lock: `<rect x="3" y="7" width="10" height="7" rx="1.75"/><path d="M5.25 7V5a2.75 2.75 0 0 1 5.5 0v2"/>`,
    unlock: `<rect x="3" y="7" width="10" height="7" rx="1.75"/><path d="M5.25 7V5a2.75 2.75 0 0 1 5.3-1"/>`,
    pencilshield: `<path d="M8 1.75 13 3.6v4.2c0 3-2.05 5.25-5 6.45-2.95-1.2-5-3.45-5-6.45V3.6z"/><path d="m6 10 .5-1.75 2.6-2.6 1.25 1.25-2.6 2.6z"/>`,
    mic: `<rect x="5.75" y="1.75" width="4.5" height="7.5" rx="2.25"/><path d="M3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2"/>`,
    "arrow-up": `<path d="M8 13V3.5M3.75 7.75 8 3.5l4.25 4.25"/>`,
    "arrow-right": `<path d="M3 8h10M8.75 3.75 13 8l-4.25 4.25"/>`,
    "arrow-left": `<path d="M13 8H3M7.25 3.75 3 8l4.25 4.25"/>`,
    plus: `<path d="M8 3.25v9.5M3.25 8h9.5"/>`,
    x: `<path d="m4 4 8 8M12 4l-8 8"/>`,
    check: `<path d="m3.25 8.5 3 3 6.5-7"/>`,
    "check-circle": `<circle cx="8" cy="8" r="6.25"/><path class="tick" d="m5.4 8.2 1.8 1.8 3.5-3.7"/>`,
    "x-circle": `<circle cx="8" cy="8" r="6.25"/><path d="m5.9 5.9 4.2 4.2M10.1 5.9l-4.2 4.2"/>`,
    clock: `<circle cx="8" cy="8" r="6.25"/><path d="M8 4.75V8l2.25 1.5"/>`,
    circle: `<circle cx="8" cy="8" r="5.25"/>`,
    eye: `<path d="M1.5 8s2.35-4.5 6.5-4.5S14.5 8 14.5 8s-2.35 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>`,
    pin: `<path d="M5.5 2.25h5M6.5 2.25v4l-2 2.5h7l-2-2.5v-4M8 8.75v5"/>`,
    flag: `<path d="M3.5 14V2.5M3.5 3h8.25l-1.75 2.75L11.75 8.5H3.5"/>`,
    external: `<path d="M9.25 2.75h4v4M13.25 2.75 7.5 8.5M11.75 9.5v2.75a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1H6.5"/>`,
    copy: `<rect x="5.25" y="5.25" width="8.5" height="8.5" rx="1.5"/><path d="M10.75 5.25V3.75a1.5 1.5 0 0 0-1.5-1.5h-5.5a1.5 1.5 0 0 0-1.5 1.5v5.5a1.5 1.5 0 0 0 1.5 1.5h1.5"/>`,
    clear: `<circle cx="8" cy="8" r="5.75"/><path d="m4 12 8-8"/>`,
    expand: `<path d="M9.5 2.75h3.75V6.5M13.25 2.75 9 7M6.5 13.25H2.75V9.5M2.75 13.25 7 9"/>`,
    delegate: `<path d="M3.75 2.75v5.5a2.5 2.5 0 0 0 2.5 2.5h6.5M10 8l2.75 2.75L10 13.5"/>`,
    launch: `<path d="M3 13c.4-5 3.5-8 9-8.25M9.5 2.25 12 4.75 9.5 7.25"/>`,
    bell: `<path d="M4 10.75V7.25a4 4 0 0 1 8 0v3.5l1.25 1.75H2.75zM6.5 14h3"/>`,
    question: `<circle cx="8" cy="8" r="6.25"/><path d="M6.2 6.2a1.9 1.9 0 0 1 3.7.6c0 1.25-1.9 1.6-1.9 2.7"/>${dot(8, 11.4, 0.8)}`,
    coin: `<circle cx="8" cy="8" r="6.25"/><path d="M9.9 5.9H7.3a1.15 1.15 0 0 0 0 2.3h1.4a1.15 1.15 0 0 1 0 2.3H6M8 4.5v1.4M8 10.5v1"/>`,
    folder: `<path d="M1.75 4.75a1.5 1.5 0 0 1 1.5-1.5h2.9l1.6 1.75h5a1.5 1.5 0 0 1 1.5 1.5v5.75a1.5 1.5 0 0 1-1.5 1.5H3.25a1.5 1.5 0 0 1-1.5-1.5z"/>`,
    monitor: `<rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.5"/><path d="M5.5 14h5M8 11.25V14"/>`,
    laptop: `<path d="M3.25 4.25a1.5 1.5 0 0 1 1.5-1.5h6.5a1.5 1.5 0 0 1 1.5 1.5v6H3.25zM1.5 12.75h13"/>`,
    file: `<path d="M9.25 1.75H4.5A1.5 1.5 0 0 0 3 3.25v9.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5V5.5z"/><path d="M9.25 1.75V5.5H13"/>`,
    pencil: `<path d="M10.6 2.6a1.5 1.5 0 0 1 2.1 2.1L5.5 11.9l-2.9.8.8-2.9z"/>`,
    book: `<path d="M3.25 12.75V3.5A1.75 1.75 0 0 1 5 1.75h7.75v9.5H5a1.75 1.75 0 0 0-1.75 1.75A1.75 1.75 0 0 0 5 14.75h7.75"/>`,
    agents: `<circle cx="8" cy="3.75" r="1.75"/><circle cx="3.75" cy="12" r="1.75"/><circle cx="12.25" cy="12" r="1.75"/><path d="M7.1 5.3 4.7 10.4M8.9 5.3l2.4 5.1M5.5 12h5"/>`,
    checks: `<path d="m2.25 4.25 1.25 1.25 2.25-2.5M2.25 10.25l1.25 1.25 2.25-2.5M8.25 4.5h5.5M8.25 10.5h5.5"/>`,
    sparkle: `<path d="M8 1.75c.45 3.1 1.55 4.2 4.75 4.75C9.55 7.05 8.45 8.15 8 11.25 7.55 8.15 6.45 7.05 3.25 6.5 6.45 5.95 7.55 4.85 8 1.75z"/><path d="M12.5 10.25c.2 1.3.7 1.8 2 2-1.3.2-1.8.7-2 2-.2-1.3-.7-1.8-2-2 1.3-.2 1.8-.7 2-2z"/>`,
    worktree: `<path d="M4.25 5.75v-1.5a1.5 1.5 0 0 1 1.5-1.5h2.1L9 4h3.25a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-.5"/><path d="M1.75 7.25a1.5 1.5 0 0 1 1.5-1.5h2.1L6.5 7h3.25a1.5 1.5 0 0 1 1.5 1.5v4a1.5 1.5 0 0 1-1.5 1.5h-6.5a1.5 1.5 0 0 1-1.5-1.5z"/>`,
    info: `<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v4"/>${dot(8, 5, 0.8)}`,
    refresh: `<path d="M13.25 8a5.25 5.25 0 1 1-1.6-3.8M13.25 2.75v2.75H10.5"/>`,
    contrast: `<circle cx="8" cy="8" r="6.25"/><path d="M8 1.75v12.5a6.25 6.25 0 0 0 0-12.5z" fill="currentColor" stroke="none"/>`,
    keyboard: `<rect x="1.75" y="3.75" width="12.5" height="8.5" rx="1.5"/><path d="M4.5 6.5h.01M7 6.5h.01M9.5 6.5h.01M12 6.5h.01M5 9.5h6"/>`,
    sync: `<path d="M2.75 7.25a5.25 5.25 0 0 1 9.4-2.9M13.25 8.75a5.25 5.25 0 0 1-9.4 2.9M12.25 1.75v2.75H9.5M3.75 14.25V11.5H6.5"/>`,
    grip: dot(6, 4, 0.9) + dot(10, 4, 0.9) + dot(6, 8, 0.9) + dot(10, 8, 0.9) + dot(6, 12, 0.9) + dot(10, 12, 0.9),
    key: `<circle cx="5.25" cy="10.75" r="2.75"/><path d="m7.25 8.75 6-6M11.25 4.75l1.5 1.5M9.75 6.25 11 7.5"/>`,
    sliders: `<path d="M2.75 4.5h6.5M12.25 4.5h1M2.75 11.5h1M6.75 11.5h6.5"/><circle cx="10.75" cy="4.5" r="1.5"/><circle cx="5.25" cy="11.5" r="1.5"/>`,
    chip: `<rect x="4" y="4" width="8" height="8" rx="1.5"/><path d="M6.5 1.75V4M9.5 1.75V4M6.5 12v2.25M9.5 12v2.25M1.75 6.5H4M1.75 9.5H4M12 6.5h2.25M12 9.5h2.25"/>`,
    queue: `<path d="M2.75 4h10.5M2.75 8h10.5M2.75 12h6"/><path d="m11 10.5 2 1.5-2 1.5"/>`,
    attach: `<path d="M8 3.25v9.5M3.25 8h9.5"/>`,
    wave: `<path d="M2.5 8h1.5M5.5 5v6M8 3v10M10.5 5.5v5M13 7v2"/>`,
    hand: `<path d="M5.5 8V3.75a1 1 0 0 1 2 0V7.5M7.5 7.5V2.75a1 1 0 0 1 2 0V7.5M9.5 7.5V3.75a1 1 0 0 1 2 0v5.5c0 2.9-1.6 4.9-4.25 4.9-1.9 0-2.9-1-3.75-2.4L2.4 9.2a1 1 0 0 1 1.7-1.05L5.5 10"/>`,
    stack: `<rect x="2.25" y="5.25" width="8.5" height="8.5" rx="1.5"/><path d="M5.25 2.25h7a1.5 1.5 0 0 1 1.5 1.5v7"/>`,
    tag: `<path d="M2.25 3.25v4.1a1 1 0 0 0 .3.7l5.5 5.5a1 1 0 0 0 1.4 0l3.95-3.95a1 1 0 0 0 0-1.4L7.9 2.7a1 1 0 0 0-.7-.3H3.1a.85.85 0 0 0-.85.85z"/>${dot(5.25, 5.5, 0.9)}`,
    download: `<path d="M8 2.5v8M4.5 7.25 8 10.75l3.5-3.5M2.75 13.5h10.5"/>`,
    link: `<path d="M6.75 9.25a2.75 2.75 0 0 0 3.9.1l2.1-2.1a2.75 2.75 0 0 0-3.9-3.9l-.8.8M9.25 6.75a2.75 2.75 0 0 0-3.9-.1l-2.1 2.1a2.75 2.75 0 0 0 3.9 3.9l.8-.8"/>`,
    chart: `<path d="M2.25 2.75v10.5a.5.5 0 0 0 .5.5h10.5"/><path d="M5.5 10.5V8M8.5 10.5V5.5M11.5 10.5V7"/>`,
    camera: `<path d="M2.25 5.75a1.5 1.5 0 0 1 1.5-1.5h1.5l1-1.5h3.5l1 1.5h1.5a1.5 1.5 0 0 1 1.5 1.5v5.5a1.5 1.5 0 0 1-1.5 1.5h-9a1.5 1.5 0 0 1-1.5-1.5z"/><circle cx="8" cy="8.25" r="2.25"/>`,
    code: `<path d="M5.25 4.75 2 8l3.25 3.25M10.75 4.75 14 8l-3.25 3.25M9.1 3 6.9 13"/>`,
    block: `<circle cx="8" cy="8" r="5.75"/><path d="m3.95 3.95 8.1 8.1"/>`,
    image: `<rect x="2" y="2.75" width="12" height="10.5" rx="1.5"/><circle cx="5.75" cy="6.25" r="1.1"/><path d="m2.5 12 3.6-3.4 2.4 2.1 2.2-2.2 2.8 2.9"/>`,
    inbox: `<path d="M2.25 9.25h3l.9 1.75h3.7l.9-1.75h3"/><path d="M4.1 3.25h7.8a1 1 0 0 1 .95.68l1.4 4.27V12a1.75 1.75 0 0 1-1.75 1.75H3.5A1.75 1.75 0 0 1 1.75 12V8.2l1.4-4.27a1 1 0 0 1 .95-.68z"/>`,
    claude: claudeRays,
    codex: `<path d="M8 1.75 13.4 4.9v6.2L8 14.25 2.6 11.1V4.9z"/><path d="m6.1 6.4 1.7 1.6-1.7 1.6M8.9 9.8h1.6"/>`,
    "folder-plus": `<path d="M1.75 4.75a1.5 1.5 0 0 1 1.5-1.5h2.9l1.6 1.75h5a1.5 1.5 0 0 1 1.5 1.5v5.75a1.5 1.5 0 0 1-1.5 1.5H3.25a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M8 7.5v3.75M6.125 9.375h3.75"/>`,
    archive: `<rect x="2" y="3" width="12" height="3.25" rx="1"/><path d="M3.25 6.25v6a1.5 1.5 0 0 0 1.5 1.5h6.5a1.5 1.5 0 0 0 1.5-1.5v-6M6.5 9h3"/>`,
    fork: `<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="11.5" cy="3.5" r="1.5"/><circle cx="8" cy="12.5" r="1.5"/><path d="M4.5 5v1a2 2 0 0 0 2 2h3a2 2 0 0 0 2-2V5M8 8v3"/>`,
    pr: `<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H7.25M8.75 3 7.25 4.5l1.5 1.5"/>`,
    signoff: `<path d="M2.75 11.5c1.5-.2 2.4-1.6 3-3.4.5-1.6 1.6-1.7 1.6-.3 0 1.9-1.2 3.6-.3 3.6.8 0 1.2-1.6 2-1.6.6 0 .5 1.3 1.1 1.3.4 0 .9-.5 1.6-.9"/><path d="M2.75 13.75h10.5"/>`,
    restart: `<path d="M2.75 8a5.25 5.25 0 1 0 1.6-3.8M2.75 2.75v2.75H5.5"/>`,
    sun: `<circle cx="8" cy="8" r="2.75"/><path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M3.6 12.4l1.05-1.05M11.35 4.65l1.05-1.05"/>`,
    moon: `<path d="M13.25 9.6A5.5 5.5 0 0 1 6.4 2.75a5.5 5.5 0 1 0 6.85 6.85z"/>`,
    palette: `<path d="M8 1.75a6.25 6.25 0 0 0 0 12.5c.9 0 1.4-.6 1.4-1.3 0-.9-.8-1.2-.8-2 0-.6.5-1.1 1.1-1.1h1.6a2.95 2.95 0 0 0 2.95-2.95C14.25 4.2 11.45 1.75 8 1.75z"/>${dot(4.75, 7.5, 0.85)}${dot(6.5, 4.75, 0.85)}${dot(9.75, 4.75, 0.85)}`,
    plug: `<path d="M5.75 1.75v3M10.25 1.75v3M3.75 4.75h8.5v2.5a4.25 4.25 0 0 1-8.5 0zM8 11.5v2.75"/>`,
    relay: `<circle cx="3.75" cy="8" r="1.75"/><circle cx="12.25" cy="4" r="1.75"/><circle cx="12.25" cy="12" r="1.75"/><path d="M5.4 7.2 10.6 4.8M5.4 8.8l5.2 2.4"/>`,
    window: `<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M1.75 5.75h12.5"/>`,
    ruler: `<path d="M2.25 10.5 10.5 2.25l3.25 3.25-8.25 8.25z"/><path d="m5 8.25 1.25 1.25M7 6.25l1.25 1.25M9 4.25l1.25 1.25"/>`,
    type: `<path d="M3 4.25V3h10v1.25M8 3v10M6.25 13h3.5"/>`,
    motion: `<path d="M1.75 8h2.5M2.75 5h3M2.75 11h3"/><circle cx="10.5" cy="8" r="3.75"/>`,
    "cap-min": `<path d="M3.5 8h9" stroke-width="1"/>`,
    "cap-max": `<rect x="4" y="4" width="8" height="8" rx="1" stroke-width="1"/>`,
    "cap-close": `<path d="m4 4 8 8M12 4l-8 8" stroke-width="1"/>`,
  };

  function ic(name, size = 16, cls = "") {
    const body = I[name];
    if (!body) throw new Error(`no icon: ${name}`);
    return `<svg class="ic${cls ? ` ${cls}` : ""}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  /* Effort: three bars, the active ones at full ink. */
  function effort(level, size = 16) {
    const bars = [
      [4, 12.5, 10.5],
      [8, 12.5, 7.5],
      [12, 12.5, 4.5],
    ];
    const n = { low: 1, medium: 2, high: 3, max: 3 }[level] || 2;
    const paths = bars
      .map(([x, y1, y2], i) => `<path d="M${x} ${y1}V${y2}" opacity="${i < n ? 1 : 0.32}"/>`)
      .join("");
    return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true">${paths}</svg>`;
  }

  /* The turning arc: the only spinner. */
  function spinner(size = 14) {
    return `<svg class="spin" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-opacity=".2" stroke-width="1.6"/><path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
  }

  /* The brand mark (static), gradient stops from the --mark-* tokens. */
  const FOLD = "M495 344 685 229q15-9 30 0l119 71-195 127Z";
  const RIGHT = "M704 385 834 300v329q0 17-15 26l-111 67q-20 12-20-12V408Z";
  const MID = "M414 405 610 522v217q0 15-13 23l-149 89q-23 14-23-14V454Z";
  const LEFT =
    "M220 159l395 235q23 14 6 34l-68 78q-12 14-28 4L329 393v316q0 20-17 30-12 7-24 0l-107-64q-17-10-17-30V184C164 166 194 143.5 220 159Z";
  const LEFT_STATIC =
    "M190 159q15-9 30 0l395 235q23 14 6 34l-68 78q-12 14-28 4L329 393v316q0 20-17 30-12 7-24 0l-107-64q-17-10-17-30V184q0-17 14-25 6-4 12 0Z";
  const CARET = "M463 560 548 638 463 716v-56l24-22-24-22Z";
  const SHEEN_POINTS = "-420,0 -260,0 -460,1024 -620,1024";
  let uid = 0;

  function gradients(id) {
    return `<linearGradient id="${id}-cyan" x1="170" y1="180" x2="620" y2="700" gradientUnits="userSpaceOnUse"><stop style="stop-color:var(--mark-a1)"/><stop style="stop-color:var(--mark-a2)" offset="1"/></linearGradient>
      <linearGradient id="${id}-blue" x1="430" y1="400" x2="610" y2="840" gradientUnits="userSpaceOnUse"><stop style="stop-color:var(--mark-b1)"/><stop style="stop-color:var(--mark-b2)" offset="1"/></linearGradient>
      <linearGradient id="${id}-fold" x1="500" y1="230" x2="820" y2="430" gradientUnits="userSpaceOnUse"><stop style="stop-color:var(--mark-f1)"/><stop style="stop-color:var(--mark-f2)" offset="1"/></linearGradient>`;
  }

  function mark(size = 16) {
    const id = `mk${++uid}`;
    return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 1024 1024" aria-hidden="true"><defs>${gradients(id)}</defs>
      <path d="${FOLD}" fill="url(#${id}-fold)"/><path d="${RIGHT}" fill="url(#${id}-cyan)"/><path d="${MID}" fill="url(#${id}-blue)"/>
      <path d="${LEFT_STATIC}" fill="url(#${id}-cyan)"/><path d="${CARET}" class="mk-caret"/></svg>`;
  }

  /* The animated new-thread mark: the legacy AnimatedMythraLogo's real SVG, ported to plain DOM.
   * Behaviour (assemble, idle breathe/sheen/blink, tilt, apart on hover or click) lives in app.js. */
  function animatedMark() {
    const id = `am${++uid}`;
    const url = (n) => `url(#${id}-${n})`;
    const sheen = `<polygon class="ml-sheen" points="${SHEEN_POINTS}" fill="${url("shine")}"/>`;
    return `<div class="ml"><button type="button" class="ml-btn" aria-label="Separate the Mythra Code logo pieces" aria-pressed="false">
      <svg class="ml-svg" viewBox="0 0 1024 1024" aria-hidden="true" focusable="false"><defs>${gradients(id)}
        <linearGradient id="${id}-shine" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
        <clipPath id="${id}-c-fold"><path d="${FOLD}"/></clipPath><clipPath id="${id}-c-right"><path d="${RIGHT}"/></clipPath>
        <clipPath id="${id}-c-mid"><path d="${MID}"/></clipPath><clipPath id="${id}-c-left"><path d="${LEFT}"/></clipPath>
        <mask id="${id}-caret"><rect width="1024" height="1024" fill="#fff"/><path d="${CARET}" fill="#000"/></mask></defs>
        <g class="ml-ghost"><path d="${FOLD}"/><path d="${RIGHT}"/><path d="${MID}"/><path d="${LEFT}"/></g>
        <g class="ml-piece ml-fold"><g class="ml-bob"><path d="${FOLD}" fill="${url("fold")}"/><g clip-path="${url("c-fold")}">${sheen}</g></g></g>
        <g class="ml-piece ml-right"><g class="ml-bob"><path d="${RIGHT}" fill="${url("cyan")}"/><g clip-path="${url("c-right")}">${sheen}</g></g></g>
        <g class="ml-piece ml-mid"><g class="ml-bob"><path d="${MID}" fill="${url("blue")}" mask="${url("caret")}"/><g mask="${url("caret")}"><g clip-path="${url("c-mid")}">${sheen}</g></g><path class="ml-cursor" d="${CARET}"/></g></g>
        <g class="ml-piece ml-left"><g class="ml-bob"><path d="${LEFT}" fill="${url("cyan")}"/><g clip-path="${url("c-left")}">${sheen}</g></g></g>
      </svg></button></div>`;
  }

  window.MI = { ic, effort, spinner, mark, animatedMark };
})();
