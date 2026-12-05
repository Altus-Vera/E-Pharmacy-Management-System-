/** Removes hidden metadata (EXIF: camera, GPS location, time; XMP; IPTC; PNG text) from photos before they are sent anywhere. */
export function stripMetadata(buf: Buffer, type: string): Buffer {
  try {
    if (type === "image/jpeg") return stripJpeg(buf);
    if (type === "image/png") return stripPng(buf);
    if (type === "image/webp") return stripWebp(buf);
  } catch { /* malformed file: send nothing extra, keep original bytes */ }
  return buf;
}

function stripJpeg(b: Buffer): Buffer {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const out: Buffer[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) break;
    const marker = b[i + 1];
    if (marker === 0xda) { out.push(b.subarray(i)); return Buffer.concat(out); }   // start of scan: rest is image data
    const len = b.readUInt16BE(i + 2);
    const seg = b.subarray(i, i + 2 + len);
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe || (marker >= 0xe3 && marker <= 0xef); // EXIF/XMP, IPTC, comments, other APPn (keep APP0 JFIF, APP2 ICC)
    if (!drop) out.push(seg);
    i += 2 + len;
  }
  return b;
}

function stripPng(b: Buffer): Buffer {
  const sig = b.subarray(0, 8);
  if (sig.toString("hex") !== "89504e470d0a1a0a") return b;
  const out: Buffer[] = [sig];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i), type = b.toString("ascii", i + 4, i + 8);
    const chunk = b.subarray(i, i + 12 + len);
    if (!["tEXt", "iTXt", "zTXt", "eXIf", "tIME"].includes(type)) out.push(chunk);
    i += 12 + len;
    if (type === "IEND") break;
  }
  return Buffer.concat(out);
}

function stripWebp(b: Buffer): Buffer {
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WEBP") return b;
  const out: Buffer[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = b.toString("ascii", i, i + 4), len = b.readUInt32LE(i + 4);
    let chunk = b.subarray(i, i + 8 + len + (len % 2));
    if (type === "VP8X") { chunk = Buffer.from(chunk); chunk[8] &= ~0x0c; }        // clear the EXIF and XMP flags
    if (type !== "EXIF" && type !== "XMP ") out.push(chunk);
    i += 8 + len + (len % 2);
  }
  const body = Buffer.concat(out), head = Buffer.alloc(12);
  head.write("RIFF", 0, "ascii"); head.writeUInt32LE(body.length + 4, 4); head.write("WEBP", 8, "ascii");
  return Buffer.concat([head, body]);
}
