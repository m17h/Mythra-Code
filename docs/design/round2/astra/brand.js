// Local DOM version of legacy/brand/AnimatedMythraLogo.tsx
const ASSEMBLE_MS = 1300
function setTilt(host, rx, ry) {
  host.style.setProperty("--mythra-logo-rx", rx);
  host.style.setProperty("--mythra-logo-ry", ry);
}

/**
 * Plays the assembly (unless `assemble` is false) and keeps the idle effects
 * running only while the mark is on screen and the document is visible.
 * Returns a cleanup that leaves the mark assembled and still.
 */
function startMotion(host, assemble) {
  let assembled = !assemble;
  let onScreen = true;
  let frame = 0;
  let timer = 0;
  const sync = () => {
    host.toggleAttribute("data-idle", assembled && onScreen && document.visibilityState === "visible");
  };

  if (assemble) {
    host.setAttribute("data-scattered", "");
    // Commit the scattered pose now, so dropping it next frame transitions
    // rather than snapping straight to the assembled mark.
    host.getBoundingClientRect();
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      host.removeAttribute("data-scattered");
      timer = window.setTimeout(() => {
        assembled = true;
        sync();
      }, ASSEMBLE_MS);
    });
  }

  const observer = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((entries) => {
        onScreen = entries[entries.length - 1].isIntersecting;
        sync();
      })
    : null;
  observer?.observe(host);
  document.addEventListener("visibilitychange", sync);
  sync();

  return () => {
    window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    observer?.disconnect();
    document.removeEventListener("visibilitychange", sync);
    host.removeAttribute("data-scattered");
    host.removeAttribute("data-idle");
  };
}


const logo = `<div class="mythra-logo"><button class="mythra-logo__button" aria-label="Separate the Mythra Code logo pieces" aria-pressed="false"><svg class="mythra-logo__svg" viewBox="0 0 1024 1024" aria-hidden="true" focusable="false">
          <defs>
            
            <linearGradient id="brand-cyan" x1="170" y1="180" x2="620" y2="700" gradientUnits="userSpaceOnUse">
              <stop class="mythra-mark-stop--cyan-a" stop-color="#FFC15E" />
              <stop class="mythra-mark-stop--cyan-b" offset="1" stop-color="#FF9A2E" />
            </linearGradient>
            <linearGradient id="brand-blue" x1="430" y1="400" x2="610" y2="840" gradientUnits="userSpaceOnUse">
              <stop class="mythra-mark-stop--blue-a" stop-color="#FF7A1F" />
              <stop class="mythra-mark-stop--blue-b" offset="1" stop-color="#E8480C" />
            </linearGradient>
            <linearGradient id="brand-fold" x1="500" y1="230" x2="820" y2="430" gradientUnits="userSpaceOnUse">
              <stop class="mythra-mark-stop--fold-a" stop-color="#F96A16" />
              <stop class="mythra-mark-stop--fold-b" offset="1" stop-color="#D9480A" />
            </linearGradient>
            <linearGradient id="brand-shine" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stop-color="#fff" stop-opacity="0" />
              <stop offset=".5" stop-color="#fff" stop-opacity=".55" />
              <stop offset="1" stop-color="#fff" stop-opacity="0" />
            </linearGradient>
            <clipPath id="brand-c-fold"><use href="#brand-p-fold" /></clipPath>
            <clipPath id="brand-c-right"><use href="#brand-p-right" /></clipPath>
            <clipPath id="brand-c-mid"><use href="#brand-p-mid" /></clipPath>
            <clipPath id="brand-c-left"><use href="#brand-p-left" /></clipPath>
            <mask id="brand-caret">
              <rect width="1024" height="1024" fill="#fff" />
              <path d="M463 560 548 638 463 716v-56l24-22-24-22Z" fill="#000" />
            </mask>
          </defs>
          <g class="mythra-logo__ghost">
            <path d="M495 344 685 229q15-9 30 0l119 71-195 127Z" />
            <path d="M704 385 834 300v329q0 17-15 26l-111 67q-20 12-20-12V408Z" />
            <path d="M414 405 610 522v217q0 15-13 23l-149 89q-23 14-23-14V454Z" />
            <path d="M220 159l395 235q23 14 6 34l-68 78q-12 14-28 4L329 393v316q0 20-17 30-12 7-24 0l-107-64q-17-10-17-30V184C164 166 194 143.5 220 159Z" />
          </g>
          
          <g class="mythra-logo__piece mythra-logo__piece--fold">
            <g class="mythra-logo__bob">
              <path id="brand-p-fold" d="M495 344 685 229q15-9 30 0l119 71-195 127Z" fill="url(#brand-fold)" />
              <g clip-path="url(#brand-c-fold)"><polygon class="mythra-logo__sheen" points="-420,0 -260,0 -460,1024 -620,1024" fill="url(#brand-shine)" /></g>
            </g>
          </g>
          <g class="mythra-logo__piece mythra-logo__piece--right">
            <g class="mythra-logo__bob">
              <path id="brand-p-right" d="M704 385 834 300v329q0 17-15 26l-111 67q-20 12-20-12V408Z" fill="url(#brand-cyan)" />
              <g clip-path="url(#brand-c-right)"><polygon class="mythra-logo__sheen" points="-420,0 -260,0 -460,1024 -620,1024" fill="url(#brand-shine)" /></g>
            </g>
          </g>
          <g class="mythra-logo__piece mythra-logo__piece--mid">
            <g class="mythra-logo__bob">
              <path id="brand-p-mid" d="M414 405 610 522v217q0 15-13 23l-149 89q-23 14-23-14V454Z" fill="url(#brand-blue)" mask="url(#brand-caret)" />
              <g mask="url(#brand-caret)">
                <g clip-path="url(#brand-c-mid)"><polygon class="mythra-logo__sheen" points="-420,0 -260,0 -460,1024 -620,1024" fill="url(#brand-shine)" /></g>
              </g>
              <path class="mythra-logo__cursor" d="M463 560 548 638 463 716v-56l24-22-24-22Z" />
            </g>
          </g>
          <g class="mythra-logo__piece mythra-logo__piece--left">
            <g class="mythra-logo__bob">
              <path id="brand-p-left" d="M220 159l395 235q23 14 6 34l-68 78q-12 14-28 4L329 393v316q0 20-17 30-12 7-24 0l-107-64q-17-10-17-30V184C164 166 194 143.5 220 159Z" fill="url(#brand-cyan)" />
              <g clip-path="url(#brand-c-left)"><polygon class="mythra-logo__sheen" points="-420,0 -260,0 -460,1024 -620,1024" fill="url(#brand-shine)" /></g>
            </g>
          </g>
        </svg></button></div>`
let releaseLogo
function mountLogo(assemble) {
  releaseLogo?.()
  const el = document.querySelector('.mythra-logo__button')
  if (!el) return
  const m = matchMedia('(prefers-reduced-motion: reduce)')
  let frame, stop, first = assemble
  function reset() {
    cancelAnimationFrame(frame)
    setTilt(el, '0deg', '0deg')
  }
  function motion() {
    stop?.()
    reset()
    if (!m.matches) stop = startMotion(el, first)
    first = false
  }
  motion()
  m.addEventListener('change', motion)
  el.onpointerenter = e => { if (e.pointerType === 'mouse') el.ariaPressed = 'true' }
  el.onpointerleave = e => { if (e.pointerType === 'mouse') el.ariaPressed = 'false'; reset() }
  el.onclick = () => el.ariaPressed = el.ariaPressed === 'true' ? 'false' : 'true'
  el.onpointermove = e => {
    if (m.matches) return
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const rect = el.getBoundingClientRect()
      setTilt(el, (-12*((e.clientY-rect.top)/rect.height-.5)).toFixed(2)+'deg',
        (16*((e.clientX-rect.left)/rect.width-.5)).toFixed(2)+'deg')
    })
  }
  releaseLogo = () => { reset(); stop?.(); m.removeEventListener('change', motion) }
}
