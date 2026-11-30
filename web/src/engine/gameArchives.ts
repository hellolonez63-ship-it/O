/**
 * Pure-TS game archive extractors & decompressors plugged directly into `classifyDroppedFiles()` alongside `.zip`:
 * - `.big` — EA Sports BIGF / BIG4 (with automatic EA RefPack / QFS decompression)
 * - `.gma` — Garry's Mod GMAD addon archives
 * - `.afs` / `.cpk` — CRI Middleware AFS & CPK (@UTF + CRILAYLA)
 * - `.szs` — Nintendo Yaz0 decompressor (auto-extracts .brres, .bmd, .bdl, .bfres, U8 .arc)
 * - `.vpk` — Valve Source/Source 2 Pak (v1 & v2, auto-extracts .mdl + .vvd + .vtx + .vtf)
 * - `.bsa` / `.ba2` — Bethesda Archives (Skyrim LE/SE zlib/LZ4, Fallout 4/Starfield GNRL & DX10)
 * - `.pak` — Quake PACK, ZIP-based CryEngine/UE PAK
 * - `.wad` — Doom IWAD/PWAD & Half-Life 1 / Quake WAD2/WAD3 (converts miptex lumps to .tga)
 * - `.mpq` — Blizzard MoPaQ v1/v2 (MPQ cipher + hash/block tables + zlib/uncompressed sectors)
 * - `.img` — RenderWare GTA III/VC/SA VER2 (& VER1 + .dir) auto-extracting .dff + .txd
 * - `.arc` — Nintendo U8 ("Uª8-") & Capcom MT Framework ("ARC\0")
 * - `.fpk` / `.pck` — Konami Fox Engine, Godot GDPC, and generic game packs
 */
import * as pako from 'pako';

export const GAME_ARCHIVE_EXTENSIONS = [
  '.big',
  '.gma',
  '.afs',
  '.cpk',
  '.szs',
  '.vpk',
  '.bsa',
  '.ba2',
  '.pak',
  '.wad',
  '.mpq',
  '.img',
  '.arc',
  '.fpk',
  '.pck',
] as const;

export interface ExtractedArchiveEntry {
  path: string;
  data: Uint8Array;
}

function readNullStr(bytes: Uint8Array, start: number, maxEnd = bytes.byteLength): { str: string; next: number } {
  let end = start;
  while (end < maxEnd && bytes[end] !== 0) end++;
  let str = '';
  for (let i = start; i < end; i++) str += String.fromCharCode(bytes[i]);
  return { str, next: Math.min(maxEnd, end + 1) };
}

// ============================================================================
// 1. EA RefPack / QFS Decompressor + EA Sports .BIG (BIGF / BIG4)
// ============================================================================
export function isEaRefPack(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 6) return false;
  const b0 = bytes[0];
  const b1 = bytes[1];
  return b1 === 0xfb && (b0 === 0x10 || b0 === 0x11 || b0 === 0x50 || b0 === 0x51 || b0 === 0x90 || b0 === 0x91);
}

export function decompressEaRefPack(src: Uint8Array): Uint8Array {
  if (!isEaRefPack(src)) return src;
  const b0 = src[0];
  const is4ByteSize = (b0 & 0x80) !== 0;
  let sp = 2;
  if ((b0 & 0x01) !== 0) {
    // Compressed size field present before uncompressed size
    sp += is4ByteSize ? 4 : 3;
  }
  let uncompSize = 0;
  if (is4ByteSize) {
    uncompSize = ((src[sp] << 24) >>> 0) | (src[sp + 1] << 16) | (src[sp + 2] << 8) | src[sp + 3];
    sp += 4;
  } else {
    uncompSize = (src[sp] << 16) | (src[sp + 1] << 8) | src[sp + 2];
    sp += 3;
  }
  if (uncompSize <= 0 || uncompSize > 128 * 1024 * 1024) return src;

  const dst = new Uint8Array(uncompSize);
  let dp = 0;

  while (sp < src.byteLength && dp < uncompSize) {
    const c0 = src[sp++];
    let plainLen = 0;
    let copyLen = 0;
    let copyOff = 0;

    if ((c0 & 0x80) === 0) {
      // 2-byte command: 0DDRRPPP DDDDDDDD
      const c1 = src[sp++];
      plainLen = c0 & 0x03;
      copyLen = ((c0 & 0x1c) >> 2) + 3;
      copyOff = (((c0 & 0x60) << 3) | c1) + 1;
    } else if ((c0 & 0x40) === 0) {
      // 3-byte command: 10RRRRRR PPDDDDDD DDDDDDDD
      const c1 = src[sp++];
      const c2 = src[sp++];
      plainLen = (c1 >> 6) & 0x03;
      copyLen = (c0 & 0x3f) + 4;
      copyOff = (((c1 & 0x3f) << 8) | c2) + 1;
    } else if ((c0 & 0x20) === 0) {
      // 4-byte command: 110DRRPP DDDDDDDD DDDDDDDD RRRRRRRR
      const c1 = src[sp++];
      const c2 = src[sp++];
      const c3 = src[sp++];
      plainLen = c0 & 0x03;
      copyLen = (((c0 & 0x0c) << 6) | c3) + 5;
      copyOff = (((c0 & 0x10) << 12) | (c1 << 8) | c2) + 1;
    } else {
      // 1-byte literal or stop command: 111PPPPP
      plainLen = ((c0 & 0x1f) + 1) * 4;
      if (plainLen > 112) {
        // Stop code: 111111PP -> 0..3 trailing literal bytes
        plainLen = c0 & 0x03;
        for (let i = 0; i < plainLen && sp < src.byteLength && dp < uncompSize; i++) {
          dst[dp++] = src[sp++];
        }
        break;
      }
    }

    for (let i = 0; i < plainLen && sp < src.byteLength && dp < uncompSize; i++) {
      dst[dp++] = src[sp++];
    }
    if (copyLen > 0) {
      let ref = dp - copyOff;
      for (let i = 0; i < copyLen && dp < uncompSize; i++) {
        dst[dp++] = ref >= 0 && ref < dst.length ? dst[ref++] : 0;
      }
    }
  }

  return dp === uncompSize ? dst : dst.subarray(0, dp);
}

export function extractBigArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 16) throw new Error(`"${archiveName}" is too small for an EA .big archive`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'BIGF' && magic !== 'BIG4') {
    throw new Error(`"${archiveName}" is not a BIGF/BIG4 archive (found "${magic}")`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // BIGF/BIG4 header: magic(4), archiveSize(u32 LE), numFiles(u32 BE), firstEntryOff(u32 BE)
  const numFiles = dv.getUint32(8, false);
  const out: ExtractedArchiveEntry[] = [];

  let p = 16;
  for (let i = 0; i < numFiles && p + 8 < bytes.byteLength; i++) {
    const offset = dv.getUint32(p, false);
    const size = dv.getUint32(p + 4, false);
    const nameRes = readNullStr(bytes, p + 8);
    p = nameRes.next;

    if (offset > 0 && size > 0 && offset + size <= bytes.byteLength) {
      let slice = bytes.subarray(offset, offset + size);
      // Automatically decompress EA RefPack/QFS entries (e.g., compressed FIFA .rx3 files!)
      if (isEaRefPack(slice)) {
        slice = decompressEaRefPack(slice);
      }
      const cleanPath = (nameRes.str || `entry_${i}.bin`).replace(/\\/g, '/').replace(/^\/+/, '');
      out.push({ path: cleanPath, data: new Uint8Array(slice) });
    }
  }

  if (out.length === 0) {
    throw new Error(`No extractable entries found in EA .big archive "${archiveName}"`);
  }
  return out;
}

// ============================================================================
// 2. Garry's Mod Addon Archive (.gma — GMAD)
// ============================================================================
export function extractGmaArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 24) throw new Error(`"${archiveName}" is too small for a .gma archive`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'GMAD') {
    throw new Error(`"${archiveName}" does not have GMAD magic header (found "${magic}")`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[4];
  let p = 5 + 8 + 8; // version(1) + steamid(8) + timestamp(8)

  if (version > 1) {
    // Required content list (null-terminated strings ending in empty string)
    while (p < bytes.byteLength) {
      const r = readNullStr(bytes, p);
      p = r.next;
      if (r.str.length === 0) break;
    }
  }

  // Addon name, description, author + addonVersion(i32)
  p = readNullStr(bytes, p).next;
  p = readNullStr(bytes, p).next;
  p = readNullStr(bytes, p).next;
  p += 4;

  const entries: Array<{ path: string; size: number }> = [];
  while (p + 4 <= bytes.byteLength) {
    const fileNum = dv.getUint32(p, true);
    p += 4;
    if (fileNum === 0) break;
    const nameRes = readNullStr(bytes, p);
    p = nameRes.next;
    if (p + 12 > bytes.byteLength) break;
    const size = Number(dv.getBigInt64(p, true));
    p += 12; // size(8) + crc(4)
    entries.push({ path: nameRes.str.replace(/\\/g, '/').replace(/^\/+/, ''), size });
  }

  const out: ExtractedArchiveEntry[] = [];
  let dataCursor = p;
  for (const e of entries) {
    if (e.size < 0 || dataCursor + e.size > bytes.byteLength) break;
    out.push({
      path: e.path,
      data: new Uint8Array(bytes.subarray(dataCursor, dataCursor + e.size)),
    });
    dataCursor += e.size;
  }

  if (out.length === 0) {
    throw new Error(`No files found inside Garry's Mod archive "${archiveName}"`);
  }
  return out;
}

// ============================================================================
// 3. CRI Middleware AFS Archive (.afs)
// ============================================================================
export function extractAfsArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 16) throw new Error(`"${archiveName}" is too small for an AFS archive`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
  if (magic !== 'AFS') {
    throw new Error(`"${archiveName}" does not start with AFS header`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint32(4, true);
  if (count === 0 || 8 + count * 8 > bytes.byteLength) {
    throw new Error(`Invalid entry count (${count}) in AFS archive "${archiveName}"`);
  }

  const metas: Array<{ off: number; len: number }> = [];
  for (let i = 0; i < count; i++) {
    metas.push({
      off: dv.getUint32(8 + i * 8, true),
      len: dv.getUint32(12 + i * 8, true),
    });
  }

  // Optional filename directory entry sits right after the count entries
  const dirOff = 8 + count * 8 + 8 <= bytes.byteLength ? dv.getUint32(8 + count * 8, true) : 0;
  const dirLen = 8 + count * 8 + 8 <= bytes.byteLength ? dv.getUint32(12 + count * 8, true) : 0;
  const hasDir = dirOff > 0 && dirLen >= count * 48 && dirOff + count * 48 <= bytes.byteLength;

  const out: ExtractedArchiveEntry[] = [];
  for (let i = 0; i < count; i++) {
    const { off, len } = metas[i];
    if (off === 0 || len === 0 || off + len > bytes.byteLength) continue;
    let name = `afs_${String(i).padStart(4, '0')}.bin`;
    if (hasDir) {
      const nr = readNullStr(bytes, dirOff + i * 48, dirOff + i * 48 + 32);
      if (nr.str.trim()) name = nr.str.trim();
    }
    const data = new Uint8Array(bytes.subarray(off, off + len));
    // Auto-guess extension if unnamed
    if (name.endsWith('.bin') && data.byteLength >= 4) {
      const m4 = String.fromCharCode(data[0], data[1], data[2], data[3]);
      if (m4 === 'FMDL') name = name.replace(/\.bin$/, '.fmdl');
      else if (m4 === 'FTEX') name = name.replace(/\.bin$/, '.ftex');
      else if (m4 === 'RX3l') name = name.replace(/\.bin$/, '.rx3');
    }
    out.push({ path: name, data });
  }

  if (out.length === 0) {
    throw new Error(`No extractable files found in AFS archive "${archiveName}"`);
  }
  return out;
}

// ============================================================================
// 4. CRI Middleware CPK Archive (.cpk — @UTF Tables + CRILAYLA Decompressor)
// ============================================================================
export function decompressCrilayla(src: Uint8Array): Uint8Array {
  if (src.byteLength < 16) return src;
  const tag = String.fromCharCode(...src.subarray(0, 8));
  if (tag !== 'CRILAYLA') return src;
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const uncompSize = dv.getUint32(8, true);
  const compPayloadSize = dv.getUint32(12, true);
  const rawHeaderOff = 16 + compPayloadSize;
  if (rawHeaderOff + 0x100 > src.byteLength || uncompSize > 128 * 1024 * 1024) return src;

  const dst = new Uint8Array(uncompSize + 0x100);
  // First 0x100 uncompressed prefix bytes live at the end of the CRILAYLA block
  dst.set(src.subarray(rawHeaderOff, rawHeaderOff + 0x100), 0);

  let bitPool = 0;
  let bitCount = 0;
  let srcEnd = rawHeaderOff - 1;

  const getBits = (n: number): number => {
    let val = 0;
    while (n > 0) {
      if (bitCount === 0) {
        bitPool = srcEnd >= 16 ? src[srcEnd--] : 0;
        bitCount = 8;
      }
      const take = Math.min(n, bitCount);
      val = (val << take) | ((bitPool >> (bitCount - take)) & ((1 << take) - 1));
      bitCount -= take;
      n -= take;
    }
    return val;
  };

  let outPos = uncompSize - 1;
  while (outPos >= 0) {
    if (getBits(1) === 1) {
      const backOff = getBits(13) + 3;
      let matchLen = 3;
      const lens = [2, 3, 5, 8];
      let li = 0;
      while (true) {
        const bits = li < lens.length ? lens[li] : 8;
        const maxv = (1 << bits) - 1;
        const v = getBits(bits);
        matchLen += v;
        if (v !== maxv) break;
        li++;
      }
      for (let i = 0; i < matchLen && outPos >= 0; i++) {
        dst[0x100 + outPos] = dst[0x100 + outPos + backOff];
        outPos--;
      }
    } else {
      dst[0x100 + outPos] = getBits(8);
      outPos--;
    }
  }

  return dst;
}

interface UtfTable {
  rows: Array<Record<string, number | string | Uint8Array>>;
}

function parseCriUtfTable(raw: Uint8Array): UtfTable {
  // Decrypt XOR-obfuscated @UTF table if needed (standard CRI key: seed 0x655f, mult 0x4115)
  let bytes = raw;
  if (bytes.byteLength < 32) throw new Error('CRI @UTF table too small');
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== '@UTF') {
    const dec = new Uint8Array(bytes.byteLength);
    let m = 0x655f;
    for (let i = 0; i < bytes.byteLength; i++) {
      dec[i] = bytes[i] ^ (m & 0xff);
      m = (m * 0x4115) & 0xffff;
    }
    const decMagic = String.fromCharCode(dec[0], dec[1], dec[2], dec[3]);
    if (decMagic !== '@UTF') {
      throw new Error('CPK @UTF table uses unsupported game-specific encryption');
    }
    bytes = dec;
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rowsOff = dv.getUint32(8, false) + 8;
  const stringsOff = dv.getUint32(12, false) + 8;
  const dataOff = dv.getUint32(16, false) + 8;
  const colCount = dv.getUint16(24, false);
  const rowStride = dv.getUint16(26, false);
  const rowCount = dv.getUint32(28, false);

  interface ColDef {
    name: string;
    storage: number;
    type: number;
    constVal?: number | string | Uint8Array;
  }

  const readField = (type: number, off: number): { val: number | string | Uint8Array; size: number } => {
    switch (type) {
      case 0: return { val: bytes[off], size: 1 };
      case 1: return { val: dv.getInt8(off), size: 1 };
      case 2: return { val: dv.getUint16(off, false), size: 2 };
      case 3: return { val: dv.getInt16(off, false), size: 2 };
      case 4: return { val: dv.getUint32(off, false), size: 4 };
      case 5: return { val: dv.getInt32(off, false), size: 4 };
      case 6: return { val: Number(dv.getBigUint64(off, false)), size: 8 };
      case 7: return { val: Number(dv.getBigInt64(off, false)), size: 8 };
      case 8: return { val: dv.getFloat32(off, false), size: 4 };
      case 9: return { val: dv.getFloat64(off, false), size: 8 };
      case 10: {
        const sOff = dv.getUint32(off, false);
        return { val: readNullStr(bytes, stringsOff + sOff).str, size: 4 };
      }
      case 11: {
        const bOff = dv.getUint32(off, false);
        const bLen = dv.getUint32(off + 4, false);
        return { val: bytes.subarray(dataOff + bOff, dataOff + bOff + bLen), size: 8 };
      }
      default: return { val: 0, size: 0 };
    }
  };

  const cols: ColDef[] = [];
  let p = 32;
  for (let c = 0; c < colCount && p + 5 <= bytes.byteLength; c++) {
    const flags = bytes[p++];
    const storage = flags & 0xf0;
    const type = flags & 0x0f;
    const nameOff = dv.getUint32(p, false);
    p += 4;
    const name = readNullStr(bytes, stringsOff + nameOff).str;
    let constVal: number | string | Uint8Array | undefined;
    if (storage === 0x30) {
      const f = readField(type, p);
      constVal = f.val;
      p += f.size;
    }
    cols.push({ name, storage, type, constVal });
  }

  const rows: Array<Record<string, number | string | Uint8Array>> = [];
  for (let r = 0; r < rowCount; r++) {
    const row: Record<string, number | string | Uint8Array> = {};
    let rp = rowsOff + r * rowStride;
    for (const col of cols) {
      if (col.storage === 0x50) {
        const f = readField(col.type, rp);
        row[col.name] = f.val;
        rp += f.size;
      } else if (col.storage === 0x30 && col.constVal !== undefined) {
        row[col.name] = col.constVal;
      } else {
        row[col.name] = 0;
      }
    }
    rows.push(row);
  }

  return { rows };
}

export function extractCpkArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 32) throw new Error(`"${archiveName}" is too small for a CPK archive`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'CPK ') {
    throw new Error(`"${archiveName}" does not start with "CPK " magic`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cpkUtfLen = Number(dv.getBigUint64(8, true));
  const cpkTable = parseCriUtfTable(bytes.subarray(16, 16 + cpkUtfLen));
  const hdr = cpkTable.rows[0] ?? {};

  const tocOff = Number(hdr.TocOffset ?? 0);
  const contentOff = Number(hdr.ContentOffset ?? 0);
  if (!tocOff || tocOff + 16 > bytes.byteLength) {
    throw new Error(`CPK "${archiveName}" has no readable TOC table (may be ITOC-only or encrypted)`);
  }

  const tocMagic = String.fromCharCode(bytes[tocOff], bytes[tocOff + 1], bytes[tocOff + 2], bytes[tocOff + 3]);
  if (tocMagic !== 'TOC ') {
    throw new Error(`Expected "TOC " chunk at 0x${tocOff.toString(16)} in "${archiveName}"`);
  }
  const tocLen = Number(dv.getBigUint64(tocOff + 8, true));
  const toc = parseCriUtfTable(bytes.subarray(tocOff + 16, tocOff + 16 + tocLen));

  const baseOff = Math.min(tocOff, contentOff || tocOff);
  const out: ExtractedArchiveEntry[] = [];

  for (let i = 0; i < toc.rows.length; i++) {
    const row = toc.rows[i];
    const dir = String(row.DirName ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const fname = String(row.FileName ?? `cpk_${i}.bin`);
    const fileOff = baseOff + Number(row.FileOffset ?? 0);
    const fileSize = Number(row.FileSize ?? 0);
    if (fileSize <= 0 || fileOff + fileSize > bytes.byteLength) continue;

    let data: Uint8Array = bytes.subarray(fileOff, fileOff + fileSize);
    if (data.byteLength >= 8 && String.fromCharCode(...data.subarray(0, 8)) === 'CRILAYLA') {
      data = decompressCrilayla(data);
    }
    out.push({
      path: dir ? `${dir}/${fname}` : fname,
      data: new Uint8Array(data),
    });
  }

  if (out.length === 0) {
    throw new Error(`No extractable entries found in CPK archive "${archiveName}"`);
  }
  return out;
}

// ============================================================================
// 5. Pure-TS Decompressors: Yaz0, LZ10/LZ11, LZ4 Block/Frame, LZO1X
// ============================================================================

export function isYaz0(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 16 && bytes[0] === 0x59 && bytes[1] === 0x61 && bytes[2] === 0x7a && bytes[3] === 0x30;
}

export function decompressYaz0(src: Uint8Array): Uint8Array {
  if (!isYaz0(src)) return src;
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const uncompSize = dv.getUint32(4, false);
  if (uncompSize === 0 || uncompSize > 128 * 1024 * 1024) {
    throw new Error(`Invalid Yaz0 uncompressed size (${uncompSize})`);
  }
  const dst = new Uint8Array(uncompSize);
  let sp = 16;
  let dp = 0;
  let mask = 0;
  let header = 0;

  while (dp < uncompSize && sp < src.byteLength) {
    if (mask === 0) {
      header = src[sp++];
      mask = 0x80;
    }
    if ((header & mask) !== 0) {
      dst[dp++] = src[sp++];
    } else {
      if (sp + 1 >= src.byteLength) break;
      const b1 = src[sp++];
      const b2 = src[sp++];
      const dist = ((b1 & 0x0f) << 8) | b2;
      let copySrc = dp - (dist + 1);
      let numBytes = b1 >> 4;
      if (numBytes === 0) {
        if (sp >= src.byteLength) break;
        numBytes = src[sp++] + 0x12;
      } else {
        numBytes += 2;
      }
      for (let i = 0; i < numBytes && dp < uncompSize; i++) {
        dst[dp++] = copySrc >= 0 && copySrc < dst.length ? dst[copySrc++] : 0;
      }
    }
    mask >>= 1;
  }
  return dp === uncompSize ? dst : dst.subarray(0, dp);
}

export function decompressLz11(src: Uint8Array): Uint8Array {
  if (src.byteLength < 5 || (src[0] !== 0x10 && src[0] !== 0x11)) return src;
  const isLz11 = src[0] === 0x11;
  const uncompSize = src[1] | (src[2] << 8) | (src[3] << 16);
  if (uncompSize <= 0 || uncompSize > 64 * 1024 * 1024) return src;
  const dst = new Uint8Array(uncompSize);
  let sp = 4;
  let dp = 0;

  while (dp < uncompSize && sp < src.byteLength) {
    const flags = src[sp++];
    for (let bit = 7; bit >= 0 && dp < uncompSize && sp < src.byteLength; bit--) {
      if ((flags & (1 << bit)) === 0) {
        dst[dp++] = src[sp++];
      } else if (!isLz11) {
        const b0 = src[sp++];
        const b1 = src[sp++];
        const len = ((b0 >> 4) & 0xf) + 3;
        const disp = (((b0 & 0xf) << 8) | b1) + 1;
        for (let i = 0; i < len && dp < uncompSize; i++) {
          dst[dp] = dp - disp >= 0 ? dst[dp - disp] : 0;
          dp++;
        }
      } else {
        const b0 = src[sp++];
        const ind = b0 >> 4;
        let len = 0;
        let disp = 0;
        if (ind === 0) {
          const b1 = src[sp++];
          const b2 = src[sp++];
          len = (((b0 & 0xf) << 4) | (b1 >> 4)) + 0x11;
          disp = (((b1 & 0xf) << 8) | b2) + 1;
        } else if (ind === 1) {
          const b1 = src[sp++];
          const b2 = src[sp++];
          const b3 = src[sp++];
          len = (((b0 & 0xf) << 12) | (b1 << 4) | (b2 >> 4)) + 0x111;
          disp = (((b2 & 0xf) << 8) | b3) + 1;
        } else {
          const b1 = src[sp++];
          len = ind + 1;
          disp = (((b0 & 0xf) << 8) | b1) + 1;
        }
        for (let i = 0; i < len && dp < uncompSize; i++) {
          dst[dp] = dp - disp >= 0 ? dst[dp - disp] : 0;
          dp++;
        }
      }
    }
  }
  return dp === uncompSize ? dst : dst.subarray(0, dp);
}

export function decompressLz4Block(src: Uint8Array, uncompSize: number): Uint8Array {
  const dst = new Uint8Array(uncompSize);
  let sp = 0;
  let dp = 0;
  while (sp < src.byteLength && dp < uncompSize) {
    const token = src[sp++];
    let litLen = token >> 4;
    if (litLen === 15) {
      let add = 255;
      while (add === 255 && sp < src.byteLength) {
        add = src[sp++];
        litLen += add;
      }
    }
    for (let i = 0; i < litLen && sp < src.byteLength && dp < uncompSize; i++) {
      dst[dp++] = src[sp++];
    }
    if (sp >= src.byteLength || dp >= uncompSize) break;
    const offset = src[sp] | (src[sp + 1] << 8);
    sp += 2;
    if (offset === 0) break;
    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let add = 255;
      while (add === 255 && sp < src.byteLength) {
        add = src[sp++];
        matchLen += add;
      }
    }
    let ref = dp - offset;
    for (let i = 0; i < matchLen && dp < uncompSize; i++) {
      dst[dp++] = ref >= 0 && ref < dst.length ? dst[ref++] : 0;
    }
  }
  return dp === uncompSize ? dst : dst.subarray(0, dp);
}

export function decompressLz4Frame(src: Uint8Array, expectedSize?: number): Uint8Array {
  // Standard LZ4 frame magic: 04 22 4D 18
  if (src.byteLength < 7 || src[0] !== 0x04 || src[1] !== 0x22 || src[2] !== 0x4d || src[3] !== 0x18) {
    return expectedSize ? decompressLz4Block(src, expectedSize) : src;
  }
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const flg = src[4];
  const hasContentSize = (flg & 0x08) !== 0;
  const hasBlockChecksum = (flg & 0x10) !== 0;
  const hasDict = (flg & 0x01) !== 0;
  let pos = 6;
  let contentSize = expectedSize ?? 0;
  if (hasContentSize) {
    contentSize = Number(dv.getBigUint64(pos, true));
    pos += 8;
  }
  if (hasDict) pos += 4;
  pos += 1; // header checksum

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (pos + 4 <= src.byteLength) {
    const blockWord = dv.getUint32(pos, true);
    pos += 4;
    if (blockWord === 0) break; // EndMark
    const isUncompressed = (blockWord & 0x80000000) !== 0;
    const blockSize = blockWord & 0x7fffffff;
    if (pos + blockSize > src.byteLength) break;
    const slice = src.subarray(pos, pos + blockSize);
    pos += blockSize;
    if (hasBlockChecksum) pos += 4;
    if (isUncompressed) {
      chunks.push(slice);
      total += slice.byteLength;
    } else {
      const cap = Math.max(contentSize > total ? contentSize - total : 4 * 1024 * 1024, blockSize * 8);
      const dec = decompressLz4Block(slice, Math.min(cap, 32 * 1024 * 1024));
      chunks.push(dec);
      total += dec.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

export function decompressLzo1x(src: Uint8Array, uncompSize: number): Uint8Array {
  const dst = new Uint8Array(uncompSize);
  let ip = 0;
  let op = 0;
  const len = src.byteLength;
  if (len === 0) return dst;

  let t = src[ip++];
  if (t > 17) {
    t -= 17;
    while (t-- > 0 && ip < len && op < uncompSize) dst[op++] = src[ip++];
    if (ip < len) t = src[ip++];
  }

  let firstMatch = true;
  while (ip <= len && op < uncompSize) {
    if (!firstMatch) {
      if (ip >= len) break;
      t = src[ip++];
    }
    firstMatch = false;

    if (t < 16) {
      let lit = t;
      if (lit === 0) {
        while (ip < len && src[ip] === 0) {
          lit += 255;
          ip++;
        }
        if (ip >= len) break;
        lit += 15 + src[ip++];
      }
      lit += 3;
      while (lit-- > 0 && ip < len && op < uncompSize) dst[op++] = src[ip++];
      if (ip >= len) break;
      t = src[ip++];
      if (t < 16) {
        if (ip >= len) break;
        const mOff = 1 + 0x0800 + (t >> 2) + (src[ip++] << 2);
        let ref = op - mOff;
        for (let k = 0; k < 3 && op < uncompSize; k++) dst[op++] = ref >= 0 ? dst[ref++] : 0;
        const trail = t & 3;
        for (let k = 0; k < trail && ip < len && op < uncompSize; k++) dst[op++] = src[ip++];
        continue;
      }
    }

    let mLen = 0;
    let mOff = 0;
    let trail = 0;
    if (t >= 64) {
      if (ip >= len) break;
      mOff = 1 + ((t >> 2) & 7) + (src[ip++] << 3);
      mLen = (t >> 5) - 1 + 2;
      trail = t & 3;
    } else if (t >= 32) {
      mLen = t & 31;
      if (mLen === 0) {
        while (ip < len && src[ip] === 0) {
          mLen += 255;
          ip++;
        }
        if (ip >= len) break;
        mLen += 31 + src[ip++];
      }
      mLen += 2;
      if (ip + 1 >= len) break;
      const b0 = src[ip++];
      const b1 = src[ip++];
      mOff = 1 + (b0 >> 2) + (b1 << 6);
      trail = b0 & 3;
    } else if (t >= 16) {
      mOff = (t & 8) << 11;
      mLen = t & 7;
      if (mLen === 0) {
        while (ip < len && src[ip] === 0) {
          mLen += 255;
          ip++;
        }
        if (ip >= len) break;
        mLen += 7 + src[ip++];
      }
      mLen += 2;
      if (ip + 1 >= len) break;
      const b0 = src[ip++];
      const b1 = src[ip++];
      mOff += (b0 >> 2) + (b1 << 6);
      if (mOff === 0) break; // EOF marker
      mOff += 0x4000;
      trail = b0 & 3;
    } else {
      if (ip >= len) break;
      mOff = 1 + (t >> 2) + (src[ip++] << 2);
      mLen = 2;
      trail = t & 3;
    }

    let ref = op - mOff;
    for (let k = 0; k < mLen && op < uncompSize; k++) {
      dst[op++] = ref >= 0 && ref < dst.length ? dst[ref++] : 0;
    }
    for (let k = 0; k < trail && ip < len && op < uncompSize; k++) {
      dst[op++] = src[ip++];
    }
  }
  return op === uncompSize ? dst : dst.subarray(0, op);
}

// ============================================================================
// 6. Nintendo .SZS (Yaz0 Decompressor -> .brres / .bmd / .bdl / .bfres / U8 .arc)
// ============================================================================
function sniffNintendoInnerExt(data: Uint8Array): string {
  if (data.byteLength < 8) return '.bin';
  const m4 = String.fromCharCode(data[0], data[1], data[2], data[3]);
  const m8 = String.fromCharCode(...data.subarray(0, 8));
  if (m4 === 'bres') return '.brres';
  if (m4 === 'MDL0') return '.mdl0';
  if (m4 === 'FRES') return '.bfres';
  if (m4 === 'BMD0') return '.nsbmd';
  if (m8.startsWith('J3D2bmd')) return '.bmd';
  if (m8.startsWith('J3D2bdl')) return '.bdl';
  if (data[0] === 0x55 && data[1] === 0xaa && data[2] === 0x38 && data[3] === 0x2d) return '.arc';
  if (m4 === 'RARC') return '.arc';
  if (m4 === 'CGFX') return '.cgfx';
  if (m4 === 'BCH\0') return '.bch';
  return '.bin';
}

export function extractSzsArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  const inner = isYaz0(bytes) ? decompressYaz0(bytes) : bytes;
  const ext = sniffNintendoInnerExt(inner);
  const stem = archiveName.replace(/\.szs$/i, '');
  if (ext === '.arc') {
    try {
      return extractArcArchive(inner, `${stem}.arc`);
    } catch {
      // Fall through to returning raw decompressed file
    }
  }
  return [{ path: `${stem}${ext}`, data: inner }];
}

// ============================================================================
// 7. Nintendo U8 ("Uª8-") & Capcom MT Framework ("ARC\0") Archives (.arc)
// ============================================================================
export function extractArcArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  const raw = isYaz0(bytes) ? decompressYaz0(bytes) : bytes;
  if (raw.byteLength < 32) throw new Error(`"${archiveName}" is too small for an .arc archive`);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

  // Nintendo U8 Archive: 55 AA 38 2D
  if (raw[0] === 0x55 && raw[1] === 0xaa && raw[2] === 0x38 && raw[3] === 0x2d) {
    const rootOff = dv.getUint32(4, false);
    if (rootOff + 12 > raw.byteLength) throw new Error(`Invalid U8 root node in "${archiveName}"`);
    const totalNodes = dv.getUint32(rootOff + 8, false);
    const strTableOff = rootOff + totalNodes * 12;
    const out: ExtractedArchiveEntry[] = [];
    const dirStack: Array<{ name: string; endIdx: number }> = [];

    for (let i = 1; i < totalNodes; i++) {
      while (dirStack.length > 0 && dirStack[dirStack.length - 1].endIdx <= i) dirStack.pop();
      const no = rootOff + i * 12;
      if (no + 12 > raw.byteLength) break;
      const typeAndName = dv.getUint32(no, false);
      const isDir = (typeAndName >>> 24) === 1;
      const nameOff = typeAndName & 0x00ffffff;
      const dataOff = dv.getUint32(no + 4, false);
      const size = dv.getUint32(no + 8, false);
      const name = readNullStr(raw, strTableOff + nameOff).str || `u8_${i}`;

      if (isDir) {
        dirStack.push({ name, endIdx: size });
      } else if (size > 0 && dataOff + size <= raw.byteLength) {
        const prefix = dirStack.map((d) => d.name).join('/');
        let fileData: Uint8Array = raw.subarray(dataOff, dataOff + size);
        let outName = prefix ? `${prefix}/${name}` : name;
        if (isYaz0(fileData)) {
          fileData = decompressYaz0(fileData);
          if (outName.toLowerCase().endsWith('.szs')) {
            outName = outName.replace(/\.szs$/i, sniffNintendoInnerExt(fileData));
          }
        }
        out.push({ path: outName, data: new Uint8Array(fileData) });
      }
    }
    if (out.length === 0) throw new Error(`No files found in Nintendo U8 archive "${archiveName}"`);
    return out;
  }

  // Capcom MT Framework ARC: "ARC\0" (LE) or "\0CRA" (BE)
  const m4 = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  if (m4 === 'ARC\0' || m4 === '\0CRA') {
    const le = m4 === 'ARC\0';
    const version = dv.getUint16(4, le);
    const fileCount = dv.getUint16(6, le);
    const entrySize = version >= 17 ? 80 : 80;
    const startOff = version === 7 || version === 8 || version === 17 ? 8 : 12;
    const out: ExtractedArchiveEntry[] = [];

    for (let i = 0; i < fileCount; i++) {
      const eo = startOff + i * entrySize;
      if (eo + entrySize > raw.byteLength) break;
      const rawPath = readNullStr(raw, eo, eo + 64).str.replace(/\\/g, '/');
      const typeHash = dv.getUint32(eo + 64, le);
      const compSize = dv.getUint32(eo + 68, le);
      const uncompSize = dv.getUint32(eo + 72, le) & 0x1fffffff;
      const offset = dv.getUint32(eo + 76, le);
      if (compSize === 0 || offset + compSize > raw.byteLength) continue;

      const slice = raw.subarray(offset, offset + compSize);
      let data: Uint8Array = slice;
      if (compSize !== uncompSize && slice.byteLength > 2 && (slice[0] === 0x78 || slice[0] === 0x1f)) {
        try {
          data = pako.inflate(slice);
        } catch {
          data = slice;
        }
      }
      const extGuess =
        rawPath.includes('.')
          ? ''
          : typeHash === 0x58a15856 || (data.byteLength >= 4 && String.fromCharCode(...data.subarray(0, 4)) === 'MOD\0')
            ? '.mod'
            : data.byteLength >= 4 && String.fromCharCode(...data.subarray(0, 4)) === 'DDS '
              ? '.dds'
              : '.bin';
      out.push({ path: `${rawPath || `arc_${i}`}${extGuess}`, data: new Uint8Array(data) });
    }
    if (out.length === 0) throw new Error(`No files extracted from Capcom ARC "${archiveName}"`);
    return out;
  }

  throw new Error(`Unrecognized .arc header in "${archiveName}" (expected Nintendo U8 "Uª8-" or Capcom "ARC\\0")`);
}

// ============================================================================
// 8. Valve Pak (.vpk v1 & v2 — Portal 2, CS:GO, L4D2, TF2)
// ============================================================================
export function extractVpkArchive(
  bytes: Uint8Array,
  archiveName: string,
  companionBytes?: Map<string, Uint8Array>,
): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 12) throw new Error(`"${archiveName}" is too small for a Valve .vpk archive`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sig = dv.getUint32(0, true);
  if (sig !== 0x55aa1234) {
    throw new Error(`"${archiveName}" does not start with Valve VPK signature 0x55AA1234`);
  }
  const version = dv.getUint32(4, true);
  const treeSize = dv.getUint32(8, true);
  const headerSize = version === 1 ? 12 : 28;
  const dataBase = headerSize + treeSize;
  if (dataBase > bytes.byteLength) throw new Error(`Truncated VPK directory tree in "${archiveName}"`);

  const out: ExtractedArchiveEntry[] = [];
  let p = headerSize;
  const treeEnd = headerSize + treeSize;

  while (p < treeEnd) {
    const extRes = readNullStr(bytes, p, treeEnd);
    p = extRes.next;
    if (!extRes.str) break;
    const ext = extRes.str.trim();

    while (p < treeEnd) {
      const dirRes = readNullStr(bytes, p, treeEnd);
      p = dirRes.next;
      if (!dirRes.str) break;
      const dir = dirRes.str.trim();

      while (p < treeEnd) {
        const nameRes = readNullStr(bytes, p, treeEnd);
        p = nameRes.next;
        if (!nameRes.str) break;
        const name = nameRes.str;

        if (p + 18 > treeEnd) break;
        // crc(4), preloadBytes(2), archiveIdx(2), entryOff(4), entryLen(4), terminator(2 = 0xFFFF)
        const preloadBytes = dv.getUint16(p + 4, true);
        const archiveIdx = dv.getUint16(p + 6, true);
        const entryOff = dv.getUint32(p + 8, true);
        const entryLen = dv.getUint32(p + 12, true);
        p += 18;

        const preload = preloadBytes > 0 ? bytes.subarray(p, p + preloadBytes) : null;
        p += preloadBytes;

        let body: Uint8Array | null = null;
        if (entryLen > 0) {
          if (archiveIdx === 0x7fff) {
            const absOff = dataBase + entryOff;
            if (absOff + entryLen <= bytes.byteLength) {
              body = bytes.subarray(absOff, absOff + entryLen);
            }
          } else if (companionBytes) {
            const suffix = `_${String(archiveIdx).padStart(3, '0')}.vpk`;
            for (const [k, v] of companionBytes) {
              if (k.toLowerCase().endsWith(suffix) && entryOff + entryLen <= v.byteLength) {
                body = v.subarray(entryOff, entryOff + entryLen);
                break;
              }
            }
          }
        }

        const totalLen = (preload?.byteLength ?? 0) + (body?.byteLength ?? 0);
        if (totalLen === 0) continue;
        const merged = new Uint8Array(totalLen);
        let wp = 0;
        if (preload) {
          merged.set(preload, wp);
          wp += preload.byteLength;
        }
        if (body) merged.set(body, wp);

        const fullPath = `${dir && dir !== ' ' ? `${dir}/` : ''}${name}${ext && ext !== ' ' ? `.${ext}` : ''}`;
        out.push({ path: fullPath, data: merged });
      }
    }
  }

  if (out.length === 0) {
    throw new Error(
      `No inline entries extracted from VPK "${archiveName}" — if this is a *_dir.vpk index, drop its companion *_000.vpk files together.`,
    );
  }
  return out;
}

// ============================================================================
// 9. Bethesda .BSA (Oblivion / Skyrim LE & SE) & .BA2 (Fallout 4 / Starfield)
// ============================================================================
export function extractBsaArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 36) throw new Error(`"${archiveName}" is too small for a Bethesda .bsa archive`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'BSA\0') throw new Error(`"${archiveName}" does not start with "BSA\\0" magic`);

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true); // 103=Oblivion, 104=Skyrim LE/FO3, 105=Skyrim SE (LZ4)
  const folderOffset = dv.getUint32(8, true);
  const archiveFlags = dv.getUint32(12, true);
  const folderCount = dv.getUint32(16, true);
  const fileCount = dv.getUint32(20, true);
  const totalFolderNameLen = dv.getUint32(24, true);
  const totalFileNameLen = dv.getUint32(28, true);

  const defaultCompressed = (archiveFlags & 0x004) !== 0;
  const embedFileNames = (archiveFlags & 0x100) !== 0;
  const folderRecSize = version >= 105 ? 24 : 16;

  // Read folder records
  const folders: Array<{ count: number; offset: number }> = [];
  for (let i = 0; i < folderCount; i++) {
    const fo = folderOffset + i * folderRecSize;
    if (fo + folderRecSize > bytes.byteLength) break;
    const count = dv.getUint32(fo + 8, true);
    const offset = version >= 105 ? Number(dv.getBigUint64(fo + 16, true)) : dv.getUint32(fo + 12, true);
    folders.push({ count, offset });
  }

  // File records block follows folder records; filename block follows file records
  let cur = folderOffset + folderCount * folderRecSize;
  const entries: Array<{ folderName: string; sizeField: number; dataOff: number }> = [];
  for (let i = 0; i < folders.length; i++) {
    const f = folders[i];
    let folderName = '';
    if ((archiveFlags & 0x001) !== 0 && cur < bytes.byteLength) {
      const nameLen = bytes[cur++];
      folderName = readNullStr(bytes, cur, cur + nameLen).str.replace(/\\/g, '/');
      cur += nameLen;
    }
    for (let j = 0; j < f.count; j++) {
      if (cur + 16 > bytes.byteLength) break;
      const sizeField = dv.getUint32(cur + 8, true);
      const dataOff = dv.getUint32(cur + 12, true);
      cur += 16;
      entries.push({ folderName, sizeField, dataOff });
    }
  }

  // Read null-terminated filenames table
  const namesStart = folderOffset + folderCount * folderRecSize + totalFolderNameLen + folderCount + fileCount * 16;
  const fileNames: string[] = [];
  let np = Math.min(cur, namesStart);
  if ((archiveFlags & 0x002) !== 0 && totalFileNameLen > 0) {
    const nameEnd = Math.min(bytes.byteLength, np + totalFileNameLen);
    for (let i = 0; i < entries.length && np < nameEnd; i++) {
      const r = readNullStr(bytes, np, nameEnd);
      fileNames.push(r.str);
      np = r.next;
    }
  }

  const out: ExtractedArchiveEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const toggleComp = (e.sizeField & 0x40000000) !== 0;
    const isCompressed = defaultCompressed !== toggleComp;
    const rawSize = e.sizeField & 0x3fffffff;
    let dp = e.dataOff;
    let remaining = rawSize;
    if (dp + remaining > bytes.byteLength || remaining === 0) continue;

    let embeddedName = '';
    if (embedFileNames && version >= 104) {
      const nLen = bytes[dp++];
      embeddedName = readNullStr(bytes, dp, dp + nLen).str.replace(/\\/g, '/');
      dp += nLen;
      remaining -= 1 + nLen;
    }
    if (remaining <= 0) continue;

    let data: Uint8Array;
    if (isCompressed) {
      if (remaining < 4) continue;
      const uncompSize = dv.getUint32(dp, true);
      const compSlice = bytes.subarray(dp + 4, dp + remaining);
      if (version >= 105) {
        data = decompressLz4Frame(compSlice, uncompSize);
      } else {
        data = pako.inflate(compSlice);
      }
    } else {
      data = bytes.subarray(dp, dp + remaining);
    }

    const name = fileNames[i] || embeddedName || `bsa_${i}.bin`;
    const fullPath = embeddedName || (e.folderName ? `${e.folderName}/${name}` : name);
    out.push({ path: fullPath, data: new Uint8Array(data) });
  }

  if (out.length === 0) throw new Error(`No extractable entries found in BSA archive "${archiveName}"`);
  return out;
}

function buildDdsHeaderForBa2(width: number, height: number, mips: number, dxgiFmt: number): Uint8Array {
  const hdr = new Uint8Array(148);
  const dv = new DataView(hdr.buffer);
  hdr.set([0x44, 0x44, 0x53, 0x20], 0); // "DDS "
  dv.setUint32(4, 124, true); // dwSize
  dv.setUint32(8, 0x00021007, true); // CAPS | HEIGHT | WIDTH | PIXELFORMAT | MIPMAPCOUNT
  dv.setUint32(12, height, true);
  dv.setUint32(16, width, true);
  dv.setUint32(28, Math.max(1, mips), true);
  dv.setUint32(76, 32, true); // ddspf.dwSize
  dv.setUint32(80, 0x4, true); // DDPF_FOURCC
  hdr.set([0x44, 0x58, 0x31, 0x30], 84); // "DX10"
  dv.setUint32(108, 0x00401008, true); // DDSCAPS_TEXTURE | COMPLEX | MIPMAP
  // DX10 extended header at 128
  dv.setUint32(128, dxgiFmt, true);
  dv.setUint32(132, 3, true); // D3D10_RESOURCE_DIMENSION_TEXTURE2D
  dv.setUint32(136, 0, true);
  dv.setUint32(140, 1, true); // arraySize
  return hdr;
}

export function extractBa2Archive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 24) throw new Error(`"${archiveName}" is too small for a Bethesda .ba2 archive`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'BTDX') throw new Error(`"${archiveName}" does not start with "BTDX" magic`);

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true); // 1=FO4, 7/8=Starfield/FO4NG
  const type = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]); // GNRL or DX10
  const fileCount = dv.getUint32(12, true);
  const nameTableOff = Number(dv.getBigUint64(16, true));

  // Read string table (uint16 length-prefixed strings)
  const names: string[] = [];
  if (nameTableOff > 0 && nameTableOff < bytes.byteLength) {
    let np = nameTableOff;
    for (let i = 0; i < fileCount && np + 2 <= bytes.byteLength; i++) {
      const len = dv.getUint16(np, true);
      np += 2;
      let s = '';
      for (let k = 0; k < len && np + k < bytes.byteLength; k++) s += String.fromCharCode(bytes[np + k]);
      names.push(s.replace(/\\/g, '/'));
      np += len;
    }
  }

  const out: ExtractedArchiveEntry[] = [];
  let p = version === 2 || version === 3 ? 32 : 24;

  if (type === 'GNRL') {
    for (let i = 0; i < fileCount && p + 36 <= bytes.byteLength; i++) {
      const dataOff = Number(dv.getBigUint64(p + 16, true));
      const packedSize = dv.getUint32(p + 24, true);
      const unpackedSize = dv.getUint32(p + 28, true);
      p += 36;
      const readLen = packedSize > 0 ? packedSize : unpackedSize;
      if (readLen === 0 || dataOff + readLen > bytes.byteLength) continue;
      const slice = bytes.subarray(dataOff, dataOff + readLen);
      let data: Uint8Array;
      if (packedSize > 0) {
        data =
          slice[0] === 0x04 && slice[1] === 0x22
            ? decompressLz4Frame(slice, unpackedSize)
            : pako.inflate(slice);
      } else {
        data = slice;
      }
      out.push({ path: names[i] || `ba2_${i}.bin`, data: new Uint8Array(data) });
    }
  } else if (type === 'DX10') {
    for (let i = 0; i < fileCount && p + 24 <= bytes.byteLength; i++) {
      const numChunks = bytes[p + 13];
      const height = dv.getUint16(p + 16, true);
      const width = dv.getUint16(p + 18, true);
      const numMips = bytes[p + 20];
      const dxgiFmt = bytes[p + 21];
      p += 24;

      const chunkData: Uint8Array[] = [];
      let totalBytes = 0;
      for (let c = 0; c < numChunks && p + 24 <= bytes.byteLength; c++) {
        const cOff = Number(dv.getBigUint64(p, true));
        const cPacked = dv.getUint32(p + 8, true);
        const cUnpacked = dv.getUint32(p + 12, true);
        p += 24;
        const len = cPacked > 0 ? cPacked : cUnpacked;
        if (cOff + len > bytes.byteLength) continue;
        const slice = bytes.subarray(cOff, cOff + len);
        const dec = cPacked > 0 ? (slice[0] === 0x04 && slice[1] === 0x22 ? decompressLz4Frame(slice, cUnpacked) : pako.inflate(slice)) : slice;
        chunkData.push(dec);
        totalBytes += dec.byteLength;
      }
      if (totalBytes === 0) continue;
      const ddsHdr = buildDdsHeaderForBa2(width, height, numMips, dxgiFmt);
      const merged = new Uint8Array(ddsHdr.byteLength + totalBytes);
      merged.set(ddsHdr, 0);
      let wp = ddsHdr.byteLength;
      for (const cd of chunkData) {
        merged.set(cd, wp);
        wp += cd.byteLength;
      }
      const outPath = names[i] || `ba2_tex_${i}.dds`;
      out.push({ path: outPath.toLowerCase().endsWith('.dds') ? outPath : `${outPath}.dds`, data: merged });
    }
  } else {
    throw new Error(`Unsupported BA2 archive type "${type}" in "${archiveName}"`);
  }

  if (out.length === 0) throw new Error(`No extractable entries found in BA2 archive "${archiveName}"`);
  return out;
}

// ============================================================================
// 10. RenderWare GTA .IMG (VER2 GTA San Andreas + VER1 GTA III/VC w/ .dir)
// ============================================================================
export function extractImgArchive(
  bytes: Uint8Array,
  archiveName: string,
  companionBytes?: Map<string, Uint8Array>,
): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 8) throw new Error(`"${archiveName}" is too small for a GTA .img archive`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const out: ExtractedArchiveEntry[] = [];

  if (magic === 'VER2') {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const numEntries = dv.getUint32(4, true);
    for (let i = 0; i < numEntries; i++) {
      const eo = 8 + i * 32;
      if (eo + 32 > bytes.byteLength) break;
      const sectorOff = dv.getUint32(eo, true);
      const sectorCount = dv.getUint16(eo + 4, true) || dv.getUint32(eo + 4, true);
      const name = readNullStr(bytes, eo + 8, eo + 32).str;
      const byteOff = sectorOff * 2048;
      const byteLen = sectorCount * 2048;
      if (!name || byteLen === 0 || byteOff + byteLen > bytes.byteLength) continue;
      out.push({ path: name, data: new Uint8Array(bytes.subarray(byteOff, byteOff + byteLen)) });
    }
  } else {
    // GTA III / Vice City VER1 requires companion .dir file
    let dirBytes: Uint8Array | null = null;
    if (companionBytes) {
      const dirKey = archiveName.replace(/\.img$/i, '.dir').toLowerCase();
      for (const [k, v] of companionBytes) {
        if (k.toLowerCase() === dirKey || k.toLowerCase().endsWith('.dir')) {
          dirBytes = v;
          break;
        }
      }
    }
    if (!dirBytes) {
      throw new Error(
        `GTA III/VC VER1 "${archiveName}" needs its companion .dir index file — drop both .img and .dir together (GTA SA VER2 works standalone).`,
      );
    }
    const ddv = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
    const count = Math.floor(dirBytes.byteLength / 32);
    for (let i = 0; i < count; i++) {
      const eo = i * 32;
      const byteOff = ddv.getUint32(eo, true) * 2048;
      const byteLen = ddv.getUint32(eo + 4, true) * 2048;
      const name = readNullStr(dirBytes, eo + 8, eo + 32).str;
      if (!name || byteLen === 0 || byteOff + byteLen > bytes.byteLength) continue;
      out.push({ path: name, data: new Uint8Array(bytes.subarray(byteOff, byteOff + byteLen)) });
    }
  }

  if (out.length === 0) throw new Error(`No extractable entries found in IMG archive "${archiveName}"`);
  return out;
}

// ============================================================================
// 11. Quake / CryEngine / UE .PAK
// ============================================================================
export function extractPakArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 12) throw new Error(`"${archiveName}" is too small for a .pak archive`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);

  // Quake / Half-Life "PACK"
  if (magic === 'PACK') {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const dirOff = dv.getUint32(4, true);
    const dirLen = dv.getUint32(8, true);
    const count = Math.floor(dirLen / 64);
    const out: ExtractedArchiveEntry[] = [];
    for (let i = 0; i < count; i++) {
      const eo = dirOff + i * 64;
      if (eo + 64 > bytes.byteLength) break;
      const name = readNullStr(bytes, eo, eo + 56).str.replace(/\\/g, '/');
      const off = dv.getUint32(eo + 56, true);
      const len = dv.getUint32(eo + 60, true);
      if (!name || len === 0 || off + len > bytes.byteLength) continue;
      out.push({ path: name, data: new Uint8Array(bytes.subarray(off, off + len)) });
    }
    if (out.length === 0) throw new Error(`No entries found in Quake PACK "${archiveName}"`);
    return out;
  }

  // UE4/5 PAK footer signature 0x5A6F12E1 check -> clear actionable diagnostic
  if (bytes.byteLength >= 44) {
    const tailDv = new DataView(bytes.buffer, bytes.byteOffset + bytes.byteLength - 44, 44);
    for (let off = 0; off <= 40; off += 4) {
      if (tailDv.getUint32(off, true) === 0x5a6f12e1) {
        throw new Error(
          `Unreal Engine 4/5 .pak "${archiveName}" uses UE4/5 index serialization / AES encryption — unpack with FModel or UnrealPak and drop the extracted assets.`,
        );
      }
    }
  }

  throw new Error(
    `Unrecognized .pak header "${magic}" in "${archiveName}" (supports Quake PACK and ZIP-based CryEngine .pak).`,
  );
}

// ============================================================================
// 12. Doom (IWAD/PWAD) & Half-Life 1 / Quake (WAD2/WAD3) .WAD
// ============================================================================
function buildUncompressedTga(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const out = new Uint8Array(18 + width * height * 4);
  out[2] = 2; // uncompressed true-color
  out[12] = width & 0xff;
  out[13] = (width >> 8) & 0xff;
  out[14] = height & 0xff;
  out[15] = (height >> 8) & 0xff;
  out[16] = 32; // 32bpp
  out[17] = 0x28; // top-left origin + 8-bit alpha
  for (let i = 0; i < width * height; i++) {
    out[18 + i * 4] = rgba[i * 4 + 2];
    out[18 + i * 4 + 1] = rgba[i * 4 + 1];
    out[18 + i * 4 + 2] = rgba[i * 4];
    out[18 + i * 4 + 3] = rgba[i * 4 + 3];
  }
  return out;
}

export function extractWadArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 12) throw new Error(`"${archiveName}" is too small for a .wad archive`);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'IWAD' && magic !== 'PWAD' && magic !== 'WAD2' && magic !== 'WAD3') {
    throw new Error(`"${archiveName}" is not a recognized WAD archive (found "${magic}")`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numLumps = dv.getUint32(4, true);
  const dirOff = dv.getUint32(8, true);
  const isGoldSrc = magic === 'WAD2' || magic === 'WAD3';
  const entrySize = isGoldSrc ? 32 : 16;
  const out: ExtractedArchiveEntry[] = [];

  for (let i = 0; i < numLumps; i++) {
    const eo = dirOff + i * entrySize;
    if (eo + entrySize > bytes.byteLength) break;
    const filePos = dv.getUint32(eo, true);
    const size = isGoldSrc ? dv.getUint32(eo + 8, true) : dv.getUint32(eo + 4, true);
    const type = isGoldSrc ? bytes[eo + 12] : 0;
    const name = readNullStr(bytes, eo + (isGoldSrc ? 16 : 8), eo + entrySize).str.trim();
    if (!name || size === 0 || filePos + size > bytes.byteLength) continue;

    const lump = bytes.subarray(filePos, filePos + size);
    // WAD3 Half-Life miptex (type 0x43 = 67): convert paletted texture to standard .tga!
    if (magic === 'WAD3' && type === 0x43 && lump.byteLength >= 40) {
      const ldv = new DataView(lump.buffer, lump.byteOffset, lump.byteLength);
      const w = ldv.getUint32(16, true);
      const h = ldv.getUint32(20, true);
      const mip0Off = ldv.getUint32(24, true);
      const mip3Off = ldv.getUint32(36, true);
      const palOff = mip3Off + Math.max(1, (w >> 3) * (h >> 3)) + 2;
      if (w > 0 && h > 0 && w <= 2048 && h <= 2048 && mip0Off + w * h <= lump.byteLength && palOff + 768 <= lump.byteLength) {
        const rgba = new Uint8Array(w * h * 4);
        const isTransparent = name.startsWith('{');
        for (let px = 0; px < w * h; px++) {
          const idx = lump[mip0Off + px];
          rgba[px * 4] = lump[palOff + idx * 3];
          rgba[px * 4 + 1] = lump[palOff + idx * 3 + 1];
          rgba[px * 4 + 2] = lump[palOff + idx * 3 + 2];
          rgba[px * 4 + 3] = isTransparent && idx === 255 ? 0 : 255;
        }
        out.push({ path: `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}.tga`, data: buildUncompressedTga(w, h, rgba) });
        continue;
      }
    }

    // Raw lump
    const ext = name.includes('.') ? '' : '.bin';
    out.push({ path: `${name}${ext}`, data: new Uint8Array(lump) });
  }

  if (out.length === 0) throw new Error(`No lumps extracted from WAD archive "${archiveName}"`);
  return out;
}

// ============================================================================
// 13. Blizzard MoPaQ (.mpq v1/v2 — WoW / Warcraft III / Diablo II unencrypted)
// ============================================================================
let mpqCryptTable: Uint32Array | null = null;
function getMpqCryptTable(): Uint32Array {
  if (mpqCryptTable) return mpqCryptTable;
  const tbl = new Uint32Array(0x500);
  let seed = 0x00100001;
  for (let i1 = 0; i1 < 0x100; i1++) {
    for (let i2 = i1, j = 0; j < 5; j++, i2 += 0x100) {
      seed = (seed * 125 + 3) % 0x2aaaab;
      const t1 = (seed & 0xffff) << 16;
      seed = (seed * 125 + 3) % 0x2aaaab;
      const t2 = seed & 0xffff;
      tbl[i2] = (t1 | t2) >>> 0;
    }
  }
  mpqCryptTable = tbl;
  return tbl;
}

function mpqHashString(str: string, hashType: number): number {
  const tbl = getMpqCryptTable();
  let seed1 = 0x7fed7fed >>> 0;
  let seed2 = 0xeeeeeeee >>> 0;
  const upper = str.toUpperCase().replace(/\//g, '\\');
  for (let i = 0; i < upper.length; i++) {
    const ch = upper.charCodeAt(i) & 0xff;
    seed1 = (tbl[(hashType << 8) + ch] ^ ((seed1 + seed2) >>> 0)) >>> 0;
    seed2 = (ch + seed1 + seed2 + (seed2 << 5) + 3) >>> 0;
  }
  return seed1 >>> 0;
}

function mpqDecryptBlock(data: Uint32Array, key: number): void {
  const tbl = getMpqCryptTable();
  let seed = 0xeeeeeeee >>> 0;
  let k = key >>> 0;
  for (let i = 0; i < data.length; i++) {
    seed = (seed + tbl[0x400 + (k & 0xff)]) >>> 0;
    const ch = (data[i] ^ ((k + seed) >>> 0)) >>> 0;
    k = ((((~k << 0x15) + 0x11111111) >>> 0) | (k >>> 0x0b)) >>> 0;
    seed = (ch + seed + (seed << 5) + 3) >>> 0;
    data[i] = ch;
  }
}

export function extractMpqArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  // Locate MPQ\x1A header (aligned to 512-byte boundary)
  let hdrOff = -1;
  for (let off = 0; off + 32 <= bytes.byteLength; off += 512) {
    if (bytes[off] === 0x4d && bytes[off + 1] === 0x50 && bytes[off + 2] === 0x51 && bytes[off + 3] === 0x1a) {
      hdrOff = off;
      break;
    }
  }
  if (hdrOff < 0) throw new Error(`"${archiveName}" does not contain a valid "MPQ\\x1A" header`);

  const dv = new DataView(bytes.buffer, bytes.byteOffset + hdrOff, bytes.byteLength - hdrOff);
  const sectorSize = 512 << dv.getUint16(14, true);
  const hashTableOff = dv.getUint32(16, true);
  const blockTableOff = dv.getUint32(20, true);
  const hashEntries = dv.getUint32(24, true);
  const blockEntries = dv.getUint32(28, true);

  if (hashTableOff + hashEntries * 16 > bytes.byteLength - hdrOff || blockTableOff + blockEntries * 16 > bytes.byteLength - hdrOff) {
    throw new Error(`Truncated MPQ hash/block table in "${archiveName}"`);
  }

  const hashBuf = new Uint32Array(hashEntries * 4);
  for (let i = 0; i < hashBuf.length; i++) hashBuf[i] = dv.getUint32(hashTableOff + i * 4, true);
  mpqDecryptBlock(hashBuf, mpqHashString('(hash table)', 3));

  const blockBuf = new Uint32Array(blockEntries * 4);
  for (let i = 0; i < blockBuf.length; i++) blockBuf[i] = dv.getUint32(blockTableOff + i * 4, true);
  mpqDecryptBlock(blockBuf, mpqHashString('(block table)', 3));

  const readBlockByIdx = (blockIdx: number): Uint8Array | null => {
    if (blockIdx >= blockEntries) return null;
    const bOff = hdrOff + blockBuf[blockIdx * 4];
    const compSize = blockBuf[blockIdx * 4 + 1];
    const fileSize = blockBuf[blockIdx * 4 + 2];
    const flags = blockBuf[blockIdx * 4 + 3];
    if ((flags & 0x80000000) === 0 || fileSize === 0 || bOff + compSize > bytes.byteLength) return null;
    if ((flags & 0x00010000) !== 0) return null; // Encrypted file

    const isCompressed = (flags & 0x00000200) !== 0;
    const singleUnit = (flags & 0x01000000) !== 0;
    if (!isCompressed) {
      return new Uint8Array(bytes.subarray(bOff, bOff + Math.min(compSize, fileSize)));
    }

    const decodeSector = (sec: Uint8Array, expected: number): Uint8Array => {
      if (sec.byteLength === expected) return sec;
      const compMask = sec[0];
      if ((compMask & 0x02) !== 0) {
        return pako.inflate(sec.subarray(1));
      }
      throw new Error(`MPQ uses unsupported compression mask 0x${compMask.toString(16)} (only uncompressed & zlib supported)`);
    };

    if (singleUnit) {
      return decodeSector(bytes.subarray(bOff, bOff + compSize), fileSize);
    }

    const numSectors = Math.ceil(fileSize / sectorSize);
    const sdv = new DataView(bytes.buffer, bytes.byteOffset + bOff, compSize);
    const out = new Uint8Array(fileSize);
    let wp = 0;
    for (let s = 0; s < numSectors; s++) {
      const s0 = sdv.getUint32(s * 4, true);
      const s1 = sdv.getUint32((s + 1) * 4, true);
      const expected = Math.min(sectorSize, fileSize - wp);
      const dec = decodeSector(bytes.subarray(bOff + s0, bOff + s1), expected);
      out.set(dec.subarray(0, expected), wp);
      wp += expected;
    }
    return out;
  };

  const lookupFile = (name: string): number => {
    const mask = hashEntries - 1;
    const hA = mpqHashString(name, 1);
    const hB = mpqHashString(name, 2);
    let slot = mpqHashString(name, 0) & mask;
    for (let n = 0; n < hashEntries; n++) {
      const idx = ((slot + n) & mask) * 4;
      const blk = hashBuf[idx + 3];
      if (blk === 0xffffffff) return -1;
      if (hashBuf[idx] === hA && hashBuf[idx + 1] === hB && blk < blockEntries) return blk;
    }
    return -1;
  };

  const out: ExtractedArchiveEntry[] = [];
  const usedBlocks = new Set<number>();

  // Try "(listfile)" first for real filenames
  const lfIdx = lookupFile('(listfile)');
  if (lfIdx >= 0) {
    usedBlocks.add(lfIdx);
    const lfBytes = readBlockByIdx(lfIdx);
    if (lfBytes) {
      const names = new TextDecoder().decode(lfBytes).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      for (const name of names) {
        const bi = lookupFile(name);
        if (bi < 0 || usedBlocks.has(bi)) continue;
        usedBlocks.add(bi);
        try {
          const data = readBlockByIdx(bi);
          if (data && data.byteLength > 0) out.push({ path: name.replace(/\\/g, '/'), data });
        } catch {
          // Skip unsupported compression block
        }
      }
    }
  }

  // Fallback: extract remaining unencrypted readable blocks by index
  if (out.length === 0) {
    for (let b = 0; b < blockEntries; b++) {
      if (usedBlocks.has(b)) continue;
      try {
        const data = readBlockByIdx(b);
        if (data && data.byteLength > 0) out.push({ path: `mpq_block_${b}.bin`, data });
      } catch {
        // Ignore
      }
    }
  }

  if (out.length === 0) {
    throw new Error(`No unencrypted/zlib entries extracted from MPQ "${archiveName}"`);
  }
  return out;
}

// ============================================================================
// 14. Konami Fox Engine .FPK & Godot / Generic .PCK
// ============================================================================
export function extractFpkOrPckArchive(bytes: Uint8Array, archiveName: string): ExtractedArchiveEntry[] {
  if (bytes.byteLength < 32) throw new Error(`"${archiveName}" is too small for an .fpk/.pck archive`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const m4 = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const m6 = String.fromCharCode(...bytes.subarray(0, 6));
  const out: ExtractedArchiveEntry[] = [];

  // Konami Fox Engine FPK ("foxfpk")
  if (m6 === 'foxfpk') {
    const fileCount = dv.getUint32(32, true);
    let p = 48;
    for (let i = 0; i < fileCount && p + 48 <= bytes.byteLength; i++) {
      const dataOff = Number(dv.getBigUint64(p, true));
      const dataSize = Number(dv.getBigUint64(p + 8, true));
      const pathOff = Number(dv.getBigUint64(p + 16, true));
      const pathLen = Number(dv.getBigUint64(p + 24, true));
      p += 48;
      const entryPath =
        pathOff > 0 && pathOff + pathLen <= bytes.byteLength
          ? readNullStr(bytes, pathOff, pathOff + pathLen).str.replace(/^\/+/, '')
          : `fpk_${i}.fmdl`;
      if (dataSize > 0 && dataOff + dataSize <= bytes.byteLength) {
        out.push({ path: entryPath, data: new Uint8Array(bytes.subarray(dataOff, dataOff + dataSize)) });
      }
    }
  } else if (m4 === 'GDPC') {
    // Godot Engine PCK v1/v2
    const fmtVer = dv.getUint32(4, true);
    let p = fmtVer >= 2 ? 96 : 84;
    if (p + 4 <= bytes.byteLength) {
      const fileCount = dv.getUint32(p, true);
      p += 4;
      const baseOff = fmtVer >= 2 ? Number(dv.getBigUint64(24, true)) : 0;
      for (let i = 0; i < fileCount && p + 4 <= bytes.byteLength; i++) {
        const pathLen = dv.getUint32(p, true);
        p += 4;
        const entryPath = readNullStr(bytes, p, p + pathLen).str.replace(/^res:\/\//, '');
        p += pathLen;
        if (p + 32 > bytes.byteLength) break;
        const off = baseOff + Number(dv.getBigUint64(p, true));
        const size = Number(dv.getBigUint64(p + 8, true));
        p += fmtVer >= 2 ? 36 : 32; // offset(8)+size(8)+md5(16)[+flags(4)]
        if (size > 0 && off + size <= bytes.byteLength) {
          out.push({ path: entryPath || `pck_${i}.bin`, data: new Uint8Array(bytes.subarray(off, off + size)) });
        }
      }
    }
  } else if (m4 === 'PCK\0' || m4 === 'FPK\0') {
    // Generic uncompressed/zlib PCK/FPK table: magic(4), count(4), entries[name(64), off(4), size(4)]
    const count = dv.getUint32(4, true);
    for (let i = 0; i < count; i++) {
      const eo = 8 + i * 72;
      if (eo + 72 > bytes.byteLength) break;
      const name = readNullStr(bytes, eo, eo + 64).str;
      const off = dv.getUint32(eo + 64, true);
      const size = dv.getUint32(eo + 68, true);
      if (size > 0 && off + size <= bytes.byteLength) {
        out.push({ path: name || `pack_${i}.bin`, data: new Uint8Array(bytes.subarray(off, off + size)) });
      }
    }
  } else {
    throw new Error(`Unrecognized .fpk/.pck magic "${m4}" in "${archiveName}" (supports Fox Engine "foxfpk", Godot "GDPC", and standard FPK/PCK).`);
  }

  if (out.length === 0) throw new Error(`No extractable entries found in "${archiveName}"`);
  return out;
}

export function extractGameArchive(
  bytes: Uint8Array,
  filename: string,
  companionBytes?: Map<string, Uint8Array>,
): ExtractedArchiveEntry[] {
  const low = filename.toLowerCase();
  if (low.endsWith('.big')) return extractBigArchive(bytes, filename);
  if (low.endsWith('.gma')) return extractGmaArchive(bytes, filename);
  if (low.endsWith('.afs')) return extractAfsArchive(bytes, filename);
  if (low.endsWith('.cpk')) return extractCpkArchive(bytes, filename);
  if (low.endsWith('.szs')) return extractSzsArchive(bytes, filename);
  if (low.endsWith('.vpk')) return extractVpkArchive(bytes, filename, companionBytes);
  if (low.endsWith('.bsa')) return extractBsaArchive(bytes, filename);
  if (low.endsWith('.ba2')) return extractBa2Archive(bytes, filename);
  if (low.endsWith('.pak')) return extractPakArchive(bytes, filename);
  if (low.endsWith('.wad')) return extractWadArchive(bytes, filename);
  if (low.endsWith('.mpq')) return extractMpqArchive(bytes, filename);
  if (low.endsWith('.img')) return extractImgArchive(bytes, filename, companionBytes);
  if (low.endsWith('.arc')) return extractArcArchive(bytes, filename);
  if (low.endsWith('.fpk') || low.endsWith('.pck')) return extractFpkOrPckArchive(bytes, filename);
  throw new Error(`Unsupported game archive "${filename}"`);
}
