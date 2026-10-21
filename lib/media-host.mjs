import { createHash, createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

const hash = value => createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
function urlFor(value) {
  let url; try { url = new URL(value); } catch { throw new Error('媒体地址必须是有效的公开 HTTPS 地址。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || isIP(url.hostname) || !url.hostname.includes('.') || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(url.hostname)) throw new Error('媒体地址仅允许公开 HTTPS 域名，不允许凭据、端口、查询参数或内网地址。');
  return url;
}
export function validateMediaConfig(input) {
  const config = Object.fromEntries(['endpoint', 'bucket', 'region', 'access_key_id', 'secret_access_key', 'public_base'].map(key => [key, typeof input?.[key] === 'string' ? input[key].trim() : '']));
  urlFor(config.endpoint); urlFor(config.public_base);
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket) || !/^[a-zA-Z0-9-]{1,60}$/.test(config.region) || !config.access_key_id || !config.secret_access_key || [config.access_key_id, config.secret_access_key].some(s => s.length > 512 || /[\x00-\x20\x7f]/.test(s))) throw new Error('请填写有效的 S3 桶名、地区、Access Key 和 Secret Key。');
  return config;
}
export function publicMediaConfig(config) {
  if (!config) return { configured: false, message: '配置自己的 S3 兼容存储，或使用已托管的 Ozon 图片。' };
  return { configured: true, endpoint: config.endpoint, bucket: config.bucket, region: config.region, public_base: config.public_base, message: '密钥仅存本次服务内存，关闭软件后重新填写。' };
}
async function checkPublicHost(host) {
  const addresses = await lookup(host, { all: true });
  if (!addresses.length || addresses.some(({ address }) => {
    if (address.includes(':')) return /^(?:fc|fd|fe[89ab]|::|0:)/i.test(address) || address.toLowerCase().includes('ffff:');
    const [a,b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127 || a >= 224;
  })) throw new Error('媒体域名解析到内网或保留地址，已拒绝连接。');
}
export async function uploadMedia({ config: raw, productId, asset }, { fetchImpl = globalThis.fetch, checkHost = checkPublicHost, now = new Date() } = {}) {
  const config = validateMediaConfig(raw);
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(productId) || !['png', 'jpg', 'webp'].includes(asset.extension) || !Buffer.isBuffer(asset.bytes) || !asset.bytes.length || asset.bytes.length > 10 * 1024 * 1024 || hash(asset.bytes) !== asset.sha256) throw new Error('待托管图片的商品 ID、格式、大小或 SHA-256 无效。');
  const endpoint = urlFor(config.endpoint), publicBase = urlFor(config.public_base);
  await checkHost(endpoint.hostname); await checkHost(publicBase.hostname);
  const key = `${productId}/${asset.sha256}.${asset.extension}`;
  endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + '/' + [config.bucket, ...key.split('/')].map(encode).join('/');
  const target = publicBase.href.replace(/\/$/, '') + '/' + key;
  const timestamp = now.toISOString().replace(/[:-]|\.\d{3}/g, ''), date = timestamp.slice(0, 8);
  const headers = { host: endpoint.host, 'x-amz-content-sha256': asset.sha256, 'x-amz-date': timestamp };
  const signed = Object.keys(headers).sort().join(';');
  const canonical = ['PUT', endpoint.pathname, '', Object.keys(headers).sort().map(k => `${k}:${headers[k]}\n`).join(''), signed, asset.sha256].join('\n');
  const scope = `${date}/${config.region}/s3/aws4_request`;
  const keyDate = hmac('AWS4' + config.secret_access_key, date), keyRegion = hmac(keyDate, config.region), keyService = hmac(keyRegion, 's3'), keySigning = hmac(keyService, 'aws4_request');
  const signature = hmac(keySigning, `AWS4-HMAC-SHA256\n${timestamp}\n${scope}\n${hash(canonical)}`).toString('hex');
  const response = await fetchImpl(endpoint.href, { method: 'PUT', headers: { ...headers, Authorization: `AWS4-HMAC-SHA256 Credential=${config.access_key_id}/${scope}, SignedHeaders=${signed}, Signature=${signature}`, 'Content-Type': asset.media_type || ({png:'image/png',jpg:'image/jpeg',webp:'image/webp'}[asset.extension]) }, body: asset.bytes, redirect: 'error', signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`媒体上传返回 HTTP ${response.status}。请核对桶、路径式 S3 endpoint 与权限。`);
  const check = await fetchImpl(target, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!check.ok || !check.headers.get('content-type')?.startsWith('image/')) throw new Error('已上传，但公开图片不可读取，请检查 public_base 和桶访问设置。');
  let length = 0; const chunks = [];
  for await (const chunk of check.body) { length += chunk.length; if (length > 10 * 1024 * 1024) throw new Error('公开图片超过10 MB。'); chunks.push(Buffer.from(chunk)); }
  if (hash(Buffer.concat(chunks)) !== asset.sha256) throw new Error('公开图片被转码或发生变化，需重新审核实际图片后才能发布。');
  return { url: target, sha256: asset.sha256, bytes: length };
}
