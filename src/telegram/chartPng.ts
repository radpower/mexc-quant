import zlib from "node:zlib";

export interface EquityPoint {
  ts: number;
  equity: number;
}

export interface EquityChartMeta {
  profileName: string;
  equity: number;
  initialCapital: number;
  drawdownPct: number;
  winRatePct: number;
  closedCount: number;
}

export interface CandlePoint {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface CandleChartOverlays {
  entry?: number;
  stopLoss?: number;
  t1?: number;
  takeProfit?: number;
  side?: "LONG" | "SHORT";
  regime?: string;
  verdict?: string;
}

interface RgbaColor {
  r: number;
  g: number;
  b: number;
}

const COL_BG: RgbaColor = { r: 8, g: 10, b: 13 }; // #080A0D Obsidian
const COL_HEADER: RgbaColor = { r: 14, g: 19, b: 25 }; // #0E1319
const COL_GRID: RgbaColor = { r: 26, g: 32, b: 41 }; // #1A2029
const COL_BORDER: RgbaColor = { r: 36, g: 45, b: 58 };
const COL_MINT: RgbaColor = { r: 78, g: 242, b: 184 }; // #4EF2B8
const COL_CORAL: RgbaColor = { r: 255, g: 92, b: 124 }; // #FF5C7C
const COL_GOLD: RgbaColor = { r: 245, g: 183, b: 73 }; // #F5B749
const COL_SKY: RgbaColor = { r: 96, g: 165, b: 250 }; // #60A5FA
const COL_TEXT: RgbaColor = { r: 230, g: 237, b: 243 }; // #E6EDF3
const COL_MUTED: RgbaColor = { r: 132, g: 146, b: 166 }; // #8492A6

// Crisp 5x7 bitmap font (5 columns wide, 7 rows tall, MSB on left = bit 4)
const FONT_5X7: Record<string, readonly number[]> = {
  " ": [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  "!": [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
  '"': [0x0a, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00],
  "#": [0x0a, 0x1f, 0x0a, 0x0a, 0x1f, 0x0a, 0x00],
  "$": [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  "%": [0x19, 0x1a, 0x04, 0x04, 0x0b, 0x13, 0x00],
  "&": [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  "'": [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
  "(": [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ")": [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  "*": [0x00, 0x0a, 0x04, 0x1f, 0x04, 0x0a, 0x00],
  "+": [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  ",": [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
  "-": [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  ".": [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x06],
  "/": [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  "3": [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  ":": [0x00, 0x06, 0x06, 0x00, 0x06, 0x06, 0x00],
  ";": [0x00, 0x06, 0x06, 0x00, 0x06, 0x04, 0x08],
  "<": [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
  "=": [0x00, 0x00, 0x1f, 0x00, 0x1f, 0x00, 0x00],
  ">": [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
  "?": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
  "@": [0x0e, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0e],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  "[": [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
  "]": [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
  _: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  a: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
  b: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x1e],
  c: [0x00, 0x00, 0x0e, 0x11, 0x10, 0x11, 0x0e],
  d: [0x01, 0x01, 0x0f, 0x11, 0x11, 0x11, 0x0f],
  e: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
  f: [0x06, 0x08, 0x08, 0x1c, 0x08, 0x08, 0x08],
  g: [0x00, 0x00, 0x0f, 0x11, 0x0f, 0x01, 0x0e],
  h: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x11],
  i: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
  j: [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
  k: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
  l: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  m: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x15, 0x11],
  n: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x11, 0x11],
  o: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
  p: [0x00, 0x00, 0x1e, 0x11, 0x1e, 0x10, 0x10],
  q: [0x00, 0x00, 0x0f, 0x11, 0x0f, 0x01, 0x01],
  r: [0x00, 0x00, 0x16, 0x18, 0x10, 0x10, 0x10],
  s: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
  t: [0x08, 0x08, 0x1c, 0x08, 0x08, 0x09, 0x06],
  u: [0x00, 0x00, 0x11, 0x11, 0x11, 0x11, 0x0f],
  v: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
  w: [0x00, 0x00, 0x11, 0x15, 0x15, 0x15, 0x0a],
  x: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
  y: [0x00, 0x00, 0x11, 0x11, 0x0f, 0x01, 0x0e],
  z: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f],
  "|": [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  "·": [0x00, 0x00, 0x00, 0x06, 0x06, 0x00, 0x00],
};

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, "ascii");
  if (data.length > 0) {
    Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(chunk, 8);
  }
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  chunk.writeUInt32BE(crc, 8 + data.length);
  return chunk;
}

class RgbaCanvas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;

  constructor(width: number, height: number, bg: RgbaColor = COL_BG) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const idx = i * 4;
      this.pixels[idx] = bg.r;
      this.pixels[idx + 1] = bg.g;
      this.pixels[idx + 2] = bg.b;
      this.pixels[idx + 3] = 255;
    }
  }

  blendPixel(x: number, y: number, col: RgbaColor, alpha = 255): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height || alpha <= 0) return;
    const idx = (iy * this.width + ix) * 4;
    if (alpha >= 255) {
      this.pixels[idx] = col.r;
      this.pixels[idx + 1] = col.g;
      this.pixels[idx + 2] = col.b;
      this.pixels[idx + 3] = 255;
      return;
    }
    const a = alpha / 255;
    const inv = 1 - a;
    this.pixels[idx] = Math.round(col.r * a + this.pixels[idx]! * inv);
    this.pixels[idx + 1] = Math.round(col.g * a + this.pixels[idx + 1]! * inv);
    this.pixels[idx + 2] = Math.round(col.b * a + this.pixels[idx + 2]! * inv);
    this.pixels[idx + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, col: RgbaColor, alpha = 255): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        this.blendPixel(px, py, col, alpha);
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, col: RgbaColor, alpha = 255): void {
    this.fillRect(x, y, w, 1, col, alpha);
    this.fillRect(x, y + h - 1, w, 1, col, alpha);
    this.fillRect(x, y, 1, h, col, alpha);
    this.fillRect(x + w - 1, y, 1, h, col, alpha);
  }

  drawHLine(x0: number, x1: number, y: number, col: RgbaColor, alpha = 255): void {
    const iy = Math.round(y);
    const sx = Math.max(0, Math.floor(Math.min(x0, x1)));
    const ex = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1)));
    for (let x = sx; x <= ex; x++) {
      this.blendPixel(x, iy, col, alpha);
    }
  }

  drawVLine(x: number, y0: number, y1: number, col: RgbaColor, alpha = 255): void {
    const ix = Math.round(x);
    const sy = Math.max(0, Math.floor(Math.min(y0, y1)));
    const ey = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1)));
    for (let y = sy; y <= ey; y++) {
      this.blendPixel(ix, y, col, alpha);
    }
  }

  drawDashedHLine(
    x0: number,
    x1: number,
    y: number,
    col: RgbaColor,
    dash = 6,
    gap = 4,
    alpha = 210
  ): void {
    const iy = Math.round(y);
    const start = Math.max(0, Math.floor(Math.min(x0, x1)));
    const end = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1)));
    const period = dash + gap;
    for (let x = start; x <= end; x++) {
      if ((x - start) % period < dash) {
        this.blendPixel(x, iy, col, alpha);
      }
    }
  }

  drawLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    col: RgbaColor,
    thickness = 1.5,
    alpha = 255
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lenSq = dx * dx + dy * dy;
    const pad = Math.ceil(thickness + 1);
    const minX = Math.max(0, Math.floor(Math.min(x0, x1)) - pad);
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1)) + pad);
    const minY = Math.max(0, Math.floor(Math.min(y0, y1)) - pad);
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1)) + pad);
    const half = thickness * 0.5;

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        let dist: number;
        if (lenSq === 0) {
          dist = Math.hypot(px - x0, py - y0);
        } else {
          const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
          const projX = x0 + t * dx;
          const projY = y0 + t * dy;
          dist = Math.hypot(px - projX, py - projY);
        }
        const coverage = Math.max(0, Math.min(1, half + 0.5 - dist));
        if (coverage > 0) {
          this.blendPixel(px, py, col, Math.round(alpha * coverage));
        }
      }
    }
  }

  drawCircle(cx: number, cy: number, radius: number, col: RgbaColor, alpha = 255): void {
    const minX = Math.max(0, Math.floor(cx - radius - 1));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + radius + 1));
    const minY = Math.max(0, Math.floor(cy - radius - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + radius + 1));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const dist = Math.hypot(px - cx, py - cy);
        const cov = Math.max(0, Math.min(1, radius + 0.5 - dist));
        if (cov > 0) {
          this.blendPixel(px, py, col, Math.round(alpha * cov));
        }
      }
    }
  }

  measureText(text: string, scale = 1): number {
    if (!text) return 0;
    return text.length * 6 * scale - scale;
  }

  drawText(x: number, y: number, rawText: string, col: RgbaColor, scale = 1, alpha = 255): void {
    const clean = normalizeAsciiText(rawText);
    let cursorX = Math.round(x);
    const startY = Math.round(y);
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i]!;
      const glyph = FONT_5X7[ch] ?? FONT_5X7[ch.toUpperCase()] ?? FONT_5X7[" "];
      if (glyph) {
        for (let row = 0; row < 7; row++) {
          const bits = glyph[row]!;
          for (let colBit = 0; colBit < 5; colBit++) {
            if ((bits & (1 << (4 - colBit))) !== 0) {
              if (scale === 1) {
                this.blendPixel(cursorX + colBit, startY + row, col, alpha);
              } else {
                this.fillRect(
                  cursorX + colBit * scale,
                  startY + row * scale,
                  scale,
                  scale,
                  col,
                  alpha
                );
              }
            }
          }
        }
      }
      cursorX += 6 * scale;
    }
  }

  drawTextRight(
    rightX: number,
    y: number,
    text: string,
    col: RgbaColor,
    scale = 1,
    alpha = 255
  ): void {
    const w = this.measureText(text, scale);
    this.drawText(rightX - w, y, text, col, scale, alpha);
  }

  drawPill(
    x: number,
    y: number,
    text: string,
    bgCol: RgbaColor,
    textCol: RgbaColor,
    scale = 1,
    padX = 5,
    padY = 3,
    bgAlpha = 235
  ): number {
    const tw = this.measureText(text, scale);
    const th = 7 * scale;
    const totalW = tw + padX * 2;
    const totalH = th + padY * 2;
    this.fillRect(x, y, totalW, totalH, bgCol, bgAlpha);
    this.drawText(x + padX, y + padY, text, textCol, scale, 255);
    return totalW;
  }

  toPngBuffer(): Buffer {
    const rowStride = 1 + this.width * 4;
    const raw = Buffer.allocUnsafe(this.height * rowStride);
    for (let y = 0; y < this.height; y++) {
      const dstOffset = y * rowStride;
      raw[dstOffset] = 0; // Filter type 0 (None)
      const srcStart = y * this.width * 4;
      const srcEnd = srcStart + this.width * 4;
      raw.set(this.pixels.subarray(srcStart, srcEnd), dstOffset + 1);
    }

    const compressed = zlib.deflateSync(raw, { level: 6 });

    const ihdr = Buffer.allocUnsafe(13);
    ihdr.writeUInt32BE(this.width, 0);
    ihdr.writeUInt32BE(this.height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace

    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    return Buffer.concat([
      signature,
      makePngChunk("IHDR", ihdr),
      makePngChunk("IDAT", compressed),
      makePngChunk("IEND", Buffer.alloc(0)),
    ]);
  }
}

function normalizeAsciiText(input: string): string {
  return String(input ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7E·]/g, " ");
}

function formatAxisPrice(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const abs = Math.abs(v);
  if (abs >= 10_000) return v.toFixed(0);
  if (abs >= 1_000) return v.toFixed(1);
  if (abs >= 10) return v.toFixed(2);
  if (abs >= 1) return v.toFixed(3);
  return v.toFixed(4);
}

function formatMoneyShort(v: number): string {
  if (!Number.isFinite(v)) return "$0.00";
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatTimeUtc(ts: number, includeDate = true): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "--:--";
  const iso = d.toISOString();
  return includeDate ? `${iso.slice(5, 10)} ${iso.slice(11, 16)}` : iso.slice(11, 16);
}

function computeEma(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i]!;
  }
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/**
 * Renders an 800x420 Obsidian-dark equity curve PNG with mint gradient fill,
 * peak reference line, and top KPI header.
 */
export function renderEquityChartPng(
  series: EquityPoint[],
  meta: EquityChartMeta
): Buffer {
  const W = 800;
  const H = 420;
  const canvas = new RgbaCanvas(W, H, COL_BG);

  // Header bar
  const headerH = 74;
  canvas.fillRect(0, 0, W, headerH, COL_HEADER, 255);
  canvas.drawHLine(0, W - 1, headerH, COL_GRID, 255);

  const profileLabel = normalizeAsciiText(meta.profileName || "Paper").slice(0, 18);
  canvas.drawText(22, 16, `MEXC QUANT · ${profileLabel.toUpperCase()}`, COL_TEXT, 2);
  canvas.drawText(22, 38, "EQUITY CURVE (USDT)", COL_MUTED, 1);

  const retPct =
    meta.initialCapital > 0
      ? ((meta.equity - meta.initialCapital) / meta.initialCapital) * 100
      : 0;
  const retSign = retPct >= 0 ? "+" : "";
  const retCol = retPct >= 0 ? COL_MINT : COL_CORAL;

  // KPI blocks on top right
  const kpis: Array<{ label: string; value: string; col: RgbaColor; x: number }> = [
    {
      label: "EQUITY",
      value: `${formatMoneyShort(meta.equity)} (${retSign}${retPct.toFixed(1)}%)`,
      col: retCol,
      x: 410,
    },
    {
      label: "DRAWDOWN",
      value: `-${Math.abs(meta.drawdownPct).toFixed(2)}%`,
      col: meta.drawdownPct >= 10 ? COL_CORAL : meta.drawdownPct >= 5 ? COL_GOLD : COL_TEXT,
      x: 585,
    },
    {
      label: "WIN RATE",
      value: `${meta.winRatePct.toFixed(0)}% (${meta.closedCount})`,
      col: COL_TEXT,
      x: 682,
    },
  ];

  for (const kpi of kpis) {
    canvas.drawText(kpi.x, 18, kpi.label, COL_MUTED, 1);
    canvas.drawText(kpi.x, 34, kpi.value, kpi.col, 1);
  }

  // Plot frame
  const left = 24;
  const top = 92;
  const right = 706;
  const bottom = 380;
  const plotW = right - left;
  const plotH = bottom - top;

  const validPoints = series.filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.equity));
  const points: EquityPoint[] =
    validPoints.length >= 2
      ? validPoints
      : validPoints.length === 1
      ? [
          { ts: validPoints[0]!.ts - 3_600_000, equity: meta.initialCapital },
          validPoints[0]!,
        ]
      : [
          { ts: Date.now() - 3_600_000, equity: meta.initialCapital },
          { ts: Date.now(), equity: meta.equity },
        ];

  let minEq = meta.initialCapital;
  let maxEq = meta.initialCapital;
  let peakEq = meta.initialCapital;
  for (const p of points) {
    if (p.equity < minEq) minEq = p.equity;
    if (p.equity > maxEq) maxEq = p.equity;
    if (p.equity > peakEq) peakEq = p.equity;
  }
  if (meta.equity > peakEq) peakEq = meta.equity;
  if (meta.equity < minEq) minEq = meta.equity;

  const rawSpan = maxEq - minEq;
  const pad = rawSpan > 0 ? rawSpan * 0.14 : Math.max(10, Math.abs(maxEq) * 0.02);
  const yMin = minEq - pad;
  const yMax = maxEq + pad;
  const ySpan = Math.max(1e-9, yMax - yMin);

  const yFor = (val: number) => bottom - ((val - yMin) / ySpan) * plotH;

  // Grid lines + right Y-axis labels
  const hSteps = 5;
  for (let i = 0; i <= hSteps; i++) {
    const frac = i / hSteps;
    const py = Math.round(bottom - frac * plotH);
    const val = yMin + frac * ySpan;
    canvas.drawHLine(left, right, py, COL_GRID, 255);
    canvas.drawText(right + 8, py - 3, formatMoneyShort(val), COL_MUTED, 1);
  }

  const vSteps = 5;
  const minTs = points[0]!.ts;
  const maxTs = points[points.length - 1]!.ts;
  const tsSpan = Math.max(1, maxTs - minTs);
  for (let i = 0; i <= vSteps; i++) {
    const frac = i / vSteps;
    const px = Math.round(left + frac * plotW);
    canvas.drawVLine(px, top, bottom, COL_GRID, 255);
    const tsAt = minTs + frac * tsSpan;
    const label = formatTimeUtc(tsAt, tsSpan >= 24 * 3_600_000);
    const lw = canvas.measureText(label, 1);
    const lx = Math.max(left, Math.min(right - lw, Math.round(px - lw / 2)));
    canvas.drawText(lx, bottom + 12, label, COL_MUTED, 1);
  }

  canvas.strokeRect(left, top, plotW + 1, plotH + 1, COL_BORDER, 180);

  // Peak dashed line
  const peakY = Math.round(yFor(peakEq));
  if (peakY >= top && peakY <= bottom) {
    canvas.drawDashedHLine(left, right, peakY, COL_GOLD, 6, 4, 180);
    canvas.drawText(left + 6, Math.max(top + 3, peakY - 10), `PEAK ${formatMoneyShort(peakEq)}`, COL_GOLD, 1, 210);
  }

  // Map data points to pixel coordinates
  const coords = points.map((p, idx) => {
    const px =
      points.length === 1
        ? left + plotW
        : left + (tsSpan > 1 ? ((p.ts - minTs) / tsSpan) * plotW : (idx / (points.length - 1)) * plotW);
    const py = Math.max(top, Math.min(bottom, yFor(p.equity)));
    return { x: px, y: py };
  });

  // Vertical alpha gradient fill under the curve
  for (let px = left; px <= right; px++) {
    // Find interpolated curve Y at px
    let curveY: number | null = null;
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i]!;
      const b = coords[i + 1]!;
      if (px >= a.x && px <= b.x) {
        const seg = b.x - a.x;
        const t = seg > 0 ? (px - a.x) / seg : 0;
        curveY = a.y + t * (b.y - a.y);
        break;
      }
    }
    if (curveY === null) continue;
    const startY = Math.max(top, Math.ceil(curveY));
    const colH = Math.max(1, bottom - startY);
    for (let py = startY; py < bottom; py++) {
      const rel = (py - startY) / colH;
      const alpha = Math.round(88 * Math.pow(1 - rel, 1.35) + 6);
      canvas.blendPixel(px, py, COL_MINT, alpha);
    }
  }

  // Draw crisp anti-aliased equity line
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]!;
    const b = coords[i + 1]!;
    canvas.drawLine(a.x, a.y, b.x, b.y, COL_MINT, 2.0, 255);
  }

  // Last point highlight + right-axis badge
  const last = coords[coords.length - 1]!;
  canvas.drawCircle(last.x, last.y, 5, COL_MINT, 75);
  canvas.drawCircle(last.x, last.y, 3, COL_MINT, 255);
  const pillY = Math.max(top, Math.min(bottom - 13, Math.round(last.y - 6)));
  canvas.drawPill(right + 4, pillY, formatMoneyShort(meta.equity), COL_MINT, COL_BG, 1, 5, 3, 255);

  return canvas.toPngBuffer();
}

/**
 * Renders an 800x440 Obsidian-dark candlestick chart PNG with EMA20 overlay,
 * Entry/SL/T1/TP dashed reference lines, and right-axis price tags.
 */
export function renderCandleChartPng(
  symbol: string,
  candles: CandlePoint[],
  overlays?: CandleChartOverlays
): Buffer {
  const W = 800;
  const H = 440;
  const canvas = new RgbaCanvas(W, H, COL_BG);

  const headerH = 66;
  canvas.fillRect(0, 0, W, headerH, COL_HEADER, 255);
  canvas.drawHLine(0, W - 1, headerH, COL_GRID, 255);

  const cleanSym = normalizeAsciiText(symbol).replace("_USDT", "/USDT");
  canvas.drawText(20, 14, cleanSym, COL_TEXT, 2);

  // Compute EMA20 on full history before slicing display window
  const fullCloses = candles.map((c) => c.close);
  const fullEma20 = computeEma(fullCloses, 20);

  const maxVisible = 96;
  const startIdx = Math.max(0, candles.length - maxVisible);
  const visCandles = candles.slice(startIdx);
  const visEma20 = fullEma20.slice(startIdx);

  const lastCandle = visCandles[visCandles.length - 1];
  const firstCandle = visCandles[0];
  if (lastCandle && firstCandle) {
    const chgPct =
      firstCandle.open > 0
        ? ((lastCandle.close - firstCandle.open) / firstCandle.open) * 100
        : 0;
    const chgCol = chgPct >= 0 ? COL_MINT : COL_CORAL;
    const sign = chgPct >= 0 ? "+" : "";
    canvas.drawText(
      20,
      40,
      `${formatAxisPrice(lastCandle.close)} (${sign}${chgPct.toFixed(2)}%)  ·  EMA20`,
      chgCol,
      1
    );
    // Small EMA20 legend swatch
    const legX = 20 + canvas.measureText(`${formatAxisPrice(lastCandle.close)} (${sign}${chgPct.toFixed(2)}%)  ·  EMA20`, 1) + 8;
    canvas.fillRect(legX, 42, 14, 3, COL_SKY, 255);
  } else {
    canvas.drawText(20, 40, "NO CANDLE DATA", COL_MUTED, 1);
  }

  // Overlay header badges (Side, Regime, Verdict) aligned from right
  let badgeCursorRight = W - 18;
  const badges: Array<{ text: string; bg: RgbaColor; fg: RgbaColor }> = [];
  if (overlays?.verdict) {
    const v = overlays.verdict.toUpperCase();
    const bg = v === "GO" ? COL_MINT : v === "GO_SMALLER" ? COL_GOLD : COL_CORAL;
    badges.push({ text: v, bg, fg: COL_BG });
  }
  if (overlays?.regime) {
    badges.push({
      text: normalizeAsciiText(overlays.regime).toUpperCase(),
      bg: COL_GRID,
      fg: COL_SKY,
    });
  }
  if (overlays?.side) {
    badges.push({
      text: overlays.side,
      bg: overlays.side === "LONG" ? COL_MINT : COL_CORAL,
      fg: COL_BG,
    });
  }

  for (const b of badges) {
    const bw = canvas.measureText(b.text, 1) + 12;
    badgeCursorRight -= bw;
    canvas.drawPill(badgeCursorRight, 22, b.text, b.bg, b.fg, 1, 6, 4, 240);
    badgeCursorRight -= 8;
  }

  // Plot geometry
  const left = 20;
  const top = 80;
  const right = 698;
  const bottom = 402;
  const plotW = right - left;
  const plotH = bottom - top;

  if (visCandles.length === 0) {
    canvas.strokeRect(left, top, plotW + 1, plotH + 1, COL_BORDER, 180);
    canvas.drawText(left + 260, top + 150, "NO MARKET DATA AVAILABLE", COL_MUTED, 1);
    return canvas.toPngBuffer();
  }

  let minP = Infinity;
  let maxP = -Infinity;
  for (let i = 0; i < visCandles.length; i++) {
    const c = visCandles[i]!;
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
    const e = visEma20[i];
    if (e !== null && e !== undefined && Number.isFinite(e)) {
      if (e < minP) minP = e;
      if (e > maxP) maxP = e;
    }
  }

  const overlayLines: Array<{
    price: number;
    tag: string;
    col: RgbaColor;
  }> = [];
  if (overlays?.entry && overlays.entry > 0) {
    overlayLines.push({ price: overlays.entry, tag: `ENT ${formatAxisPrice(overlays.entry)}`, col: COL_TEXT });
  }
  if (overlays?.stopLoss && overlays.stopLoss > 0) {
    overlayLines.push({ price: overlays.stopLoss, tag: `SL ${formatAxisPrice(overlays.stopLoss)}`, col: COL_CORAL });
  }
  if (overlays?.t1 && overlays.t1 > 0) {
    overlayLines.push({ price: overlays.t1, tag: `T1 ${formatAxisPrice(overlays.t1)}`, col: COL_GOLD });
  }
  if (overlays?.takeProfit && overlays.takeProfit > 0) {
    overlayLines.push({ price: overlays.takeProfit, tag: `TP ${formatAxisPrice(overlays.takeProfit)}`, col: COL_MINT });
  }

  for (const ol of overlayLines) {
    if (ol.price < minP) minP = ol.price;
    if (ol.price > maxP) maxP = ol.price;
  }

  const rawRange = maxP - minP;
  const pad = rawRange > 0 ? rawRange * 0.08 : Math.max(1e-4, maxP * 0.01);
  const yMin = minP - pad;
  const yMax = maxP + pad;
  const ySpan = Math.max(1e-9, yMax - yMin);
  const yFor = (price: number) => bottom - ((price - yMin) / ySpan) * plotH;

  // Grid + right-axis price ticks
  const hSteps = 5;
  for (let i = 0; i <= hSteps; i++) {
    const frac = i / hSteps;
    const py = Math.round(bottom - frac * plotH);
    const val = yMin + frac * ySpan;
    canvas.drawHLine(left, right, py, COL_GRID, 255);
    canvas.drawText(right + 6, py - 3, formatAxisPrice(val), COL_MUTED, 1);
  }

  const vSteps = 5;
  const tsSpan = Math.max(
    1,
    visCandles[visCandles.length - 1]!.timestamp - visCandles[0]!.timestamp
  );
  for (let i = 0; i <= vSteps; i++) {
    const frac = i / vSteps;
    const px = Math.round(left + frac * plotW);
    canvas.drawVLine(px, top, bottom, COL_GRID, 255);
    const cIdx = Math.min(visCandles.length - 1, Math.round(frac * (visCandles.length - 1)));
    const ts = visCandles[cIdx]!.timestamp;
    const label = formatTimeUtc(ts, tsSpan >= 24 * 3_600_000);
    const lw = canvas.measureText(label, 1);
    const lx = Math.max(left, Math.min(right - lw, Math.round(px - lw / 2)));
    canvas.drawText(lx, bottom + 12, label, COL_MUTED, 1);
  }

  canvas.strokeRect(left, top, plotW + 1, plotH + 1, COL_BORDER, 180);

  // Candlesticks + wicks
  const slotW = plotW / Math.max(1, visCandles.length);
  const bodyW = Math.max(2, Math.min(12, Math.floor(slotW * 0.65)));

  for (let i = 0; i < visCandles.length; i++) {
    const c = visCandles[i]!;
    const cx = Math.round(left + (i + 0.5) * slotW);
    const isBull = c.close >= c.open;
    const col = isBull ? COL_MINT : COL_CORAL;

    const yHigh = Math.round(yFor(c.high));
    const yLow = Math.round(yFor(c.low));
    const yOpen = Math.round(yFor(c.open));
    const yClose = Math.round(yFor(c.close));

    canvas.drawVLine(cx, yHigh, yLow, col, 225);

    const bodyTop = Math.min(yOpen, yClose);
    const bodyBottom = Math.max(yOpen, yClose);
    const bodyH = Math.max(1, bodyBottom - bodyTop);
    const bx = Math.round(cx - bodyW / 2);
    canvas.fillRect(bx, bodyTop, bodyW, bodyH, col, isBull ? 225 : 235);
  }

  // EMA20 overlay line
  let prevEmaPt: { x: number; y: number } | null = null;
  for (let i = 0; i < visCandles.length; i++) {
    const e = visEma20[i];
    if (e === null || e === undefined || !Number.isFinite(e)) {
      prevEmaPt = null;
      continue;
    }
    const pt = { x: left + (i + 0.5) * slotW, y: yFor(e) };
    if (prevEmaPt) {
      canvas.drawLine(prevEmaPt.x, prevEmaPt.y, pt.x, pt.y, COL_SKY, 1.6, 235);
    }
    prevEmaPt = pt;
  }

  // Dashed horizontal lines & right-axis tags (de-overlapped)
  const placedTags: Array<{ y: number; tag: string; col: RgbaColor }> = [];
  for (const ol of overlayLines) {
    const ly = Math.max(top, Math.min(bottom, Math.round(yFor(ol.price))));
    canvas.drawDashedHLine(left, right, ly, ol.col, 6, 4, 225);
    placedTags.push({ y: ly - 6, tag: ol.tag, col: ol.col });
  }

  // Add current close tag if no entry/other tag already sits right on it
  if (lastCandle) {
    const closeY = Math.max(top, Math.min(bottom - 13, Math.round(yFor(lastCandle.close) - 6)));
    const closeCol = lastCandle.close >= lastCandle.open ? COL_MINT : COL_CORAL;
    placedTags.push({ y: closeY, tag: formatAxisPrice(lastCandle.close), col: closeCol });
  }

  placedTags.sort((a, b) => a.y - b.y);
  let lastBottom = top - 2;
  for (const t of placedTags) {
    const clampedY = Math.max(lastBottom, Math.min(bottom - 13, t.y));
    canvas.drawPill(right + 4, clampedY, t.tag, t.col, COL_BG, 1, 4, 3, 245);
    lastBottom = clampedY + 14;
  }

  return canvas.toPngBuffer();
}
