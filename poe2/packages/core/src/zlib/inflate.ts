// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "../errors.js";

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
const CODE_LENGTH_ORDER = new Uint8Array([
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
]);

interface HuffmanTable {
  readonly counts: Int32Array;
  readonly symbols: Uint16Array;
}

class BitReader {
  private readonly data: Uint8Array;
  private bytePos: number;
  private bitBuf = 0;
  private bitCount = 0;

  constructor(data: Uint8Array, startOffset = 0) {
    this.data = data;
    this.bytePos = startOffset;
  }

  readBits(count: number): number {
    while (this.bitCount < count) {
      if (this.bytePos >= this.data.length) {
        throw new Error("Incomplete or truncated deflate stream");
      }
      const nextByte = this.data[this.bytePos];
      if (nextByte === undefined) {
        throw new Error("Incomplete or truncated deflate stream");
      }
      this.bytePos += 1;
      this.bitBuf |= nextByte << this.bitCount;
      this.bitCount += 8;
    }
    const mask = (1 << count) - 1;
    const val = this.bitBuf & mask;
    this.bitBuf >>>= count;
    this.bitCount -= count;
    return val;
  }

  alignToByte(): void {
    const drop = this.bitCount & 7;
    this.bitBuf >>>= drop;
    this.bitCount -= drop;
    while (this.bitCount >= 8) {
      this.bytePos -= 1;
      this.bitCount -= 8;
    }
    this.bitBuf = 0;
    this.bitCount = 0;
  }

  readUint16LE(): number {
    if (this.bytePos + 2 > this.data.length) {
      throw new Error("Truncated stored block header");
    }
    const b0 = this.data[this.bytePos] ?? 0;
    const b1 = this.data[this.bytePos + 1] ?? 0;
    this.bytePos += 2;
    return b0 | (b1 << 8);
  }

  readBytes(len: number): Uint8Array {
    if (this.bytePos + len > this.data.length) {
      throw new Error("Truncated stored block payload");
    }
    const slice = this.data.subarray(this.bytePos, this.bytePos + len);
    this.bytePos += len;
    return slice;
  }

  getByteOffset(): number {
    return this.bytePos;
  }
}

function buildHuffmanTable(lengths: Uint8Array, numSymbols: number): HuffmanTable {
  const counts = new Int32Array(16);
  for (let i = 0; i < numSymbols; i += 1) {
    const len = lengths[i] ?? 0;
    if (len > 15) {
      throw new Error("Invalid Huffman code length");
    }
    counts[len] = (counts[len] ?? 0) + 1;
  }

  let left = 1;
  for (let bits = 1; bits <= 15; bits += 1) {
    left = (left << 1) - (counts[bits] ?? 0);
    if (left < 0) {
      throw new Error("Oversubscribed Huffman tree");
    }
  }

  const offsets = new Int32Array(16);
  for (let bits = 1; bits < 15; bits += 1) {
    offsets[bits + 1] = (offsets[bits] ?? 0) + (counts[bits] ?? 0);
  }

  const symbols = new Uint16Array(numSymbols);
  for (let sym = 0; sym < numSymbols; sym += 1) {
    const len = lengths[sym] ?? 0;
    if (len > 0) {
      const idx = offsets[len] ?? 0;
      symbols[idx] = sym;
      offsets[len] = idx + 1;
    }
  }

  return { counts, symbols };
}

function decodeSymbol(reader: BitReader, table: HuffmanTable): number {
  let code = 0;
  let first = 0;
  let index = 0;
  for (let bits = 1; bits <= 15; bits += 1) {
    code |= reader.readBits(1);
    const count = table.counts[bits] ?? 0;
    if (code - count < first) {
      const sym = table.symbols[index + (code - first)];
      if (sym === undefined) {
        throw new Error("Invalid Huffman symbol index");
      }
      return sym;
    }
    index += count;
    first = (first + count) << 1;
    code <<= 1;
  }
  throw new Error("Invalid Huffman code in deflate stream");
}

function buildFixedTables(): { readonly litLen: HuffmanTable; readonly dist: HuffmanTable } {
  const litLengths = new Uint8Array(288);
  litLengths.fill(8, 0, 144);
  litLengths.fill(9, 144, 256);
  litLengths.fill(7, 256, 280);
  litLengths.fill(8, 280, 288);
  const distLengths = new Uint8Array(32);
  distLengths.fill(5);
  return {
    litLen: buildHuffmanTable(litLengths, 288),
    dist: buildHuffmanTable(distLengths, 32),
  };
}

const FIXED_TABLES = buildFixedTables();

function readDynamicTables(reader: BitReader): {
  readonly litLen: HuffmanTable;
  readonly dist: HuffmanTable;
} {
  const hlit = reader.readBits(5) + 257;
  const hdist = reader.readBits(5) + 1;
  const hclen = reader.readBits(4) + 4;
  if (hlit > 286 || hdist > 30) {
    throw new Error("Invalid dynamic Huffman header lengths");
  }

  const clLengths = new Uint8Array(19);
  for (let i = 0; i < hclen; i += 1) {
    const slot = CODE_LENGTH_ORDER[i];
    if (slot !== undefined) {
      clLengths[slot] = reader.readBits(3);
    }
  }
  const clTable = buildHuffmanTable(clLengths, 19);

  const total = hlit + hdist;
  const combined = new Uint8Array(total);
  let idx = 0;
  while (idx < total) {
    const sym = decodeSymbol(reader, clTable);
    if (sym < 16) {
      combined[idx] = sym;
      idx += 1;
    } else if (sym === 16) {
      if (idx === 0) {
        throw new Error("Repeat code length with no previous symbol");
      }
      const repeat = reader.readBits(2) + 3;
      const prev = combined[idx - 1] ?? 0;
      if (idx + repeat > total) {
        throw new Error("Code length repeat overflows table");
      }
      combined.fill(prev, idx, idx + repeat);
      idx += repeat;
    } else if (sym === 17) {
      const repeat = reader.readBits(3) + 3;
      if (idx + repeat > total) {
        throw new Error("Zero repeat overflows table");
      }
      idx += repeat;
    } else if (sym === 18) {
      const repeat = reader.readBits(7) + 11;
      if (idx + repeat > total) {
        throw new Error("Long zero repeat overflows table");
      }
      idx += repeat;
    } else {
      throw new Error("Invalid code length symbol");
    }
  }

  return {
    litLen: buildHuffmanTable(combined.subarray(0, hlit), hlit),
    dist: buildHuffmanTable(combined.subarray(hlit, total), hdist),
  };
}

function throwZipBomb(maxBytes: number): never {
  const mib = maxBytes / (1024 * 1024);
  const label = Number.isInteger(mib) ? `${mib} MiB` : `${maxBytes} bytes`;
  throw new AppError(
    "POE2-ZIP-BOMB",
    "ProtocolError",
    `Decompressed PoB2 build XML exceeds ${label} (${maxBytes} bytes) decompression cap.`,
    { exitCode: EXIT_CODES.INVALID_ARGS, details: { maxBytes } },
  );
}

class OutputBuffer {
  private buf: Uint8Array;
  private length = 0;
  private readonly maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
    this.buf = new Uint8Array(Math.min(4096, Math.max(256, maxBytes)));
  }

  private ensureAdditional(extra: number): void {
    const needed = this.length + extra;
    if (needed > this.maxBytes) {
      throwZipBomb(this.maxBytes);
    }
    if (needed <= this.buf.length) {
      return;
    }
    let nextCap = this.buf.length;
    while (nextCap < needed) {
      nextCap = Math.min(this.maxBytes, Math.max(nextCap * 2, needed));
    }
    const grown = new Uint8Array(nextCap);
    grown.set(this.buf.subarray(0, this.length));
    this.buf = grown;
  }

  pushByte(byte: number): void {
    this.ensureAdditional(1);
    this.buf[this.length] = byte;
    this.length += 1;
  }

  pushSlice(slice: Uint8Array): void {
    this.ensureAdditional(slice.length);
    this.buf.set(slice, this.length);
    this.length += slice.length;
  }

  copyFromDistance(distance: number, copyLen: number): void {
    if (distance <= 0 || distance > this.length) {
      throw new Error("Invalid LZ77 back-reference distance");
    }
    this.ensureAdditional(copyLen);
    let src = this.length - distance;
    let dst = this.length;
    for (let i = 0; i < copyLen; i += 1) {
      this.buf[dst] = this.buf[src] ?? 0;
      src += 1;
      dst += 1;
    }
    this.length = dst;
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

export function computeAdler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    s1 = (s1 + (bytes[i] ?? 0)) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function buildCrc32Table(): Uint32Array {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
}

const CRC32_TABLE = buildCrc32Table();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const idx = (crc ^ (bytes[i] ?? 0)) & 0xff;
    crc = ((CRC32_TABLE[idx] ?? 0) ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function inflateRawWithReader(reader: BitReader, maxBytes: number): Uint8Array {
  const out = new OutputBuffer(maxBytes);
  let isFinal = 0;

  while (isFinal === 0) {
    isFinal = reader.readBits(1);
    const blockType = reader.readBits(2);

    if (blockType === 0) {
      reader.alignToByte();
      const len = reader.readUint16LE();
      const nlen = reader.readUint16LE();
      if ((len ^ nlen) !== 0xffff) {
        throw new Error("Invalid stored block length complement");
      }
      out.pushSlice(reader.readBytes(len));
      continue;
    }

    if (blockType !== 1 && blockType !== 2) {
      throw new Error(`Unsupported deflate block type ${blockType}`);
    }

    const tables = blockType === 1 ? FIXED_TABLES : readDynamicTables(reader);
    while (true) {
      const sym = decodeSymbol(reader, tables.litLen);
      if (sym < 256) {
        out.pushByte(sym);
      } else if (sym === 256) {
        break;
      } else if (sym <= 285) {
        const lenIdx = sym - 257;
        const baseLen = LEN_BASE[lenIdx];
        const extraLenBits = LEN_EXTRA[lenIdx];
        if (baseLen === undefined || extraLenBits === undefined) {
          throw new Error("Invalid length symbol");
        }
        const matchLen = baseLen + (extraLenBits > 0 ? reader.readBits(extraLenBits) : 0);
        const distSym = decodeSymbol(reader, tables.dist);
        const baseDist = DIST_BASE[distSym];
        const extraDistBits = DIST_EXTRA[distSym];
        if (baseDist === undefined || extraDistBits === undefined) {
          throw new Error("Invalid distance symbol");
        }
        const distance = baseDist + (extraDistBits > 0 ? reader.readBits(extraDistBits) : 0);
        out.copyFromDistance(distance, matchLen);
      } else {
        throw new Error(`Invalid literal/length symbol ${sym}`);
      }
    }
  }

  return out.toUint8Array();
}

export function inflateRaw(rawBytes: Uint8Array, maxBytes: number): Uint8Array {
  const reader = new BitReader(rawBytes, 0);
  return inflateRawWithReader(reader, maxBytes);
}

export function inflateZlib(rawBytes: Uint8Array, maxBytes: number): Uint8Array {
  if (rawBytes.length < 6) {
    throw new Error("Zlib stream too short");
  }
  const cmf = rawBytes[0] ?? 0;
  const flg = rawBytes[1] ?? 0;
  if ((cmf & 0x0f) !== 8 || cmf >> 4 > 7) {
    throw new Error("Invalid zlib compression method or window size");
  }
  if (((cmf << 8) | flg) % 31 !== 0) {
    throw new Error("Invalid zlib header checksum");
  }
  if ((flg & 0x20) !== 0) {
    throw new Error("Preset zlib dictionary is not supported");
  }

  const reader = new BitReader(rawBytes, 2);
  const out = inflateRawWithReader(reader, maxBytes);
  reader.alignToByte();
  const trailerOffset = reader.getByteOffset();
  if (trailerOffset + 4 > rawBytes.length) {
    throw new Error("Missing zlib Adler-32 trailer");
  }
  const expected =
    (((rawBytes[trailerOffset] ?? 0) << 24) |
      ((rawBytes[trailerOffset + 1] ?? 0) << 16) |
      ((rawBytes[trailerOffset + 2] ?? 0) << 8) |
      (rawBytes[trailerOffset + 3] ?? 0)) >>>
    0;
  const actual = computeAdler32(out);
  if (actual !== expected) {
    throw new Error("Zlib Adler-32 checksum mismatch");
  }
  return out;
}

export function inflateGzip(rawBytes: Uint8Array, maxBytes: number): Uint8Array {
  if (rawBytes.length < 18 || rawBytes[0] !== 0x1f || rawBytes[1] !== 0x8b || rawBytes[2] !== 8) {
    throw new Error("Invalid gzip header");
  }
  const flg = rawBytes[3] ?? 0;
  let offset = 10;
  if ((flg & 0x04) !== 0) {
    if (offset + 2 > rawBytes.length) {
      throw new Error("Truncated gzip FEXTRA");
    }
    const xlen = (rawBytes[offset] ?? 0) | ((rawBytes[offset + 1] ?? 0) << 8);
    offset += 2 + xlen;
  }
  if ((flg & 0x08) !== 0) {
    while (offset < rawBytes.length && rawBytes[offset] !== 0) {
      offset += 1;
    }
    offset += 1;
  }
  if ((flg & 0x10) !== 0) {
    while (offset < rawBytes.length && rawBytes[offset] !== 0) {
      offset += 1;
    }
    offset += 1;
  }
  if ((flg & 0x02) !== 0) {
    offset += 2;
  }
  if (offset > rawBytes.length - 8) {
    throw new Error("Truncated gzip header");
  }

  const reader = new BitReader(rawBytes, offset);
  const out = inflateRawWithReader(reader, maxBytes);
  reader.alignToByte();
  const trailerOffset = reader.getByteOffset();
  if (trailerOffset + 8 > rawBytes.length) {
    throw new Error("Missing gzip CRC32/ISIZE trailer");
  }
  const expectedCrc =
    ((rawBytes[trailerOffset] ?? 0) |
      ((rawBytes[trailerOffset + 1] ?? 0) << 8) |
      ((rawBytes[trailerOffset + 2] ?? 0) << 16) |
      ((rawBytes[trailerOffset + 3] ?? 0) << 24)) >>>
    0;
  const expectedSize =
    ((rawBytes[trailerOffset + 4] ?? 0) |
      ((rawBytes[trailerOffset + 5] ?? 0) << 8) |
      ((rawBytes[trailerOffset + 6] ?? 0) << 16) |
      ((rawBytes[trailerOffset + 7] ?? 0) << 24)) >>>
    0;
  if (computeCrc32(out) !== expectedCrc || out.length >>> 0 !== expectedSize) {
    throw new Error("Gzip CRC32 or ISIZE mismatch");
  }
  return out;
}
