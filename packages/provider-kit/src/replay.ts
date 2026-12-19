// Replay: drive an adapter's frame parser from a recorded fixture and collect the normalized
// events, so a test can snapshot them. Parsers are pure (frames in, events out) and are the same
// code the live session runs, which is what makes a fixture prove anything.
import { readFileSync } from "node:fs";
import { NormalizedEvent } from "./events.ts";
import { FixtureHeader, RawFrame } from "./recorder.ts";

export interface FrameParser {
  /** Maps one raw frame (either direction) to zero or more events. Must not throw on junk. */
  push(frame: RawFrame): NormalizedEvent[];
  /** Called once after the last frame: the stream ended (the process exited or closed). */
  end(): NormalizedEvent[];
}

export interface Fixture {
  header: FixtureHeader;
  frames: RawFrame[];
}

export function parseFixture(text: string, source = "fixture"): Fixture {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const [first, ...rest] = lines;
  if (first === undefined) throw new Error(`${source}: empty fixture`);
  const header = FixtureHeader.parse(JSON.parse(first));
  const frames = rest.map((line, i) => {
    const parsed = RawFrame.safeParse(JSON.parse(line));
    if (!parsed.success) throw new Error(`${source}:${i + 2}: ${parsed.error.message}`);
    return parsed.data;
  });
  return { header, frames };
}

export function readFixture(path: string): Fixture {
  return parseFixture(readFileSync(path, "utf8"), path);
}

/**
 * Runs every frame through the parser and validates each event against the closed union, so a
 * parser can't emit a shape the engine doesn't know. Throws naming the frame that produced it.
 */
export function replayFrames(frames: readonly RawFrame[], parser: FrameParser): NormalizedEvent[] {
  const events: NormalizedEvent[] = [];
  const take = (produced: NormalizedEvent[], where: string) => {
    for (const e of produced) {
      const ok = NormalizedEvent.safeParse(e);
      if (!ok.success)
        throw new Error(`${where}: invalid event ${JSON.stringify(e)}: ${ok.error.message}`);
      events.push(ok.data);
    }
  };
  frames.forEach((f, i) => {
    take(parser.push(f), `frame ${i}`);
  });
  take(parser.end(), "end of stream");
  return events;
}

export function replayFixture(fixture: Fixture, parser: FrameParser): NormalizedEvent[] {
  return replayFrames(fixture.frames, parser);
}
