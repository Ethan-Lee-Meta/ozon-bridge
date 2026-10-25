import { collectWithSkuFallback } from './collect-flow.mjs';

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
    const output = await chrome.scripting.executeScript({ target: { tabId }, func: collectProductPage });
    const source = output[0]?.result;
    if (!source?.title || !source.images?.length) throw new Error('页面图片/标题未加载完整，请完成登录或规格选择，再点击插件采集。');
    const page = await chrome.tabs.get(tabId);
    await request(`/api/extension/capture/${job.id}`, { lease: job.lease, source, navigation: {requested_url:job.url,page_url:page.url} });
    await chrome.storage.local.remove(key);
    await chrome.storage.local.set({ draft: source });
  } catch (error) {
    await chrome.storage.local.set({ [key]: { ...job, waiting: true } });
    await request(`/api/extension/capture/${job.id}`, { lease: job.lease, message: `请在商品页完成登录/验证，展开详情并核对规格，再点击插件「采集当前商品页」和「发送」。${String(error.message).slice(0,180)}` }).catch(()=>{});
  } finally { inFlight.delete(tabId); }
}
chrome.tabs.onUpdated.addListener((tabId, change) => { if (change.status === 'complete') capture(tabId).catch(()=>{}); });
chrome.tabs.onRemoved.addListener(tabId => { chrome.storage.local.remove(`capture-${tabId}`).catch(()=>{}); });
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='product-bridge-poll')claim();});
chrome.runtime.onInstalled.addListener(()=>{chrome.alarms.create('product-bridge-poll',{periodInMinutes:0.5});claim();});
chrome.runtime.onStartup.addListener(()=>{chrome.alarms.create('product-bridge-poll',{periodInMinutes:0.5});claim();});
chrome.storage.onChanged.addListener(changes=>{if(changes.pairToken)claim();});
chrome.runtime.onMessage.addListener((message,_sender,respond)=>{
  if(message?.type==='check-capture-jobs'){claim().then(respond, error=>respond({ok:false,status:'error',error:String(error?.message||error)}));return true;}
});
chrome.alarms.get('product-bridge-poll').then(alarm=>{if(!alarm)chrome.alarms.create('product-bridge-poll',{periodInMinutes:0.5});});
