// Where "What this agent sees" (M3.6, built in `src/sees/`) mounts in About this thread: under the
// thread's links, above its actions. It renders nothing until that panel lands; M3.6 replaces this
// body with its own section (one import), so About's layout doesn't change around it.
export function SeesSlot(_: { threadId: string }) {
  return null;
}
