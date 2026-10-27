import {saveExportWithPicker,saveExportInBrowser} from './native-export.mjs';

const title=document.getElementById('product-title');
const info=document.getElementById('product-info');
const button=document.getElementById('save');
const downloadButton=document.getElementById('download');
const status=document.getElementById('status');
const id=new URL(location.href).searchParams.get('job');
const key=/^[a-f0-9-]{36}$/i.test(id||'')?'nativeExport_'+id:null;
let record=null;

if(!key){
  status.textContent='此保存页面缺少有效的采集任务，请重新点击采集插件中的“下载资料包”。';
  title.textContent='未找到导出任务';
}else{
  try{
    const pending=(await chrome.storage.local.get(key))[key];
    if(!pending||!pending.record||!Number.isFinite(pending.createdAt)||
      Date.now()-pending.createdAt>60*60*1000||pending.createdAt>Date.now()+10000)
      throw Error('采集记录已过期或不存在。请在拼多多商品页重新采集。');
    record=pending.record;
    title.textContent=record.title;
    info.textContent='图片地址 '+(record.images?.length||0)+' 张 · 来源 '+(record.url||'未知')+
      ' · 实际选项以采集记录为准，不自动推断可售 SKU。';
    button.disabled=false;
    downloadButton.disabled=false;
    status.textContent='请选择浏览器下载，或选择位置直接保存 JSON。';
  }catch(error){title.textContent='无法读取商品资料';status.textContent=error.message;}
}
downloadButton.addEventListener('click',()=>{
  if(!record)return;
  try{
    const result=saveExportInBrowser(record);
    status.textContent='已交给浏览器下载：'+result.filename+'（'+result.bytes+' 字节）。请检查浏览器下载列表。';
    // Keep the record available for retry: a browser download event cannot
    // tell us whether the user eventually accepted or cancelled the download.
  }catch(error){status.textContent='下载失败：'+error.message;}
});
button.addEventListener('click',async()=>{
  if(!record)return;
  button.disabled=true;status.textContent='请选择保存路径；不会触发下载管理器。';
  try{
    // saveExportWithPicker synchronously opens native Save As before any await.
    const result=await saveExportWithPicker(record);
    await chrome.storage.local.remove(key);
    status.textContent='已直接保存：'+result.filename+'（'+result.bytes+' 字节）。无需使用 IDM。';
  }catch(error){
    status.textContent=error?.name==='AbortError'?
      '已取消保存。原始采集记录仍可在本页重新保存。':
      '保存失败：'+(error?.message||'请检查 Chrome 权限和磁盘空间');
  }finally{button.disabled=false;}
});
