// Keep's draft subject (product.md §2.9). QA found Keep drafting the first message cut off at 72
// characters ("Add a subtract(a, b) function to math.js next to add, then run `node -e…") while the
// thread had a generated title: the thread's own title wins, and the request's first line is only
// the fallback for a thread without one.
import type { Task } from "@mythra/protocol";
import { describe, expect, it } from "vitest";
import { keepMessage, keepSubject } from "./receipts.ts";

const LINE = "Add a subtract(a, b) function to math.js next to add, then run `node -e` to check it";
const task = {
  title: LINE,
  request: { itemId: "item-1", text: `${LINE}\nThen tell me what it printed.` },
} as Pick<Task, "title" | "request">;

describe("keepSubject", () => {
  it("drafts the thread's own title, not the first message cut off", () => {
    const generated = {
      title: "Add subtract function to math.js",
      titleSource: "generated",
    } as const;
    expect(keepMessage(keepSubject(generated, task), null)).toBe(
      "Add subtract function to math.js\n",
    );
    const renamed = { title: "Subtract in math.js", titleSource: "user" } as const;
    expect(keepSubject(renamed, task)).toBe("Subtract in math.js");
  });

  it("falls back to the request's first line while the thread has no title of its own", () => {
    const first = { title: LINE.slice(0, 80), titleSource: "firstMessage" } as const;
    expect(keepSubject(first, task)).toBe(LINE);
    expect(keepSubject({ title: "", titleSource: "generated" }, task)).toBe(LINE);
    expect(keepSubject({ title: "New thread", titleSource: "placeholder" }, undefined)).toBe(
      "New thread",
    );
  });
});
