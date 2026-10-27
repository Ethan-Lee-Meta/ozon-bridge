// Used from a durable extension tab, not the ephemeral toolbar popup.
// Offer ordinary browser downloads and optional direct file writes.
export function safeExportName(title){
  return (String(title||'product').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_')
    .replace(/[. ]+$/,'').slice(0,60)||'product')+'.pdd-source.json';
}
export function rawSourceExport(record){
  if(!record||typeof record.url!=='string'||!record.title||
     !Array.isArray(record.images)||!Array.isArray(record.specs))
    throw new Error('原始采集资料不完整；请回到商品页重新采集。');
  return JSON.stringify({schema_version:'1.0',kind:'pdd-source',products:[record]},null,2)+'\n';
}
export function saveExportInBrowser(record,{documentRef=globalThis.document,urlApi=globalThis.URL,schedule=globalThis.setTimeout}={}){
  const text=rawSourceExport(record),filename=safeExportName(record.title);
  const blob=new Blob([text],{type:'application/json;charset=utf-8'});
  const url=urlApi.createObjectURL(blob),anchor=documentRef.createElement('a');
  try{
    anchor.href=url;anchor.download=filename;anchor.style.display='none';
    documentRef.body.append(anchor);
    anchor.click();
  }catch(error){urlApi.revokeObjectURL(url);throw error;}
  finally{anchor.remove();}
  schedule(()=>urlApi.revokeObjectURL(url),30000);
  return {filename,bytes:blob.size,method:'browser-download'};
}
export function saveExportWithPicker(record,{picker=globalThis.showSaveFilePicker}={}){
  if(typeof picker!=='function')throw new Error(
    'Chrome 没有提供直接保存 API。请更新浏览器，或停用 IDM Integration Module 后再试；也可将商品直接发送本机工作台。'
  );
  const text=rawSourceExport(record),filename=safeExportName(record.title);
  // This call must be synchronous with the button event.
  const pendingHandle=picker.call(globalThis,{suggestedName:filename,types:[{
    description:'拼多多原始商品 JSON',accept:{'application/json':['.json']}
  }]});
  return Promise.resolve(pendingHandle).then(async handle=>{
    if(typeof handle?.createWritable!=='function')throw Error('浏览器未提供可写入的文件句柄。');
    const blob=new Blob([text],{type:'application/json;charset=utf-8'});
    let writer;
    try {
      writer=await handle.createWritable();
      await writer.write(blob);
      await writer.close();
      return {filename:handle.name||filename,bytes:blob.size};
    }catch(error){
      try{await writer?.abort?.();}catch{}
      throw Error('浏览器直接写入失败：'+(error?.message||'检查目录权限与可用磁盘空间'));
    }
  });
}
