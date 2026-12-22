// The bug this guards: the same moment read "14:40" or "2:40 PM", and "14 Dec" or "Dec 14", by the
// region the computer is set to. The computer's locale is faked by giving Intl another default.
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it("writes dates and numbers the same whatever the computer's region", async () => {
  const real = Intl;
  const german = <T extends new (...a: never[]) => object>(C: T) =>
    class {
      constructor(locale?: string, options?: object) {
        // biome-ignore lint/correctness/noConstructorReturn: stands in for the real formatter
        return Reflect.construct(C, [locale ?? "de-DE", options]);
      }
    };
  vi.stubGlobal("Intl", {
    DateTimeFormat: german(real.DateTimeFormat),
    NumberFormat: german(real.NumberFormat),
    Collator: german(real.Collator),
    ListFormat: german(real.ListFormat),
  });
  const { clock, count, dayAndYear, listText, shortDay } = await import("./locale.ts");
  const at = new Date(2026, 11, 14, 14, 40);
  expect(clock(at).replace(/\s/u, " ")).toBe("2:40 PM");
  expect(shortDay(at)).toBe("Dec 14");
  expect(dayAndYear(at)).toBe("Dec 14, 2026");
  expect(count(1250)).toBe("1,250");
  expect(listText(["Opus", "Sonnet"])).toBe("Opus and Sonnet");
  expect(clock(new Date("not a date"))).toBe("");
});
