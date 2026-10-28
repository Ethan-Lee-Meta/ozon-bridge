import { portableImagePath } from './image-paths.mjs';
import { imageKey } from './capture.mjs';
import { mkdir, writeFile, readFile, realpath, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

// Verify the downloaded bytes themselves; a CDN can return a login HTML page
// with an incorrect MIME header, or a real image with octet-stream MIME.
export function imageFormatFromBytes(bytes){
  if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return {media_type:'image/png',extension:'png'};
  if(bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return {media_type:'image/jpeg',extension:'jpg'};
  if(bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return {media_type:'image/webp',extension:'webp'};
  if(bytes.length>=6&&/^GIF8[79]a/.test(bytes.toString('ascii',0,6)))return {media_type:'image/gif',extension:'gif'};
  if(bytes.length>=16&&bytes.toString('ascii',4,8)==='ftyp'&&/^(avif|avis)$/.test(bytes.toString('ascii',8,12)))return {media_type:'image/avif',extension:'avif'};
  throw new Error('返回内容不是真实可识别的商品图片（可能是网页验证/登录拦截），未保存到原图资料。');
}


function allowedImageUrl(value) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !['pddpic.com', 'yangkeduo.com', 'pinduoduo.com'].some(domain => host === domain || host.endsWith(`.${domain}`))) throw new Error('本地备份仅下载拼多多图片 CDN 的 HTTPS 图片；其他图片请保留原链接或自行备份。');
  return url;
}

export async function downloadImages(directory, product, { fetchImpl = globalThis.fetch, force = false, onProgress = async()=>{} } = {}) {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(product.id)) throw new Error('商品图片目录标识无效。');
  const folder = path.join(directory, 'images', product.id);
  await mkdir(folder, { recursive: true });
  if (await realpath(folder) !== path.resolve(await realpath(directory), 'images', product.id)) throw new Error('图片目录不能通过符号链接越过商品资料目录。');
  let previous = [];
  try { previous = JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8')).files || []; } catch {}
  const files = [], errors = [];
  const selectedSku=(product.source.sku_combinations||[]).find(row=>JSON.stringify(row.selection)===JSON.stringify(product.source.selected_variant||[]));
  const unrelatedImages=new Set((product.source.sku_combinations||[]).filter(row=>row!==selectedSku).map(row=>row.image).filter(Boolean).map(imageKey));
  const skipped=[];
  // Skip an image only when a verified, different SKU explicitly owns it.
  // Shared/unassigned photos remain available for per-SKU visual inspection.
  // Sequential, bounded downloads avoid saturating the website or local memory.
  const sources=product.source.images.slice(0,60);
  const announce=async(index,status,message='')=>{
    try{await onProgress({done:index+1,total:sources.length,status,message,downloaded:files.length,failed:errors.length,skipped:skipped.length});}
    catch{/* A UI progress callback must not corrupt an image backup. */}
  };
  for (const [index, original] of sources.entries()) {
    let outcome='downloaded',reason='';
    if(selectedSku&&unrelatedImages.has(imageKey(original))&&(!selectedSku.image||imageKey(original)!==imageKey(selectedSku.image))){
      skipped.push({index:index+1,reason:'明确属于其他来源 SKU 的图片，不下载到当前 SKU'});
      await announce(index,'skipped');continue;
    }
    let timer;
    try {
      let url = allowedImageUrl(original);
      const cached = previous.map(file=>({...file,path:portableImagePath(directory,product.id,file.path)})).find(file => file.source === original && file.sha256 && typeof file.path === 'string' && path.dirname(path.resolve(file.path)) === path.resolve(folder));
      if (!force && cached) {
        try {
          if ((await lstat(cached.path)).isSymbolicLink()) throw new Error('Unsafe cache');
          const bytes = await readFile(cached.path);
          if (bytes.length && bytes.length <= 20 * 1024 * 1024 && createHash('sha256').update(bytes).digest('hex') === cached.sha256) { imageFormatFromBytes(bytes);files.push({ ...cached, cached: true }); await announce(index,'cached');continue; }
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
      const mime=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
      if(mime==='text/html'||mime==='application/json')throw new Error('图片服务器返回了网页/JSON，可能要求登录或验证。');
      if (Number(response.headers.get('content-length')) > 20 * 1024 * 1024) throw new Error('单张图片超过 20 MB。');
      const chunks = []; let size = 0;
      for await (const chunk of response.body) { size += chunk.length; if (size > 20 * 1024 * 1024) { controller.abort(); throw new Error('单张图片超过 20 MB。'); } chunks.push(Buffer.from(chunk)); }
      if (!size) throw new Error('图片内容为空。');
      const bytes=Buffer.concat(chunks),type=imageFormatFromBytes(bytes);
      // Accept generic binary Content-Type only when the actual file signature
      // confirms a supported image. Never save HTML disguised as image/jpeg.
      if(mime&&mime!=='application/octet-stream'&&mime!=='binary/octet-stream'&&mime!=='application/download'&&!mime.startsWith('image/'))throw new Error('图片服务器内容类型异常：'+mime);
      const name = `${String(index + 1).padStart(3, '0')}.${type.extension}`;
      try { if ((await lstat(path.join(folder,name))).isSymbolicLink()) throw new Error('图片文件不能是符号链接。'); } catch(error) { if (error.code !== 'ENOENT') throw error; }
      await writeFile(path.join(folder, name), bytes, { mode: 0o600 });
      files.push({ source: original, path: path.join(folder, name), bytes: size, sha256: createHash('sha256').update(bytes).digest('hex') });
    } catch (error) { outcome='failed';reason=error.name === 'AbortError' ? '图片下载超时。' : error.message;errors.push({ index: index + 1, message: reason }); }
    finally { clearTimeout(timer); await announce(index,outcome,reason); }
  }
  const manifest = { schema_version: '1.0', kind: 'image-backup', product_id: product.id, files, errors, skipped, createdAt: new Date().toISOString() };
  const manifestPath = path.join(folder, 'manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return { ...manifest, directory: folder, manifestPath, downloaded: files.length, failed: errors.length, note: '本地备份用于保存原图；上传 Ozon 仍需要 Ozon 可访问的公开 HTTPS 图片地址。' };
}
