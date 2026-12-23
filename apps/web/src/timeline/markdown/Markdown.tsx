// An agent's reply as markdown. Fenced html/svg/mermaid blocks render through the sandboxed visual
// frame (decisions/0007); other fences use CodeBlock. Blocks are memoized on their source, so while
// text streams in only the block being written re-renders (motion.md, performance 4).
import { memo, type ReactNode } from "react";
import { CodeBlock } from "../../ui/CodeBlock/CodeBlock.tsx";
import { splitFencedVisuals } from "../../visuals/index.ts";
import { fencedTitle } from "../visuals/gallery.ts";
import { VisualFrame } from "../visuals/VisualFrame.tsx";
import { type Block, parseBlocks } from "./blocks.ts";
import { type OpenUrl, renderInline } from "./inline.tsx";
import styles from "./markdown.module.css";

export function Markdown({
  text,
  itemKey,
  openUrl,
  visuals = true,
  streaming = false,
}: {
  text: string;
  /** Stable id of the item, for the visuals' remembered heights. */
  itemKey: string;
  openUrl: OpenUrl;
  /** False outside a timeline, which is what can show them: they stay the code they came as. */
  visuals?: boolean;
  /** More of it is coming: marks open at its end are drawn before they close. */
  streaming?: boolean;
}) {
  const segments = visuals ? splitFencedVisuals(text) : [{ type: "text" as const, text }];
  const out: ReactNode[] = [];
  let n = 0;
  segments.forEach((seg, si) => {
    if (seg.type === "visual") {
      out.push(
        <VisualFrame
          // biome-ignore lint/suspicious/noArrayIndexKey: a reply's segments are positional; it only grows
          key={`v${si}`}
          frameKey={`${itemKey}:${si}`}
          kind={seg.kind}
          title={fencedTitle(seg.kind, seg.content)}
          content={seg.content}
        />,
      );
      return;
    }
    const blocks = parseBlocks(seg.text);
    blocks.forEach((block, i) => {
      const tail = streaming && si === segments.length - 1 && i === blocks.length - 1;
      out.push(<BlockView key={`b${n++}`} block={block} openUrl={openUrl} tail={tail} />);
    });
  });
  return <div className={styles.prose}>{out}</div>;
}

const BlockView = memo(
  function BlockView({ block, openUrl, tail }: { block: Block; openUrl: OpenUrl; tail: boolean }) {
    return renderBlock(block, openUrl, tail);
  },
  (a, b) => a.block.src === b.block.src && a.openUrl === b.openUrl && a.tail === b.tail,
);

/** `tail`: the last of them is still being written. */
function renderBlocks(blocks: Block[], openUrl: OpenUrl, tail: boolean): ReactNode[] {
  return blocks.map((b, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional; memo compares their source
    <BlockView key={`b${i}`} block={b} openUrl={openUrl} tail={tail && i === blocks.length - 1} />
  ));
}

function renderBlock(block: Block, openUrl: OpenUrl, tail: boolean): ReactNode {
  switch (block.type) {
    case "paragraph":
      return <p>{renderInline(block.text, openUrl, "i", tail)}</p>;
    case "heading": {
      const H = (["h3", "h3", "h4", "h5", "h6", "h6"] as const)[block.level - 1] ?? "h6";
      return (
        <H className={styles[`h${block.level}`]}>{renderInline(block.text, openUrl, "i", tail)}</H>
      );
    }
    case "code":
      return <CodeBlock code={block.text} language={block.lang || undefined} />;
    case "quote":
      return <blockquote>{renderBlocks(block.blocks, openUrl, tail)}</blockquote>;
    case "hr":
      return <hr />;
    case "list": {
      const items = block.items.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: list items have no identity but their place
        <li key={i}>{renderBlocks(item, openUrl, tail && i === block.items.length - 1)}</li>
      ));
      return block.ordered ? (
        <ol start={block.start === 1 ? undefined : block.start}>{items}</ol>
      ) : (
        <ul>{items}</ul>
      );
    }
    case "table":
      return (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table scrolls with ←/→ when focused
        <div className={styles.tableWrap} tabIndex={0}>
          <table>
            <thead>
              <tr>
                {block.head.map((c, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
                  <th key={i} style={{ textAlign: block.align[i] ?? undefined }}>
                    {renderInline(c, openUrl)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
                <tr key={r}>
                  {block.head.map((_, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
                    <td key={i} style={{ textAlign: block.align[i] ?? undefined }}>
                      {renderInline(row[i] ?? "", openUrl)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}
