// SPDX-License-Identifier: GPL-3.0-only
import { computeAdler32 } from "./inflate.js";

const LEN_BASE = new Uint16Array([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
]);
const LEN_EXTRA = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]);
const DIST_BASE = new Uint16Array([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
]);
const DIST_EXTRA = new Uint8Array([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]);

const HASH_BITS = 14;
const HASH_SIZE = 1 << HASH_BITS;
const HASH_MASK = HASH_SIZE - 1;
const MAX_WINDOW = 32768;
const MAX_MATCH = 258;
const MAX_CHAIN_STEPS = 24;

class BitWriter {
  private buf: Uint8Array;
  private length = 0;
  private bitBuf = 0;
  private bitCount = 0;

  constructor(initialCap: number) {
    this.buf = new Uint8Array(Math.max(64, initialCap));
  }

  private pushByte(byte: number): void {
    if (this.length >= this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.length] = byte & 0xff;
    this.length += 1;
  }

  writeBitsLSB(value: number, count: number): void {
    this.bitBuf |= value << this.bitCount;
    this.bitCount += count;
    while (this.bitCount >= 8) {
      this.pushByte(this.bitBuf & 0xff);
      this.bitBuf >>>= 8;
      this.bitCount -= 8;
    }
  }

  writeBitsMSB(code: number, count: number): void {
    for (let bit = count - 1; bit >= 0; bit -= 1) {
      this.writeBitsLSB((code >>> bit) & 1, 1);
    }
  }

  flush(): Uint8Array {
    if (this.bitCount > 0) {
      this.pushByte(this.bitBuf & 0xff);
      this.bitBuf = 0;
      this.bitCount = 0;
    }
    return this.buf.slice(0, this.length);
  }
}

function writeFixedLiteralOrLength(writer: BitWriter, symbol: number): void {
  if (symbol <= 143) {
    writer.writeBitsMSB(0x30 + symbol, 8);
  } else if (symbol <= 255) {
    writer.writeBitsMSB(0x190 + (symbol - 144), 9);
  } else if (symbol <= 279) {
    writer.writeBitsMSB(symbol - 256, 7);
  } else {
    writer.writeBitsMSB(0xc0 + (symbol - 280), 8);
  }
}

function encodeLength(writer: BitWriter, matchLen: number): void {
  if (matchLen === 258) {
    writeFixedLiteralOrLength(writer, 285);
    return;
  }
  for (let i = 0; i < 28; i += 1) {
    const base = LEN_BASE[i] ?? 0;
    const extra = LEN_EXTRA[i] ?? 0;
    const maxVal = base + (1 << extra) - 1;
    if (matchLen >= base && matchLen <= maxVal) {
      writeFixedLiteralOrLength(writer, 257 + i);
      if (extra > 0) {
        writer.writeBitsLSB(matchLen - base, extra);
      }
      return;
    }
  }
}

function encodeDistance(writer: BitWriter, distance: number): void {
  for (let i = 0; i < 30; i += 1) {
    const base = DIST_BASE[i] ?? 0;
    const extra = DIST_EXTRA[i] ?? 0;
    const maxVal = base + (1 << extra) - 1;
    if (distance >= base && distance <= maxVal) {
      writer.writeBitsMSB(i, 5);
      if (extra > 0) {
        writer.writeBitsLSB(distance - base, extra);
      }
      return;
    }
  }
}

function hash3(data: Uint8Array, pos: number): number {
  const b0 = data[pos] ?? 0;
  const b1 = data[pos + 1] ?? 0;
  const b2 = data[pos + 2] ?? 0;
  return ((((b0 << 10) ^ (b1 << 5) ^ b2) * 2654435761) >>> (32 - HASH_BITS)) & HASH_MASK;
}

/**
 * Pure ES2023 RFC1951 raw deflate using LZ77 hash chains + fixed Huffman codes.
 */
export function deflateRaw(input: Uint8Array): Uint8Array {
  const writer = new BitWriter(Math.max(64, input.length));
  // BFINAL = 1, BTYPE = 01 (fixed Huffman)
  writer.writeBitsLSB(1, 1);
  writer.writeBitsLSB(1, 2);

  const n = input.length;
  const head = new Int32Array(HASH_SIZE);
  head.fill(-1);
  const prev = new Int32Array(n);
  prev.fill(-1);

  let pos = 0;
  while (pos < n) {
    let bestLen = 0;
    let bestDist = 0;

    if (pos + 2 < n) {
      const h = hash3(input, pos);
      let candidate = head[h] ?? -1;
      prev[pos] = candidate;
      head[h] = pos;

      let steps = 0;
      const minPos = Math.max(0, pos - MAX_WINDOW);
      const maxLen = Math.min(MAX_MATCH, n - pos);
      while (candidate >= minPos && steps < MAX_CHAIN_STEPS) {
        if (input[candidate + bestLen] === input[pos + bestLen]) {
          let matchLen = 0;
          while (matchLen < maxLen && input[candidate + matchLen] === input[pos + matchLen]) {
            matchLen += 1;
          }
          if (matchLen >= 3 && matchLen > bestLen) {
            bestLen = matchLen;
            bestDist = pos - candidate;
            if (bestLen === maxLen) {
              break;
            }
          }
        }
        candidate = prev[candidate] ?? -1;
        steps += 1;
      }
    }

    if (bestLen >= 3) {
      encodeLength(writer, bestLen);
      encodeDistance(writer, bestDist);
      const endPos = pos + bestLen;
      for (let i = pos + 1; i < endPos && i + 2 < n; i += 1) {
        const h = hash3(input, i);
        prev[i] = head[h] ?? -1;
        head[h] = i;
      }
      pos = endPos;
    } else {
      writeFixedLiteralOrLength(writer, input[pos] ?? 0);
      pos += 1;
    }
  }

  writeFixedLiteralOrLength(writer, 256);
  return writer.flush();
}

/**
 * Pure ES2023 RFC1950 zlib compression (CMF=0x78, FLG=0x9C + deflateRaw + big-endian Adler-32).
 */
export function deflateZlib(input: Uint8Array): Uint8Array {
  const deflated = deflateRaw(input);
  const adler = computeAdler32(input);
  const out = new Uint8Array(2 + deflated.length + 4);
  out[0] = 0x78;
  out[1] = 0x9c;
  out.set(deflated, 2);
  const trailer = 2 + deflated.length;
  out[trailer] = (adler >>> 24) & 0xff;
  out[trailer + 1] = (adler >>> 16) & 0xff;
  out[trailer + 2] = (adler >>> 8) & 0xff;
  out[trailer + 3] = adler & 0xff;
  return out;
}
