import { renderWorkbench, renderPromptPanel, renderMediaSettings, installWorkbench, productLabel, renderActivity } from './workbench.js';
import { downloadLocalFile, saveBrowserFile, beginBrowserSave, resolveNativeSave, isSaveCancelled, getDownloadMode, setDownloadMode, waitForPreparationTask } from './browser-download.js';
let workflowState = {};
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const lines = value => String(value || '').split(/\r?\n/).map(item => item.trim()).filter(Boolean);
const json = value => JSON.stringify(value, null, 2);
const safeUrl = value => { try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''; } catch { return ''; } };
const dateLabel = value => { if (!value) return '—'; const date = new Date(value); return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', {month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false}); };
const statusLabels = {collected:'待内容转换', converted:'已转换 · 待检查', submitting:'正在提交', submitted:'已提交 · 待回执', imported:'Ozon 导入成功', error:'需要处理', unknown:'状态待确认'};
let state = {products:[], batches:[], jobs:[], settings:{}, csrfToken:''};
let view = 'workspace';
let filter = 'all';
let query = '';
let selected = new Set();
let importKind = 'source';
let importProductId = null;
let editingId = null;
let supplementalEditor = null;
let review = null;
let categories = [];
let categoryQuery = '';
let categorySelection = {description_category_id:'', type_id:''};
let attributesResult = null;
let valuesResult = null;
let connectionResult = null;
let listingContextEditor = null;
let listingContextRequest = 0;
let fullCodexPrompt = null;
let materialsRequest = 0;

function sellerUiVerified(product) {
  return product.status === 'imported' && product.publicationMethod === 'seller_ui' && product.manualPublication?.status === 'verified';
}

const verificationLabels = {pending:'待核实', verified:'已记录核实', blocked:'核实不通过'};
const listingRules = [
  ['真实无品牌字典', '拼多多来源页标注何种品牌都不自动继承到 Ozon。Ozon 品牌属性选择当前类目真实“Нет бренда/Без бренда”字典值，不要求实物或包装无品牌证明。兼容车型和设备品牌可在有证据时用于适配说明。'],
  ['面向真实的俄罗斯市场', '发布文案使用俄语。核实商品在俄罗斯市场实际存在和适用，保留真实证据链接、来源与核验时间；不把中文商品名称直译当成核实。'],
  ['汽车配件逐项核对适配', '核实中国与俄罗斯共同存在的车型及俄语当地名称，逐项记录品牌、车型、代际、起止年款、车身和改款。确认实物适配，不能只按外观或中文标题推定。普通商品不强制车型。'],
  ['清理全部发布图片与文案', '无水印、无车牌（包括空白牌框，先移除）、无店铺或其他平台信息、无竞品品牌标识。兼容品牌可在俄语适配说明中准确表达，不作为商品品牌或装饰性标识。每张最终发布图都要审核。'],
  ['只写可以兑现的承诺', '不承诺发货或到货时效、包邮、无理由退货，不写无法兑现的售后、质保或其他服务承诺。删除宣传承诺不免除依法及平台规则应履行的消费者权益。'],
  ['采购追溯只在本机工作台', '中国采购来源链接与中文搜索词供你采购和复查。按 Seller offer_id、Ozon SKU 和任务回执对应中国来源，一键打开来源或复制采购词；采购信息不进入发布文案。未知 SKU 保持待取得。'],
];

function rulesBanner() {
  return `<aside class="russia-rule-banner" aria-label="俄罗斯上架固定规则"><div><span class="rules-version">v1.3 · 俄罗斯上架规则</span><strong>真实无品牌字典 · 俄语与市场核实 · 汽车适配有证据 · 图片清理 · 不作履约承诺</strong><p>兼容品牌和俄罗斯车型可具体说明；车牌与空白牌框先移除。采购链接与中文搜索词仅供本机追溯。</p></div><button class="button secondary small" data-view="rules">查看完整规则与追溯 →</button></aside>`;
}

function procurement(product) {
  const record = (product.localListingContext || product.listingContext)?.procurement || {};
  return {source_urls:[...new Set([product.source?.url, ...(record.source_urls || [])].filter(safeUrl))], search_terms:record.search_terms || []};
}

function productOffer(product) {
  if (product.draft?.offer_id || product.sellerOfferId) return product.draft?.offer_id || product.sellerOfferId;
  const job = [...state.jobs].reverse().find(job => job.productIds?.includes(product.id));
  const index = job?.productIds?.indexOf(product.id);
  return job?.offers?.[index] || '';
}

function renderProcurement(product, compact = false) {
  const record = procurement(product);
  return `<div class="procurement-trace ${compact?'compact':''}"><div class="trace-links">${record.source_urls.length?record.source_urls.map((url,index)=>`<a href="${esc(safeUrl(url))}" target="_blank" rel="noopener noreferrer">${index?'补充采购来源 '+(index+1):'打开中国采购来源'} ↗</a>`).join(''):'<span class="trace-pending">采购来源待补充</span>'}</div><div class="trace-search"><span>${record.search_terms.length?esc(record.search_terms.join('；')):'中文采购搜索词待补充'}</span><button type="button" class="row-link" data-action="copy-procurement" data-id="${esc(product.id)}" ${record.search_terms.length?'':'disabled'}>复制搜索词</button></div>${compact?'':'<p class="form-help">采购链接与搜索词仅在本机和转换输入中保留，不进入 Ozon 发布文案。</p>'}</div>`;
}

function renderMarketplaceIds(product) {
  const offer = productOffer(product);
  const reference = product.ozonReference || {};
  const sku = product.ozonSku || reference.sku;
  const internalId = product.ozonProductId || reference.product_id;
  return `<dl class="marketplace-ids"><div><dt>Seller offer</dt><dd>${offer?esc(offer):'<span class="trace-pending">待填写</span>'}</dd></div><div><dt>Ozon SKU</dt><dd>${sku?`${esc(sku)}${product.ozonSku?'':'<small>本机人工核对记录</small>'}`:'<span class="trace-pending">待取得真实 SKU</span>'}</dd></div>${internalId?`<div><dt>Ozon 内部 ID</dt><dd>${esc(internalId)}</dd></div>`:''}<div><dt>发布回执</dt><dd>${sellerUiVerified(product)?'后台发布，无 API 任务':product.publicationMethod==='seller_ui'&&product.manualPublication?.status==='unknown'?'<span class="trace-pending">后台操作结果待核对 · 防止重复发布</span>':product.taskId?esc(product.taskId):'<span class="trace-pending">尚无回执任务</span>'}</dd></div>${safeUrl(reference.product_url)?`<div><dt>核对链接</dt><dd><a href="${esc(safeUrl(reference.product_url))}" target="_blank" rel="noopener noreferrer">打开 Ozon 商品 ↗</a></dd></div>`:''}</dl>`;
}

function contextBadge(product) {
  const context = product.localListingContext || product.listingContext;
  const pending = context?.market?.status !== 'verified' || !context.market.checked_at || !context.market.evidence?.length || (context.product_type === 'automotive' && (context.fitment?.status !== 'verified' || !context.fitment.checked_at || !context.fitment.evidence?.length));
  const blocked = context?.market?.status === 'blocked' || context?.fitment?.status === 'blocked';
  const local = product.status === 'imported' && product.localListingContext;
  return `<div class="review-status-line"><span class="badge ${blocked?'error':'collected'}">${blocked?'市场 / 适配核实不通过':pending?'俄罗斯市场 / 适配待核实':'市场 / 适配证据已记录 · 待校验'}</span>${local?'<small class="trace-local-note">本机补充记录 · 未更新历史上架内容</small>':''}</div>`;
}

function renderContextSummary(product) {
  const context = product.localListingContext || product.listingContext;
  if (!context) return '<p class="form-help">尚未记录采购搜索词、俄罗斯市场与适用性依据。</p>';
  const vehicle = car => car ? [car.brand,car.model,car.generation,car.year_from?`${car.year_from}–${car.year_to || '持续 / 未定'}`:'年款待核实',car.body,car.facelift].filter(Boolean).join(' · ') : '待记录';
  const sources = context.market?.evidence || [];
  return `<dl class="context-summary"><div><dt>商品类型</dt><dd>${context.product_type==='automotive'?'汽车配件':'普通商品'}</dd></div>${context.product_type==='automotive'?`<div><dt>中国采购车型</dt><dd>${esc(vehicle(context.fitment?.cn))}</dd></div><div><dt>俄罗斯发布车型</dt><dd>${esc(vehicle(context.fitment?.ru))}</dd></div>`:''}<div><dt>俄罗斯市场核查</dt><dd>${esc(verificationLabels[context.market?.status] || '待核实')} · ${esc(dateLabel(context.market?.checked_at))}</dd></div><div><dt>市场证据</dt><dd>${sources.length?sources.map((source,index)=>safeUrl(source)?`<a href="${esc(safeUrl(source))}" target="_blank" rel="noopener noreferrer">来源 ${index+1} ↗</a>`:`<span>${esc(source)}</span>`).join('；'):'待补充'}</dd></div></dl>`;
}

function localDateTime(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0,16);
}

function verificationFields(prefix, record = {}) {
  return `<div class="form-grid"><label>核实状态<select name="${prefix}_status">${Object.entries(verificationLabels).map(([value,label])=>`<option value="${value}" ${(record.status || 'pending')===value?'selected':''}>${label}</option>`).join('')}</select></label><label>实际核验时间<input name="${prefix}_checked_at" type="datetime-local" value="${esc(localDateTime(record.checked_at))}"><span class="form-help">按实际核验时间填写；系统不会自动认定已核实。</span></label><label class="full">真实证据 URL（每行一个）<textarea name="${prefix}_evidence" rows="3" maxlength="30000" placeholder="https://…&#10;请提供实际查询的俄罗斯市场页面、厂家适配资料等">${esc((record.evidence || []).join('\n'))}</textarea></label></div>`;
}

function vehicleFields(region, vehicle = {}) {
  const field = (key,label,placeholder='')=>`<label>${label}<input name="${region}_${key}" maxlength="500" value="${esc(vehicle[key])}" placeholder="${esc(placeholder)}"></label>`;
  return `<fieldset class="vehicle-evidence"><legend>${region==='cn'?'中国车型':'俄罗斯车型 · 使用当地俄语名称'}</legend><div class="form-grid">${field('brand','兼容车型品牌')}${field('model','车型名称',region==='ru'?'核实当地实际名称':'中国市场实际名称')}${field('generation','代际 / 车型代号')}<label>起始年款<input name="${region}_year_from" type="number" min="1886" max="${new Date().getFullYear()+2}" value="${esc(vehicle.year_from)}"></label><label>截至年款<input name="${region}_year_to" type="number" min="1886" max="${new Date().getFullYear()+2}" value="${esc(vehicle.year_to)}" placeholder="留空＝持续 / 未定，说明依据"></label>${field('body','车身形式')}${field('facelift','改款 / 改款前后','明确记录，不可凭外观推定')}</div></fieldset>`;
}

async function openListingContext(id) {
  if ($('#product-dialog').open) {
    ensureOtherEditsSaved();
    const previous = state.products.find(item=>item.id===editingId);
    if (previous && supplementalEditor && (String($('#supplemental-description').value) !== String(previous.supplemental?.description || '') || supplementalEditor.images.some(image=>!image.keep || image.content_base64))) throw new Error('补充图文还有未保存的修改，请先保存补充图文，再编辑采购与市场记录。');
  }
  const product = state.products.find(item=>item.id===id);
  if (!product) throw new Error('商品不存在，请刷新。');
  if (['submitting','submitted','unknown'].includes(product.status)) throw new Error('请先核对未完成的 Ozon 任务回执，再修改采购与市场记录。');
  const request = ++listingContextRequest;
  listingContextEditor = null;
  $('#save-listing-context').disabled = true;
  $('#listing-context-fields').innerHTML = '<div class="initial-loading"><span class="spinner"></span>读取本机采购与核实记录…</div>';
  $('#listing-context-dialog').showModal();
  try {
    const context = await api(`/api/products/${encodeURIComponent(id)}/listing-context`,undefined,'GET');
    if (!$('#listing-context-dialog').open || request !== listingContextRequest) return;
    listingContextEditor = context;
    const reference = context.ozon_reference || {};
    $('#listing-context-fields').innerHTML = `<p class="section-description">${esc(title(product))} · ${esc(id)}<br>这里只保存真实采购、市场和适配依据。选择“已记录核实”不等于通过发布检查。</p><div class="notice ${product.status==='imported'?'blue':'warning'}">${product.status==='imported'?'这件商品已导入 Ozon。本次只更新本机追溯记录，保留历史导入和回执；不会重新提交商品。':'保存采购或适用性信息后，需要重新打包转换；旧 draft 与内容审核会失效。此操作只写本机，不会提交 Ozon。'}</div><section class="editor-section"><h3>中国采购来源与搜索词</h3><div class="form-grid"><label class="full">中文采购搜索词（每行一个）<textarea name="procurement_search_terms" rows="3" maxlength="30000" placeholder="适合在中国平台搜索同款的中文名称、规格或车型词">${esc((context.procurement?.search_terms || []).join('\n'))}</textarea></label><label class="full">中国采购来源链接（每行一个）<textarea name="procurement_source_urls" rows="3" maxlength="30000" placeholder="https://…">${esc((context.procurement?.source_urls || []).join('\n'))}</textarea><span class="form-help">原始拼多多链接始终保留为主来源。这些链接和搜索词不进入发布文案。</span></label></div></section><section class="editor-section"><h3>俄罗斯市场核实</h3><label class="product-type-field">商品类型<select name="product_type" id="listing-product-type"><option value="generic" ${context.product_type==='automotive'?'':'selected'}>普通商品 · 不强制车型</option><option value="automotive" ${context.product_type==='automotive'?'selected':''}>汽车配件 · 需要中俄车型适配证据</option></select></label>${verificationFields('market',context.market)}<p class="form-help">核实俄罗斯市场实际存在、俄语当地名称与适用性。没有真实证据时保持“待核实”；核实不适用时选择“核实不通过”。</p></section><section class="editor-section" id="fitment-context-section" ${context.product_type==='automotive'?'':'hidden'}><h3>中俄共同车型与实物适配</h3><p class="section-description">兼容品牌允许具体填写。需要同时核实中俄车型、代际、年款、车身和改款与本件实物相符；不能以中文商品标题推定俄罗斯适配。</p>${verificationFields('fitment',context.fitment || {})}<div class="vehicle-grid">${vehicleFields('cn',context.fitment?.cn)}${vehicleFields('ru',context.fitment?.ru)}</div></section><section class="editor-section"><h3>Ozon 身份核对记录 · 可留空</h3><p class="section-description">仅录入你已从真实商品页或卖家后台核对的值。内部商品 ID 不能当作买家 SKU；留空保持未知。</p><div class="form-grid"><label>买家可见 Ozon SKU<input name="ozon_sku" value="${esc(reference.sku)}" inputmode="numeric" placeholder="未核实请留空"></label><label>Ozon 内部商品 ID<input name="ozon_product_id" type="number" min="1" value="${esc(reference.product_id)}" placeholder="不要填入SKU栏"></label><label class="full">Ozon 商品 URL<input name="ozon_product_url" type="url" value="${esc(reference.product_url)}" placeholder="https://www.ozon.ru/product/…"></label><label>实际核对时间<input name="ozon_verified_at" type="datetime-local" value="${esc(localDateTime(reference.verified_at))}"></label><label>真实核对来源<input name="ozon_reference_source" maxlength="2048" value="${esc(reference.source)}" placeholder="实际商品页 / 卖家后台记录"></label></div></section>`;
    $('#save-listing-context').disabled = false;
  } catch (error) {
    if (!$('#listing-context-dialog').open || request !== listingContextRequest) return;
    $('#listing-context-fields').innerHTML = `<div class="notice error">${esc(error.message)}。未读取到当前记录，暂不能保存。请关闭后刷新重试。</div>`;
    throw error;
  }
}

function readListingContext() {
  if (!listingContextEditor) throw new Error('请先读取当前发布上下文。');
  const fields = new FormData($('#listing-context-form'));
  const get = name=>String(fields.get(name) || '').trim();
  const timestamp = name=>{const value=get(name);if(!value)return null;const date=new Date(value);if(Number.isNaN(date.getTime())||date.getTime()>Date.now()+300000)throw new Error('请填写有效且不晚于当前时间的实际核验时间。');return date.toISOString();};
  const checkRecord = prefix=>{const record={status:get(`${prefix}_status`),checked_at:timestamp(`${prefix}_checked_at`),evidence:lines(get(`${prefix}_evidence`))};if(record.status==='verified'&&(!record.checked_at||!record.evidence.some(safeUrl)))throw new Error('选择“已记录核实”时，需要填写真实证据 URL 和实际核验时间。未核实时请保留“待核实”。');return record;};
  const vehicle = region=>Object.fromEntries(['brand','model','generation','year_from','year_to','body','facelift'].map(key=>[key,key.startsWith('year_')?(get(`${region}_${key}`)?Number(get(`${region}_${key}`)):null):get(`${region}_${key}`)]));
  const sourceUrls = lines(get('procurement_source_urls'));
  if (sourceUrls.some(url=>!safeUrl(url))) throw new Error('采购来源必须是完整的 http/https 链接。');
  const sku = get('ozon_sku') || null, productId = get('ozon_product_id')?Number(get('ozon_product_id')):null, productUrl = get('ozon_product_url') || null;
  const reference = {sku,product_id:productId,product_url:productUrl,verified_at:timestamp('ozon_verified_at'),source:get('ozon_reference_source')};
  if ((sku||productId||productUrl)&&(!reference.verified_at||!reference.source)) throw new Error('记录 Ozon SKU、内部 ID 或商品链接时，必须填写实际核对时间和真实来源。');
  if (productUrl) { const url=new URL(productUrl);if(url.protocol!=='https:'||!['ozon.ru','www.ozon.ru'].includes(url.hostname))throw new Error('Ozon 商品链接须为 https://ozon.ru 或 https://www.ozon.ru 的真实页面。'); }
  return {schema_version:'1.0',kind:'product-listing-context',id:listingContextEditor.id,source_hash:listingContextEditor.source_hash,product_type:get('product_type'),procurement:{search_terms:lines(get('procurement_search_terms')),source_urls:sourceUrls},market:checkRecord('market'),fitment:get('product_type')==='automotive'?{...checkRecord('fitment'),cn:vehicle('cn'),ru:vehicle('ru')}:null,ozon_reference:reference};
}

async function api(path, body, method = 'POST') {
  const response = await fetch(path, {method, credentials:'same-origin', cache:'no-store', headers:{'Content-Type':'application/json', 'X-App-Token':state.csrfToken}, ...(body !== undefined ? {body:JSON.stringify(body)} : {})});
  const text = await response.text();
  let result;
  try { result = text ? JSON.parse(text) : {}; } catch { throw new Error(response.ok ? '服务返回了无法识别的数据。' : `请求失败（${response.status}），请检查本机服务。`); }
  if (!response.ok || result.ok === false) {
    const error = result.error;
    throw new Error(typeof error === 'string' ? error : error?.message || result.message || `请求失败（${response.status}）`);
  }
  return result;
}

async function loadFullPrompt() {
  const content = $('#codex-prompt-preview');
  if (!content) return;
  try {
    {
      const response = await fetch('/api/codex-guide/prompt', {credentials:'same-origin',cache:'no-store'});
      if (!response.ok) throw new Error('详细提示词读取失败，请重试。');
      fullCodexPrompt = await response.text();
    }
    if (content.isConnected) content.textContent = fullCodexPrompt;
  } catch (error) {
    if (content.isConnected) content.textContent = error.message;
  }
}

async function prepareSourcePackage(id, button) {
  if(button?.disabled)return;
  const filename=id+'.source-package.zip',nativeSave=beginBrowserSave(filename);
  await busy(button,async()=>{
    await resolveNativeSave(nativeSave);
    const result=await api('/api/products/'+encodeURIComponent(id)+'/prepare',{});
    toast('正在下载原图并整理资料，完成后会自动保存 ZIP；请保持此页面打开。');
    const task=await waitForPreparationTask(result.task?.id,{
      readWorkflow:()=>api('/api/workflow',undefined,'GET'),
      onProgress:async(task,workflow)=>{
        workflowState=workflow;
        const activity=$('.wb-activity');
        if(activity&&!activity.querySelector('details[open]'))activity.outerHTML=renderActivity(workflow);
        if(button?.isConnected)button.textContent=task?.message||'整理资料中…';
      }
    });
    const saved=await downloadLocalFile('/api/products/'+encodeURIComponent(id)+'/source-package',{filename,nativeSave});
    await refresh();
    const evidence=task.output?.evidence;
    const sourcePending=Boolean(evidence&&(evidence.sku?.state!=='recorded'
      ||evidence.ocr?.state!=='records_present'||evidence.sku?.capacity_mapping_issue
      ||evidence.source_brand?.status==='source_mentions_brand'));
    const partial=task.status==='needs_attention'||task.output?.complete===false||sourcePending;
    toast((saved.method==='file-system-access'?'资料 ZIP 已保存。':'资料 ZIP 已交给浏览器下载。')+
      (partial?(task.output?.note||'部分来源规格或 OCR 证据尚未齐全，请检查 manifest.json 和操作记录。'):
        '原图和 OCR 已整理完成，仍需逐项审核 SKU、图片和 Ozon 属性。'),partial?'error':'success');
  },'整理资料中…');
}

async function downloadSourcePackage(id, button) {
  if(button?.disabled)return;
  const filename=id+'.source-package.zip';
  // Direct mode must request Save As during the original user click.
  const nativeSave=beginBrowserSave(filename);
  await busy(button,async()=>{
    // Resolve cancellation before downloading/preparing a potentially large ZIP.
    await resolveNativeSave(nativeSave);
    const result=await api('/api/products/'+encodeURIComponent(id)+'/source-package',{});
    const saved=await downloadLocalFile(result.download_url || '/api/products/'+encodeURIComponent(id)+'/source-package',
      {filename,nativeSave});
    const missing=result.manifest?.missing||[];
    const evidence=result.manifest?.evidence;
    const pending=[];
    if(evidence?.sku?.state&&evidence.sku.state!=='recorded')pending.push('真实 SKU 证据未齐');
    if(evidence?.ocr?.state&&evidence.ocr.state!=='records_present')pending.push('OCR 未齐');
    if(evidence?.sku?.capacity_mapping_issue)pending.push('容量映射缺少证据');
    // Supplier branding is local traceability, not a physical-brand publish gate.
    if(missing.length){
      toast((saved.method==='file-system-access'?'ZIP 已保存':'ZIP 已交给浏览器下载')+'，但还有 '+missing.length+' 个来源文件未备份。首项：'+
        (missing[0]?.reason||'详情见 ZIP/manifest.json')+'；请勿当作完整资料。','error');
    }else if(pending.length){
      toast((saved.method==='file-system-access'?'ZIP 已保存':'ZIP 已交给浏览器下载')+
        '，图片备份完整，但'+pending.join('、')+'。请查看 ZIP/manifest.json 的 evidence，不能直接发布。','error');
    }else toast((saved.method==='file-system-access'?'已直接保存到你选择的位置':'已交给浏览器下载')+
      '（'+saved.bytes+' 字节），图片/来源证据仍需人工审核，不能视为已上架。','success');
  },'准备资料包…');
}

async function openMaterials(id) {
  const request = ++materialsRequest;
  $('#materials-body').innerHTML = '<div class="initial-loading"><span class="spinner"></span>读取商品图文资料…</div>';
  if (!$('#materials-dialog').open) $('#materials-dialog').showModal();
  const record = await api(`/api/products/${encodeURIComponent(id)}/materials`,undefined,'GET');
  if (request !== materialsRequest || !$('#materials-dialog').open) return;
  const imageUrl = image => {
    if (typeof image.local_url === 'string' && image.local_url.startsWith('/api/products/')) return image.local_url;
    return safeUrl(image.url);
  };
  const convertedImages = (record.images || []).filter(image => ['converted', 'converted_reference'].includes(image.origin));
  const sourceImages = (record.images || []).filter(image => !['converted', 'converted_reference'].includes(image.origin));
  const renderImages = images => images.map(image=>`<figure>${imageUrl(image)?`<a href="${esc(imageUrl(image))}" target="_blank" rel="noopener noreferrer"><img src="${esc(imageUrl(image))}" alt="${esc(image.filename || '商品参考图片')}" loading="lazy" referrerpolicy="no-referrer"></a>`:'<div class="notice warning">图片未备份或无法预览</div>'}<figcaption>${esc(image.filename || '')}<br>${esc({source:'来源图',supplemental:'补充图',converted:'转换图',converted_reference:'转换图'}[image.origin] || image.origin || '')} · ${esc(image.status || '状态未记录')}<br><code>${esc(image.sha256 || '无文件摘要')}</code>${image.local_url?`<br><a href="${esc(image.local_url)}?download=1" download="${esc(image.filename||'product-image')}">下载这张图片 ↓</a>`:''}</figcaption></figure>`).join('') || '<p class="section-description">暂未记录图片。</p>';
  const draft = record.conversion?.draft || record.conversion;
  const convertedPreview = draft ? `<section class="editor-section" id="converted-preview"><h3>俄语转换结果 · ${convertedImages.length} 张成品图</h3><div class="notice warning">${record.content_review?.publish_ready ? '内容审核已记录，仍须通过软件上架检查。' : '已导入本机，尚不可直接上架。请处理商品卡片中的待补事项。'}</div><h4>${esc(draft.name)}</h4><p class="materials-text">${esc(draft.description)}</p><div class="materials-images">${renderImages(convertedImages)}</div></section>` : '';
  const textRecords = record.image_text?.records || [];
  $('#materials-body').innerHTML = `<p class="section-description">${esc(productLabel(state.products.find(p=>p.id===id)))} · 当前来源摘要 <code>${esc(record.source_hash)}</code></p><div class="actions"><button type="button" class="button primary small" data-action="download-source-package" data-id="${esc(id)}">一键下载完整资料包 ZIP</button><a class="button secondary small" href="/api/products/${encodeURIComponent(id)}/source-package.json" download>下载同格式 JSON 资料</a></div>${convertedPreview}<section class="editor-section"><h3>采集文字与规格</h3><h4>${esc(record.source?.title || '未命名商品')}</h4><p class="materials-text">${esc(record.source?.description || '未采集文字介绍')}</p><ul>${(record.source?.specs || []).map(spec=>`<li>${esc(spec)}</li>`).join('')}</ul><p class="form-help">来源价格：${esc(record.source?.price || '未记录')}。采购链接仅作本机追溯，不进入销售文案。</p></section>${record.supplemental?.description?`<section class="editor-section"><h3>补充介绍</h3><p class="materials-text">${esc(record.supplemental.description)}</p></section>`:''}<section class="editor-section"><h3>来源与补充图片</h3>${record.manifest?.missing?.length?`<div class="notice warning">${record.manifest.missing.length} 张图缺失：${esc(record.manifest.missing.map(i=>i.reason).join('；'))}</div>`:''}<div class="materials-images">${renderImages(sourceImages)}</div></section><section class="editor-section"><h3>图片文字识别与校正</h3><div class="notice blue">支持本机 OCR 与 Codex 视觉复核。点击商品卡片的“识别图片文字”运行本机引擎；原始识别不等于已经校正或发布审核通过。原始识别文本仅供核对；需过滤平台、店铺、品牌及无法兑现的宣传后再生成销售文案。</div>${textRecords.length?textRecords.map(item=>`<article class="image-text-record"><p class="form-help">${esc(item.image_sha256 || '')} · ${esc(item.language || '')} · ${esc(item.method || '')} · ${esc(dateLabel(item.checked_at))}</p><label>原始识别文字<pre class="materials-text">${esc(item.raw_text || '未记录')}</pre></label><label>校正后文字<pre class="materials-text">${esc(item.corrected_text || '未记录')}</pre></label>${item.findings?.length?`<div class="notice warning">${esc(item.findings.join('；'))}</div>`:''}</article>`).join(''):'<p class="section-description">待识别。将完整资料包交给 Codex，输出 product-image-text 记录后即可在此查看。</p>'}</section>${record.conversion?`<details class="materials-details"><summary>查看俄语转换内容 JSON</summary><pre class="json-result">${esc(json(record.conversion))}</pre></details>`:''}${record.notes?`<details class="materials-details"><summary>查看转换依据与复核记录</summary><pre class="materials-text">${esc(typeof record.notes==='string'?record.notes:json(record.notes))}</pre></details>`:''}`;
}

let refreshSerial=0;
async function refresh(renderNow = true) {
  const serial=++refreshSerial;
  // The core inventory is the only critical dependency for first paint.
  // /api/workflow probes external OCR/Codex and must not block the workspace.
  const response=await fetch('/api/state',{
    cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(12000)
  });
  if(!response.ok)throw new Error('无法连接本机服务（'+response.status+'）');
  const data=await response.json();
  if(serial!==refreshSerial)return state;
  state={...state,...data,products:data.products||[],batches:data.batches||[],
    jobs:data.jobs||[],settings:data.settings||{}};
  selected=new Set([...selected].filter(id=>state.products.some(product=>product.id===id&&!product.archivedFromWorkbench)));
  $('#connection').textContent='本机服务已连接'+(state.settings.port?' · '+state.settings.port:'');
  $('#connection').classList.remove('failed');
  $('#nav-count').textContent=state.products.filter(product=>!product.archivedFromWorkbench).length;
  if(renderNow)render();
  // Nonessential capabilities load after the actual product UI is visible.
  // An unresponsive CLI check or failed optional API cannot strand the user
  // at "正在打开本机工作台…". Avoid redraw while forms are being edited.
  void fetch('/api/workflow',{
    cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(12000)
  }).then(async workflowResponse=>{
    if(!workflowResponse.ok)throw Error('附加能力状态暂时不可用（'+workflowResponse.status+'）');
    return workflowResponse.json();
  }).then(workflow=>{
    if(serial!==refreshSerial)return;
    workflowState=workflow;
    const idle=!document.activeElement||document.activeElement===document.body||
      document.activeElement===document.documentElement;
    if(renderNow&&idle&&!document.querySelector('dialog[open]'))render();
  }).catch(error=>{
    console.warn('OCR/Codex/采集状态检查未完成，商品工作台仍可使用：',error?.message||error);
  });
  return state;
}

function toast(message, type = '') {
  const element = document.createElement('div');
  element.className = `toast ${type}`;
  element.textContent = message;
  $('#toasts').append(element);
  setTimeout(() => element.remove(), type === 'error' ? 9000 : 5000);
}

async function busy(button, action, label = '处理中…') {
  if (button?.disabled) return;
  const original = button?.innerHTML;
  if (button) { button.disabled = true; button.textContent = label; }
  try { return await action(); }
  catch (error) { if(isSaveCancelled(error))toast('已取消保存，没有修改商品数据。');else toast(error.message || '操作未完成，请重试。', 'error'); return undefined; }
  finally { if (button?.isConnected) { button.disabled = false; button.innerHTML = original; } }
}

async function copy(value, message = '已复制') {
  try {
    await navigator.clipboard.writeText(String(value));
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = String(value); textarea.style.position = 'fixed'; textarea.style.opacity = '0';
    document.body.append(textarea); textarea.select();
    const success = document.execCommand('copy'); textarea.remove();
    if (!success) throw new Error('自动复制不可用，请选中文本手动复制。');
  }
  toast(message, 'success');
}

async function downloadJson(value, filename,{nativeSave=beginBrowserSave(filename)}={}) {
  try{
    const saved=await saveBrowserFile(new Blob([json(value)], {type:'application/json;charset=utf-8'}),
      filename,{nativeSave});
    toast(saved.method==='file-system-access'?'JSON 文件已保存。':'JSON 已交给浏览器下载。','success');
    return saved;
  }catch(error){
    if(isSaveCancelled(error)){toast('已取消保存，没有生成文件。');return null;}
    toast(error?.message||'JSON 保存失败','error');
    return null;
  }
}

function badge(product) { return `<span class="badge ${esc(product.status || 'unknown')}">${esc(sellerUiVerified(product)?'后台发布已核验':statusLabels[product.status] || product.status || '状态待确认')}</span>`; }
function contentReviewBadge(product) {
  if (!product.draft) return '';
  const record = product.contentReview;
  const ready = record?.publish_ready === true && record.source_hash === product.sourceHash;
  const currentPolicy = (record?.brand?.mode === 'omit_brand' || record?.brand?.product_unbranded === true) && Boolean(record.brand.evidence?.trim()) && record.market && record.fitment && record.images?.every(image=>image.license_plate === false && image.return_promise === false);
  const label = product.status==='imported' && !currentPolicy ? '历史导入 · 待按新版规则复核' : ready ? product.status==='imported'?'发布审核已归档':['submitted','submitting','unknown'].includes(product.status)?'审核记录随任务保存':'内容审核已记录 · 待实时校验' : record?'内容审核未就绪':'待内容审核';
  return `<div class="review-status-line"><span class="badge ${ready?'converted':record?'error':'collected'}">${label}</span></div>`;
}
function title(product) { return product.draft?.name || product.draft?.title || product.source?.title || '未命名商品'; }
function thumb(product, extra = '') {
  const image = safeUrl(product.draft?.images?.[0] || product.source?.images?.[0]);
  return image ? `<img class="thumb ${extra}" src="${esc(image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="thumb placeholder ${extra}" aria-hidden="true">▧</span>`;
}
function heading(eyebrow, name, description, actions = '') {
  return `<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${name}</h1><p>${description}</p></div><div class="heading-actions">${actions}</div></div>`;
}
function workflow() {
  return `<div class="workflow" aria-label="商品处理流程"><div class="workflow-step"><span class="step-no">01</span><div><div class="step-title">采集商品资料</div><div class="step-caption">浏览器插件 / JSON 导入</div></div><span class="step-arrow">→</span></div><div class="workflow-step"><span class="step-no">02</span><div><div class="step-title">交给 Codex 转换</div><div class="step-caption">俄语文案 / 类目与属性</div></div><span class="step-arrow">→</span></div><div class="workflow-step"><span class="step-no">03</span><div><div class="step-title">检查后提交 Ozon</div><div class="step-caption">Seller API / 追踪导入结果</div></div></div></div>`;
}

function render() {
  const labels = {workspace:'商品工作台', codex:'Codex 内容转换', rules:'俄罗斯规则与采购追溯', settings:'Ozon 与采集设置', help:'使用指南'};
  $('#breadcrumb').textContent = labels[view];
  $$('.nav-item').forEach(button => { const active = button.dataset.view === view; button.classList.toggle('active', active); button.setAttribute('aria-current', active ? 'page' : 'false'); });
  $('#app').innerHTML = (['workspace','rules'].includes(view) ? '' : rulesBanner()) + ({workspace:renderWorkspace, codex:renderCodex, rules:renderRules, settings:renderSettings, help:renderHelp})[view]();
  if (view === 'codex') $('#app').insertAdjacentHTML('afterbegin', renderPromptPanel(workflowState));
  if (view === 'settings') $('#app').insertAdjacentHTML('beforeend', renderMediaSettings(workflowState));
  $('#app').setAttribute('aria-busy', 'false');
  bindForms();
  if (view === 'codex') loadFullPrompt();
}

function renderWorkspace() {
  return renderWorkbench(state, workflowState) + `<details class="wb-advanced"><summary>批量操作与高级商品列表</summary><div id="product-region">${renderProductRegion()}</div></details>` + renderJobs();
}

function filteredProducts() {
    return state.products.filter(product => !product.archivedFromWorkbench && (filter === 'all' || (filter === 'submitted' ? ['submitted','imported'].includes(product.status) : product.status === filter)) && (!query || `${title(product)} ${product.source?.title || ''} ${productLabel(product)} ${product.id} ${productOffer(product)} ${product.ozonSku || product.ozonReference?.sku || ''} ${product.ozonProductId || product.ozonReference?.product_id || ''} ${procurement(product).search_terms.join(' ')}`.toLowerCase().includes(query.toLowerCase())));
}

function renderProductRegion() {
  const products = filteredProducts();
  const allSelected = products.length > 0 && products.every(product => selected.has(product.id));
  const selectionBar = `<div class="selection-bar"><label class="select-all"><input id="select-all" type="checkbox" ${allSelected?'checked':''} ${products.length?'':'disabled'}>全选当前列表</label><span>已选择 <strong>${selected.size}</strong> 款</span><div class="actions"><button class="button secondary small" data-action="export-source" ${selected.size?'':'disabled'}>下载采集包</button><button class="button secondary small" data-action="make-batch" ${selected.size?'':'disabled'}>↗ 打包给 Codex</button><button class="button primary small" data-action="validate" ${selected.size?'':'disabled'}>检查并提交 Ozon</button></div></div>`;
  if (!products.length) return selectionBar + (state.products.length ? `<div class="empty-state"><div class="empty-icon">⌕</div><h3>没有符合条件的商品</h3><p>更换筛选状态，或用其他关键词搜索。</p><button class="button secondary" data-action="clear-filter">显示全部商品</button></div>` : `<div class="empty-state"><div class="empty-icon">▧</div><h3>你的第一件跨境商品，从这里开始</h3><p>安装浏览器插件后，在拼多多商品页点击采集。也可以手动录入，或导入已有的商品 JSON 资料。</p><div class="actions"><button class="button primary" data-action="go-settings">设置采集插件 →</button><button class="button secondary" data-action="import-source">导入已有资料</button></div></div>`);
  return `${selectionBar}<table class="product-table"><thead><tr><th><span class="visually-hidden">选择</span></th><th>商品与中国采购来源</th><th>处理 / 核实状态</th><th>货号与 Ozon 回执</th><th>操作</th></tr></thead><tbody>${products.map(product => `<tr><td><input type="checkbox" data-select="${esc(product.id)}" aria-label="选择 ${esc(title(product))}" ${selected.has(product.id)?'checked':''}></td><td><div class="product-cell">${thumb(product)}<div><span class="wb-product-number">${esc(productLabel(product))}</span><button class="product-title" data-action="edit" data-id="${esc(product.id)}">${esc(title(product))}</button><div class="product-meta"><span>${esc(product.id)}</span><span>${product.source?.images?.length || 0} 张来源图片</span>${product.supplemental?.images?.length?`<span>${product.supplemental.images.length} 张补充图</span>`:''}${product.sample?'<span class="sample-tag">示例</span>':''}</div>${renderProcurement(product,true)}</div></div></td><td>${badge(product)}${contentReviewBadge(product)}${contextBadge(product)}<span class="muted small">${esc(dateLabel(product.updatedAt || product.createdAt))}</span></td><td>${renderMarketplaceIds(product)}</td><td><div class="row-actions"><button class="row-link" data-action="edit" data-id="${esc(product.id)}">查看商品</button><button class="row-link" data-action="listing-context" data-id="${esc(product.id)}">采购 / 市场证据</button><button class="row-link" data-action="download-source-package" data-id="${esc(product.id)}">下载完整资料包</button><button class="row-link" data-action="view-materials" data-id="${esc(product.id)}">资料 / 图片文字</button><button class="row-link" data-action="images" data-id="${esc(product.id)}">备份图片</button></div></td></tr>`).join('')}</tbody></table>`;
}

function updateProductRegion() { const region = $('#product-region'); if (region) region.innerHTML = renderProductRegion(); }

function renderRules() {
  return `${heading('RUSSIA LISTING RULES · v1.2', '俄罗斯上架规则与采购追溯', '固定规则在转换、内容审核和提交检查中持续生效。未核实的信息保持待核实。', '<button class="button secondary" data-action="go-workspace">返回商品工作台 →</button>')}
  <div class="notice blue rules-scope"><strong>下列是本店长期执行的要求。</strong>其中车牌与空白牌框清理、Ozon 无品牌属性与字典选择、不写履约宣传等要求按本店规则执行；不能据此认定它们都是 Ozon 对所有商家的统一禁令。</div><div class="rules-grid">${listingRules.map(([name,description],index)=>`<article class="rule-card"><span class="step-no">${String(index+1).padStart(2,'0')}</span><h2>${name}</h2><p>${description}</p></article>`).join('')}</div>
  <section class="panel rules-official"><div class="panel-heading"><h2>官方规则核查与适用范围</h2><a class="button secondary small" href="/api/codex-guide/rules" download>下载详细核查记录</a></div><div class="panel-content"><p class="section-description">2026-10-17 已通过真实浏览器读取 Ozon Global 图片要求（中国商家地区、俄语）。当前已核实的图片条款：</p><ul><li>纵向 3:4；JPEG / JPG / PNG / HEIC / WebP，单张不超过 10 MB。</li><li>1 张主图、最多 29 张附图；商品及所选套装须与名称、描述一致。</li><li>主图及附图均不得有水印、价格或折扣、联系方式、站外链接及行动号召；使用其他卖家图片须取得许可。</li></ul><p class="section-description">商品信息、品牌文件与特殊类目条款尚未完整核实，保持待复查。已读取正文没有明确车牌或空白牌框的统一禁令；本店仍按固定要求移除整个牌照区。实时类目、品牌字典和店铺后台提示仍需逐件核对。</p><div class="official-rule-links"><a href="https://global-help.ozon.com/products/requirements/media/image-requirements" target="_blank" rel="noopener noreferrer">Ozon 图片要求（已读取）↗</a><a href="https://docs.ozon.ru/global/products/requirements/product-info/" target="_blank" rel="noopener noreferrer">Ozon 商品信息要求 ↗</a><a href="https://docs.ozon.ru/global/products/documents/brand/" target="_blank" rel="noopener noreferrer">Ozon 品牌文件 ↗</a></div><div class="notice warning">无品牌并不豁免适用类目的合规文件要求。品牌文件、销售准入和商品真实性要求应按当前类目与店铺条件区分；不能简单认定所有品牌商品都必须事前申请。删除退货宣传也不免除应履行的消费者权益。</div></div></section><section class="panel trace-panel"><div class="panel-heading"><h2>Ozon ↔ 中国采购对应表 <span class="count-pill">${state.products.length}</span></h2><span class="muted small">本机采购信息 · 不进入发布文案</span></div><div class="panel-content"><p class="section-description">Seller offer 是卖家货号；Ozon 内部商品 ID 与买家可见 SKU 分开记录。没有取得真实 SKU 时保持待取得，任务受理与正式上架也需分别核对。</p>${state.products.length?`<div class="trace-register">${state.products.map(product=>`<article class="trace-record"><div class="trace-record-heading"><div><h3>${esc(title(product))}</h3><span class="muted small">${esc(product.id)}</span></div>${badge(product)}</div><div class="trace-record-body"><div>${renderProcurement(product)}${contextBadge(product)}${renderContextSummary(product)}</div>${renderMarketplaceIds(product)}</div><button class="button secondary small" data-action="listing-context" data-id="${esc(product.id)}">编辑采购词、市场与车型证据 →</button></article>`).join('')}</div>`:'<div class="notice">录入商品后，这里会显示每件商品的中国来源、中文采购搜索词、Ozon 货号、SKU 与任务回执。</div>'}</div></section>`;
}

function renderJobs() {
  if (!state.jobs.length) return '';
  const jobLabels = {submitting:'正在提交',submitted:'已受理，等待处理回执',completed:'导入处理完成',error:'存在导入错误',unknown:'响应未确认，请到卖家后台核对后处理'};
  return `<section class="panel" style="margin-top:23px"><div class="panel-heading"><h2>Ozon 导入任务 <span class="count-pill">${state.jobs.length}</span></h2><span class="muted small">任务受理后，点击查询获取最新回执</span></div><div class="panel-content">${state.jobs.map(job => `<div class="job-card"><div><strong>任务 ${esc(job.taskId || job.task_id || job.id)}</strong><p>${esc(dateLabel(job.createdAt))} · ${esc(jobLabels[job.status] || job.status || '已提交，等待查询')}</p>${(job.errors || (job.error?[job.error]:[])).map(error=>`<p class="error-text">${esc(typeof error==='string'?error:json(error))}</p>`).join('')}</div><div class="actions">${job.status==='unknown'?`<button class="button secondary small" data-action="attach-job" data-id="${esc(job.id)}">绑定已查到的任务</button><button class="button secondary small" data-action="unlock-job" data-id="${esc(job.id)}">核实未导入后解锁</button>`:''}<button class="button secondary small" data-action="refresh-job" data-id="${esc(job.id)}" ${job.taskId||job.task_id?'':'disabled'}>查询回执</button></div></div>`).join('')}<div class="notice">Ozon 接受任务、商品导入成功和店铺正式上架是不同阶段。请同时关注卖家后台的审核与销售状态。未取得任务编号时，请先按货号核对卖家后台，避免重复提交。</div></div></section>`;
}

function renderCodex() {
  return `${heading('CODEX HANDOFF', '转换内容，交给 Codex', '固定输入与输出格式，每批只传必要的商品资料。', '<button class="button secondary" data-action="import-conversion">导入单独文案 JSON</button><button class="button primary" data-action="import-conversion-bundle">＋ 导入完整转换包</button>')}
  <div class="intro-banner"><div class="banner-icon">↗</div><div><h3>本机资料 + 固定提示词，减少重复消耗</h3><p>在商品工作台选择商品并「打包给 Codex」。把本批短指令发给 Codex，由它完成俄语文案、包装查询/估算与依据记录，再读取结果文件。</p></div><button class="button secondary small" data-action="go-workspace">去选择商品 →</button></div>
  <div class="notice warning content-policy-notice"><strong>发布前必须完成内容审核：</strong>保留货源并清理发布图文中的商品自身品牌；Ozon 品牌属性选择当前类目真实“Нет бренда/Без бренда”字典值；不要求实物或包装无品牌证明，字典缺失或不匹配时阻止上架。清除水印、车牌与空白牌框、竞品品牌标识、店铺／平台信息、发货到货时效及退货宣传承诺；准确保留有依据的适配品牌与俄语当地名称。每张最终发布图都要审核并绑定实际图片摘要；未审图或存在阻塞项时不能发布。补充原图只作转换依据，不会自动成为发布图。</div>
  <div class="split-grid"><section class="panel"><div class="panel-heading"><h2>转换批次 <span class="count-pill">${state.batches.length}</span></h2><a class="small" href="/api/templates/content-review-schema" download>内容审核 Schema ↗</a></div><div class="panel-content">${state.batches.length ? state.batches.map(batch => renderBatch(batch)).join('') : `<div class="empty-state"><div class="empty-icon">↗</div><h3>还没有转换批次</h3><p>先在商品工作台勾选商品，再点击「打包给 Codex」。每批会生成输入资料、提示词和结果文件路径。</p><button class="button primary" data-action="go-workspace">选择商品</button></div>`}</div></section>
  <div class="stack"><section class="panel"><div class="panel-heading"><h2>固定格式 · 文案与完整转换包</h2><a class="small" href="/api/templates/conversion" download>下载结果模板 ↗</a></div><div class="panel-content"><p class="section-description">完整包使用 <code>kind: "ozon-conversion-bundle"</code>，保留 <code>batch_id</code>，每件包含 <code>id、source_hash、draft、images、content_review</code>，可附定价、备注和图片文字。手动导入与命令行共用这一结构；图片摘要必须与真实文件一致。</p><a class="button text small" href="/api/templates/conversion-bundle-schema" download>下载完整转换包 Schema →</a><p class="form-help">下方为兼容的单独文案格式。哈希用于防止旧内容覆盖已修改资料；单独文案不携带图片文件与审核。</p><pre class="schema-example">${esc(json({schema_version:'1.0',kind:'ozon-conversion',batch_id:'本批次 ID',products:[{id:'商品 ID',source_hash:'输入中的 source_hash',draft:{offer_id:'你的货号',name:'俄语商品标题',description:'俄语介绍',price:null,currency_code:'RUB',description_category_id:null,type_id:null,depth:null,width:null,height:null,dimension_unit:'mm',weight:null,weight_unit:'g',images:[],attributes:[],missing_fields:['price','description_category_id','type_id','depth','width','height','weight','category_required_attributes']}}]}))}</pre><div class="notice warning">未决项写入 missing_fields。包装数据可由 Codex 查询或估算并留依据；售价、合同币种和类目需确认。示例中的 RUB 不是合同币种确认。</div></div></section><section class="panel"><div class="panel-heading"><h2>固定 Skill 与详细提示词</h2></div><div class="panel-content"><ol class="instruction-list"><li>同一类目的商品合成一批，共用属性定义。</li><li>仅让 Codex 读取本批文件，缺失信息写入待补充项。</li><li>每件商品生成一版俄语文案，后续只改变化的字段。</li><li>包装依据写入结果 JSON，查询和推导细节保存在 conversion-notes.md。</li><li>采集和本机 OCR 不调用 AI；自动转换调用已安装的 Codex，使用其当前登录与额度。</li></ol><details class="codex-prompt-details"><summary>展开查看完整 Codex 提示词</summary><pre id="codex-prompt-preview" class="codex-prompt-preview">正在读取详细提示词…</pre><button type="button" class="button secondary small" data-action="copy-full-prompt">复制完整提示词</button></details><div class="actions"><a class="button secondary small" href="/api/codex-guide/prompt" download>下载详细提示词</a><a class="button secondary small" href="/api/codex-guide/guide" download>下载交接说明</a></div><p class="form-help">手工操作和 Codex 自动操作共用相同资料包与转换包。完整包包含文案、图片、审核与依据；导入后仍须运行发布检查。图片放在 ZIP 文件中供 Codex 读取，避免把 Base64 内容发到聊天浪费 token。</p><div class="notice">命令行入口：<code>node scripts/bridge-cli.mjs &lt;list|export-source|import-result|validate|publish|status&gt;</code>。先执行 <code>--help</code> 查看参数；发布命令仍需明确确认。</div><button class="button text small" data-action="go-settings">获取 Ozon 类目与属性 →</button></div></section></div></div>`;
}

function renderBatch(batch) {
  return `<article class="batch-card"><div class="batch-top"><h3>${esc(batch.id)}</h3><span class="badge converted">${esc(batch.count ?? batch.productIds?.length ?? batch.ids?.length ?? 0)} 款商品</span></div><div class="batch-path"><span>输入资料</span><code>${esc(batch.inputPath || '—')}</code></div><div class="batch-path"><span>提示词文件</span><code>${esc(batch.promptPath || '—')}</code></div><div class="batch-path"><span>结果写入</span><code>${esc(batch.bundleResultPath || batch.resultPath || '—')}</code></div>${batch.notesPath?`<div class="batch-path"><span>复核记录</span><code>${esc(batch.notesPath)}</code></div>`:''}${batch.skillPath?`<div class="batch-path"><span>固定 Skill</span><code>${esc(batch.skillPath)}</code></div>`:''}<div class="batch-actions"><button data-action="copy-prompt" data-id="${esc(batch.id)}">复制本批提示词</button><a href="/api/batches/${encodeURIComponent(batch.id)}/input" download>下载输入</a><a href="/api/batches/${encodeURIComponent(batch.id)}/prompt" download>下载提示词</a><a href="${batch.bundleResultPath?'/api/templates/conversion-bundle-schema':`/api/batches/${encodeURIComponent(batch.id)}/schema`}" download>结果 JSON Schema</a><button data-action="load-result" data-id="${esc(batch.id)}">读取 Codex 结果 →</button></div></article>`;
}

function renderSettings() {
  return `${heading('CONNECTIONS & PREFERENCES', '连接本机，连接你的店铺', 'Ozon 密钥只保存在当前服务进程内存中；重启后需要重新填写。')}
  <div class="split-grid"><div class="stack"><section class="panel"><div class="panel-heading"><h2>Ozon Seller API</h2><span class="badge ${state.settings.hasApiKey?'imported':'collected'}">${state.settings.hasApiKey?'已配置密钥':'等待配置'}</span></div><div class="panel-content"><form id="settings-form"><div class="form-grid"><label class="full">Client ID<input name="clientId" autocomplete="off" value="${esc(state.settings.clientId || '')}" placeholder="Ozon 卖家后台中的 Client ID"></label><label class="full">API Key<input name="apiKey" type="password" autocomplete="new-password" placeholder="${state.settings.hasApiKey?'已保存，留空继续使用当前密钥':'粘贴 Seller API Key'}"><span class="form-help">在 Ozon 卖家后台创建可管理商品的 Seller API 密钥。密钥不会发送给 Codex。</span></label><label class="full"><input id="allow-estimates" type="checkbox" ${state.settings.allowEstimates!==false?'checked':''}> 允许 Codex 在缺少包装数据时查同款／同类商品并合理估算<span class="form-help">每个估算值须记录 parameter_evidence，包含依据、来源和范围；提交预览会标记估算。只估算物流包装尺寸和毛重。</span></label></div><div class="actions" style="margin-top:21px"><button type="submit" class="button primary">保存连接设置</button><button type="button" class="button secondary" data-action="test-ozon">测试连接</button></div></form>${connectionResult?`<div class="notice ${connectionResult.ok?'success':'error'}" style="margin-top:15px">${esc(connectionResult.message)}${connectionResult.ok?` 一级类目：${esc(connectionResult.count)}`:''}</div>`:''}<div class="notice blue" style="margin-top:20px">提交前可查看完整请求内容，并明确确认上传。销售价格与合同币种需确认，实际库存与仓库设置请在卖家后台核对。</div></div></section>
  <section class="panel"><div class="panel-heading"><h2>文件下载方式</h2></div><div class="panel-content"><label>保存方式<select id="download-mode"><option value="browser" ${getDownloadMode()==='browser'?'selected':''}>浏览器下载（默认）</option><option value="direct" ${getDownloadMode()==='direct'?'selected':''}>选择位置直接保存（Chrome / Edge）</option></select></label><p class="form-help">浏览器下载支持 ZIP、JSON、图片和备份，文件保存在浏览器设置的下载目录。若 IDM 接管下载，可改用直接保存；此模式需要浏览器支持“另存为”接口。设置仅保存在当前浏览器。</p></div></section>
  <section class="panel"><div class="panel-heading"><h2>本机资料备份</h2><a class="button secondary small" href="/api/backup" download>下载记录</a></div><div class="panel-content"><p class="section-description">导出商品与任务记录，不包含密钥、配对码、转换批次文件和图片。完整备份请复制整个数据目录；原图可在商品行点击「备份图片」保存。</p>${state.settings.dataPath?`<label class="field-label">完整数据目录</label><div class="token-field"><code>${esc(state.settings.dataPath)}</code><button class="button secondary small" data-action="copy-data-path">复制</button></div>`:''}</div></section>
  <section class="panel"><div class="panel-heading"><h2>Ozon 属性值查询</h2></div><div class="panel-content"><p class="section-description">字典属性需要使用 Ozon 的属性值 ID。先取得类目与属性定义，再查询对应属性的允许值。</p><form id="values-form"><div class="form-grid"><label>类目 ID<input name="description_category_id" type="number" min="1" required value="${esc(categorySelection.description_category_id)}"></label><label>类型 ID<input name="type_id" type="number" min="1" required value="${esc(categorySelection.type_id)}"></label><label>属性 ID<input name="attribute_id" type="number" min="1" required></label><label>上一页值 ID<input name="last_value_id" type="number" min="0" value="0"></label></div><button class="button secondary" type="submit" style="margin-top:17px">查询属性值</button></form>${valuesResult ? `<pre class="json-result">${esc(json(valuesResult))}</pre><button class="button text small" data-action="copy-values">复制属性值 JSON</button>`:''}</div></section></div>
  <div class="stack"><section class="panel"><div class="panel-heading"><h2>浏览器采集插件</h2><span class="badge imported">仅连接本机</span></div><div class="panel-content"><p class="section-description">配对后可从工作台粘贴链接，让插件打开正常商品页并回传资料；也可手动采集、预览后发送。登录、验证和规格不完整时需在页面处理。</p><label class="field-label">本机地址</label><div class="token-field"><code>${esc(location.origin)}</code><button class="button secondary small" data-action="copy-origin">复制</button></div><label class="field-label">插件配对码</label><div class="token-field"><code>${esc(state.settings.pairToken || '加载中…')}</code><button class="button secondary small" data-action="copy-token">复制</button></div><ol class="instruction-list"><li>Edge 打开 <code>edge://extensions</code>；Chrome 打开 <code>chrome://extensions</code>。</li><li>启用「开发人员模式」，点击「加载解压缩的扩展」。</li><li>选择软件目录中的 <code>extension</code> 文件夹；已安装旧版时点击该扩展的“重新加载”。</li><li>插件固定连接本机 47831 端口，只需填写上方配对码。</li><li>保存配对码后返回工作台刷新，看到“采集浏览器已连接”即可粘贴链接；也可打开商品详情页手动采集发送。</li></ol><div class="notice warning" style="margin-top:17px">配对码相当于本机采集权限，请勿公开分享。无需向本工具提供拼多多密码或登录 Cookie。</div></div></section>
  <section class="panel"><div class="panel-heading"><h2>类目与属性资料</h2><button class="button secondary small" data-action="categories">加载类目</button></div><div class="panel-content"><p class="section-description">使用店铺真实的 Ozon 类目与属性定义，提供给 Codex，减少猜测和重复修改。</p>${categories.length ? `<div class="category-tools"><input id="category-search" type="search" value="${esc(categoryQuery)}" placeholder="搜索类目名称或 ID" aria-label="搜索 Ozon 类目"><span class="muted small">${categories.length} 个类型</span></div><div class="category-list" id="category-list">${renderCategories()}</div>`:''}<form id="attributes-form" style="margin-top:17px"><div class="form-grid"><label>description_category_id<input name="description_category_id" type="number" min="1" required value="${esc(categorySelection.description_category_id)}" placeholder="类目 ID"></label><label>type_id<input name="type_id" type="number" min="1" required value="${esc(categorySelection.type_id)}" placeholder="类型 ID"></label></div><button class="button secondary" type="submit" style="margin-top:17px">查询属性定义</button></form>${attributesResult ? `<pre class="json-result">${esc(json(attributesResult))}</pre><div class="actions"><button class="button text small" data-action="copy-attributes">复制属性 JSON</button><button class="button text small" data-action="download-attributes">下载给 Codex</button></div>`:''}</div></section></div></div>`;
}

function flattenCategories(nodes, path = [], descriptionId = null) {
  const list = [];
  for (const node of Array.isArray(nodes) ? nodes : []) {
    const desc = node.description_category_id || descriptionId;
    const name = node.category_name || node.type_name || node.name || String(node.type_id || desc || '未命名');
    const nextPath = [...path, name];
    if (node.type_id && desc) list.push({description_category_id:desc, type_id:node.type_id, label:nextPath.join(' / ')});
    if (node.children?.length) list.push(...flattenCategories(node.children, nextPath, desc));
  }
  return list;
}

function renderCategories() {
  const matches = categories.map((category,index) => ({...category,index})).filter(category => `${category.label} ${category.description_category_id} ${category.type_id}`.toLowerCase().includes(categoryQuery.toLowerCase()));
  return matches.length ? matches.slice(0,100).map(category => `<button class="category-item" data-action="choose-category" data-index="${category.index}"><strong>${esc(category.label)}</strong><span>类目 ${esc(category.description_category_id)} · 类型 ${esc(category.type_id)}</span></button>`).join('') + (matches.length>100?'<div class="notice">仅展示前 100 项，请输入关键词继续筛选。</div>':'') : '<div class="notice">没有匹配类目，请更换关键词。</div>';
}

function renderHelp() {
  return `${heading('GETTING STARTED · 2.0', '四步完成商品准备与上架', '手动与自动共用资料、校验和操作结果。')}
  <div class="help-grid"><article class="help-card"><span class="step-no">01</span><h3>粘贴链接获取资料</h3><p>先在 Chrome / Edge 重新加载 extension 文件夹并保存配对码。工作台粘贴实际商品详情链接，插件会打开正常页面并回传图片和描述。</p><p>分享短链接先打开后复制商品详情地址。登录、验证或规格不完整时，按实际页面提示处理，再用插件采集发送。</p></article>
  <article class="help-card"><span class="step-no">02</span><h3>查看图文与 OCR，下载 ZIP</h3><p>点击“下载并整理资料”保存原图、运行本机 OCR，并自动下载 ZIP；“查看全部资料”集中显示原文、图片、识别文字和校正记录。</p><p>ZIP 包含实际文件，支持批量下载。缺失清单和识别失败会明确显示；OCR 原文仍需要对照图片校正。</p></article>
  <article class="help-card"><span class="step-no">03</span><h3>交给 Codex，导回完整图文</h3><p>复制本批任务到 Codex，完成后点击“读取 Codex 结果”；也可用“自动转换并导回”调用本机 Codex CLI。文件导入请选择 ozon-conversion-bundle 完整结果包。</p><p>提示词在“Codex 内容转换”页查看和修改，固定清理规则始终生效。自动任务的图像创作、界面检查取决于当前 Codex 可用工具；缺工具时须报告未执行。</p></article>
  <article class="help-card"><span class="step-no">04</span><h3>检查并上架，核验结果</h3><p>先核对俄语文字、每张成品图、真实类目、售价、包装和审核依据。图片需要公开 HTTPS 地址，可在设置页配置自己的存储，再点击“托管转换图片”。</p><p>点击“检查并上架”，缺口解决后确认提交。查询导入回执，再设置实际仓库库存并核验可售状态。任务受理不等于上架，未知结果不自动重传。</p></article></div>
  <section class="panel"><div class="panel-heading"><h2>常见问题</h2></div><div class="panel-content"><div class="faq-item"><h3>下载和上传也会消耗 Codex token 吗？</h3><p>软件直接下载、打包、本机 OCR 和发送 Ozon 请求不调用模型。Codex 决策、阅读工具结果、看图、翻译和生成图片会使用用量；不会按软件下载多少 MB 直接计模型 token。下载 ZIP、JSON、原图和模板使用浏览器本身的保存流程，不会启动迅雷；如果下载管理器扩展仍接管所有浏览器下载，请在浏览器扩展设置中关闭接管。</p></div><div class="faq-item"><h3>自动模式能检查软件吗？</h3><p>每次任务明确要求通过软件查看资料与输出，并记录问题、修正和复测。当前 Codex 没有浏览器工具时必须写明未执行界面检查；可以复制同一任务到有浏览器能力的桌面会话继续。</p></div><div class="faq-item"><h3>哪些内容必须去掉？</h3><p>发布文字和图片均清理商品自身品牌、商家店名、平台、客服联系方式、发货到货时效、运费及退货售后宣传。配件可保留有依据的兼容品牌/型号，Ozon 品牌属性填写真实无品牌字典值，不要求实物或包装品牌核验。</p></div><div class="faq-item"><h3>第一次连接什么？</h3><p>采集需浏览器插件配对；自动转换需 Codex 登录与可用额度；Ozon 提交需在设置页填写 Seller API 凭据。密钥不发到 Codex 聊天。服务重启后需重新填写内存密钥。</p></div></div></section>`;
}

function openImport(kind, productId = null) {
  importKind = kind;
  importProductId = ['content-review','manual-publication'].includes(kind) ? productId : null;
  const product = state.products.find(item => item.id === importProductId);
  const settings = {
    source:{title:'导入采集资料',eyebrow:'IMPORT SOURCE',description:'选择固定格式的采集 JSON。保持 schema_version、kind 和 products 字段。补充本机图片请在商品内使用独立的补充件入口。',href:'/api/templates/source',link:'下载格式模板 ↗'},
    conversion:{title:'导入 Codex 转换结果',eyebrow:'IMPORT CONVERSION',description:'保留批次 ID、商品 ID 与 source_hash。导入新 draft 后，旧内容审核会失效，需要针对当前版本重新审核。',href:'/api/templates/conversion',link:'下载格式模板 ↗'},
    'conversion-bundle':{title:'导入完整 Codex 转换包',eyebrow:'IMPORT CONVERSION BUNDLE',description:'导入 ozon-conversion-bundle：商品 draft、实际图片文件、内容审核、定价依据和图片文字共用固定结构。保留 batch_id、id、source_hash；后端会整体校验，导入不等于发布成功。',href:'/api/templates/conversion-bundle-schema',link:'下载完整转换包 Schema ↗'},
    'manual-publication':{title:'记录已核对的后台发布回执',eyebrow:'RECORD SELLER UI RECEIPT',description:'仅记录在 Ozon 后台实际完成并核对的操作。真实成功需商品 ID、SKU、价格与证据；网络错误或无法确认结果时使用 record_unknown，不能冒填成功或重复发布。记录不会调用 Ozon，也不会生成 API 任务。',href:productId?`/api/products/${encodeURIComponent(productId)}/manual-publication`:'/api/templates/manual-publication-schema',link:productId?'下载当前商品回执模板 ↗':'下载回执 Schema ↗'},
    'content-review':{title:'导入内容审核记录',eyebrow:'IMPORT CONTENT REVIEW',description:'导入 ozon-content-review，保留来源哈希、当前 draft 摘要和每张最终发布图的 URL／SHA-256。导入记录不会自动判定审核通过；发布时仍会重新校验。',href:product?.draft?`/api/products/${encodeURIComponent(product.id)}/content-review-template`:'/api/templates/content-review-schema',link:product?.draft?'下载当前商品待审核模板 ↗':'下载审核 JSON Schema ↗'}
  }[kind];
  if (!settings) return;
  $('#import-kind').value = kind;
  $('#import-title').textContent = settings.title;
  $('#import-eyebrow').textContent = settings.eyebrow;
  $('#import-description').textContent = settings.description;
  $('#import-template-link').href = settings.href;
  $('#import-template-link').textContent = settings.link;
  $('#import-json').value = '';
  $('#json-file').value = '';
  $('#file-name').textContent = '或直接在下方粘贴 JSON 内容';
  $('#import-json').placeholder = ['conversion-bundle','manual-publication'].includes(kind) ? '请按下载的固定格式 Schema 或当前商品模板填写 JSON。' : json(kind === 'source' ? {schema_version:'1.0',kind:'pdd-source',products:[{url:'https://mobile.yangkeduo.com/goods.html?goods_id=...',title:'商品标题',description:'商品介绍',images:[],specs:[],price:''}]} : kind === 'conversion' ? {schema_version:'1.0',kind:'ozon-conversion',batch_id:'批次 ID',products:[{id:'商品 ID',source_hash:'原始哈希',draft:{}}]} : {schema_version:'1.0',kind:'ozon-content-review',products:[{id:product?.id || '商品 ID',source_hash:product?.sourceHash || '当前来源哈希',draft_sha256:'使用当前商品审核模板中的摘要',brand:{mode:'no_brand',attribute_id:null,dictionary_value_id:null,value:'',dictionary_checked_at:null,dictionary_source:'',product_unbranded:null,evidence:''},text:{status:'pending',checked_at:null,removed_claims:[],findings:[]},market:{status:'pending',checked_at:null,context_sha256:'使用当前商品审核模板中的上下文摘要',findings:[]},fitment:{status:'pending',checked_at:null,context_sha256:'使用当前商品审核模板中的上下文摘要',findings:[]},images:[],publish_ready:false,blocking_issues:['Ozon 无品牌字典、文案和逐张图片尚待审核']} ]});
  $('#import-error').hidden = true;
  if (!$('#import-dialog').open) $('#import-dialog').showModal();
}

function validateImport(value) {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('文件顶层必须是 JSON 对象，请使用格式模板。');
  if (value.schema_version !== '1.0') throw new Error('schema_version 必须是 "1.0"，请下载当前版本的格式模板。');
  const expectedKind = {source:'pdd-source',conversion:'ozon-conversion','conversion-bundle':'ozon-conversion-bundle','content-review':'ozon-content-review','manual-publication':'ozon-manual-publication'}[importKind];
  if (value.kind !== expectedKind) throw new Error(`当前需要 kind: "${expectedKind}" 文件，收到的是 ${JSON.stringify(value.kind ?? '未填写')}。请在正确入口导入，或修正文件。`);
  if (importKind === 'manual-publication') {
    if (!value.id || !value.source_hash || !value.draft_sha256 || !['record_unknown','record_verified','verified_not_created'].includes(value.action)) throw new Error('后台回执须保留 id、source_hash、draft_sha256 和规定的 action，请使用当前商品模板。');
    if (importProductId && value.id !== importProductId) throw new Error('回执商品 ID 与当前商品不一致。');
    return;
  }
  if (!Array.isArray(value.products) || !value.products.length || value.products.length > 100) throw new Error('products 必须是包含 1–100 件商品的数组，请拆分较大的批次。');
  if (['conversion','conversion-bundle'].includes(importKind)) {
    if (!value.batch_id || typeof value.batch_id !== 'string') throw new Error('转换结果缺少 batch_id，请保留本批输入的批次 ID。');
    for (const product of value.products) if (!product.id || !product.source_hash || !product.draft || typeof product.draft !== 'object' || Array.isArray(product.draft)) throw new Error('每件转换商品都需要 id、source_hash 和 draft 对象。');
  } else if (importKind === 'content-review') {
    for (const product of value.products) {
      if (!product || typeof product !== 'object' || !product.id || !product.source_hash || !product.draft_sha256 || !product.brand || !product.text || !Array.isArray(product.images) || typeof product.publish_ready !== 'boolean' || !Array.isArray(product.blocking_issues)) throw new Error('审核记录需要 id、source_hash、draft_sha256、brand、text、images、publish_ready 与 blocking_issues，请使用当前商品模板。');
    }
    if (importProductId && !value.products.some(product => product.id === importProductId)) throw new Error('审核文件不包含当前商品，请选择对应商品的文件，或从 Codex 页批量导入。');
  } else for (const product of value.products) if (!product || typeof product !== 'object' || !product.title || !safeUrl(product.url)) throw new Error('每件采集商品都需要 title 和有效的 http/https 来源 url。');
}

function openProduct(id) {
  const product = state.products.find(item => item.id === id);
  if (!product) return toast('没有找到该商品，请刷新重试。', 'error');
  editingId = id;
  const source = product.source || {};
  $('#product-editor').innerHTML = `<div class="editor-meta">${badge(product)}<strong>${esc(productLabel(product))}</strong><span>${esc(product.id)}</span><span>版本 ${esc(product.revision || 1)}</span>${product.sample?'<span class="sample-tag">示例商品</span>':''}${safeUrl(source.url)?`<a href="${esc(safeUrl(source.url))}" target="_blank" rel="noopener noreferrer">打开来源页 ↗</a>`:''}</div>${product.errors?.length?`<div class="notice error">${esc(product.errors.map(error=>typeof error==='string'?error:json(error)).join('\n'))}</div>`:''}${source.warnings?.length?`<div class="notice warning">采集提示：${esc(source.warnings.map(warning=>typeof warning==='string'?warning:json(warning)).join('；'))}</div>`:''}<div class="editor-section"><h3>来源商品资料</h3><div class="form-grid"><label class="full">商品标题<input name="title" required value="${esc(source.title)}"></label><label class="full">来源链接<input name="url" type="url" required value="${esc(source.url)}"></label><label>来源价格（元）<input name="price" value="${esc(source.price)}"></label><label>商品规格<textarea name="specs" rows="3">${esc((source.specs || []).join('\n'))}</textarea></label><label class="full">商品介绍<textarea name="description" rows="4">${esc(source.description)}</textarea></label><label class="full">图片地址（每行一张）<textarea name="images" rows="3">${esc((source.images || []).join('\n'))}</textarea></label></div>${source.images?.length?`<div class="editor-images">${source.images.filter(safeUrl).map(url=>`<img class="thumb" src="${esc(safeUrl(url))}" referrerpolicy="no-referrer" loading="lazy" alt="商品参考图片">`).join('')}</div>`:''}<div class="form-help">修改来源资料后，原批次的 source_hash 会失效。请重新打包给 Codex，保持转换内容与来源一致。</div></div><div class="editor-section"><h3>Ozon 转换内容 · draft JSON</h3><p class="section-description">可直接编辑 Codex 生成的完整 draft。商品事实应有来源；包装数据缺失时可估算并填写 parameter_evidence。Ozon 必填字段将在提交检查时提示。</p><textarea class="code-input" name="draft" rows="15" spellcheck="false" placeholder="还没有转换内容。打包给 Codex 后导入结果。">${product.draft?esc(json(product.draft)):''}</textarea></div>`;
  $('#product-dialog').showModal();
  supplementalEditor = {id:product.id,source_hash:product.sourceHash,images:(product.supplemental?.images||[]).map(image=>({...image,keep:true}))};
  $('#product-editor').insertAdjacentHTML('beforeend', `<section class="editor-section"><h3>补充图片与介绍</h3><p class="section-description">本机参考素材会随批次交给 Codex。原稿不自动成为发布图片；保存补充资料会使旧转换和审核失效。</p><label>补充介绍<textarea id="supplemental-description" rows="5" maxlength="20000">${esc(product.supplemental?.description||'')}</textarea></label><div id="supplemental-images" class="editor-images"></div><label class="file-drop">选择补充图片（PNG / JPEG / WebP）<input id="supplemental-files" type="file" accept="image/png,image/jpeg,image/webp" multiple><span>最多 20 张，每张 10 MB，合计 40 MB</span></label><div class="actions"><button type="button" class="button primary" data-action="save-supplemental">保存补充图文</button><a class="button secondary" href="/api/products/${encodeURIComponent(product.id)}/supplemental" download>下载补充件 JSON</a><label class="button secondary">导入补充件 JSON<input id="supplemental-import" type="file" accept=".json,application/json" hidden></label></div></section><section class="editor-section"><h3>发布内容审核</h3><p>固定规则：实际无品牌、无水印、无车牌及空白牌框、无竞品品牌标识、无店铺或平台信息，不写发货时效、包邮及退货宣传承诺。有依据的适配品牌与俄罗斯当地车型名可以具体写明。</p>${contentReviewBadge(product)}<div class="actions"><button type="button" class="button secondary" data-action="download-content-review" data-id="${esc(product.id)}" ${product.draft?'':'disabled'}>下载审核模板／记录</button><button type="button" class="button secondary" data-action="import-content-review" data-id="${esc(product.id)}">导入审核 JSON</button></div><p class="form-help">模板保持待审。逐张检查最终发布图片并核对真实无品牌字典后，由 Codex 完成审核侧车。导入记录后仍需通过实时校验。</p></section>`);
  $('#product-editor').insertAdjacentHTML('afterbegin', `<section class="editor-section"><h3>采购追溯与俄罗斯适用性</h3><div class="actions"><button type="button" class="button primary small" data-action="download-source-package" data-id="${esc(product.id)}">一键下载完整资料包 ZIP</button><button type="button" class="button secondary small" data-action="view-materials" data-id="${esc(product.id)}">查看资料 / 图片文字</button></div>${renderProcurement(product)}${renderMarketplaceIds(product)}${contextBadge(product)}${renderContextSummary(product)}<div class="actions"><button type="button" class="button secondary" data-action="listing-context" data-id="${esc(product.id)}">编辑采购、市场与车型证据</button><button type="button" class="button secondary" data-action="download-listing-context" data-id="${esc(product.id)}">下载固定格式交接件</button><a class="button text small" href="/api/templates/listing-context-schema" download>下载格式 Schema →</a></div><p class="form-help">API 临时不可用时，可在卖家后台实际创建，再导入固定回执记录。只有核对真实 SKU、价格和证据后才标记“后台发布已核验”；不确定结果会锁定重复发布。</p><div class="actions"><button type="button" class="button text small" data-action="import-manual-publication" data-id="${esc(product.id)}" ${!product.draft||['imported','submitting','submitted'].includes(product.status)?'disabled':''}>导入后台发布回执</button><a class="button text small" href="/api/products/${encodeURIComponent(product.id)}/manual-publication" download>下载后台回执模板 →</a></div></section>`);
  renderSupplementalImages();
  const immutable = ['imported','submitting','submitted','unknown'].includes(product.status);
  const saveButton = $('#product-form button[type="submit"]');
  saveButton.disabled = immutable;
  saveButton.textContent = immutable ? '历史 / 任务资料只读' : '保存修改';
  $('#product-form [data-action="delete-current"]').disabled = immutable;
  if (immutable) {
    $('#product-editor').insertAdjacentHTML('afterbegin', `<div class="notice blue">${product.status==='imported'?'此商品已导入，来源、转换及审核保留为历史只读记录。本机采购与核实记录可以单独补充，不会自动修改 Ozon 线上内容。历史导入不代表符合新增规则，需按当前要求复核。':'存在尚未完成或待核对的任务，资料暂时只读。请先取得并核对回执。'}</div>`);
    $$('#product-editor input, #product-editor textarea').forEach(input=>{if(input.type==='file'||input.type==='checkbox')input.disabled=true;else input.readOnly=true;});
    $$('#product-editor [data-action="save-supplemental"], #product-editor [data-action="import-content-review"]').forEach(button=>button.disabled=true);
    if(product.status!=='imported') $('#product-editor [data-action="listing-context"]').disabled=true;
  }
}

function renderSupplementalImages(){
  const region=$('#supplemental-images');if(!region||!supplementalEditor)return;
  const immutable = ['imported','submitting','submitted','unknown'].includes(state.products.find(product=>product.id===supplementalEditor.id)?.status);
  region.innerHTML=supplementalEditor.images.map((image,index)=>`<label style="display:grid;gap:6px;width:150px"><img class="thumb" style="width:120px;height:120px" src="${esc(image.content_base64?`data:${image.media_type};base64,${image.content_base64}`:`/api/products/${encodeURIComponent(supplementalEditor.id)}/supplemental-image/${image.sha256}`)}" alt="补充参考图"><span><input type="checkbox" data-supplemental-index="${index}" ${image.keep?'checked':''} ${immutable?'disabled':''}> 保留 ${esc(image.filename)}</span></label>`).join('');
}
function supplementalPayload(){
  if(!supplementalEditor)throw Error('请先打开商品。');
  const images=supplementalEditor.images.filter(i=>i.keep);
  if(images.length>20||images.reduce((sum,i)=>sum+i.bytes,0)>40*1024*1024)throw Error('补充图片最多20张，合计40 MB。');
  return {schema_version:'1.0',kind:'product-supplemental',id:supplementalEditor.id,source_hash:supplementalEditor.source_hash,description:$('#supplemental-description').value,images:images.map(i=>({filename:i.filename,...(i.sha256?{sha256:i.sha256}:{}),...(i.content_base64?{content_base64:i.content_base64}:{})}))};
}
function ensureOtherEditsSaved(){
  const p=state.products.find(p=>p.id===editingId),fields=new FormData($('#product-form'));
  if(!p)return;
  for(const key of ['title','url','price','description'])if(String(fields.get(key)||'').trim()!==String(p.source[key]||'').trim())throw Error('来源资料还有未保存的修改，请先点击底部“保存修改”，再保存补充件。');
  for(const key of ['images','specs'])if(json(lines(fields.get(key)))!==json(p.source[key]||[]))throw Error('来源资料还有未保存的修改，请先保存。');
  if(String(fields.get('draft')||'').trim()!==(p.draft?json(p.draft):''))throw Error('转换内容还有未保存的修改，请先保存。');
}
async function saveSupplemental(payload){
  ensureOtherEditsSaved();await api(`/api/products/${encodeURIComponent(editingId)}/supplemental`,payload);
  const id=editingId;$('#product-dialog').close();await refresh();openProduct(id);toast('补充图文已保存。请重新打包给 Codex，旧转换和审核已失效。','success');
}

async function validateForOzon(button) {
  const ids = [...selected];
  if (!ids.length) return;
  await busy(button, async () => {
    const result = await api('/api/ozon/validate', {ids});
    review = {ids, ...result};
    const results = result.results || [];
    const invalid = results.filter(item => !item.valid);
    const sample = ids.some(id => state.products.find(product=>product.id===id)?.sample);
    const allowed = results.length === ids.length && !invalid.length && !sample && Boolean(result.validationToken);
    $('#review-body').innerHTML = `<div class="review-summary"><strong>本次 ${ids.length} 款商品</strong><span class="badge imported">${results.filter(item=>item.valid).length} 款检查通过</span>${invalid.length?`<span class="badge error">${invalid.length} 款需要修改</span>`:''}</div><div class="notice ${allowed?'blue':'warning'}">${sample?'选中内容包含示例商品。示例可以检查，不能上传到真实店铺。':allowed?'点击确认后，将按下方实际 JSON 请求提交到已配置的 Ozon 店铺。请再次确认价格、类目、尺寸重量的估算标记和图片。':'请先修复下方问题，再重新检查。检查通过仅代表本地规则通过，Ozon 仍会进行服务端校验与审核，包装估算会单独显示。'}</div><div class="review-list" style="margin-top:16px">${results.map(item=>`<div class="review-item"><strong>${esc(title(state.products.find(product=>product.id===item.id)||{id:item.id}))}</strong> ${item.valid?'<span class="badge imported">本地检查通过</span>':'<span class="badge error">需要修改</span>'}${(item.errors || []).map(error=>`<div class="error-text">${esc(typeof error==='string'?error:json(error))}</div>`).join('')}${(item.warnings || []).map(warning=>`<div class="warning-text">${esc(typeof warning==='string'?warning:json(warning))}</div>`).join('')}</div>`).join('')}</div><div class="actions"><label class="field-label">实际请求内容（币种需与店铺合同一致）</label><button class="button text small" data-action="download-payload">下载预览 JSON</button></div><pre class="review-payload">${esc(json({items:result.items || []}))}</pre><p class="small muted">提交后会生成任务编号。任务受理不代表商品已正式上架，请继续查询回执并核对卖家后台。</p>`;
    $('#submit-ozon').disabled = !allowed;
    $('#submit-ozon').textContent = allowed ? `确认提交 ${ids.length} 款到 Ozon` : '先修复问题后重新检查';
    $('#review-dialog').showModal();
  }, '检查中…');
}

function bindForms() {
  $('#settings-form')?.addEventListener('submit', event => {
    event.preventDefault(); const form = event.currentTarget; const fields = new FormData(form);
    busy($('button[type=submit]',form), async () => {
      const saved = await api('/api/settings', {clientId:fields.get('clientId').trim(),apiKey:fields.get('apiKey').trim(),allowEstimates:$('#allow-estimates').checked});
      await refresh();
      if (saved.hasApiKey) toast('连接设置已保存。API 密钥仅在本次服务运行期间保留；请测试连接。', 'success');
      else toast('偏好已保存，但 API Key 仍为空，Ozon 连接尚未配置。请粘贴密钥后保存。', 'error');
    });
  });
  $('#attributes-form')?.addEventListener('submit', event => {
    event.preventDefault(); const form = event.currentTarget; const fields = new FormData(form);
    busy($('button[type=submit]',form), async () => { categorySelection = {description_category_id:Number(fields.get('description_category_id')),type_id:Number(fields.get('type_id'))}; const result = await api('/api/ozon/attributes', categorySelection); attributesResult = { ...categorySelection, attributes:result.result }; render(); toast('已取得类目属性定义，可复制给 Codex。', 'success'); }, '查询中…');
  });
  $('#values-form')?.addEventListener('submit', event => {
    event.preventDefault(); const form = event.currentTarget; const fields = new FormData(form);
    busy($('button[type=submit]',form), async () => { const body = Object.fromEntries([...fields].map(([key,value])=>[key,Number(value)])); const result = await api('/api/ozon/attribute-values', {...body,limit:100}); valuesResult = {...body,result:result.result}; render(); toast('已取得属性值。若仍有下一页，请使用返回的最后一个值 ID。','success'); }, '查询中…');
  });
}

document.addEventListener('click', async event => {
  // Fetch local attachments, then save through the chosen browser mechanism.
  const downloadLink=event.target.closest('a[download]');
  if(downloadLink) {
    const href=downloadLink.getAttribute('href');
    if(href?.startsWith('/api/')) {
      event.preventDefault();
      try {
        const pathname=new URL(href,location.origin).pathname;
        const segment=decodeURIComponent(pathname.split('/').at(-1)||'download');
        const extension=/\/codex-guide\/|\/batches\/[^/]+\/prompt$/.test(pathname)?'.md':'.json';
        const name=downloadLink.getAttribute('download')||(segment.includes('.')?segment:segment+extension);
        const nativeSave=beginBrowserSave(name);
        const saved=await downloadLocalFile(href,{filename:downloadLink.getAttribute('download')||undefined,nativeSave});
        toast(saved.method==='file-system-access'?'文件已直接保存到你选择的位置（未调用 IDM）。':
          '文件已交给浏览器下载，请在下载列表核对。','success');
      }catch(error){
        if(isSaveCancelled(error))toast('已取消保存，没有下载文件。');
        else toast(error?.message||'浏览器下载失败。','error');
      }
      return;
    }
  }
  const close = event.target.closest('[data-close]');
  if (close) { document.getElementById(close.dataset.close)?.close(); if(close.dataset.close==='listing-context-dialog'){listingContextEditor=null;listingContextRequest++;} return; }
  const navigation = event.target.closest('[data-view]');
  if (navigation) { view = navigation.dataset.view; location.hash = view; render(); return; }
  const filterButton = event.target.closest('[data-filter]');
  if (filterButton) { filter = filterButton.dataset.filter; render(); return; }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const id = button.dataset.id;
  switch (button.dataset.action) {
    case 'refresh': await busy(button, async()=>{await refresh();toast('工作台已刷新。','success');}, '…'); break;
    case 'export-source': downloadJson({schema_version:'1.0',kind:'pdd-source',products:state.products.filter(p=>selected.has(p.id)).map(p=>p.source)},'products.pdd-source.json');break;
    case 'download-payload': if(review)downloadJson({items:review.items||[]},'ozon-product-import-v3.preview.json');break;
    case 'manual': $('#manual-form').reset(); $('#manual-dialog').showModal(); break;
    case 'import-source': openImport('source'); break;
    case 'import-conversion': openImport('conversion'); break;
    case 'import-conversion-bundle': openImport('conversion-bundle'); break;
    case 'import-manual-publication': $('#product-dialog').close();openImport('manual-publication',id);break;
    case 'download-source-package': await downloadSourcePackage(id,button); break;
    case 'view-materials': await busy(button,()=>openMaterials(id),'读取中…'); break;
    case 'copy-full-prompt': await busy(button,async()=>{await loadFullPrompt();if(fullCodexPrompt===null)throw new Error('提示词尚未读取成功，请刷新后重试。');await copy(fullCodexPrompt,'完整 Codex 提示词已复制。');}); break;
    case 'import-content-review': $('#product-dialog').close();openImport('content-review',id);break;
    case 'download-content-review': {
      const nativeSave=beginBrowserSave('content-review.json');
      await busy(button,async()=>{
        const p=state.products.find(p=>p.id===id);
        if(p?.contentReview)await downloadJson(
          {schema_version:'1.0',kind:'ozon-content-review',products:[p.contentReview]},
          'content-review.json',{nativeSave}
        );
        else{
          const response=await fetch('/api/products/'+encodeURIComponent(id)+'/content-review-template',{cache:'no-store'});
          const value=await response.json();
          if(!response.ok)throw Error(value.error||'模板读取失败');
          await downloadJson(value,'content-review.json',{nativeSave});
        }
      });break;
    }
    case 'save-supplemental': await busy(button,()=>saveSupplemental(supplementalPayload()),'保存中…');break;
    case 'listing-context': await busy(button,()=>openListingContext(id),'读取中…');break;
    case 'download-listing-context': {
      const filename=id+'.listing-context.json',nativeSave=beginBrowserSave(filename);
      await busy(button,async()=>{
        const context=await api('/api/products/'+encodeURIComponent(id)+'/listing-context',undefined,'GET');
        await downloadJson(context,filename,{nativeSave});
      });break;
    }
    case 'copy-procurement': await busy(button,async()=>{const product=state.products.find(product=>product.id===id);if(!product)throw new Error('商品不存在，请刷新。');const terms=procurement(product).search_terms;if(!terms.length)throw new Error('请先补充中文采购搜索词。');await copy(terms.join('\n'),'中文采购搜索词已复制。');});break;
    case 'go-settings': view='settings';location.hash=view;render();break;
    case 'go-workspace': view='workspace';location.hash=view;render();break;
    case 'clear-filter': filter='all';query='';render();break;
    case 'edit': openProduct(id);break;
    case 'demo': await busy(button, async()=>{await api('/api/demo',{});await refresh();toast('已添加流程示例。示例不能上传到真实店铺。','success');});break;
    case 'images': await busy(button, async()=>{const result=await api(`/api/products/${encodeURIComponent(id)}/download-images`,{});const count=result.downloaded??0;const failed=result.failed??result.errors?.length??0;toast(`图片备份：成功 ${count} 张${failed?`，失败 ${failed} 张`:''}。${result.manifestPath?`清单：${result.manifestPath}`:result.directory?`目录：${result.directory}`:''}${failed?' 请查看清单中的错误原因。':''}`,failed?'error':'success');},'备份中…');break;
    case 'make-batch': await busy(button, async()=>{const result=await api('/api/batches',{ids:[...selected]});await refresh(false);if(result.batch&&result.prompt){const stored=state.batches.find(batch=>batch.id===result.batch.id);if(stored)stored.prompt=result.prompt;}view='codex';location.hash=view;render();toast('批次已生成。复制本批提示词到 Codex 即可开始。','success');},'打包中…');break;
    case 'copy-prompt': await busy(button, async()=>{const batch=state.batches.find(b=>b.id===id);if(!batch)throw new Error('批次不存在，请刷新重试。');const prompt=`请读取并执行这个本机转换任务：${batch.promptPath}\n将结果保存到 ${batch.bundleResultPath || batch.resultPath}。不要上传 Ozon。`;await copy(prompt,'本批任务路径已复制，可以发给 Codex。');},'复制中…');break;
    case 'load-result': await busy(button, async()=>{const result=await api(`/api/batches/${encodeURIComponent(id)}/load-result`,{});$('#wb-dialog')?.close();await refresh();toast(result.note||result.message||'转换结果已导入，请检查图文。','success');const batch=state.batches.find(b=>b.id===id);const ids=batch?.productIds||batch?.ids||[];if(ids.length===1)await openMaterials(ids[0]);},'读取中…');break;
    case 'validate': await validateForOzon(button);break;
    case 'submit-ozon': if(review) await busy(button,async()=>{const result=await api('/api/ozon/submit',{ids:review.ids,validationToken:review.validationToken,confirmation:'UPLOAD'});$('#review-dialog').close();review=null;await refresh();toast(`Ozon 已受理导入任务 ${result.taskId||result.job?.taskId||''}。请查询回执；受理不代表正式上架。`,'success');},'正在提交…');break;
    case 'delete-current': if(editingId&&confirm('确认删除这件商品的本机记录？已在 Ozon 创建的商品不会被删除。'))await busy(button,async()=>{await api(`/api/products/${encodeURIComponent(editingId)}`,undefined,'DELETE');$('#product-dialog').close();await refresh();toast('本机商品记录已删除。','success');});break;
    case 'test-ozon': await busy(button,async()=>{try{const result=await api('/api/ozon/test',{});connectionResult={ok:true,message:result.message,count:result.categoryCount};render();toast(result.message||'Ozon Seller API 连接成功。','success');}catch(error){connectionResult={ok:false,message:error.message};render();throw error;}},'连接中…');break;
    case 'copy-origin': await busy(button,()=>copy(location.origin));break;
    case 'copy-token': await busy(button,()=>copy(state.settings.pairToken || ''));break;
    case 'copy-data-path': await busy(button,()=>copy(state.settings.dataPath || ''));break;
    case 'categories': await busy(button,async()=>{const result=await api('/api/ozon/categories',{});const tree=Array.isArray(result.result)?result.result:result.result?.result||[];categories=flattenCategories(tree);render();toast(`已加载 ${categories.length} 个商品类型。`,'success');},'加载中…');break;
    case 'choose-category': {const category=categories[Number(button.dataset.index)];if(category){categorySelection={description_category_id:category.description_category_id,type_id:category.type_id};$$('#attributes-form input, #values-form input').forEach(input=>{if(input.name in categorySelection)input.value=categorySelection[input.name];});toast('已填入类目和类型 ID，可以查询属性定义。','success');}break;}
    case 'copy-attributes': await busy(button,()=>copy(json(attributesResult),'类目属性已复制，可以提供给 Codex。'));break;
    case 'download-attributes': downloadJson(attributesResult,`ozon-attributes-${categorySelection.description_category_id}-${categorySelection.type_id}.json`);break;
    case 'copy-values': await busy(button,()=>copy(json(valuesResult)));break;
    case 'attach-job': {const value=prompt('请在 Ozon 后台按本任务货号核对后，输入已经确认属于本次提交的 task_id：');if(value===null)break;const taskId=Number(value);if(!Number.isSafeInteger(taskId)||taskId<=0){toast('请输入真实的正整数 task_id。','error');break;}await busy(button,async()=>{await api(`/api/ozon/jobs/${encodeURIComponent(id)}/reconcile`,{confirmation:'ATTACH_VERIFIED_TASK',taskId});await refresh();toast('任务已绑定，请查询回执。','success');});break;}
    case 'unlock-job': {const job=state.jobs.find(j=>j.id===id);if(confirm(`请先在 Ozon 卖家后台核对这些货号：\n${(job?.offers||[]).join('、')}\n\n仅在确认该请求未创建或更新商品后继续。确认后允许重新检查，不会自动重传。\n\n你已经核实本次未导入吗？`))await busy(button,async()=>{await api(`/api/ozon/jobs/${encodeURIComponent(id)}/reconcile`,{confirmation:'CONFIRMED_NOT_IMPORTED'});await refresh();toast('已解除本机锁定，请重新校验后决定是否提交。','success');});break;}
    case 'refresh-job': await busy(button,async()=>{const result=await api(`/api/ozon/jobs/${encodeURIComponent(id)}/refresh`,{});await refresh();toast(result.message||'已查询最新导入回执。请检查商品状态与报错。','success');},'查询中…');break;
  }
});

document.addEventListener('input', event => {
  if(event.target.id==='product-search'){query=event.target.value;updateProductRegion();}
  if(event.target.id==='category-search'){categoryQuery=event.target.value;$('#category-list').innerHTML=renderCategories();}
});
document.addEventListener('change', event => {
  if(event.target.matches('[data-select]')){event.target.checked?selected.add(event.target.dataset.select):selected.delete(event.target.dataset.select);updateProductRegion();}
  if(event.target.id==='download-mode'){try{setDownloadMode(event.target.value);toast('文件保存方式已更新。','success');}catch(error){toast(error.message,'error');}return;}
  if(event.target.id==='select-all'){filteredProducts().forEach(product=>event.target.checked?selected.add(product.id):selected.delete(product.id));updateProductRegion();}
  if(event.target.matches('[data-supplemental-index]')&&supplementalEditor)supplementalEditor.images[Number(event.target.dataset.supplementalIndex)].keep=event.target.checked;
  if(event.target.id==='import-kind')openImport(event.target.value,importProductId);
  if(event.target.id==='listing-product-type')$('#fitment-context-section').hidden=event.target.value!=='automotive';
});

document.addEventListener('change',async event=>{
  if(event.target.id==='supplemental-files'){
    try{
      const files=[...event.target.files||[]];const retained=supplementalEditor.images.filter(i=>i.keep);
      if(files.length+retained.length>20||files.some(f=>f.size>10*1024*1024)||files.reduce((n,f)=>n+f.size,retained.reduce((n,f)=>n+f.bytes,0))>40*1024*1024)throw Error('补充图片最多20张、每张10 MB、合计40 MB。');
      const additions=[];
      for(const file of files){if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('请选择 PNG、JPEG 或 WebP 原图。');const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('图片读取失败'));reader.readAsDataURL(file);});additions.push({filename:file.name,content_base64:String(data).split(',')[1],bytes:file.size,media_type:file.type,keep:true});}
      supplementalEditor.images.push(...additions);renderSupplementalImages();
    }catch(error){toast(error.message,'error');}finally{event.target.value='';}
  }
  if(event.target.id==='supplemental-import'){
    const file=event.target.files?.[0];if(!file)return;
    try{if(file.size>60*1024*1024)throw Error('补充件 JSON 超过60 MB。');const payload=JSON.parse((await file.text()).replace(/^\uFEFF/,''));if(payload.kind!=='product-supplemental'||payload.id!==editingId)throw Error('补充件类型或商品 ID 不匹配。');await saveSupplemental(payload);}catch(error){toast(error.message,'error');}finally{event.target.value='';}
  }
});

$('#manual-form').addEventListener('submit', event => {
  event.preventDefault(); const form=event.currentTarget; const data=new FormData(form);
  busy($('button[type=submit]',form),async()=>{await api('/api/capture',{url:data.get('url').trim(),title:data.get('title').trim(),description:data.get('description').trim(),price:data.get('price').trim(),images:lines(data.get('images')),specs:lines(data.get('specs'))});$('#manual-dialog').close();await refresh();toast('商品资料已保存。检查后即可打包给 Codex。','success');},'保存中…');
});

$('#json-file').addEventListener('change',async event=>{
  const file=event.target.files?.[0]; if(!file)return;
  try{const maxMb=importKind==='conversion-bundle'?60:8;if(file.size>maxMb*1024*1024)throw new Error(`文件超过 ${maxMb} MB，请拆分成较小批次。完整图片请放在资料 ZIP 中交给 Codex，不要把 Base64 粘贴到聊天。`);$('#import-json').value=(await file.text()).replace(/^\uFEFF/,'');$('#file-name').textContent=file.name;$('#import-error').hidden=true;}catch(error){$('#import-error').textContent=error.message;$('#import-error').hidden=false;}
});

$('#import-form').addEventListener('submit', event=>{
  event.preventDefault();const button=$('button[type=submit]',event.currentTarget);
  busy(button,async()=>{let value;try{value=JSON.parse($('#import-json').value);}catch{throw new Error('JSON 语法不正确，请检查引号、逗号和括号。');}try{validateImport(value);$('#import-error').hidden=true;}catch(error){$('#import-error').textContent=error.message;$('#import-error').hidden=false;throw error;}const result=await api({source:'/api/import-source',conversion:'/api/conversions','conversion-bundle':'/api/conversion-bundles','content-review':'/api/content-reviews','manual-publication':`/api/products/${encodeURIComponent(value.id || '')}/manual-publication`}[importKind],value);$('#import-dialog').close();await refresh();toast(result.message||(importKind==='manual-publication'?'后台核对回执已记录，请查看实际商品状态。':`已导入 ${value.products.length} 款${importKind==='source'?'商品资料':importKind==='conversion-bundle'?'完整转换资料':importKind==='conversion'?'转换结果':'内容审核记录'}。`),'success');},'导入中…');
});

$('#product-form').addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;const data=new FormData(form);
  busy($('button[type=submit]',form),async()=>{
    const product=state.products.find(item=>item.id===editingId);
    if(!product)throw new Error('商品不存在，请刷新重试。');
    const source={...product.source,url:data.get('url').trim(),title:data.get('title').trim(),description:data.get('description').trim(),price:data.get('price').trim(),images:lines(data.get('images')),specs:lines(data.get('specs'))};
    const sourceChanged=['url','title','description','price'].some(key=>String(source[key]??'')!==String(product.source?.[key]??''))||['images','specs'].some(key=>json(source[key])!==json(product.source?.[key]||[]));
    let payload;
    if(sourceChanged){
      if(data.get('draft').trim()!==(product.draft?json(product.draft):''))throw new Error('请分开保存来源资料与转换结果。先保留原 draft 保存来源修改，重新转换后再编辑 draft，避免新结果被旧来源覆盖。');
      payload={source};
    }else if(data.get('draft').trim()){
      let draft;
      try{draft=JSON.parse(data.get('draft'));}catch{throw new Error('draft 不是有效 JSON，请修正后保存。');}
      if(!draft||Array.isArray(draft)||typeof draft!=='object')throw new Error('draft 必须是 JSON 对象。');
      if(json(draft)!==json(product.draft))payload={draft};
    }else if(product.draft){
      throw new Error('不能把已有 draft 保存为空。请保留并修改 JSON；变更来源资料会自动使旧转换结果失效。');
    }
    if(payload)await api(`/api/products/${encodeURIComponent(editingId)}`,payload,'PATCH');
    $('#product-dialog').close();await refresh();
    toast(sourceChanged?'来源资料已更新，旧转换结果已失效。请重新打包给 Codex，再编辑转换内容。':payload?'转换内容已保存。':'资料没有变化。','success');
  },'保存中…');
});

$('#listing-context-form').addEventListener('submit',event=>{
  event.preventDefault();
  busy($('#save-listing-context'),async()=>{
    const payload=readListingContext();
    const result=await api(`/api/products/${encodeURIComponent(payload.id)}/listing-context`,payload);
    $('#listing-context-dialog').close();
    listingContextEditor=null;
    listingContextRequest++;
    if($('#product-dialog').open)$('#product-dialog').close();
    await refresh();
    toast(result.local_only?'本机采购与核实记录已保存；历史上架资料及 Ozon 线上商品未变更。':'采购与核实记录已保存。请重新打包给 Codex，完成当前版本转换和审核。','success');
  },'保存中…');
});

document.addEventListener('error',event=>{if(event.target instanceof HTMLImageElement){event.target.style.opacity='.35';event.target.alt='图片暂不可用';}},{capture:true});
installWorkbench({prepareDownload:prepareSourcePackage,api,refresh,getState:()=>state,getWorkflow:()=>workflowState,toast,copy,publish:async(id,button)=>{const product=state.products.find(p=>p.id===id);const siblings=product?.variantParentId?state.products.filter(p=>p.variantParentId===product.variantParentId&&!p.archivedFromWorkbench):[];selected=new Set(siblings.length?siblings.map(p=>p.id):[id]);await validateForOzon(button);}});
window.addEventListener('hashchange',()=>{const next=location.hash.slice(1);if(['workspace','codex','rules','settings','help'].includes(next)&&next!==view){view=next;render();}});
if(['workspace','codex','rules','settings','help'].includes(location.hash.slice(1)))view=location.hash.slice(1);
// A PDD extension popup sends directly to the running local service. The
// existing workspace tab is otherwise stale until manually refreshed. Refresh
// on returning to the tab/window, but never discard an open form or dialog.
let lastExtensionSync=0;
function syncAfterReturning(){
  if(document.visibilityState==='hidden'||document.querySelector('dialog[open]'))return;
  if(Date.now()-lastExtensionSync<1400)return;
  lastExtensionSync=Date.now();
  void refresh().catch(error=>console.warn('返回工作台后刷新失败：',error?.message||error));
}
window.addEventListener('focus',syncAfterReturning);
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible')syncAfterReturning();
});

refresh().catch(error=>{console.error(error);$('#connection').textContent='本机服务未连接';$('#connection').classList.add('failed');$('#app').setAttribute('aria-busy','false');$('#app').innerHTML=`<div class="fatal-error"><h2>暂时无法连接本机工作台</h2><p>${esc(error.message)}</p><p>请保持启动窗口运行，并通过启动器显示的本机地址打开页面。</p><button class="button primary" data-action="refresh">重新连接</button></div>`;});
