import { useState } from "react";
import { createPortal } from "react-dom";
import { useFrame } from "../frame/state.tsx";
import { usePresence } from "../ui/presence.ts";
import { usePaletteItems } from "./items.tsx";
import { useFoundMessages } from "./messages.tsx";
import { PaletteView } from "./PaletteView.tsx";
import { closePalette, usePaletteOpen } from "./store.ts";

/**
 * Ctrl+K's palette (keyboard.md), over everything: mounted while it's open and while it fades out,
 * so it reads the threads afresh each time it opens.
 */
export function Palette() {
  const open = usePaletteOpen();
  const { mounted, state } = usePresence(open);
  return mounted ? <Mounted open={open} state={state} /> : null;
}

function Mounted({ open, state }: { open: boolean; state: "open" | "closed" }) {
  const frame = useFrame();
  const { items, loading, error } = usePaletteItems(open);
  const [query, setQuery] = useState("");
  const messages = useFoundMessages(query, open);
  return createPortal(
    <PaletteView
      open={open}
      state={state}
      appRoot={frame.root}
      onClose={closePalette}
      items={items}
      loading={loading}
      error={error}
      messages={messages}
      onQuery={setQuery}
    />,
    document.body,
  );
}
