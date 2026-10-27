import { collectWithSkuFallback } from './collect-flow.mjs';
import { installInPageSkuButton } from './page-button.mjs';
import { sendToWorkbench,LOCAL_WORKBENCH } from './send-flow.mjs';

const $ = id => document.getElementById(id);
let source = null;
let busy = false;
const setStatus = (message, type = '') => { $('status').textContent = message; $('status').className = `status ${type}`; };
const setBusy = value => { busy = value; for (const id of ['capture', 'send', 'download']) $(id).disabled = value; };
const clean = (value, limit) => String(value ?? '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, limit);

function updateImageCount() {
  const selected = $('images').querySelectorAll('input:checked').length;
  $('image-count').textContent = `${selected} / ${source?.images.length || 0} 张图片`;
}

function render(result) {
  source = result;
  $('preview').hidden = false;
  $('title').value = result.title;
  $('price').value = result.price;
  $('description').value = result.description;
  $('specs').value = result.specs.join('\n');
  $('source-link').textContent = result.url;
  $('source-link').href = result.url;
  const groups=result.variant_groups||[];
  $('variant-summary').textContent=groups.length
    ? `已读取 ${groups.length} 组可选规格：${groups.map(g=>g.name+'（'+g.values.length+'项）').join('、')}。发送到工作台后，可像在拼多多一样点击选款。`
    : '尚未读取可选规格。请先在拼多多商品页打开选择规格弹层，再重新点击采集；不要凭标题手填颜色或款式。';
  $('images').replaceChildren();
  for (const [index, url] of result.images.entries()) {
    const label = document.createElement('label');
    label.className = 'image-card';
    label.title = `图片 ${index + 1}：${url}`;
    const img = document.createElement('img');
    img.src = url;
    img.alt = `商品图片 ${index + 1}`;
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      const message = document.createElement('span');
      message.className = 'image-error'; message.textContent = '预览加载失败，上传前请核实';
      label.insertBefore(message, input);
    }, { once: true });
    const input = document.createElement('input');
    input.type = 'checkbox'; input.checked = true; input.value = String(index); input.setAttribute('aria-label', `选用图片 ${index + 1}`);
    input.addEventListener('change', updateImageCount);
    label.append(img, input); $('images').append(label);
  }
  $('warnings').replaceChildren(...result.warnings.map(message => { const li = document.createElement('li'); li.textContent = message; return li; }));
  updateImageCount();
}

function currentRecord() {
  if (!source) throw new Error('请先采集一个商品。');
  const title = clean($('title').value, 300);
  if (!title) { $('title').focus(); throw new Error('请先填写商品标题。'); }
  const selected = [...$('images').querySelectorAll('input:checked')].map(input => source.images[Number(input.value)]);
  return { ...source, title, description: clean($('description').value, 12000), price: clean($('price').value, 100), specs: [...new Set($('specs').value.split('\n').map(value => clean(value, 500)).filter(Boolean))].slice(0, 80), images: selected };
}

$('capture').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true); setStatus('正在读取当前商品页…');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('没有找到当前标签页。');
    const result = await collectWithSkuFallback(tab.id);
    if (!result?.url) throw new Error('未能读取页面。请确认商品页已加载，并在页面内手动完成登录或验证。');
    render(result);
    $('open-workbench').hidden = true;
    // Persist the current preview only in this browser, so popup closure does not lose it.
    await chrome.storage.local.set({ draft: result });
    setStatus(`已采集 ${result.images.length} 张候选图片。检查标题与图片后，下载或发送资料。`, 'success');
  } catch (error) {
    setStatus(error.message?.includes('Cannot access') || error.message?.includes('cannot be scripted') ? '无法读取这个页面。请打开拼多多商品详情页，再点击扩展图标。' : error.message || '采集失败，请刷新商品页后重试。', 'error');
  } finally { setBusy(false); }
});

$('install-page-capture').addEventListener('click',async()=>{
  try {
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    if(!tab?.id)throw new Error('没有找到拼多多商品页。');
    await chrome.scripting.executeScript({target:{tabId:tab.id},func:installInPageSkuButton});
    // The popup closes so that PDD's SKU sheet can remain open while the
    // user presses the button inside that same tab.
    window.close();
  } catch(error){setStatus(error.message||'无法显示采集按钮，请检查商品页与扩展权限。','error');}
});

$('select-all').addEventListener('click', () => { $('images').querySelectorAll('input').forEach(input => { input.checked = true; }); updateImageCount(); });
$('select-none').addEventListener('click', () => { $('images').querySelectorAll('input').forEach(input => { input.checked = false; }); updateImageCount(); });

$('download').addEventListener('click', async () => {
  if(busy)return;
  let record;
  try{record=currentRecord();}catch(error){setStatus(error.message||'请先采集商品。','error');return;}
  setBusy(true);
  try{
    const id=crypto.randomUUID(),key='nativeExport_'+id;
    await chrome.storage.local.set({draft:record,[key]:{record,createdAt:Date.now()}});
    // Toolbar popups are destroyed on focus changes. Opening Save As here can
    // abort the write. A normal extension tab persists through the file picker.
    await chrome.tabs.create({url:chrome.runtime.getURL('export.html?job='+id)});
    setStatus('已打开独立保存页面。请在新标签页点击“选择位置并保存 JSON”，不会启动 IDM。','success');
  }catch(error){setStatus('打开原生保存页失败：'+(error?.message||'请检查扩展权限'),'error');}
  finally{setBusy(false);}
});

$('send').addEventListener('click', async () => {
  if (busy) return;
  let record;
  try { record = currentRecord(); } catch (error) { setStatus(error.message, 'error'); return; }
  const token = $('token').value.trim();
  if (!token) { $('settings').open = true; $('token').focus(); setStatus('请先粘贴本机工作台中的采集配对码。也可以直接下载资料包。', 'error'); return; }
  setBusy(true); setStatus('正在发送并核对商品保存回执…');
  $('open-workbench').hidden = true;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const taskKey = `capture-${activeTab?.id}`;
    const task = (await chrome.storage.local.get(taskKey))[taskKey];
    const receipt = await sendToWorkbench({source:record,token,task,pageUrl:activeTab?.url||record.url});
    await chrome.storage.local.set({
      pairToken:token,draft:record,
      lastSendReceipt:{goodsId:receipt.goodsId,productId:receipt.productId,
        productNo:receipt.productNo,savedAt:new Date().toISOString()},
      lastSendStatus:{status:'saved',goodsId:receipt.goodsId,savedAt:new Date().toISOString(),
        productNo:receipt.productNo,productId:receipt.productId,archived:receipt.archived}
    });
    if (task && (receipt.usedTask||receipt.recovered)) await chrome.storage.local.remove(taskKey);
    $('pair-state').textContent = '已保存配对码';
    const number=receipt.productNo?`商品 #${String(receipt.productNo).padStart(4,'0')}`:'商品 ID '+receipt.productId.slice(0,8);
    setStatus('本机工作台已确认保存：'+number+'（goods_id='+receipt.goodsId+'）'+
      (receipt.duplicate?'；已有相同来源，未创建重复商品。':'。')+
      (receipt.archived?' 该商品已移出工作区，请在下方“已移出工作区”中恢复。':'')+
      (receipt.note?' '+receipt.note:'')+
      ' 点击下方“打开工作台核对”，系统会刷新商品列表。','success');
    $('open-workbench').hidden = false;
  } catch (error) {
    const message=String(error?.message||'发送未确认成功，请检查工作台并重试。').slice(0,360);
    try {
      const id=new URL(record.url).searchParams.get('goods_id')||null;
      await chrome.storage.local.set({lastSendStatus:{status:'failed',goodsId:id,savedAt:new Date().toISOString(),message}});
    } catch {}
    setStatus(message, 'error');
  } finally { setBusy(false); }
});

$('open-workbench').addEventListener('click',async()=>{
  try { await chrome.tabs.create({url:LOCAL_WORKBENCH+'/#workspace',active:true});window.close(); }
  catch(error) { setStatus('无法打开本机工作台：'+(error?.message||'请手动打开 http://127.0.0.1:47831'),'error'); }
});

$('save-token').addEventListener('click', async () => {
  try { const token = $('token').value.trim(); await chrome.storage.local.set({ pairToken: token }); $('pair-state').textContent = token ? '已保存配对码' : '未配对'; setStatus(token ? '配对码已保存在本浏览器。' : '已清除配对码。', 'success'); } catch { setStatus('配对码保存失败，请重试。', 'error'); }
});

try {
  const claimStatus = await chrome.runtime.sendMessage({ type: 'check-capture-jobs' }).catch(error => ({ ok: false, error: error?.message || '插件后台未能启动' }));
  const { pairToken, draft, lastCaptureError, lastSendStatus } = await chrome.storage.local.get(['pairToken', 'draft', 'lastCaptureError', 'lastSendStatus']);
  if (pairToken) { $('token').value = pairToken; $('pair-state').textContent = '已保存配对码'; }
  if (draft?.url && Array.isArray(draft.images) && Array.isArray(draft.specs) && Array.isArray(draft.warnings)) { render(draft); setStatus('已恢复上次采集记录。可以重新采集当前页，或继续下载 / 发送。'); }
  // The extension popup can close when the user changes tabs. Keep the
  // last local acknowledgment or failure visible on the next popup open.
  const draftGoodsId=(()=>{try{return new URL(draft?.url).searchParams.get('goods_id');}catch{return null;}})();
  if(draftGoodsId&&lastSendStatus?.goodsId===draftGoodsId){
    if(lastSendStatus.status==='saved'&&lastSendStatus.productId){
      const number=lastSendStatus.productNo?'商品 #'+String(lastSendStatus.productNo).padStart(4,'0'):
        '商品 ID '+lastSendStatus.productId.slice(0,8);
      setStatus('上次发送已收到工作台保存回执：'+number+
        (lastSendStatus.archived?'（商品已移出工作区，可恢复）':'')+'。点击下方按钮打开工作台核对。','success');
      $('open-workbench').hidden=false;
    }else if(lastSendStatus.status==='failed')setStatus('上次发送未成功：'+String(lastSendStatus.message||'请重新发送。').slice(0,260),'error');
  }
  if (claimStatus?.ok === false) {
    $('settings').open = true;
    setStatus(`自动领取失败：${claimStatus.error || lastCaptureError || '请检查配对码和本机服务'}。重新核对配对码，或在商品页手动采集发送。`, 'error');
  } else if (claimStatus?.status === 'opened') setStatus('已自动打开采集任务。请切换到新标签页，登录并确认规格；必要时手动采集发送。', 'success');
  else if (!draft && claimStatus?.status === 'idle') setStatus('已连接工作台，当前没有等待的任务。可返回工作台创建任务，或在此手动采集。','success');
} catch { setStatus('浏览器存储暂不可用，仍可采集并下载资料包。', 'error'); }
