// One request line out, one reply line back, matched by an id: how the test workers talk to the
// test run, and the test run to its Windows helper (guard.cs).
import { createInterface } from "node:readline";

/**
 * @param {import("node:stream").Readable} input
 * @param {import("node:stream").Writable} output
 * @param {() => string} [why] what to say when the other side goes away
 * @returns {(...words: (string | number)[]) => Promise<string>}
 */
export function lineClient(input, output, why = () => "the leak guard went away") {
  const waiting = new Map();
  let last = 0;
  let gone = false;
  createInterface({ input })
    .on("line", (line) => {
      const [id, state, ...rest] = line.split(" ");
      const request = waiting.get(id);
      waiting.delete(id);
      if (state === "ok") request?.resolve(rest.join(" "));
      else request?.reject(new Error(`leak guard: ${rest.join(" ")}`));
    })
    .on("close", () => {
      gone = true;
      for (const request of waiting.values()) request.reject(new Error(why()));
      waiting.clear();
    });
  output.on("error", () => {});
  return (...words) =>
    new Promise((resolve, reject) => {
      if (gone) return reject(new Error(why()));
      const id = String(++last);
      waiting.set(id, { resolve, reject });
      output.write(`${id} ${words.join(" ")}\n`);
    });
}
