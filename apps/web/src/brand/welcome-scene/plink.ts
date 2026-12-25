/** A drop of water: a low knock as it hits, then the bubble it leaves, whose note rises as it closes. */
const NOTES = [
  { at: 0, from: 190, to: 85, lasts: 0.09, loud: 0.16 },
  { at: 0.028, from: 520, to: 1180, lasts: 0.13, loud: 0.13 },
  { at: 0.15, from: 860, to: 1650, lasts: 0.08, loud: 0.035 },
] as const;

export function plink(context: AudioContext, after: number) {
  const out = context.createGain();
  out.connect(context.destination);
  // A little of it comes back, softer, as over open water.
  const echo = context.createDelay();
  echo.delayTime.value = 0.13;
  const soft = context.createBiquadFilter();
  soft.type = "lowpass";
  soft.frequency.value = 1500;
  const again = context.createGain();
  again.gain.value = 0.3;
  out.connect(echo).connect(soft).connect(again).connect(context.destination);
  again.connect(echo);
  for (const { at, from, to, lasts, loud } of NOTES) {
    const start = context.currentTime + after + at;
    const note = context.createOscillator();
    note.frequency.setValueAtTime(from, start);
    note.frequency.exponentialRampToValueAtTime(to, start + lasts);
    const level = context.createGain();
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(loud, start + 0.005);
    level.gain.exponentialRampToValueAtTime(0.0001, start + lasts * 1.6);
    note.connect(level).connect(out);
    note.start(start);
    note.stop(start + lasts * 1.7);
  }
}
