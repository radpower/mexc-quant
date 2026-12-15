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
  timeframeLabel?: string;
  pendingOrders?: Array<{ side: "LONG" | "SHORT"; orderType: string; price: number }>;
}

export interface PerformanceSymbolAttribution {
  symbol: string;
  pnlUsdt: number;
  trades: number;
  winRatePct?: number;
}

export interface PerformanceReportPngData {
  badge: "WEEKLY EXECUTIVE REPORT" | "DAILY BRIEF" | "LIVE TEARSHEET" | string;
  profileName: string;
  dateRange: string;
  strategyName: string;
  equity: number;
  initialCapital: number;
  netPnlUsdt: number;
  netReturnPct: number;
  winRatePct: number;
  wins: number;
  losses: number;
  profitFactor: number;
  expectancyR: number;
  tradeCount: number;
  feesPaidUsdt: number;
  feesSavedUsdt: number;
  feeModeLabel: string;
  executionModeLabel?: string;
  drawdownPct: number;
  maxDrawdownKillPct?: number;
  daysRunning: number;
  validationDays?: number;
  equitySeries: EquityPoint[];
  symbolBreakdown: PerformanceSymbolAttribution[];
  regimes?: Record<string, { regime: string; adx?: number; trendDir?: string }>;
  generatedAtMs?: number;
}

interface RgbaColor {
  r: number;
  g: number;
  b: number;
}

const COL_BG: RgbaColor = { r: 8, g: 10, b: 13 }; // #080A0D Obsidian
const COL_OLED: RgbaColor = { r: 5, g: 7, b: 10 }; // #05070A Deep OLED
const COL_HEADER: RgbaColor = { r: 14, g: 19, b: 25 }; // #0E1319
const COL_CARD: RgbaColor = { r: 13, g: 17, b: 23 }; // #0D1117
const COL_CARD_HI: RgbaColor = { r: 18, g: 24, b: 33 }; // #121821
const COL_GRID: RgbaColor = { r: 26, g: 32, b: 41 }; // #1A2029
const COL_BORDER: RgbaColor = { r: 36, g: 45, b: 58 };
const COL_MINT: RgbaColor = { r: 78, g: 242, b: 184 }; // #4EF2B8
const COL_MINT_DIM: RgbaColor = { r: 16, g: 48, b: 40 };
const COL_CORAL: RgbaColor = { r: 255, g: 92, b: 124 }; // #FF5C7C
const COL_CORAL_DIM: RgbaColor = { r: 58, g: 20, b: 30 };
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
    this.fillRoundedRect(x, y, totalW, totalH, 3, bgCol, bgAlpha);
    this.drawText(x + padX, y + padY, text, textCol, scale, 255);
    return totalW;
  }

  private roundedRectCoverage(
    px: number,
    py: number,
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number
  ): number {
    const r = Math.min(radius, w * 0.5, h * 0.5);
    if (r <= 0) return 1;
    const cx = Math.max(x + r, Math.min(x + w - r, px + 0.5));
    const cy = Math.max(y + r, Math.min(y + h - r, py + 0.5));
    const dx = px + 0.5 - cx;
    const dy = py + 0.5 - cy;
    const dist = Math.hypot(dx, dy);
    return Math.max(0, Math.min(1, r + 0.5 - dist));
  }

  fillRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    col: RgbaColor,
    alpha = 255
  ): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const cov = this.roundedRectCoverage(px, py, x, y, w, h, radius);
        if (cov > 0) {
          this.blendPixel(px, py, col, Math.round(alpha * cov));
        }
      }
    }
  }

  strokeRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    col: RgbaColor,
    alpha = 255
  ): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    const r = Math.min(radius, w * 0.5, h * 0.5);
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const cx = Math.max(x + r, Math.min(x + w - r, px + 0.5));
        const cy = Math.max(y + r, Math.min(y + h - r, py + 0.5));
        const dx = px + 0.5 - cx;
        const dy = py + 0.5 - cy;
        const inCorner =
          (px + 0.5 < x + r || px + 0.5 > x + w - r) &&
          (py + 0.5 < y + r || py + 0.5 > y + h - r);
        let ringDist: number;
        if (inCorner) {
          ringDist = Math.abs(Math.hypot(dx, dy) - (r - 0.5));
        } else {
          const edgeDist = Math.min(
            Math.abs(px + 0.5 - (x + 0.5)),
            Math.abs(px + 0.5 - (x + w - 0.5)),
            Math.abs(py + 0.5 - (y + 0.5)),
            Math.abs(py + 0.5 - (y + h - 0.5))
          );
          ringDist = edgeDist;
        }
        const cov = Math.max(0, Math.min(1, 0.9 - ringDist));
        if (cov > 0) {
          this.blendPixel(px, py, col, Math.round(alpha * cov));
        }
      }
    }
  }

  fillGradientRectV(
    x: number,
    y: number,
    w: number,
    h: number,
    topCol: RgbaColor,
    topAlpha: number,
    botCol: RgbaColor,
    botAlpha: number
  ): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    const span = Math.max(1, y1 - y0 - 1);
    for (let py = y0; py < y1; py++) {
      const t = (py - y0) / span;
      const col: RgbaColor = {
        r: Math.round(topCol.r + (botCol.r - topCol.r) * t),
        g: Math.round(topCol.g + (botCol.g - topCol.g) * t),
        b: Math.round(topCol.b + (botCol.b - topCol.b) * t),
      };
      const alpha = Math.round(topAlpha + (botAlpha - topAlpha) * t);
      for (let px = x0; px < x1; px++) {
        this.blendPixel(px, py, col, alpha);
      }
    }
  }

  fillMultiStopGradientH(
    x: number,
    y: number,
    w: number,
    h: number,
    stops: Array<{ pos: number; col: RgbaColor; alpha?: number }>
  ): void {
    if (stops.length === 0) return;
    const sorted = [...stops].sort((a, b) => a.pos - b.pos);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    const span = Math.max(1, w - 1);
    for (let px = x0; px < x1; px++) {
      const t = Math.max(0, Math.min(1, (px - x) / span));
      let left = sorted[0]!;
      let right = sorted[sorted.length - 1]!;
      for (let i = 0; i < sorted.length - 1; i++) {
        if (t >= sorted[i]!.pos && t <= sorted[i + 1]!.pos) {
          left = sorted[i]!;
          right = sorted[i + 1]!;
          break;
        }
      }
      const seg = Math.max(1e-6, right.pos - left.pos);
      const localT = Math.max(0, Math.min(1, (t - left.pos) / seg));
      const col: RgbaColor = {
        r: Math.round(left.col.r + (right.col.r - left.col.r) * localT),
        g: Math.round(left.col.g + (right.col.g - left.col.g) * localT),
        b: Math.round(left.col.b + (right.col.b - left.col.b) * localT),
      };
      const aL = left.alpha ?? 255;
      const aR = right.alpha ?? 255;
      const alpha = Math.round(aL + (aR - aL) * localT);
      for (let py = y0; py < y1; py++) {
        this.blendPixel(px, py, col, alpha);
      }
    }
  }

  drawGlowCard(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    bgCol: RgbaColor = COL_CARD,
    borderCol: RgbaColor = COL_BORDER,
    glowCol?: RgbaColor
  ): void {
    if (glowCol) {
      this.strokeRoundedRect(x - 1, y - 1, w + 2, h + 2, radius + 1, glowCol, 45);
    }
    this.fillRoundedRect(x, y, w, h, radius, bgCol, 248);
    this.strokeRoundedRect(x, y, w, h, radius, borderCol, 210);
    // Subtle top sheen
    if (glowCol) {
      this.fillMultiStopGradientH(x + radius, y + 1, Math.max(1, w - radius * 2), 1, [
        { pos: 0, col: glowCol, alpha: 0 },
        { pos: 0.5, col: glowCol, alpha: 140 },
        { pos: 1, col: glowCol, alpha: 0 },
      ]);
    }
  }

  drawHorizontalBar(
    x: number,
    y: number,
    w: number,
    h: number,
    frac: number,
    trackCol: RgbaColor,
    fillCol: RgbaColor,
    radius = 4
  ): void {
    this.fillRoundedRect(x, y, w, h, radius, trackCol, 220);
    const clamped = Math.max(0, Math.min(1, frac));
    const fillW = Math.round(w * clamped);
    if (fillW >= 2) {
      this.fillRoundedRect(x, y, fillW, h, Math.min(radius, fillW * 0.5), fillCol, 245);
    }
  }

  drawSplitBar(
    x: number,
    y: number,
    w: number,
    h: number,
    leftFrac: number,
    leftCol: RgbaColor,
    rightCol: RgbaColor,
    radius = 3
  ): void {
    const clamped = Math.max(0, Math.min(1, leftFrac));
    this.fillRoundedRect(x, y, w, h, radius, rightCol, 220);
    const leftW = Math.round(w * clamped);
    if (leftW >= 2) {
      this.fillRoundedRect(x, y, leftW, h, Math.min(radius, leftW * 0.5), leftCol, 245);
    }
  }

  drawDivergingBar(
    centerX: number,
    y: number,
    maxHalfW: number,
    h: number,
    signedFrac: number,
    posCol: RgbaColor,
    negCol: RgbaColor
  ): void {
    this.fillRect(centerX - maxHalfW, y, maxHalfW * 2, h, COL_GRID, 150);
    this.drawVLine(centerX, y - 1, y + h, COL_BORDER, 220);
    const mag = Math.min(1, Math.abs(signedFrac));
    const barW = Math.max(2, Math.round(maxHalfW * mag));
    if (signedFrac >= 0) {
      this.fillRoundedRect(centerX + 1, y + 1, barW, Math.max(1, h - 2), 2, posCol, 235);
    } else {
      this.fillRoundedRect(centerX - barW, y + 1, barW, Math.max(1, h - 2), 2, negCol, 235);
    }
  }

  drawBrandIconQ(x: number, y: number, size: number): void {
    this.fillRoundedRect(x, y, size, size, 10, COL_MINT_DIM, 255);
    this.strokeRoundedRect(x, y, size, size, 10, COL_MINT, 190);
    const cx = x + size * 0.48;
    const cy = y + size * 0.48;
    const outerR = size * 0.28;
    const innerR = size * 0.16;
    for (let py = y + 4; py < y + size - 4; py++) {
      for (let px = x + 4; px < x + size - 4; px++) {
        const d = Math.hypot(px - cx, py - cy);
        if (d <= outerR && d >= innerR) {
          this.blendPixel(px, py, COL_MINT, 255);
        }
      }
    }
    this.drawLine(
      cx + size * 0.06,
      cy + size * 0.06,
      cx + size * 0.30,
      cy + size * 0.30,
      COL_MINT,
      3.2,
      255
    );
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
  const tfSuffix = overlays?.timeframeLabel ? `  ·  ${normalizeAsciiText(overlays.timeframeLabel)}` : "";
  canvas.drawText(20, 14, `${cleanSym}${tfSuffix}`, COL_TEXT, 2);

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
  if (overlays?.pendingOrders && overlays.pendingOrders.length > 0) {
    for (const po of overlays.pendingOrders.slice(0, 4)) {
      if (po.price > 0 && Number.isFinite(po.price)) {
        const prefix = po.orderType === "LIMIT" ? "LMT" : "STP";
        overlayLines.push({
          price: po.price,
          tag: `${prefix} ${formatAxisPrice(po.price)}`,
          col: po.side === "LONG" ? COL_SKY : COL_GOLD,
        });
      }
    }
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

/**
 * Renders a 1080x720 Obsidian OLED institutional performance tearsheet PNG
 * with 4 KPI cards, Equity Curve + High-Water Peak, Asset Attribution diverging
 * bars, Drawdown & 90D Validation meters, and active Market Regimes strip.
 */
export function renderPerformanceReportPng(data: PerformanceReportPngData): Buffer {
  const W = 1080;
  const H = 720;
  const canvas = new RgbaCanvas(W, H, COL_OLED);

  // Ambient OLED top gradient wash
  canvas.fillGradientRectV(0, 0, W, 130, COL_MINT_DIM, 70, COL_OLED, 0);

  // 1. Top Executive Header
  canvas.drawGlowCard(24, 18, 1032, 78, 10, COL_HEADER, COL_BORDER, COL_MINT);
  canvas.drawBrandIconQ(40, 35, 44);
  canvas.drawText(98, 32, "MEXC QUANT", COL_TEXT, 2);

  const subMeta = normalizeAsciiText(
    `${data.profileName || "Paper"}  ·  ${data.strategyName || "strategy"}  ·  ${data.dateRange || "LIVE"}`
  ).slice(0, 74);
  canvas.drawText(98, 58, subMeta, COL_MUTED, 1);

  const badgeText = normalizeAsciiText(data.badge || "LIVE TEARSHEET").toUpperCase();
  const badgeW = canvas.measureText(badgeText, 1) + 22;
  const badgeX = 1056 - 18 - badgeW;
  canvas.fillRoundedRect(badgeX, 41, badgeW, 30, 6, COL_MINT_DIM, 245);
  canvas.strokeRoundedRect(badgeX, 41, badgeW, 30, 6, COL_MINT, 210);
  canvas.drawText(badgeX + 11, 52, badgeText, COL_MINT, 1);

  // 2. Row of 4 KPI Cards
  const kpiY = 112;
  const kpiH = 106;
  const kpiGap = 16;
  const kpiW = Math.floor((1032 - kpiGap * 3) / 4); // 246px

  // Card 1: NET PNL
  const c1X = 24;
  const pnlPos = data.netPnlUsdt >= 0;
  const pnlCol = pnlPos ? COL_MINT : COL_CORAL;
  canvas.drawGlowCard(c1X, kpiY, kpiW, kpiH, 10, COL_CARD, COL_BORDER, pnlCol);
  canvas.drawText(c1X + 16, kpiY + 14, "NET PNL (USDT)", COL_MUTED, 1);
  const pnlSign = pnlPos ? "+" : "";
  canvas.drawText(c1X + 16, kpiY + 34, `${pnlSign}${formatMoneyShort(data.netPnlUsdt)}`, pnlCol, 2);
  const retText = `${data.netReturnPct >= 0 ? "+" : ""}${data.netReturnPct.toFixed(2)}%`;
  canvas.drawPill(
    c1X + 16,
    kpiY + 72,
    retText,
    pnlPos ? COL_MINT_DIM : COL_CORAL_DIM,
    pnlCol,
    1,
    7,
    4
  );
  canvas.drawTextRight(
    c1X + kpiW - 14,
    kpiY + 76,
    `EQ ${formatMoneyShort(data.equity)}`,
    COL_MUTED,
    1
  );

  // Card 2: WIN RATE
  const c2X = c1X + kpiW + kpiGap;
  canvas.drawGlowCard(c2X, kpiY, kpiW, kpiH, 10, COL_CARD, COL_BORDER, COL_SKY);
  canvas.drawText(c2X + 16, kpiY + 14, "WIN RATE", COL_MUTED, 1);
  canvas.drawText(c2X + 16, kpiY + 34, `${data.winRatePct.toFixed(1)}%`, COL_TEXT, 2);
  const totalWL = Math.max(1, data.wins + data.losses);
  const winFrac = data.tradeCount > 0 ? data.wins / totalWL : 0.5;
  canvas.drawSplitBar(c2X + 16, kpiY + 62, kpiW - 32, 8, winFrac, COL_MINT, COL_CORAL, 4);
  canvas.drawText(c2X + 16, kpiY + 79, `${data.wins}W`, COL_MINT, 1);
  canvas.drawTextRight(c2X + kpiW - 16, kpiY + 79, `${data.losses}L  (${data.tradeCount} TRADES)`, COL_CORAL, 1);

  // Card 3: PROFIT FACTOR & EXPECTANCY
  const c3X = c2X + kpiW + kpiGap;
  const pfVal = Number.isFinite(data.profitFactor) ? Math.min(99.9, data.profitFactor) : 0;
  const pfCol = pfVal >= 1.5 ? COL_MINT : pfVal >= 1.0 ? COL_GOLD : COL_CORAL;
  canvas.drawGlowCard(c3X, kpiY, kpiW, kpiH, 10, COL_CARD, COL_BORDER, pfCol);
  canvas.drawText(c3X + 16, kpiY + 14, "PROFIT FACTOR", COL_MUTED, 1);
  canvas.drawText(
    c3X + 16,
    kpiY + 34,
    data.profitFactor > 99 ? "99+" : pfVal.toFixed(2),
    pfCol,
    2
  );
  const expSign = data.expectancyR >= 0 ? "+" : "";
  canvas.drawText(
    c3X + 16,
    kpiY + 64,
    `EXP: ${expSign}${data.expectancyR.toFixed(2)}R / TRADE`,
    COL_TEXT,
    1
  );
  canvas.drawText(
    c3X + 16,
    kpiY + 80,
    `SAMPLE: ${data.tradeCount} CLOSED`,
    COL_MUTED,
    1
  );

  // Card 4: FEES SAVED
  const c4X = c3X + kpiW + kpiGap;
  const savedCol = data.feesSavedUsdt > 0 ? COL_MINT : COL_TEXT;
  canvas.drawGlowCard(c4X, kpiY, kpiW, kpiH, 10, COL_CARD, COL_BORDER, COL_MINT);
  canvas.drawText(c4X + 16, kpiY + 14, "FEES SAVED VS 0.06%", COL_MUTED, 1);
  canvas.drawText(
    c4X + 16,
    kpiY + 34,
    `+${formatMoneyShort(Math.max(0, data.feesSavedUsdt))}`,
    savedCol,
    2
  );
  const modePill = normalizeAsciiText(
    data.executionModeLabel
      ? `${data.feeModeLabel} · ${data.executionModeLabel}`
      : data.feeModeLabel || "MEXC AUTO"
  )
    .toUpperCase()
    .slice(0, 22);
  canvas.drawPill(c4X + 16, kpiY + 72, modePill, COL_MINT_DIM, COL_MINT, 1, 6, 4);
  canvas.drawTextRight(
    c4X + kpiW - 14,
    kpiY + 76,
    `PAID $${data.feesPaidUsdt.toFixed(2)}`,
    COL_MUTED,
    1
  );

  // 3. Main Split Grid
  const gridY = 234;
  const gridH = 412;

  // Left Card: EQUITY CURVE
  const eqCardX = 24;
  const eqCardW = 568;
  canvas.drawGlowCard(eqCardX, gridY, eqCardW, gridH, 12, COL_CARD, COL_BORDER, COL_MINT);
  canvas.drawText(eqCardX + 18, gridY + 16, "EQUITY CURVE", COL_TEXT, 2);

  const eqPtsRaw = data.equitySeries.filter(
    (p) => Number.isFinite(p.ts) && Number.isFinite(p.equity)
  );
  const eqPts: EquityPoint[] =
    eqPtsRaw.length >= 2
      ? eqPtsRaw
      : eqPtsRaw.length === 1
      ? [
          { ts: eqPtsRaw[0]!.ts - 3_600_000, equity: data.initialCapital },
          eqPtsRaw[0]!,
        ]
      : [
          { ts: Date.now() - 86_400_000, equity: data.initialCapital },
          { ts: Date.now(), equity: data.equity },
        ];

  let minEq = data.initialCapital;
  let maxEq = data.initialCapital;
  let peakEq = data.initialCapital;
  for (const p of eqPts) {
    if (p.equity < minEq) minEq = p.equity;
    if (p.equity > maxEq) maxEq = p.equity;
    if (p.equity > peakEq) peakEq = p.equity;
  }
  if (data.equity > peakEq) peakEq = data.equity;
  if (data.equity < minEq) minEq = data.equity;

  // Header Start / Peak / Current mini-badges
  canvas.drawTextRight(
    eqCardX + eqCardW - 18,
    gridY + 14,
    `START ${formatMoneyShort(data.initialCapital)}  |  PEAK ${formatMoneyShort(peakEq)}  |  NOW ${formatMoneyShort(data.equity)}`,
    COL_MUTED,
    1
  );

  const pLeft = eqCardX + 20;
  const pTop = gridY + 52;
  const pRight = eqCardX + eqCardW - 84;
  const pBottom = gridY + gridH - 36;
  const pW = pRight - pLeft;
  const pH = pBottom - pTop;

  const eqSpanRaw = maxEq - minEq;
  const eqPad = eqSpanRaw > 0 ? eqSpanRaw * 0.14 : Math.max(10, Math.abs(maxEq) * 0.02);
  const yMin = minEq - eqPad;
  const yMax = maxEq + eqPad;
  const ySpan = Math.max(1e-9, yMax - yMin);
  const yFor = (val: number) => pBottom - ((val - yMin) / ySpan) * pH;

  // Grid
  for (let i = 0; i <= 5; i++) {
    const frac = i / 5;
    const py = Math.round(pBottom - frac * pH);
    const val = yMin + frac * ySpan;
    canvas.drawHLine(pLeft, pRight, py, COL_GRID, 255);
    canvas.drawText(pRight + 8, py - 3, formatMoneyShort(val), COL_MUTED, 1);
  }
  const minTs = eqPts[0]!.ts;
  const maxTs = eqPts[eqPts.length - 1]!.ts;
  const tsSpan = Math.max(1, maxTs - minTs);
  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const px = Math.round(pLeft + frac * pW);
    canvas.drawVLine(px, pTop, pBottom, COL_GRID, 255);
    const label = formatTimeUtc(minTs + frac * tsSpan, tsSpan >= 24 * 3_600_000);
    const lw = canvas.measureText(label, 1);
    const lx = Math.max(pLeft, Math.min(pRight - lw, Math.round(px - lw / 2)));
    canvas.drawText(lx, pBottom + 12, label, COL_MUTED, 1);
  }
  canvas.strokeRect(pLeft, pTop, pW + 1, pH + 1, COL_BORDER, 160);

  // High-Water Peak line
  const peakY = Math.round(yFor(peakEq));
  if (peakY >= pTop && peakY <= pBottom) {
    canvas.drawDashedHLine(pLeft, pRight, peakY, COL_GOLD, 6, 4, 200);
    canvas.drawText(
      pLeft + 8,
      Math.max(pTop + 4, peakY - 11),
      `HIGH-WATER PEAK ${formatMoneyShort(peakEq)}`,
      COL_GOLD,
      1,
      220
    );
  }

  const coords = eqPts.map((p, idx) => ({
    x:
      pLeft +
      (tsSpan > 1
        ? ((p.ts - minTs) / tsSpan) * pW
        : (idx / Math.max(1, eqPts.length - 1)) * pW),
    y: Math.max(pTop, Math.min(pBottom, yFor(p.equity))),
  }));

  // Multi-stop gradient fill under curve
  for (let px = pLeft; px <= pRight; px++) {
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
    const startY = Math.max(pTop, Math.ceil(curveY));
    const colH = Math.max(1, pBottom - startY);
    for (let py = startY; py < pBottom; py++) {
      const rel = (py - startY) / colH;
      const alpha = Math.round(98 * Math.pow(1 - rel, 1.45) + 4);
      canvas.blendPixel(px, py, COL_MINT, alpha);
    }
  }

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]!;
    const b = coords[i + 1]!;
    canvas.drawLine(a.x, a.y, b.x, b.y, COL_MINT, 2.2, 255);
  }

  const lastPt = coords[coords.length - 1]!;
  canvas.drawCircle(lastPt.x, lastPt.y, 6, COL_MINT, 75);
  canvas.drawCircle(lastPt.x, lastPt.y, 3, COL_MINT, 255);
  const nowPillY = Math.max(pTop, Math.min(pBottom - 13, Math.round(lastPt.y - 6)));
  canvas.drawPill(pRight + 4, nowPillY, formatMoneyShort(data.equity), COL_MINT, COL_OLED, 1, 5, 3, 255);

  // Right Card: ASSET ATTRIBUTION & RISK METERS
  const rCardX = 608;
  const rCardW = 448;
  canvas.drawGlowCard(rCardX, gridY, rCardW, gridH, 12, COL_CARD, COL_BORDER, COL_SKY);
  canvas.drawText(rCardX + 18, gridY + 16, "ASSET ATTRIBUTION", COL_TEXT, 2);
  canvas.drawTextRight(rCardX + rCardW - 18, gridY + 21, "NET PNL BY SYMBOL", COL_MUTED, 1);

  const sortedAssets = [...data.symbolBreakdown]
    .sort((a, b) => Math.abs(b.pnlUsdt) - Math.abs(a.pnlUsdt))
    .slice(0, 6);

  if (sortedAssets.length === 0) {
    canvas.drawText(
      rCardX + 18,
      gridY + 110,
      "NO CLOSED SYMBOL TRADES IN PERIOD YET",
      COL_MUTED,
      1
    );
  } else {
    const maxAbsPnl = Math.max(
      1,
      ...sortedAssets.map((s) => Math.abs(s.pnlUsdt))
    );
    const barCenterX = rCardX + 215;
    const maxHalfW = 105;
    let rowY = gridY + 54;
    for (const s of sortedAssets) {
      const symLabel = normalizeAsciiText(s.symbol).replace("_USDT", "").slice(0, 8);
      canvas.drawText(rCardX + 18, rowY + 4, symLabel, COL_TEXT, 1);
      canvas.drawDivergingBar(
        barCenterX,
        rowY + 2,
        maxHalfW,
        12,
        s.pnlUsdt / maxAbsPnl,
        COL_MINT,
        COL_CORAL
      );
      const pSign = s.pnlUsdt >= 0 ? "+" : "";
      const pCol = s.pnlUsdt >= 0 ? COL_MINT : COL_CORAL;
      canvas.drawTextRight(
        rCardX + rCardW - 18,
        rowY + 4,
        `${pSign}$${s.pnlUsdt.toFixed(1)} (${s.trades})`,
        pCol,
        1
      );
      rowY += 28;
    }

    // Top Performer & Worst Asset badges
    const byPnl = [...data.symbolBreakdown].sort((a, b) => b.pnlUsdt - a.pnlUsdt);
    const best = byPnl[0]!;
    const worst = byPnl[byPnl.length - 1]!;
    const badgeRowY = gridY + 234;
    const bestSym = normalizeAsciiText(best.symbol).replace("_USDT", "");
    canvas.drawPill(
      rCardX + 18,
      badgeRowY,
      `TOP: ${bestSym} +$${best.pnlUsdt.toFixed(1)}`,
      COL_MINT_DIM,
      COL_MINT,
      1,
      7,
      4
    );
    if (worst && worst.symbol !== best.symbol) {
      const worstSym = normalizeAsciiText(worst.symbol).replace("_USDT", "");
      const wSign = worst.pnlUsdt >= 0 ? "+" : "";
      const wBg = worst.pnlUsdt < 0 ? COL_CORAL_DIM : COL_CARD_HI;
      const wFg = worst.pnlUsdt < 0 ? COL_CORAL : COL_MUTED;
      canvas.drawPill(
        rCardX + 235,
        badgeRowY,
        `LOW: ${worstSym} ${wSign}$${worst.pnlUsdt.toFixed(1)}`,
        wBg,
        wFg,
        1,
        7,
        4
      );
    }
  }

  // Divider inside right card
  canvas.drawHLine(rCardX + 18, rCardX + rCardW - 18, gridY + 272, COL_GRID, 255);

  // Drawdown meter
  const maxDdKill = Math.max(1, data.maxDrawdownKillPct ?? 20);
  const ddFrac = Math.min(1, Math.abs(data.drawdownPct) / maxDdKill);
  const ddCol = ddFrac >= 0.7 ? COL_CORAL : ddFrac >= 0.4 ? COL_GOLD : COL_MINT;
  canvas.drawText(rCardX + 18, gridY + 290, "DRAWDOWN VS KILL-SWITCH", COL_MUTED, 1);
  canvas.drawTextRight(
    rCardX + rCardW - 18,
    gridY + 290,
    `-${Math.abs(data.drawdownPct).toFixed(2)}% / -${maxDdKill.toFixed(0)}%`,
    ddCol,
    1
  );
  canvas.drawHorizontalBar(
    rCardX + 18,
    gridY + 308,
    rCardW - 36,
    12,
    ddFrac,
    COL_GRID,
    ddCol,
    5
  );

  // 90D Validation progress bar
  const valDays = Math.max(1, data.validationDays ?? 90);
  const valFrac = Math.min(1, Math.max(0, data.daysRunning / valDays));
  canvas.drawText(rCardX + 18, gridY + 342, `${valDays}D PAPER VALIDATION`, COL_MUTED, 1);
  canvas.drawTextRight(
    rCardX + rCardW - 18,
    gridY + 342,
    `DAY ${Math.floor(data.daysRunning)} / ${valDays} (${(valFrac * 100).toFixed(0)}%)`,
    COL_MINT,
    1
  );
  canvas.drawHorizontalBar(
    rCardX + 18,
    gridY + 360,
    rCardW - 36,
    12,
    valFrac,
    COL_GRID,
    COL_MINT,
    5
  );

  // 4. Bottom Status Strip: Active Market Regimes + UTC Timestamp
  const stripY = 662;
  canvas.drawGlowCard(24, stripY, 1032, 40, 8, COL_HEADER, COL_BORDER);
  canvas.drawText(40, stripY + 16, "REGIMES:", COL_MUTED, 1);

  let rx = 104;
  const regimeEntries = Object.entries(data.regimes ?? {}).slice(0, 6);
  if (regimeEntries.length === 0) {
    canvas.drawText(rx, stripY + 16, "CALIBRATING LIVE MARKET REGIMES", COL_MUTED, 1);
  } else {
    for (const [sym, info] of regimeEntries) {
      const sLabel = normalizeAsciiText(sym).replace("_USDT", "");
      const rUpper = normalizeAsciiText(info.regime || "RANGING").toUpperCase();
      const shortReg = rUpper === "TRENDING" ? "TREND" : rUpper === "HIGH_VOL" ? "H_VOL" : "RANGE";
      const rCol =
        rUpper === "TRENDING" ? COL_MINT : rUpper === "HIGH_VOL" ? COL_CORAL : COL_GOLD;
      const rBg =
        rUpper === "TRENDING" ? COL_MINT_DIM : rUpper === "HIGH_VOL" ? COL_CORAL_DIM : COL_CARD_HI;
      const w = canvas.drawPill(rx, stripY + 12, `${sLabel}:${shortReg}`, rBg, rCol, 1, 6, 4);
      rx += w + 8;
      if (rx > 830) break;
    }
  }

  const tsStr = `${formatTimeUtc(data.generatedAtMs ?? Date.now(), true)} UTC`;
  canvas.drawTextRight(1040, stripY + 16, tsStr, COL_MUTED, 1);

  return canvas.toPngBuffer();
}

/**
 * Renders a 1080x620 Obsidian underwater Drawdown chart PNG with Throttle & Kill-Switch thresholds.
 */
export function renderDrawdownChartPng(
  points: Array<{ ts: number; drawdownPct: number }>,
  meta: {
    profileName: string;
    currentDdPct: number;
    maxDdPct: number;
    throttlePct: number;
    killPct: number;
  }
): Buffer {
  const W = 1080;
  const H = 620;
  const canvas = new RgbaCanvas(W, H, COL_OLED);

  canvas.fillGradientRectV(0, 0, W, 110, COL_CORAL_DIM, 60, COL_OLED, 0);
  canvas.drawGlowCard(24, 18, 1032, 74, 10, COL_HEADER, COL_BORDER, COL_CORAL);
  canvas.drawBrandIconQ(40, 33, 42);
  canvas.drawText(96, 30, "DRAWDOWN UNDERWATER", COL_TEXT, 2);
  canvas.drawText(
    96,
    56,
    normalizeAsciiText(`${meta.profileName || "Paper"}  ·  RISK TELEMETRY`).slice(0, 68),
    COL_MUTED,
    1
  );
  canvas.drawPill(
    860,
    39,
    `NOW -${Math.abs(meta.currentDdPct).toFixed(2)}%`,
    COL_CORAL_DIM,
    COL_CORAL,
    1,
    8,
    5
  );
  canvas.drawTextRight(
    846,
    45,
    `MAX -${Math.abs(meta.maxDdPct).toFixed(2)}%`,
    COL_GOLD,
    1
  );

  const cardY = 108;
  const cardH = 486;
  canvas.drawGlowCard(24, cardY, 1032, cardH, 12, COL_CARD, COL_BORDER, COL_CORAL);

  const pLeft = 56;
  const pTop = cardY + 34;
  const pRight = 972;
  const pBottom = cardY + cardH - 42;
  const pW = pRight - pLeft;
  const pH = pBottom - pTop;

  const pts =
    points.length >= 2
      ? points
      : [
          { ts: Date.now() - 3_600_000, drawdownPct: 0 },
          { ts: Date.now(), drawdownPct: Math.abs(meta.currentDdPct) },
        ];

  const maxObserved = Math.max(
    meta.killPct,
    meta.throttlePct,
    meta.maxDdPct,
    ...pts.map((p) => Math.abs(p.drawdownPct))
  );
  const yMaxDd = Math.max(5, Math.ceil(maxObserved * 1.12));
  const yForDd = (ddPct: number) => pTop + (Math.min(yMaxDd, Math.max(0, ddPct)) / yMaxDd) * pH;

  for (let i = 0; i <= 5; i++) {
    const frac = i / 5;
    const ddVal = frac * yMaxDd;
    const py = Math.round(yForDd(ddVal));
    canvas.drawHLine(pLeft, pRight, py, COL_GRID, 255);
    canvas.drawText(pRight + 10, py - 3, `-${ddVal.toFixed(1)}%`, COL_MUTED, 1);
  }
  const minTs = pts[0]!.ts;
  const maxTs = pts[pts.length - 1]!.ts;
  const tsSpan = Math.max(1, maxTs - minTs);
  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const px = Math.round(pLeft + frac * pW);
    canvas.drawVLine(px, pTop, pBottom, COL_GRID, 255);
    const lbl = formatTimeUtc(minTs + frac * tsSpan, tsSpan >= 24 * 3_600_000);
    const lw = canvas.measureText(lbl, 1);
    canvas.drawText(Math.max(pLeft, Math.min(pRight - lw, px - Math.round(lw / 2))), pBottom + 12, lbl, COL_MUTED, 1);
  }
  canvas.strokeRect(pLeft, pTop, pW + 1, pH + 1, COL_BORDER, 170);

  // Threshold lines
  const thY = Math.round(yForDd(meta.throttlePct));
  if (thY >= pTop && thY <= pBottom) {
    canvas.drawDashedHLine(pLeft, pRight, thY, COL_GOLD, 6, 4, 210);
    canvas.drawText(pLeft + 8, Math.max(pTop + 4, thY - 10), `THROTTLE -${meta.throttlePct}%`, COL_GOLD, 1, 225);
  }
  const killY = Math.round(yForDd(meta.killPct));
  if (killY >= pTop && killY <= pBottom) {
    canvas.drawDashedHLine(pLeft, pRight, killY, COL_CORAL, 6, 4, 220);
    canvas.drawText(pLeft + 8, Math.max(pTop + 4, killY - 10), `KILL-SWITCH -${meta.killPct}%`, COL_CORAL, 1, 235);
  }

  const coords = pts.map((p, idx) => ({
    x:
      pLeft +
      (tsSpan > 1
        ? ((p.ts - minTs) / tsSpan) * pW
        : (idx / Math.max(1, pts.length - 1)) * pW),
    y: Math.max(pTop, Math.min(pBottom, yForDd(Math.abs(p.drawdownPct)))),
  }));

  // Underwater coral area from 0% (pTop) down to curveY
  for (let px = pLeft; px <= pRight; px++) {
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
    const endY = Math.min(pBottom, Math.floor(curveY));
    const colH = Math.max(1, endY - pTop);
    for (let py = pTop; py <= endY; py++) {
      const rel = (py - pTop) / colH;
      const alpha = Math.round(18 + rel * 92);
      canvas.blendPixel(px, py, COL_CORAL, alpha);
    }
  }

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]!;
    const b = coords[i + 1]!;
    canvas.drawLine(a.x, a.y, b.x, b.y, COL_CORAL, 2.2, 255);
  }

  const last = coords[coords.length - 1]!;
  canvas.drawCircle(last.x, last.y, 5, COL_CORAL, 90);
  canvas.drawCircle(last.x, last.y, 3, COL_CORAL, 255);

  return canvas.toPngBuffer();
}

/**
 * Renders a 1080x620 Obsidian horizontal PnL by Asset breakdown chart PNG.
 */
export function renderAssetPnlChartPng(
  rows: PerformanceSymbolAttribution[],
  meta: { profileName: string; totalPnlUsdt: number; totalTrades: number }
): Buffer {
  const W = 1080;
  const H = 620;
  const canvas = new RgbaCanvas(W, H, COL_OLED);

  const pos = meta.totalPnlUsdt >= 0;
  const accent = pos ? COL_MINT : COL_CORAL;
  canvas.fillGradientRectV(0, 0, W, 110, pos ? COL_MINT_DIM : COL_CORAL_DIM, 60, COL_OLED, 0);
  canvas.drawGlowCard(24, 18, 1032, 74, 10, COL_HEADER, COL_BORDER, accent);
  canvas.drawBrandIconQ(40, 33, 42);
  canvas.drawText(96, 30, "PNL BY ASSET BREAKDOWN", COL_TEXT, 2);
  canvas.drawText(
    96,
    56,
    normalizeAsciiText(`${meta.profileName || "Paper"}  ·  ${meta.totalTrades} CLOSED TRADES`).slice(0, 68),
    COL_MUTED,
    1
  );
  const sign = pos ? "+" : "";
  canvas.drawPill(
    835,
    39,
    `NET ${sign}$${meta.totalPnlUsdt.toFixed(2)}`,
    pos ? COL_MINT_DIM : COL_CORAL_DIM,
    accent,
    1,
    8,
    5
  );

  const cardY = 108;
  const cardH = 486;
  canvas.drawGlowCard(24, cardY, 1032, cardH, 12, COL_CARD, COL_BORDER, COL_SKY);

  const sorted = [...rows].sort((a, b) => b.pnlUsdt - a.pnlUsdt).slice(0, 8);
  if (sorted.length === 0) {
    canvas.drawText(380, cardY + 230, "NO CLOSED TRADES RECORDED YET", COL_MUTED, 2);
    return canvas.toPngBuffer();
  }

  const maxAbs = Math.max(1, ...sorted.map((r) => Math.abs(r.pnlUsdt)));
  const centerX = 520;
  const maxHalfW = 300;
  canvas.drawVLine(centerX, cardY + 34, cardY + cardH - 28, COL_BORDER, 200);

  let y = cardY + 52;
  const rowStep = Math.min(54, Math.floor((cardH - 80) / sorted.length));
  for (const r of sorted) {
    const symLabel = normalizeAsciiText(r.symbol).replace("_USDT", "");
    const wr = r.winRatePct !== undefined ? `${r.winRatePct.toFixed(0)}% WR` : "";
    canvas.drawText(52, y + 6, symLabel, COL_TEXT, 2);
    canvas.drawText(155, y + 9, `${r.trades}T${wr ? ` · ${wr}` : ""}`, COL_MUTED, 1);

    canvas.drawDivergingBar(
      centerX,
      y + 4,
      maxHalfW,
      18,
      r.pnlUsdt / maxAbs,
      COL_MINT,
      COL_CORAL
    );

    const rPos = r.pnlUsdt >= 0;
    const rCol = rPos ? COL_MINT : COL_CORAL;
    const rSign = rPos ? "+" : "";
    canvas.drawTextRight(
      1026,
      y + 8,
      `${rSign}$${r.pnlUsdt.toFixed(2)}`,
      rCol,
      2
    );
    y += rowStep;
  }

  return canvas.toPngBuffer();
}
