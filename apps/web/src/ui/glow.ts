/** A row you came to, or back to, glows once (motion.md › Back). Its CSS animates `[data-came]`. */
export function glow(el: HTMLElement) {
  el.removeAttribute("data-came");
  void el.offsetWidth;
  el.setAttribute("data-came", "");
  el.addEventListener("animationend", () => el.removeAttribute("data-came"), { once: true });
}
