import { portableImagePath } from './image-paths.mjs';
import { mkdir, writeFile, readFile, realpath, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

function allowedImageUrl(value) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !['pddpic.com', 'yangkeduo.com', 'pinduoduo.com'].some(domain => host === domain || host.endsWith(`.${domain}`))) throw new Error('本地备份仅下载拼多多图片 CDN 的 HTTPS 图片；其他图片请保留原链接或自行备份。');
  return url;
}

export async function downloadImages(directory, product, { fetchImpl = globalThis.fetch, force = false } = {}) {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(product.id)) throw new Error('商品图片目录标识无效。');
  const folder = path.join(directory, 'images', product.id);
  await mkdir(folder, { recursive: true });
  if (await realpath(folder) !== path.resolve(await realpath(directory), 'images', product.id)) throw new Error('图片目录不能通过符号链接越过商品资料目录。');
  let previous = [];
  try { previous = JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8')).files || []; } catch {}
  const files = [], errors = [];
  const selectedSku=(product.source.sku_combinations||[]).find(row=>JSON.stringify(row.selection)===JSON.stringify(product.source.selected_variant||[]));
  const unrelatedImages=new Set((product.source.sku_combinations||[]).filter(row=>row!==selectedSku).map(row=>row.image).filter(Boolean));
  const skipped=[];
  // Skip an image only when a verified, different SKU explicitly owns it.
  // Shared/unassigned photos remain available for per-SKU visual inspection.
  // Sequential, bounded downloads avoid saturating the website or local memory.
  for (const [index, original] of product.source.images.slice(0, 60).entries()) {
    if(selectedSku&&unrelatedImages.has(original)&&original!==selectedSku.image){
      skipped.push({index:index+1,reason:'明确属于其他来源 SKU 的图片，不下载到当前 SKU'});
      continue;
    }
    let timer;
    try {
      let url = allowedImageUrl(original);
      const cached = previous.map(file=>({...file,path:portableImagePath(directory,product.id,file.path)})).find(file => file.source === original && file.sha256 && typeof file.path === 'string' && path.dirname(path.resolve(file.path)) === path.resolve(folder));
      if (!force && cached) {
        try {
          if ((await lstat(cached.path)).isSymbolicLink()) throw new Error('Unsafe cache');
          const bytes = await readFile(cached.path);
          if (bytes.length && bytes.length <= 20 * 1024 * 1024 && createHash('sha256').update(bytes).digest('hex') === cached.sha256) { files.push({ ...cached, cached: true }); continue; }
        } catch { /* Damaged cache is downloaded again. */ }
      }
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), 20000);
      let response;
      for (let hop = 0; hop < 4; hop++) {
        response = await fetchImpl(url, { redirect: 'manual', signal: controller.signal, headers: { Accept: 'image/*', 'User-Agent': 'ProductBridgeLocal/1.0' } });
        if (response.status >= 300 && response.status < 400) { url = allowedImageUrl(new URL(response.headers.get('location'), url)); continue; }
        break;
      }
      if (!response?.ok) throw new Error(`图片服务返回 HTTP ${response?.status ?? '未知'}。`);
      const mime = (response.headers.get('content-type') || '').split(';')[0];
      const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' }[mime];
      if (!ext) throw new Error('响应不是支持的商品图片（可能返回了登录页或拦截页面）。');
      if (Number(response.headers.get('content-length')) > 20 * 1024 * 1024) throw new Error('单张图片超过 20 MB。');
      const chunks = []; let size = 0;
      for await (const chunk of response.body) { size += chunk.length; if (size > 20 * 1024 * 1024) { controller.abort(); throw new Error('单张图片超过 20 MB。'); } chunks.push(Buffer.from(chunk)); }
      if (!size) throw new Error('图片内容为空。');
      const name = `${String(index + 1).padStart(3, '0')}.${ext}`;
      try { if ((await lstat(path.join(folder,name))).isSymbolicLink()) throw new Error('图片文件不能是符号链接。'); } catch(error) { if (error.code !== 'ENOENT') throw error; }
      await writeFile(path.join(folder, name), Buffer.concat(chunks), { mode: 0o600 });
      files.push({ source: original, path: path.join(folder, name), bytes: size, sha256: createHash('sha256').update(Buffer.concat(chunks)).digest('hex') });
    } catch (error) { errors.push({ index: index + 1, message: error.name === 'AbortError' ? '图片下载超时。' : error.message }); }
    finally { clearTimeout(timer); }
  }
  const manifest = { schema_version: '1.0', kind: 'image-backup', product_id: product.id, files, errors, skipped, createdAt: new Date().toISOString() };
  const manifestPath = path.join(folder, 'manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return { ...manifest, directory: folder, manifestPath, downloaded: files.length, failed: errors.length, note: '本地备份用于保存原图；上传 Ozon 仍需要 Ozon 可访问的公开 HTTPS 图片地址。' };
}
