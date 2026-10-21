import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { InputError, validateSchema } from './formats.mjs';
import { sourceHash } from './capture.mjs';
import { listingContextSha256 } from './listing-context.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const MB = 1024 * 1024;
const digest = { type: 'string', pattern: '^[a-f0-9]{64}$' };
export const supplementalSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', title: '商品桥补充图文 v1.0',
  type: 'object', additionalProperties: false,
  required: ['schema_version', 'kind', 'id', 'source_hash', 'description', 'images'],
  properties: {
    schema_version: { const: '1.0' }, kind: { const: 'product-supplemental' }, id: { type: 'string', maxLength: 100 }, source_hash: digest,
    description: { type: 'string', maxLength: 20000 },
    images: { type: 'array', maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['filename'], properties: {
      filename: { type: 'string', maxLength: 180 }, sha256: digest, content_base64: { type: 'string', maxLength: 14 * MB }
    } } }
  }
};

export function effectiveSourceHash(source, supplemental, listingContext) {
  const previousHash = !supplemental || (!supplemental.description && !supplemental.images?.length) ? sourceHash(source)
    : hash(JSON.stringify({ source_hash: sourceHash(source), supplemental: { description: supplemental.description, images: supplemental.images.map(({ filename, sha256 }) => ({ filename, sha256 })) } }));
  // Keep every v1.0/v1.1 source-only and supplemental identity unchanged until
  // an explicit listing context is saved. Never hash its circular source_hash.
  return listingContext ? hash(JSON.stringify({ source_hash: previousHash, listing_context_sha256: listingContextSha256(listingContext) })) : previousHash;
}

function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return ['image/png', 'png'];
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return ['image/jpeg', 'jpg'];
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return ['image/webp', 'webp'];
  throw new InputError('补充图片只支持真实 PNG、JPEG、WebP 文件；不接受 SVG、HTML 或伪装扩展名。');
}

export function parseSupplemental(input, product) {
  validateSchema(input, supplementalSchema);
  if (input.id !== product.id || input.source_hash !== product.sourceHash) throw new InputError('补充图文的商品 ID 或来源哈希已过期，请重新下载当前补充件。', 409);
  let total = 0; const seen = new Set();
  const images = input.images.map(item => {
    if (!item.filename || /[\\/\u0000-\u001f]/.test(item.filename) || item.filename === '.' || item.filename === '..') throw new InputError('图片文件名不能包含路径或控制字符。');
    if (item.content_base64 === undefined) {
      const previous = product.supplemental?.images?.find(image => image.sha256 === item.sha256);
      if (!previous) throw new InputError('引用的补充图片不存在，请选择原文件重新导入。');
      total += previous.bytes;
      if (seen.has(previous.sha256)) throw new InputError('补充件含重复图片，请保留一份。');
      seen.add(previous.sha256);
      return { ...previous, filename: item.filename };
    }
    const encoded = item.content_base64;
    if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new InputError('图片 content_base64 无效，请使用软件导出的固定补充件。');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) throw new InputError('图片 content_base64 编码不规范，请重新导入原图。');
    if (bytes.length < 12 || bytes.length > 10 * MB) throw new InputError('每张补充图片须为 12 字节至 10 MB。', 413);
    const [media_type, extension] = imageType(bytes);
    const sha256 = hash(bytes);
    if (item.sha256 && item.sha256 !== sha256) throw new InputError('补充图片 SHA-256 不匹配，文件可能已被修改。');
    if (seen.has(sha256)) throw new InputError('补充件含重复图片，请保留一份。');
    seen.add(sha256); total += bytes.length;
    return { filename: item.filename, sha256, bytes: bytes.length, media_type, extension, buffer: bytes };
  });
  if (total > 40 * MB) throw new InputError('每件商品的补充图片合计不能超过 40 MB。', 413);
  return { description: input.description.trim(), images };
}

function checkedPath(directory, productId, image) {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(productId) || !/^[a-f0-9]{64}$/.test(image.sha256)) throw new InputError('补充图片索引无效。');
  const root = path.resolve(directory, 'supplements', productId);
  const actual = path.resolve(image.path || path.join(root, `${image.sha256}.${image.extension}`));
  if (!actual.startsWith(root + path.sep) || path.dirname(actual) !== root) throw new InputError('补充图片路径超出本商品目录。');
  return actual;
}

export async function persistSupplemental(directory, productId, parsed) {
  const images = [];
  for (const image of parsed.images) {
    const target = checkedPath(directory, productId, image);
    if (image.buffer) { await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, image.buffer, { mode: 0o600 }); }
    else {
      const bytes = await readFile(target);
      if (hash(bytes) !== image.sha256) throw new InputError('已保存的补充图片损坏，请重新选择原文件。');
    }
    const { buffer, ...metadata } = image;
    images.push({ ...metadata, path: target });
  }
  return { description: parsed.description, images };
}

export async function readSupplementalImage(directory, product, sha256) {
  const image = product.supplemental?.images?.find(item => item.sha256 === sha256);
  if (!image) throw new InputError('补充图片不存在。', 404);
  const bytes = await readFile(checkedPath(directory, product.id, image));
  if (hash(bytes) !== image.sha256) throw new InputError('补充图片已损坏，不能作为转换或审核依据。', 409);
  return { bytes, media_type: image.media_type };
}

export async function supplementalExport(directory, product) {
  const images = [];
  for (const image of product.supplemental?.images || []) {
    const { bytes } = await readSupplementalImage(directory, product, image.sha256);
    images.push({ filename: image.filename, sha256: image.sha256, content_base64: bytes.toString('base64') });
  }
  return { schema_version: '1.0', kind: 'product-supplemental', id: product.id, source_hash: product.sourceHash, description: product.supplemental?.description || '', images };
}
