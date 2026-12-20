// Output offsets count UTF-8 bytes. The store used to place appends by `tail.length` (UTF-16
// units), so after any non-ASCII character it saw every later batch as a gap and threw the tail
// away, or re-appended bytes it already held.
import { describe, expect, it } from "vitest";
import { Store } from "./store.ts";
import { dropUtf8Prefix, utf8Length, utf8Suffix } from "./utf8.ts";

function storeWith(tail: string, tailOffset = 0) {
  const store = new Store({ phase: "connecting", attempt: 0, hello: null });
  store.update((tx) =>
    tx.setOutput("out_1", {
      info: null,
      tail,
      tailOffset,
      endOffset: tailOffset + utf8Length(tail),
    }),
  );
  const append = (offset: number, data: string) =>
    store.update((tx) => tx.appendOutput("out_1", offset, data));
  const get = () => store.getSnapshot().outputs.get("out_1");
  return { append, get };
}

describe("output buffers", () => {
  it("keeps appending after multi-byte characters", () => {
    const { append, get } = storeWith("PS C:\\dev ❯ ");
    const end = utf8Length("PS C:\\dev ❯ ");
    append(end, "git status\r\n");
    append(end + 12, "✓ clean 🎉\r\n");
    expect(get()?.tail).toBe("PS C:\\dev ❯ git status\r\n✓ clean 🎉\r\n");
    expect(get()?.tailOffset).toBe(0);
  });

  it("drops only the overlap when a batch repeats bytes it already holds", () => {
    const { append, get } = storeWith("héllo");
    append(3, "llo wörld"); // "llo" is already held (h=1, é=2 bytes)
    append(0, "héllo"); // a full repeat
    expect(get()?.tail).toBe("héllo wörld");
  });

  it("restarts the tail at a real gap", () => {
    const { append, get } = storeWith("ab");
    append(10, "later");
    expect(get()).toMatchObject({ tail: "later", tailOffset: 10, endOffset: 15 });
  });

  it("converts byte counts without splitting characters", () => {
    expect(utf8Length("a€😀")).toBe(1 + 3 + 4);
    expect(dropUtf8Prefix("a€😀b", 4)).toBe("😀b");
    expect(utf8Suffix("a€😀b", 5)).toBe("😀b");
    expect(utf8Suffix("a€😀b", 1)).toBe("b");
  });
});
