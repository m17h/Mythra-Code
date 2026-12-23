import { crc32, deflateSync } from "node:zlib";

/** A 480×270 PNG: a gradient with a header bar and a toggle, as a stand-in screenshot. */
export function samplePng(): string {
  const w = 480;
  const h = 270;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const header = y < 40;
      const toggle = header && x > 410 && x < 460 && y > 12 && y < 28;
      const t = x / w;
      const rgb = toggle
        ? [250, 200, 80]
        : header
          ? [30, 32, 40]
          : [Math.round(40 + 60 * t), Math.round(44 + 40 * (y / h)), Math.round(70 + 90 * t)];
      raw.set(rgb, row + 1 + x * 3);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return png.toString("base64");
}
