import { deflateRawSync } from 'node:zlib';
import { InputError } from './formats.mjs';

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
export function crc32(bytes) {
  let result = 0xffffffff;
  for (const byte of bytes) result = CRC_TABLE[(result ^ byte) & 255] ^ (result >>> 8);
  return (result ^ 0xffffffff) >>> 0;
}

// Portable names also remain safe when a user extracts the package on Windows.
export function safeArchiveName(value) {
  if (typeof value !== 'string' || !value || value.length > 240 || value.includes('\\') || /[\u0000-\u001f\u007f:]/.test(value) || value.startsWith('/') || value.endsWith('/')) throw new InputError('资料包文件名不能含绝对路径、反斜杠或控制字符。');
  for (const part of value.split('/')) {
    if (!part || part === '.' || part === '..' || /[. ]$/.test(part) || /[<>"|?*]/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) throw new InputError('资料包文件名含路径跳转或不安全的 Windows 文件名。');
  }
  return value;
}

/** Writes ordinary UTF-8 ZIP files. No ZIP64, encryption, filesystem access, or shell. */
export function createZip(files, { compression = true, maxBytes = 128 * 1024 * 1024 } = {}) {
  if (!Array.isArray(files) || files.length > 65535) throw new InputError('ZIP 文件清单无效或数量过多。');
  const names = new Set(), local = [], central = [];
  let offset = 0, rawTotal = 0;
  for (const entry of files) {
    const name = safeArchiveName(entry.name), duplicateKey = name.normalize('NFC').toLowerCase();
    if (names.has(duplicateKey)) throw new InputError(`ZIP 中存在重复文件名：${name}。`);
    names.add(duplicateKey);
    const bytes = Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(entry.bytes);
    rawTotal += bytes.length;
    if (rawTotal > maxBytes || bytes.length > 0xffffffff) throw new InputError('ZIP 原始内容超过大小限制。', 413);
    const filename = Buffer.from(name, 'utf8');
    const deflated = compression && bytes.length ? deflateRawSync(bytes) : bytes;
    const method = deflated.length < bytes.length ? 8 : 0, payload = method === 8 ? deflated : bytes;
    const checksum = crc32(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(method, 8); header.writeUInt16LE(0x0021, 12); // 1980-01-01, deterministic
    header.writeUInt32LE(checksum, 14); header.writeUInt32LE(payload.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, payload);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6); directory.writeUInt16LE(0x0800, 8);
    directory.writeUInt16LE(method, 10); directory.writeUInt16LE(0x0021, 14); directory.writeUInt32LE(checksum, 16);
    directory.writeUInt32LE(payload.length, 20); directory.writeUInt32LE(bytes.length, 24); directory.writeUInt16LE(filename.length, 28); directory.writeUInt32LE(offset, 42);
    central.push(directory, filename);
    offset += header.length + filename.length + payload.length;
    if (offset > 0xffffffff) throw new InputError('ZIP 超过普通 ZIP 格式限制。', 413);
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
