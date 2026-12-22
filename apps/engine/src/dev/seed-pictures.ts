// Pictures for the pages in "Show me with pages": two flat screenshots of a header and a logo, drawn
// here so the repository holds no binary for them.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

type Rgb = [number, number, number];
type Box = [x: number, y: number, w: number, h: number, color: Rgb];

function png(width: number, height: number, boxes: readonly Box[]): Buffer {
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (const [x, y, w, h, color] of boxes)
    for (let i = y; i < y + h; i++)
      for (let j = x; j < x + w; j++) rows.set(color, i * (1 + width * 3) + 1 + j * 3);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8); // eight bits, RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const PAPER: Rgb = [246, 247, 249];
const INK: Rgb = [71, 85, 105];
const QUIET: Rgb = [203, 213, 225];
const BLUE: Rgb = [59, 130, 246];
const header: Box[] = [
  [0, 0, 640, 240, PAPER],
  [0, 0, 640, 64, [255, 255, 255]],
  [24, 20, 24, 24, BLUE],
  [60, 26, 96, 12, INK],
  [24, 96, 380, 14, QUIET],
  [24, 126, 300, 14, QUIET],
  [24, 156, 340, 14, QUIET],
];

export function writePictures(folder: string): void {
  mkdirSync(join(folder, "shots"), { recursive: true });
  writeFileSync(join(folder, "shots", "before.png"), png(640, 240, header));
  writeFileSync(
    join(folder, "shots", "after.png"),
    png(640, 240, [...header, [172, 22, 72, 20, [219, 234, 254]], [182, 28, 52, 8, BLUE]]),
  );
  writeFileSync(
    join(folder, "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#3b82f6"/><path d="M7 17 12 6l5 11h-3l-2-5-2 5z" fill="#fff"/></svg>',
  );
}
