// Workbench file downloads stay inside the user's browser. HTTP links are
// fetched as data and only temporary blob: URLs reach the save click, so
// ordinary URL-based external download interceptors receive no /api/ URL.
export function localDownloadPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/api/') || value.startsWith('//') ||
      /[\\\u0000-\u001f]/.test(value)) throw new Error('只允许下载本机商品桥的 /api/ 文件。');
  const parsed = new URL(value, 'http://127.0.0.1');
  if (parsed.origin !== 'http://127.0.0.1' || !parsed.pathname.startsWith('/api/') || parsed.username || parsed.password)
    throw new Error('下载地址不是本机商品桥文件。');
  return parsed.pathname + parsed.search;
}
export function cleanDownloadFilename(value) {
  const plain=String(value||'').replace(/[/\\]+/g,'_').replace(/[<>:"|?*\u0000-\u001f\u007f]/g,'_').trim().replace(/[. ]+$/,'');
  if (!plain || plain==='.' || plain==='..') return 'download';
  return plain.slice(0,180);
}
export function filenameFromContentDisposition(header) {
  if (typeof header !== 'string') return '';
  const encoded=header.match(/(?:^|;)\s*filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (encoded) {
    try { return cleanDownloadFilename(decodeURIComponent(encoded[1].trim().replace(/^"|"$/g,''))); } catch {}
  }
  const basic=header.match(/(?:^|;)\s*filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  return basic?cleanDownloadFilename((basic[1]||basic[2]).trim()):'';
}
export function saveBrowserBlob(blob,filename,{documentRef=globalThis.document,urlApi=globalThis.URL,schedule=globalThis.setTimeout}={}) {
  if (!(blob instanceof Blob)) throw new Error('浏览器下载内容不是有效文件。');
  if (!documentRef?.body || !urlApi?.createObjectURL || !urlApi?.revokeObjectURL) throw new Error('当前浏览器不支持本机文件保存。');
  const name=cleanDownloadFilename(filename||'download');
  const objectUrl=urlApi.createObjectURL(blob);
  try {
    const anchor=documentRef.createElement('a');
    anchor.href=objectUrl;
    anchor.download=name;
    anchor.style.display='none';
    documentRef.body.append(anchor);
    try {anchor.click();} finally {anchor.remove();}
  } catch(error) {
    urlApi.revokeObjectURL(objectUrl);
    throw error;
  }
  // Do not revoke immediately: Chrome/Edge may still be preparing the save.
  schedule(()=>urlApi.revokeObjectURL(objectUrl),30000);
  return {filename:name,bytes:blob.size};
}
export async function downloadLocalFile(path,{filename,fetchImpl=globalThis.fetch,documentRef,urlApi,schedule}={}) {
  const localPath=localDownloadPath(path);
  const response=await fetchImpl(localPath,{credentials:'same-origin',cache:'no-store',redirect:'error'});
  if(!response?.ok) {
    let message=`文件下载失败（HTTP ${response?.status||'网络错误'}）。`;
    if(response?.headers?.get('content-type')?.includes('application/json')){
      try{
        const error=await response.json();
        const detail=error?.error?.message||error?.error||error?.message;
        if(typeof detail==='string')message=detail.slice(0,300);
      }catch{}
    }
    throw new Error(message);
  }
  const blob=await response.blob();
  if(!blob.size)throw new Error('文件内容为空，已取消下载，请检查本机服务。');
  // A proxy/old server may send HTML or JSON with HTTP 200 instead of a ZIP.
  // Do not save that error document under a .zip filename and claim success.
  if(new URL(localPath,'http://127.0.0.1').pathname.endsWith('/source-package')){
    const magic=new Uint8Array(await blob.slice(0,4).arrayBuffer());
    if(magic.length<4||magic[0]!==80||magic[1]!==75||
      !((magic[2]===3&&magic[3]===4)||(magic[2]===5&&magic[3]===6)))
      throw new Error('资料下载接口没有返回有效的 ZIP 文件（可能是服务错误页），已阻止保存伪 ZIP。');
  }
  const header=filenameFromContentDisposition(response.headers?.get('content-disposition'));
  const fallback=decodeURIComponent(new URL(localPath,'http://127.0.0.1').pathname.split('/').at(-1)||'download');
  return saveBrowserBlob(blob,filename||header||fallback,{documentRef,urlApi,schedule});
}
