// A small button that copies a text, and says whether it did.
import { useState } from "react";
import { Button } from "./Button.tsx";

export function CopyText({ text, label = "Copy" }: { text: string; label?: string }) {
  const [said, setSaid] = useState(label);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setSaid("Copied"),
      () => setSaid("Couldn't copy"),
    );
  return (
    <Button size="sm" variant="ghost" onClick={() => void copy()}>
      {said}
    </Button>
  );
}
