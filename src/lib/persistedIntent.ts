/** Rebase a direct local edit captured during a remote commit over its adoption. */
export function rebasePersistedIntent(base: unknown, next: unknown, adopted: unknown): unknown {
  if (JSON.stringify(base) === JSON.stringify(next)) return adopted;
  if (Array.isArray(base) && Array.isArray(next) && Array.isArray(adopted)
    && [...base, ...next, ...adopted].every((row) => row && typeof row === "object" && typeof row.id === "string")) {
    const before = new Map(base.map((row) => [row.id, row]));
    const after = new Map(next.map((row) => [row.id, row]));
    const latest = new Map(adopted.map((row) => [row.id, row]));
    for (const key of before.keys()) if (!after.has(key)) latest.delete(key);
    for (const [key, value] of after) latest.set(key, before.has(key) ? rebasePersistedIntent(before.get(key), value, latest.get(key)) : value);
    const order = next.map((row) => row.id);
    return [...order.map((id) => latest.get(id)), ...[...latest].filter(([id]) => !order.includes(id)).map(([, row]) => row)].filter(Boolean);
  }
  if (base && next && adopted && !Array.isArray(base) && !Array.isArray(next) && !Array.isArray(adopted)
    && typeof base === "object" && typeof next === "object" && typeof adopted === "object") {
    const a = base as Record<string, unknown>, b = next as Record<string, unknown>, result = { ...adopted } as Record<string, unknown>;
    for (const key of Object.keys(a)) if (!Object.hasOwn(b, key)) delete result[key];
    for (const key of Object.keys(b)) result[key] = rebasePersistedIntent(a[key], b[key], result[key]);
    return result;
  }
  return next;
}
