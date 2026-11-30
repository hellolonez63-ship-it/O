/**
 * Pure-TS game archive extractors plugged directly into `expandDroppedFiles()` alongside `.zip`:
 * - `.big` — EA Sports BIGF / BIG4 (with automatic EA RefPack / QFS decompression for FIFA .rx3 assets)
 * - `.gma` — Garry's Mod GMAD addon archives
 * - `.afs` — CRI Middleware AFS archives (classic PES / Dreamcast / PS2)
 * - `.cpk` — CRI Middleware CPK archives (@UTF table parser + CRILAYLA decompressor for PES / eFootball)
 */

export const GAME_ARCHIVE_EXTENSIONS = ['.big', '.gma', '.afs', '.cpk'] as const;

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

export function extractGameArchive(bytes: Uint8Array, filename: string): ExtractedArchiveEntry[] {
  const low = filename.toLowerCase();
  if (low.endsWith('.big')) return extractBigArchive(bytes, filename);
  if (low.endsWith('.gma')) return extractGmaArchive(bytes, filename);
  if (low.endsWith('.afs')) return extractAfsArchive(bytes, filename);
  if (low.endsWith('.cpk')) return extractCpkArchive(bytes, filename);
  throw new Error(`Unsupported game archive "${filename}"`);
}
