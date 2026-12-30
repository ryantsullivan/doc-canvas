import { tagName, tokenizeHtml } from './sanitize.js';

/** Pixel size and format of a PNG, JPEG or GIF read from its header, or of an SVG from its attributes. */
export interface ImageInfo {
  type: 'png' | 'jpg' | 'gif' | 'svg';
  width: number;
  height: number;
  /**
   * A JPEG's EXIF orientation (2 to 8), when it has one: the width and height above are then the
   * size it is shown at, upright, as browsers show it, not the size of its stored pixels.
   */
  orientation?: number;
}

export function imageInfo(data: Uint8Array): ImageInfo | null {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length >= 24 && dv.getUint32(0) === 0x89504e47 && dv.getUint32(4) === 0x0d0a1a0a) {
    return sized('png', dv.getUint32(16), dv.getUint32(20));
  }
  if (data.length >= 10 && dv.getUint32(0) === 0x47494638 && data[5] === 0x61) {
    return sized('gif', dv.getUint16(6, true), dv.getUint16(8, true));
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return jpegSize(data, dv);
  }
  if (isSvg(data)) return svgSize(new TextDecoder().decode(data.subarray(0, 65536)));
  return null;
}

/**
 * Whether a file is an SVG: its root `<svg` element comes first, after at most a prolog of processing
 * instructions, comments and a doctype. A file is known by its bytes, never by its name, so a text file that
 * mentions `<svg>` cannot pass for an image.
 */
export function isSvg(data: Uint8Array): boolean {
  const s = new TextDecoder().decode(data.subarray(0, 65536)).replace(/^\uFEFF/, '');
  let i = 0;
  // Each step moves forward, so the scan reads the head once.
  for (;;) {
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (s.startsWith('<?', i)) {
      // A processing instruction: the XML declaration, a stylesheet link and the like.
      const end = s.indexOf('?>', i + 2);
      if (end < 0) return false;
      i = end + 2;
    } else if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end < 0) return false;
      i = end + 3;
    } else if (s.slice(i, i + 9).toUpperCase() === '<!DOCTYPE') {
      // A doctype may hold quoted ids and a bracketed internal subset of declarations.
      let j = i + 9;
      let quote = '';
      let depth = 0;
      for (; j < s.length; j++) {
        const c = s[j]!;
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '[') depth++;
        else if (c === ']') depth = Math.max(0, depth - 1);
        else if (c === '>' && depth === 0) break;
      }
      if (j >= s.length) return false;
      i = j + 1;
    } else break;
  }
  return /^<svg[\s>]/i.test(s.slice(i, i + 5));
}

function jpegSize(data: Uint8Array, dv: DataView): ImageInfo | null {
  let i = 2;
  let orientation = 1;
  while (i + 1 < data.length) {
    if (data[i] !== 0xff) return null;
    // Any number of 0xFF fill bytes may sit before a marker.
    while (i + 1 < data.length && data[i + 1] === 0xff) i++;
    const marker = data[i + 1]!;
    // TEM and RST0-7 (and SOI/EOI) stand alone: they carry no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }
    if (i + 4 > data.length) return null;
    const len = dv.getUint16(i + 2);
    // Start-of-frame markers carry the size; C4, C8 and CC are tables, not frames.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > data.length) return null;
      const [w, h] = [dv.getUint16(i + 7), dv.getUint16(i + 5)];
      // Orientations 5 to 8 turn the picture a quarter turn, so it is shown with its sides swapped.
      const info = orientation >= 5 ? sized('jpg', h, w) : sized('jpg', w, h);
      return info && orientation > 1 ? { ...info, orientation } : info;
    }
    if (len < 2) return null;
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(dv, i + 4, len - 2);
    i += 2 + len;
  }
  return null;
}

/** The Orientation tag (0x0112) of an APP1 EXIF segment, or 1 when it has none or is unreadable. */
function exifOrientation(dv: DataView, start: number, length: number): number {
  const end = Math.min(dv.byteLength, start + length);
  // "Exif\0\0", then a TIFF header: byte order, 42, and the offset of the first IFD.
  if (end - start < 14 || dv.getUint32(start) !== 0x45786966 || dv.getUint16(start + 4) !== 0)
    return 1;
  const tiff = start + 6;
  const order = dv.getUint16(tiff);
  if (order !== 0x4949 && order !== 0x4d4d) return 1;
  const le = order === 0x4949;
  if (dv.getUint16(tiff + 2, le) !== 42) return 1;
  const ifd = tiff + dv.getUint32(tiff + 4, le);
  if (ifd + 2 > end) return 1;
  const count = dv.getUint16(ifd, le);
  for (let k = 0; k < count; k++) {
    const entry = ifd + 2 + k * 12;
    if (entry + 12 > end) return 1;
    if (dv.getUint16(entry, le) === 0x0112) {
      const v = dv.getUint16(entry + 8, le);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** A size only when both sides are finite and positive; anything else is an unreadable image. */
function sized(type: ImageInfo['type'], width: number, height: number): ImageInfo | null {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? { type, width, height }
    : null;
}

function svgSize(head: string): ImageInfo | null {
  // The root tag, read with quotes in mind so a `>` inside a value does not end it.
  const tag =
    tokenizeHtml(head).find(
      (t) => t.tag && !tagName(t.text).close && tagName(t.text).name === 'svg',
    )?.text ?? '';
  const num = (name: string) => {
    const v = tag.match(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`))?.[1];
    const n = v ? Number(v) : NaN;
    // `1.2.3` or `.` is no size at all: treat it as missing.
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const box = tag
    .match(/\bviewBox\s*=\s*["']([^"']+)["']/)?.[1]
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  // A viewBox gives the shape: a width alone keeps its proportions, as a browser draws it.
  const valid = box && box.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0;
  const [bw, bh] = valid ? [box[2]!, box[3]!] : [undefined, undefined];
  let w = num('width');
  let h = num('height');
  if (w === undefined && h === undefined) [w, h] = [bw ?? 600, bh ?? 400];
  else if (h === undefined) h = bw && bh ? (w! * bh) / bw : 400;
  else if (w === undefined) w = bw && bh ? (h * bw) / bh : 600;
  return sized('svg', w ?? 600, h ?? 400) ?? { type: 'svg', width: 600, height: 400 };
}
