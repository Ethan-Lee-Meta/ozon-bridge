import { collectWithSkuFallback } from './collect-flow.mjs';
import { createDelivery } from './delivery.mjs';

const deliver=createDelivery({storage:chrome.storage.local,tabs:chrome.tabs});

const ORIGIN = 'http://127.0.0.1:47831';
let claiming = false;
async function request(route, body) {
  const { pairToken } = await chrome.storage.local.get('pairToken');
  if (!pairToken) return null;
  const response = await fetch(ORIGIN + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pairToken}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error?.message || value.error || `本机工作台返回 ${response.status}`);
  return value;
}
async function claim() {
  if (claiming) return { ok: true, status: 'busy' };
  claiming = true;
  let job = null;
  try {
    const result = await request('/api/extension/claim', {});
    if (!result) return { ok: false, status: 'unpaired', error: '插件尚未保存配对码，请从商品桥设置页面复制并保存。' };
    if (!result.job) return { ok: true, status: 'idle', message: '已连接本机工作台，当前没有等待领取的采集任务。' };
    job = result.job;
    const tab = await chrome.tabs.create({ url: job.url, active: true });
    await chrome.storage.local.set({ [`capture-${tab.id}`]: { id: job.id, lease: job.lease, url: job.url } });
    await chrome.storage.local.remove('lastCaptureError');
    // The complete event may have preceded storage; inspect once after saving.
    if ((await chrome.tabs.get(tab.id)).status === 'complete') await capture(tab.id);
    return { ok: true, status: 'opened', message: '已在新标签页打开采集任务。' };
  } catch (error) {
    const message = String(error?.message || error).slice(0, 220);
    await chrome.storage.local.set({ lastCaptureError: message }).catch(() => {});
    // After the server leased a task, do not silently leave it "opening" if tabs.create failed.
    if (job) await request(`/api/extension/capture/${job.id}`, { lease: job.lease, message: `浏览器插件领取后无法打开或记录商品页：${message}。请手动打开商品页后用插件采集，或在工作台重新领取。` }).catch(() => {});
    return { ok: false, status: 'error', error: message };
  } finally {
    claiming = false;
  }
}
const inFlight = new Set();
async function capture(tabId) {
  if (inFlight.has(tabId)) return;
  const key = `capture-${tabId}`, job = (await chrome.storage.local.get(key))[key];
  if (!job || job.waiting) return;
  inFlight.add(tabId);
  try {
    // Trigger normal lazy loading, preserving the user's final scroll position.
    await chrome.scripting.executeScript({ target: { tabId }, func: async () => {
      const old = scrollY;
      for (let i=0;i<14;i++) { window.scrollTo(0, Math.min(document.documentElement.scrollHeight, (i+1)*innerHeight)); await new Promise(resolve=>setTimeout(resolve,180)); }
      window.scrollTo(0,old);
    } });
    const source = await collectWithSkuFallback(tabId);
    if (!source?.title || !source.images?.length) throw new Error('页面图片/标题未加载完整，请完成登录或规格选择，再点击插件采集。');
    await deliver({source,tabId});
  } catch (error) {
    await chrome.storage.local.set({ [key]: { ...job, waiting: true } });
    await request(`/api/extension/capture/${job.id}`, { lease: job.lease, message: `请在商品页完成登录/验证，展开详情并核对规格，再点击插件「采集当前商品页」和「发送」。${String(error.message).slice(0,180)}` }).catch(()=>{});
  } finally { inFlight.delete(tabId); }
}
async function captureSkusFromCurrentTab(tabId) {
  const source=await collectWithSkuFallback(tabId);
  if(!source.variant_groups?.length)return {ok:false,error:'未发现真实规格选项。请在商品页面展开颜色/尺寸/套餐弹层，再直接点击网页中的绿色采集按钮；如果仍失败，请截取弹层图片用于适配。'};
  await chrome.storage.local.set({draft:source});
  const {pairToken}=await chrome.storage.local.get('pairToken');
  if(!pairToken)return {ok:true,message:`已读出 ${source.variant_groups.length} 组规格并保存在插件中，但未设置工作台配对码。打开插件保存配对码后点击“发送到本机工作台”。`};
  if(!source.images?.length)return {ok:true,message:`已读取 ${source.variant_groups.length} 组真实规格并保存到插件，但当前页缺少商品主图。请打开插件检查资料，再发送到工作台，避免覆盖原商品图片。`};
  const receipt=await deliver({source,tabId});
  const number=receipt.productNo;
  return {ok:true,message:`成功读取 ${source.variant_groups.length} 组真实规格，已同步到商品桥${number?`商品 #${String(number).padStart(4,'0')}`:''}${receipt.restored?'（已恢复到工作区）':''}。请回到工作台点击“选择多个销售规格”。`};
}

chrome.tabs.onUpdated.addListener((tabId, change) => { if (change.status === 'complete') capture(tabId).catch(()=>{}); });
chrome.tabs.onRemoved.addListener(tabId => { chrome.storage.local.remove(`capture-${tabId}`).catch(()=>{}); });
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='product-bridge-poll')claim();});
chrome.runtime.onInstalled.addListener(()=>{chrome.alarms.create('product-bridge-poll',{periodInMinutes:0.5});claim();});
chrome.runtime.onStartup.addListener(()=>{chrome.alarms.create('product-bridge-poll',{periodInMinutes:0.5});claim();});
chrome.storage.onChanged.addListener(changes=>{if(changes.pairToken)claim();});
chrome.runtime.onMessage.addListener((message,_sender,respond)=>{
  if(message?.type==='send-to-workbench'){
    if(_sender?.url!==chrome.runtime.getURL('popup.html')||!Number.isSafeInteger(message.tabId)){
      respond({ok:false,error:'请通过采集插件弹窗发送当前商品。'});return;
    }
    deliver({source:message.source,token:message.token,tabId:message.tabId})
      .then(receipt=>respond({ok:true,receipt}),error=>respond({ok:false,error:String(error?.message||error)}));
    return true;
  }
  if(message?.type==='check-capture-jobs'){claim().then(respond, error=>respond({ok:false,status:'error',error:String(error?.message||error)}));return true;}
  if(message?.type==='capture-pdd-sku-from-page'){
    const tabId=_sender?.tab?.id;
    if(!Number.isSafeInteger(tabId)){respond({ok:false,error:'请在拼多多商品页内点击采集按钮。'});return;}
    captureSkusFromCurrentTab(tabId).then(respond,error=>respond({ok:false,error:'同步工作台失败：'+String(error?.message||error).slice(0,260)}));
    return true;
  }
});
chrome.alarms.get('product-bridge-poll').then(alarm=>{if(!alarm)chrome.alarms.create('product-bridge-poll',{periodInMinutes:0.5});});
