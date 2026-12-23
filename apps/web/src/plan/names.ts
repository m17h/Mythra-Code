/** `M5.1`, or the start of its text for an item without an ID. */
export function nameOf(item: { id: string | null; text: string }, chars = 40): string {
  if (item.id) return item.id;
  const text = plain(item.text);
  return `“${text.length > chars ? `${text.slice(0, chars).trimEnd()}…` : text}”`;
}

/** An item's Markdown as plain words. */
export function plain(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?(?:u|mark)>|\*\*|__|`/gi, "")
    .trim();
}
