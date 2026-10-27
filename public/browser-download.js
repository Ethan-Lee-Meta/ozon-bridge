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
const downloadModeKey='product-bridge-download-mode';
export function getDownloadMode(storage) {
  try{return (storage??globalThis.localStorage)?.getItem(downloadModeKey)==='direct'?'direct':'browser';}catch{return 'browser';}
}
export function setDownloadMode(mode,storage=globalThis.localStorage) {
  if(!['browser','direct'].includes(mode))throw new Error('未知的文件保存方式。');
  storage?.setItem(downloadModeKey,mode);
}
// Normal browser downloads work without File System Access (Firefox, Safari,
// embedded browsers). Direct disk writes remain an explicit opt-in for IDM.
export function beginBrowserSave(filename,{mode=getDownloadMode(),...options}={}) {
  return mode==='direct'?beginNativeSave(filename,options):null;
}
// Chrome/Edge File System Access writes directly to a user-approved file.
// Unlike <a download> and blob: downloads, this never raises a browser
// download event that IDM extensions can intercept. showSaveFilePicker MUST
// be invoked synchronously in the original click event, before any await.
// Capture rejection here immediately, to avoid unhandledrejection while the
// caller is still waiting for an unrelated HTTP preparation task.
export function beginNativeSave(filename,{picker=globalThis.showSaveFilePicker,allowLegacy=false}={}) {
  if(typeof picker!=='function'){
    if(allowLegacy)return null;
    // Never silently downgrade to the anchor download path: that's precisely
    // how an installed IDM integration re-intercepts ZIP and JSON exports.
    return Promise.resolve({error:new Error(
      '浏览器当前不支持直接保存文件。请升级 Chrome/Edge，或暂时关闭 IDM Integration Module 后重试；已阻止可能被 IDM 接管的旧式下载。'
    )});
  }
  const options={suggestedName:cleanDownloadFilename(filename||'download')};
  try {
    return Promise.resolve(picker.call(globalThis,options)).then(
      handle=>({handle}),error=>({error})
    );
  }catch(error){return Promise.resolve({error});}
}
export async function resolveNativeSave(attempt) {
  if(attempt==null)return null; // Unsupported browser: legacy fallback.
  const item=await attempt;
  if(item?.error)throw item.error;
  if(!item?.handle||typeof item.handle.createWritable!=='function')
    throw new Error('浏览器没有提供可写入的本机文件句柄，请重新选择保存位置。');
  return item.handle;
}
export function isSaveCancelled(error) {
  return error?.name==='AbortError';
}
export async function saveBrowserFile(blob,filename,{nativeSave,documentRef,urlApi,schedule}={}) {
  if(!(blob instanceof Blob))throw new Error('文件内容无效。');
  const handle=await resolveNativeSave(nativeSave);
  if(!handle)return saveBrowserBlob(blob,filename,{documentRef,urlApi,schedule});
  if(blob.size===0)throw new Error('文件内容为空，未写入硬盘。');
  let writer;
  try{
    writer=await handle.createWritable();
    await writer.write(blob);
    await writer.close();
    return {filename:cleanDownloadFilename(handle.name||filename),bytes:blob.size,method:'file-system-access'};
  }catch(error){
    try{await writer?.abort?.();}catch{}
    throw new Error('浏览器直接保存文件失败：'+(error?.message||'检查保存目录权限和磁盘空间'));
  }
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
  return {filename:name,bytes:blob.size,method:'browser-download'};
}

// Wait for the specific preparation task, including partial OCR results. A
// failed task must never be presented as a successfully downloaded package.
export async function waitForPreparationTask(taskId,{readWorkflow,onProgress=()=>{},delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),maxPolls=900}={}) {
  if(!taskId)throw new Error('服务未返回整理任务，请刷新后重试。');
  for(let count=0;count<maxPolls;count++){
    const workflow=await readWorkflow();
    const task=workflow.tasks?.find(item=>item.id===taskId);
    await onProgress(task,workflow);
    if(task?.status==='failed')throw new Error(task.error||task.message||'资料整理失败，请查看操作记录。');
    if(['completed','needs_attention'].includes(task?.status))return task;
    await delay(1000);
  }
  throw new Error('资料仍在整理，请查看操作记录，完成后点击“下载 ZIP”保存。');
}
export async function downloadLocalFile(path,{filename,nativeSave,fetchImpl=globalThis.fetch,documentRef,urlApi,schedule}={}) {
  const localPath=localDownloadPath(path);
  // Cancelled Save As -> no network request, no created/partial package.
  const handle=await resolveNativeSave(nativeSave);
  const response=await fetchImpl(localPath,{credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Bridge-Download':'browser'}});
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
  return saveBrowserFile(blob,filename||header||fallback,{nativeSave:handle?Promise.resolve({handle}):null,documentRef,urlApi,schedule});
}
