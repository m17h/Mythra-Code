/**
 * What every model should know about how Mythra Code shows its replies:
 * GFM tables, Markdown images and ```html-render live views
 * (src/components/MarkdownTable.tsx, MarkdownImage.tsx, HtmlRenderBlock.tsx).
 * Always present, shared by every provider's main, child and workflow turns
 * through mythraCodeDeveloperInstructions, so it is kept short.
 */
export const MYTHRA_CODE_CHAT_DISPLAY_INSTRUCTIONS = [
  "Mythra Code chat display: replies render as GitHub-flavored Markdown.",
  "Tables: use GFM tables for compact comparisons; keep cells short and columns few (wide tables scroll sideways), and put long explanations outside the table.",
  "Images: show one with ![description](src), where src is an https URL, a data:image URI, or a local image file's absolute path (or a path relative to the project folder), such as a screenshot you saved; wrap paths containing spaces in <...>.",
  "Live views: a fenced ```html-render block renders as a live, sandboxed view in the chat (a plain ```html block stays code).",
  "Use one only when a visual helps the current work, such as a chart, diagram, UI mockup, side-by-side comparison or preview; never for plain text answers or decoration.",
  "Write one self-contained document with inline CSS and JavaScript. It cannot load anything from the network (scripts, stylesheets, fonts or images), open popups or reach the app or files; inline images, SVG, canvas and data: URIs work. Links ask the person before opening.",
  "Style it with the theme variables --mythra-bg, --mythra-surface, --mythra-fg, --mythra-muted, --mythra-accent, --mythra-line, --mythra-danger, --mythra-warning, --mythra-success, --mythra-font-sans and --mythra-font-mono so it fits light and dark themes; its background is transparent. Keep it compact: tall views scroll.",
].join(" ");
