export function localAddress(text: string): string | null {
  try {
    const url = new URL(text.trim());
    if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      || Number(url.port) < 1024 || url.username || url.password || url.href.includes("?") || url.href.includes("#")
      || url.href.length > 2048 || /[\x00-\x1f\x7f]/.test(text)) return null;
    return url.href;
  } catch { return null; }
}

// Terminal output is untrusted. Only suggest an origin. Never copy a path,
// access token, or query, and never visit any address until the person asks.
export function suggestedOrigin(output: string): string {
  const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
  const links = plain.match(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?=\/|\s|$)/gi);
  return localAddress(links?.at(-1) ?? "") ?? "";
}
