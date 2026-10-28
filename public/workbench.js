const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time=value=>value?new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
const btn=(action,label,id='',kind='secondary')=>`<button type="button" class="button ${kind}" data-wf-action="${action}" data-id="${esc(id)}">${label}</button>`;
const stages={collected:'等待整理 / 转换',converted:'已导入 · 待检查',submitted:'已提交 · 等待回执',submitting:'正在提交',imported:'已导入 Ozon · 待核验',error:'需要处理',unknown:'结果待确认'};
import { mountImageEditor } from './image-editor.js';

const taskTypes={prepare:'下载与整理',ocr:'本机文字识别',codex:'Codex 自动转换',pipeline:'一键资料准备与 AI 转换','host-images':'图片托管'};
const taskStates={running:'进行中',needs_attention:'部分完成 · 待处理',completed:'已完成',failed:'未完成',interrupted:'已中断',queued:'等待浏览器',opening:'打开商品页',waiting_user:'需要操作',cancelled:'已取消'};
function imageUrl(value){try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)?u.href:'';}catch{return '';}}
export function productLabel(product) {
  return Number.isSafeInteger(product?.productNo) && product.productNo > 0
    ? `商品 #${String(product.productNo).padStart(4,'0')}`
    : `商品编号待同步（${String(product?.id||'未知').slice(0,8)}）`;
}
// Content conversion writes draft.missing_fields: these are pending inputs, not Ozon API errors.
// Provide corrective navigation without silently deleting a missing-field entry.
export function classifyMissingField(value) {
  const raw=String(value||'').trim();
  const key=raw.split(/[:：]/,1)[0].trim().toLowerCase();
  const guide={
    selected_variant:['01 · 销售规格选择','像拼多多下单一样点击颜色、尺寸和套餐，不需要手动填写文字。保存后软件自动尝试 Codex 转换。','variant','选择销售规格'],
    price:['03 · 定价转换','页面展示价不是确认的 SKU 采购成本，更不是 Ozon 售价。核实采购价、店铺币种、汇率及物流/平台费用，再计算草稿售价。','edit','编辑草稿/售价'],
    description_category_id:['03 · Ozon 类目','连接当前 Ozon 店铺，查询真实类目树并填写 description_category_id；不要猜测 ID。','go-settings','查询 Ozon 类目'],
    type_id:['03 · Ozon 类目','在已选类目下取得对应 type_id，再检查平台要求的属性。','go-settings','查询商品类型'],
    category_required_attributes:['04 · 平台发布核验','先连接 Ozon，查询当前类目的必填属性及品牌字典，再填入真实属性值。','go-settings','查询必填属性'],
    'depth/width/height/weight':['02 · 包装资料','确认所售 SKU 的实际包装长宽高和毛重；本体 40×40×4 cm 不等于包装尺寸。依据允许估算时须记录 parameter_evidence。','edit','编辑包装参数'],
    images:['04 · 图片托管','将最终俄语图片托管为公开 HTTPS URL，并核对访问结果和真实图片字节。托管后重新审核最终图片。','host','托管图片'],
    converted_images_public_urls:['04 · 图片托管','与 images 的公开 URL 问题通常相同；同一批最终图片托管并复核后，一并处理这两项。','host','托管图片'],
    market:['02 · 俄罗斯市场核实','记录俄罗斯市场适用性依据、来源链接及核验时间；保存新的发布上下文会更新来源摘要，旧转换与审核需重新生成。','listing-context','补充市场依据'],
    brand_omission:['03 · 品牌规则更新','旧稿仍按“省略品牌属性”处理。按当前真实无品牌字典核实实际销售 SKU、包装标识，再更新草稿与内容审核；不能仅删除这个待补项。','edit','更新草稿与审核'],
    brand:['03 · 品牌审核','核实实际销售 SKU 是否真正无品牌，并匹配当前 Ozon 类目真实的无品牌字典值；未经核实不要申报无品牌。','edit','核对品牌审核'],
  };
  let match=guide[key];
  if(!match && /^depth\s*\/\s*width\s*\/\s*height\s*\/\s*weight$/.test(key)) match=guide['depth/width/height/weight'];
  if(!match) return {raw,key,stage:'待检查',hint:'查看当前草稿和原始资料，确认实际缺少什么；解决后重新审核草稿。',action:'edit',actionLabel:'打开商品编辑'};
  return {raw,key,stage:match[0],hint:match[1],action:match[2],actionLabel:match[3]};
}
function issueAction(item,id) {
  const isWorkflow=['host','variant'].includes(item.action);
  return `<button type="button" class="row-link" ${isWorkflow?'data-wf-action':'data-action'}="${esc(item.action)}" ${isWorkflow?'data-id':item.action==='go-settings'?'data-issue-for':'data-id'}="${esc(id)}">${esc(item.actionLabel)} ↗</button>`;
}


export function renderVariantPicker(product, selected = {}) {
  const groups=product.source?.variant_groups||[];
  const current=product.source?.selected_variant||[];
  if(!groups.length) {
    return `<div class="wb-sku-missing"><p>暂时没有读取到拼多多的真实颜色、尺寸或套餐选项。软件不会根据标题编造规格。</p><p>请在已登录的拼多多商品页点击“选择规格”或“立即购买”打开规格选择弹层，保持弹层展开，再点采集插件“采集当前商品页”→“发送到本机工作台”。</p><a class="button secondary" href="${esc(product.source?.url||'#')}" target="_blank" rel="noopener noreferrer">打开拼多多商品页 ↗</a></div>`;
  }
  const options=groups.map((group,index)=>{
    const chosen=selected[group.name]??current.find(entry=>entry.name===group.name)?.value??'';
    return `<fieldset class="wb-sku-group" data-variant-group="${esc(group.name)}"><legend>${esc(group.name)} <span>${chosen?esc(chosen):'请选择'}</span></legend><div class="wb-sku-options">${group.values.map(option=>{
      const checked=option.label===chosen;
      return `<button type="button" class="wb-sku-option${checked?' selected':''}" data-wf-action="variant-choice" data-id="${esc(product.id)}" data-variant-group-index="${index}" data-variant-label="${esc(option.label)}" aria-pressed="${checked?'true':'false'}">${option.image?`<img src="${esc(imageUrl(option.image))}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}<span>${esc(option.label)}</span></button>`;
    }).join('')}</div></fieldset>`;
  }).join('');
  const complete=groups.every(group=>(selected[group.name]||current.find(entry=>entry.name===group.name)?.value) && group.values.some(v=>v.label===(selected[group.name]||current.find(entry=>entry.name===group.name)?.value)));
  return `<div class="wb-sku-picker"><p class="wb-sku-desc">只要像在拼多多下单一样选择要销售的规格。页面展示价：${esc(product.source.price||'未记录')}（不是该 SKU 的已确认采购价）；不在这里下单。Codex 将接管俄语转换、类目与定价核实、图片流程。</p>${options}<p class="wb-sku-footnote">这里只记录选择意向，尚不能证明组合有库存或能按页面最低价购买；平台的真实报价与供货条件仍需核验。</p><button type="button" class="button primary" data-wf-action="variant-save" data-id="${esc(product.id)}" ${complete?'':'disabled'}>确认规格并交给 Codex 自动处理</button></div>`;
}
const ozonAxisLabels={volume:'容量',color:'颜色',size:'尺寸',weight:'净含量/重量',quantity:'包装数量',scent:'香型',diameter:'直径',memory:'存储容量',cover:'装帧',pattern:'图案',model:'型号',custom:'自定义'};
export function combinationsOf(selected,groups,max=20,verified=[]) {
  if(verified.length){
    const rows=verified.filter(row=>groups.every(group=>(selected[group.name]||[]).includes(row.selection.find(s=>s.name===group.name)?.value))).map(row=>row.selection);
    return rows.length>max?null:rows;
  }
  let combinations=[[]];
  for(const group of groups){
    const values=(selected[group.name]||[]).filter(v=>group.values.some(o=>o.label===v));
    if(!values.length)return [];
    if(combinations.length*values.length>max)return null;
    combinations=combinations.flatMap(items=>values.map(value=>[...items,{name:group.name,value}]));
  }
  return combinations;
}
function suggestedValue(combination,axis) {
  if(axis==='volume'){
    const text=combination.map(x=>x.value).join(' ');
    const matches=[...text.matchAll(/(\d+(?:\.\d+)?)\s*(毫升|ml|升|l)(?![a-z])/gi)].map(x=>x[1]+' '+(/^(升|l)$/i.test(x[2])?'L':'ml'));
    const unique=[...new Set(matches)];
    return unique.length===1?unique[0]:'';
  }
  // Only derive display values from explicitly labeled options; never infer
  // gifts, model compatibility, brand or unverified measurements.
  const group=combination.filter(x=>axis==='color'?/^(颜色|颜色分类|色号|color|colour)$/i.test(x.name):axis==='size'?/^(尺寸|尺码|size)$/i.test(x.name):false);
  if(group.length!==1)return '';
  if(axis==='color'){
    const match=group[0].value.trim().match(/^(黑色|白色|银色|灰色|蓝色|红色|绿色|金色|米色|棕色|黄色|粉色|紫色)(?=$|[\s+＋/（(])/);
    return match?.[1]||'';
  }
  const match=group[0].value.trim().match(/^(\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:cm|mm|厘米|毫米))(?=$|[\s+＋/（(])/i);
  return match?.[1].replace(/\s*[xX*]\s*/g,'×').replace(/\s+/g,' ').trim()||'';
}
export function renderMultiVariantPicker(product,{selected={},axis='volume',axisLabel='',attributeId=null,values={},included=[],notes='',recommendation=null}={}){
  const groups=product.source?.variant_groups||[];
  if(!groups.length)return renderVariantPicker(product);
  const combos=combinationsOf(selected,groups,20,product.source?.sku_combinations||[]);
  const label=axisLabel||ozonAxisLabels[axis]||'自定义';
  const live=recommendation?.evidence==='live';
  const candidates=recommendation?.candidates||[];
  const selectableAxes=live?[...new Set(candidates.map(candidate=>candidate.axis))]:Object.keys(ozonAxisLabels);
  const allowed=selectableAxes.includes(axis);
  const sameAxis=candidates.filter(a=>a.axis===axis);
  const aspect=candidates.find(a=>a.id===Number(attributeId))||(sameAxis.length===1?sameAxis[0]:null);
  const liveMeta=live?`<p class="wb-sku-footnote">已查询 Ozon 真实类目 ${esc(recommendation.category_id)} / 类型 ${esc(recommendation.type_id)}。仅显示 is_aspect=true 的买家可选差异属性，仍需检查字典值及同卡型号。</p>${!allowed?'<p class="wb-sku-error">当前所选分规格维度不属于该 Ozon 类目的变体属性，请调整。</p>':''}${!candidates.length?'<p class="wb-sku-error">当前类目没有可证实的变体属性。只能分别创建商品，不能宣称可在同一卡片中切换。</p>':''}`: `<p class="wb-sku-footnote">当前是商品类型启发式推荐，尚未通过 Ozon 实时类目属性核验。Codex 将先确认类目，再映射实际平台属性。</p>`;
  const attributeOptions=live&&candidates.length?`<label>实际 Ozon 属性（由当前类目返回）<select data-wf-aspect-id><option value="">请选择真实分规格属性</option>${candidates.filter(item=>item.axis===axis).map(item=>`<option value="${item.id}" ${item.id===Number(attributeId||aspect?.id)?'selected':''}>${esc(item.name)} · ID ${item.id}${item.dictionary_id?' · 字典':''}</option>`).join('')}</select></label>`:'';

  const selectors=groups.map((group,index)=>`<fieldset class="wb-sku-group"><legend>${esc(group.name)} <span>可多选</span></legend><div class="wb-sku-options">${group.values.map(option=>{
    const checked=(selected[group.name]||[]).includes(option.label);
    return `<button type="button" class="wb-sku-option${checked?' selected':''}" data-wf-action="variant-multi-choice" data-id="${esc(product.id)}" data-group-index="${index}" data-option-label="${esc(option.label)}" aria-pressed="${checked}">${option.image?`<img src="${esc(imageUrl(option.image))}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}<span>${esc(option.label)}</span></button>`;
  }).join('')}</div></fieldset>`).join('');
  const chosen=combos===null?'<p class="wb-sku-error">候选组合超过20个。请减少勾选的规格；不会自动创建未核实的组合。</p>':!combos?.length?'<p>请先从上方选择一个或多个进货规格。</p>':`<div class="wb-sku-combos"><p class="wb-sku-footnote">下面每行是一个独立采购 SKU。${product.source?.sku_combinations?.length?'仅显示采集到的真实 SKU 行；原始报价和库存仍需核实。':'只有规格选项没有真实 SKU 行，请逐项确认组合真实存在。'}Ozon 显示值可以自己改。</p>${combos.map((selection,index)=>{
    const key=JSON.stringify(selection);
    const checked=included.includes(key)||((Boolean(product.source?.sku_combinations?.length)||groups.length===1)&&!Object.hasOwn(values,key)&&included.length===0);
    const value=values[key]??suggestedValue(selection,axis);
    return `<div class="wb-sku-combo"><label class="wb-sku-combo-select"><input type="checkbox" data-wf-variant-include="${index}" ${checked?'checked':''}><span>${esc(selection.map(x=>x.value).join(' + '))}</span></label><label>${esc(label)}（Ozon 买家端）<input data-wf-variant-value="${index}" maxlength="100" value="${esc(value)}" placeholder="例如：500 ml，或自定义名称"></label></div>`;
  }).join('')}</div>`;
  return `<div class="wb-sku-picker wb-sku-multi"><p class="wb-sku-desc">勾选要销售的多个拼多多规格，每个所选组合会生成一条独立 Ozon 商品记录。无需填写 JSON；本操作不下单或上架。</p>${selectors}<fieldset class="wb-sku-group"><legend>Ozon 如何展示这些规格</legend><label>展示属性<select data-wf-rule-axis>${Object.entries(ozonAxisLabels).filter(([key])=>!live||selectableAxes.includes(key)||key===axis).map(([key,text])=>`<option value="${key}" ${key===axis?'selected':''}>${text}</option>`).join('')}</select></label>${attributeOptions}${liveMeta}<label>显示属性名称<input data-wf-axis-label maxlength="40" value="${esc(label)}" placeholder="例如 容量"></label><p class="wb-sku-footnote">可将拼多多“500ml＋送酒杯”映射成 Ozon 的“容量：500 ml”。赠品只放对应款式的图片或描述，且必须核实。</p></fieldset>${chosen}<label class="wb-sku-note">转换规则（可编辑）<textarea data-wf-rule-notes maxlength="500" rows="3">${esc(notes||product.variantRuleNotes||'仅按用户选定属性分组；原规格名称中的赠品、套餐赠送文字不加入Ozon规格名称。赠品是否实际包含，应逐款核实后才写进图片或描述。')}</textarea></label><p class="wb-sku-footnote">Ozon 同卡分组还需根据真实类目属性建立共同型号、独立货号与可区分的变体属性，Codex 将检查；当前点击不保证平台已完成合并。</p><button type="button" class="button primary" data-wf-action="variant-multi-save" data-id="${esc(product.id)}" ${combos?.length&&(!live||(allowed&&aspect))?'':'disabled'}>创建所选规格并交给 Codex</button></div>`;
}

function selectedVariantText(product){
  if(product.source?.ozon_variant)return `Ozon ${product.source.ozon_variant.axis_label}：${product.source.ozon_variant.value} · 进货 ${(product.source.selected_variant||[]).map(v=>v.value).join(' + ')}`;
  if(product.variantSourceOnly)return '拼多多货源 · 多规格分别管理，不单独上架';
  const chosen=product.source?.selected_variant;
  return Array.isArray(chosen)&&chosen.length?chosen.map(x=>`${x.name}：${x.value}`).join(' / '):'尚未选择销售规格';
}

export function renderCaptureStatus(wf={}) {
  const jobs=wf.captures||[];
  const job=jobs.find(item=>['queued','opening','waiting_user'].includes(item.status))||jobs[0];
  if(!job)return '<div id="wb-capture-status"></div>';
  const active=['queued','opening','waiting_user'].includes(job.status);
  const connected=Boolean(wf.extension?.connected);
  const action=active
    ? `<div class="wb-capture-help-actions"><a class="button secondary small" href="${esc(job.url)}" target="_blank" rel="noopener noreferrer">手动打开商品页 ↗</a>${btn('capture-retry','重新领取',job.id)}${btn('capture-cancel','取消任务',job.id)}</div>`
    : '';
  const guidance=job.status==='queued'
    ? connected?'插件正在轮询领取任务，通常需要约30秒；新标签页会在安装并配对该插件的浏览器里打开。若自行手动采集并发送成功，请取消尚未领取的自动任务，避免随后重复弹出标签页。':'当前未检测到已配对扩展。请重新加载扩展、保存配对码，再打开扩展图标触发领取。'
    : job.status==='opening'?'插件已领取任务。如果未弹出商品页，请手动打开链接并点击扩展采集；也可以点击“重新领取”。'
    : job.status==='waiting_user'?'请在商品页完成登录及规格选择，然后点击扩展的“采集当前商品页”→“发送到本机工作台”。'
    : job.status==='completed'?'商品已保存到工作台；如商品卡片尚未出现，请点“刷新”。'
    : '';
  return `<div id="wb-capture-status" class="wb-capture-status" role="status" aria-live="polite"><strong>最近采集：${esc(taskStates[job.status]||job.status)}</strong><p>${esc(job.message||'')}${guidance?'<span class="wb-capture-guidance">'+esc(guidance)+'</span>':''}</p>${action}</div>`;
}

export function renderWorkbench(state,wf={}) {
  const allProducts=state.products||[],products=allProducts.filter(p=>!p.archivedFromWorkbench),archived=allProducts.filter(p=>p.archivedFromWorkbench),connection=wf.extension?.connected;
  const numberPending=allProducts.some(p=>!Number.isSafeInteger(p.productNo)||p.productNo<=0);
  return `<section class="wb-hero">
    <div><div class="wb-eyebrow">PRODUCT BRIDGE / 商品桥 2.0</div><h1>从一个链接，<br>到一件准备好的商品。</h1><p>采集、整理、俄语创作和发布，每一步都看得见。</p></div>
    <div class="wb-hero-note"><span>拼多多</span><b>→</b><span>Codex</span><b>→</b><span>Ozon</span><small>原始资料保留本机 · 手动与自动共用流程</small></div>
  </section>
  <section class="wb-capture"><form data-wf-form="capture"><label for="wb-link">01 / 粘贴商品链接</label><div class="wb-link-row"><input id="wb-link" name="url" type="url" required placeholder="https://mobile.yangkeduo.com/goods.html?goods_id=…" autocomplete="off"> <button class="button primary" type="submit">获取商品资料 <span>↗</span></button></div></form><div class="wb-capture-footer"><span class="wb-connection ${connection?'online':''}">${connection?'采集浏览器已连接':'采集浏览器待连接 · 连接后约30秒内领取任务'}</span><div><button class="row-link" data-action="go-settings">连接插件</button><button class="row-link" data-action="manual">手动录入</button><button class="row-link" data-action="import-source">导入资料</button></div></div>${renderCaptureStatus(wf)}</section>
  <aside class="wb-rules"><strong>发布内容清理规则</strong><p>文字和图片均去掉：<b>商品自身品牌、店名及商家信息、客服与联系方式、发货时效、退货及售后宣传。</b>配件可保留有依据的兼容品牌 / 型号。原始资料保留用于核对。</p><button class="row-link" data-view="rules">查看完整规则 ↗</button></aside>
  <ol class="wb-steps"><li><span>01</span><b>获取资料</b><small>正常浏览器采集</small></li><li><span>02</span><b>查看与下载</b><small>原图 + 文字 + OCR</small></li><li><span>03</span><b>交给 Codex</b><small>俄语图文与场景图</small></li><li><span>04</span><b>导入并发布</b><small>检查后上架，核对结果</small></li></ol>
  <section class="wb-products"><div class="wb-section-title"><div><h2>商品工作区 <span>${products.length}</span></h2><p>选择下一步。高级资料随时可以展开修改。</p></div><button type="button" class="button primary wb-upload" data-wf-action="choose-import">导入转换结果</button><input id="wb-file-upload" type="file" data-wf-upload accept=".json,application/json" hidden></div>
  ${numberPending?'<div class="wb-number-warning" role="status">检测到旧版商品没有正式编号。请停止本机商品桥进程并重新启动最新版程序；服务器启动时会按原创建时间补齐 #0001、#0002 等固定编号。仅刷新网页无法完成迁移。</div>':''}
  ${products.length?`<div class="wb-product-grid">${products.map(p=>productCard(p,wf,allProducts)).join('')}</div>`:`<div class="wb-empty"><span>↗</span><h3>工作区当前没有商品</h3><p>可以通过上方链接采集新商品，也可以从下方恢复已移出的商品。</p><button class="button secondary" data-action="demo">用示例了解流程</button></div>`}
  ${archived.length?`<details class="wb-archived"><summary>已移出工作区 · ${archived.length} 件（可恢复）</summary><div class="wb-archived-list">${archived.map(p=>`<div class="wb-archived-entry"><div><b>${esc(productLabel(p))}</b><span>${esc(p.source?.title||'未命名商品')}</span></div>${btn('product-restore','恢复到工作区',p.id,'secondary')}</div>`).join('')}</div></details>`:''}</section>
  ${renderActivity(wf)}
  <div class="wb-bottom-note">软件下载、打包、上传和本机 OCR 不调用模型；Codex 阅读、检查、转换和生成图片会消耗用量。</div>`;
}
export function platformVerifiedOnSale(product){
  if(product.publication?.summary?.stage==='on_sale')return true;
  const raw=product.publication?.raw,status=raw?.statuses;
  return Boolean(raw&&!raw.is_archived&&!raw.errors?.length&&!status?.status_failed&&status?.status==='price_sent'&&/^прода[её]тся$/iu.test(String(status.status_name||'').trim())&&status.moderate_status==='approved'&&status.validation_status==='success'&&status.is_created===true&&raw.visibility_details?.has_price===true&&raw.stocks?.has_stock===true);
}
function productCard(p,wf,allProducts=[]){
  const parent=allProducts.find(item=>item.id===p.variantParentId);
  const childCount=p.variantSourceOnly?allProducts.filter(item=>item.variantParentId===p.id).length:0;
  const busy=wf.tasks?.find(t=>t.product_id===p.id&&t.status==='running');
  const published=['submitted','submitting','imported','unknown'].includes(p.status);
  const variantAvailable=(p.source?.variant_groups||[]).length>0;
  const variantChosen=variantAvailable&&p.source.variant_groups.every(g=>p.source.selected_variant?.some(v=>v.name===g.name&&g.values.some(o=>o.label===v.value)));
  const chooseFirst=!published&&!p.variantParentId&&(p.variantSourceOnly||(variantAvailable&&!variantChosen));
  const incomplete=Boolean(p.draft?.missing_fields?.length)||!p.draft?.images?.length||!p.contentReview;
  const main=p.status==='imported'?btn('status','核验可售状态',p.id,'primary'):published?btn('status','查看平台状态',p.id,'primary'):chooseFirst?btn('variant',p.variantSourceOnly?'添加更多销售规格':'选择销售规格（可多选）',p.id,'primary'):p.draft?(incomplete?btn('handoff','继续完善 AI 资料',p.id,'primary'):btn('publish','发布前检查',p.id,'primary')):btn('pipeline','AI 整理并转换',p.id,'primary');
  const selectedSkuImage=(p.source?.sku_combinations||[]).find(row=>JSON.stringify(row.selection)===JSON.stringify(p.source?.selected_variant||[]))?.image;
  const coverSource=selectedSkuImage||p.source?.images?.[0];
  const cached=p.imageText?.records?.find(r=>r.source_url===coverSource);
  const converted=p.convertedImages?.[0];
  const image=converted?`/api/products/${p.id}/materials-image/${converted.sha256}`:cached?`/api/products/${p.id}/materials-image/${cached.image_sha256}`:imageUrl(coverSource);
  const problems=(p.errors||[]).map(message=>({kind:'error',raw:typeof message==='string'?message:JSON.stringify(message)}));
  const missing=(p.draft?.missing_fields||[]).map(message=>({kind:'missing',...classifyMissingField(message)}));
  const issueCount=problems.length+missing.length;
  const phase=platformVerifiedOnSale(p)?'平台已核验可售':stages[p.status]||'待处理';
  return `<article class="wb-product"><div class="wb-product-top"><div class="wb-cover">${image?`<img src="${esc(image)}" alt="${converted?'俄语转换图预览':'商品原图'}" loading="lazy" referrerpolicy="no-referrer">`:'<span>暂无图片</span>'}</div><div class="wb-product-intro"><span class="wb-badge ${p.sample?'sample':''}">${p.sample?'示例 · 不会真实发布':esc(phase)}</span><span class="wb-product-number">${esc(productLabel(p))}</span>${parent?`<span class="wb-variant-family">同组：${esc(productLabel(parent))}</span>`:p.variantSourceOnly?`<span class="wb-variant-family">已选 ${childCount} 个独立销售规格</span>`:''}<h3>${esc(p.source?.title||'未命名商品')}</h3>${p.draft?.name?`<p class="wb-russian">${esc(p.draft.name)}</p>`:''}<p class="wb-product-variant">${esc(selectedVariantText(p))}</p><p class="wb-product-count">${p.source?.images?.length||0} 张候选原图 <i>·</i> ${p.imageText?.records?.length||0} 张已有识别记录${p.convertedImages?.length?` <i>·</i> ${p.convertedImages.length} 张转换成品图`:""}</p></div></div>
  ${busy?`<div class="wb-progress"><span class="spinner"></span>${esc(busy.message)}</div>`:''}${issueCount?`<details class="wb-issues"><summary>${issueCount} 项需要处理 · 按阶段查看修复入口</summary><div class="wb-issues-note">这是草稿待补资料，不等于 Ozon 平台报错。修复后需重新检查草稿，不能仅删除提示文字。</div><ul>${problems.map(item=>`<li class="wb-issue"><strong>程序提示</strong><p>${esc(item.raw)}</p></li>`).join('')}${missing.map(item=>`<li class="wb-issue"><strong>${esc(item.stage)}</strong><p class="wb-issue-description">${esc(item.raw)}</p><p class="wb-issue-guidance">${esc(item.hint)}</p>${issueAction(item,p.id)}</li>`).join('')}</ul></details>`:''}
  <div class="wb-product-actions">${!published&&!p.variantParentId&&!chooseFirst?btn('variant','调整销售规格',p.id,'secondary'):''}${busy?'<button class="button primary" disabled>任务进行中…</button>':main}${p.variantSourceOnly?'<span class="wb-sku-footnote">货源母商品（不发布）</span>':''}<button class="button secondary" data-action="view-materials" data-id="${esc(p.id)}">查看全部资料</button><button class="row-link" data-action="download-source-package" data-id="${esc(p.id)}">下载 ZIP ↓</button></div>
  <div class="wb-product-management">${busy?'<span class="wb-deletion-disabled">任务进行中，暂不可删除</span>':published||p.variantSourceOnly?btn('product-archive','移出工作区',p.id,'danger-text'):btn('product-delete','删除商品',p.id,'danger-text')}</div>
  <details class="wb-more"><summary>更多操作与高级资料</summary><div class="wb-more-actions">${!published&&!p.variantSourceOnly?`${btn('ocr','识别图片文字',p.id)}${btn('handoff','复制 Codex 任务',p.id)}${btn('automatic','自动转换并导回',p.id)}${btn('host','托管转换图片',p.id)}`:''}<button class="button secondary" data-action="edit" data-id="${p.id}">编辑 / 审核</button><button class="button secondary" data-action="listing-context" data-id="${p.id}">采购与适配</button>${btn('image-plan','图片处理清单',p.id)}${!published&&!p.variantSourceOnly&&p.draft?btn('edit-image','本机编辑图片',p.id):''}${!published&&!p.variantSourceOnly&&wf.media?.configured?btn('pipeline-host','AI 转换并托管图片',p.id):''}${p.status==='imported'?`${btn('stock','设置仓库库存',p.id)}${p.stockOperation?.status==='unknown'?btn('stock-reconcile','核对上次库存操作',p.id):''}${btn('status','查询平台状态',p.id)}`:''}</div>${p.publication?`<pre class="wb-json">${esc(JSON.stringify(p.publication.summary,null,2))}</pre>`:''}</details></article>`;
}
const imageOperationLabels={
  recognize_text:'补充图片文字识别',translate_chinese_to_russian:'将中文替换为自然俄语',
  remove_or_verify_platform_or_shop:'去除店铺、平台或联系方式',remove_or_verify_shipping_or_returns:'清理发货、包邮或退货宣传',
  resolve_ocr_findings:'核对并处理 OCR 发现的问题',verify_sku_fitment:'核实该图确实对应本销售规格',
  check_brand_and_visual_content:'逐张检查品牌、标识、实物和整体画面'
};
export function renderImageWorkPlan(plan){
  const items=plan.items||[],missing=plan.missing||[];
  return `<p class="wb-sku-footnote">来源摘要：${esc(plan.source_hash||'')}。此清单只用于安排文字翻译、修图和视觉检查，不能证明图片已修改或符合 Ozon 发布要求。</p>
    <p><strong>识别到 ${items.length} 张待检查图片</strong> · 有 ${missing.length} 项下载/来源问题 · 视觉审核尚未完成</p>
    ${items.map((item,index)=>`<details class="wb-issues" open><summary>图片 ${index+1} · ${esc(item.sku_relevance==='selected_sku'?'当前 SKU 专属':'共享/待核实')} · ${item.text_recorded?'已有 OCR':'待 OCR'}</summary>
      <p class="wb-sku-footnote">SHA-256：${esc(item.sha256)}</p><ul>${(item.actions||[]).map(action=>`<li>${esc(imageOperationLabels[action]||action)}</li>`).join('')}</ul>
      <p class="wb-sku-footnote">尚未通过最终图片视觉审核；完成编辑后仍需核对成品和托管地址。</p></details>`).join('')||'<p>还没有已验证的本地来源图。请先下载与整理图片。</p>'}
    ${missing.map(entry=>`<p class="wb-sku-error">${esc(entry.role)}：${esc(entry.reason)}</p>`).join('')}`;
}
export function renderActivity(wf={}) {
  const entries=[...(wf.captures||[]).map(t=>({...t,type:'capture'})),...(wf.tasks||[])].sort((a,b)=>b.created_at.localeCompare(a.created_at)).slice(0,20);
  return `<section class="wb-activity"><div class="wb-section-title"><div><h2>操作记录</h2><p>同一份记录，检查手动与自动操作的真实结果。</p></div><span>${entries.length} 条最近记录</span></div>${entries.length?entries.map(t=>`<article class="wb-log"><span class="wb-log-dot ${esc(t.status)}"></span><div><div class="wb-log-title"><b>${esc(t.type==='capture'?'链接采集':taskTypes[t.type]||t.type)}</b><span>${esc(taskStates[t.status]||t.status)}</span><time>${time(t.created_at)}</time></div><p>${esc(t.error||(t.type==='capture'&&t.status==='completed'?'商品采集完成；下载与识字结果见独立整理记录。':t.message)||'')}</p>${t.type==='capture'?`<a href="${esc(t.url)}" target="_blank" rel="noopener noreferrer">查看本次商品链接 ↗</a>`:''}${t.type==='capture'&&['waiting_user','queued','opening'].includes(t.status)?`<div class="actions">${btn('capture-retry','重新领取',t.id)}${btn('capture-cancel','取消',t.id)}</div>`:''}${t.type==='prepare'&&t.output?.path?`<button class="row-link" data-action="download-source-package" data-id="${esc(t.product_id)}">下载整理后的 ZIP ↓</button>`:''}${t.output||t.navigation?`<details><summary>查看输出与检查结果</summary><pre class="wb-json">${esc(JSON.stringify(t.output||t.navigation,null,2))}</pre></details>`:''}${t.output?.prompt_suggestion?btn('apply-suggestion','检查并应用提示词优化',t.id):''}</div></article>`).join(''):'<p class="wb-empty-log">还没有操作记录。采集、识别和转换后会显示在这里。</p>'}</section>`;
}
export function renderPromptPanel(wf={}) {
  const prompt=wf.prompts||{};
  return `<section class="wb-prompt"><div class="wb-section-title"><div><h2>你的转换提示词 <span>v${esc(prompt.version||'1')}</span></h2><p>优化要求实时保存为新版本，批次保留当时的版本。</p></div><button class="button secondary" data-action="copy-full-prompt">复制完整提示词</button></div>
  <details><summary>固定规则 · 始终生效</summary><pre class="wb-json">${esc(prompt.fixed_rules||'')}</pre></details>
  <form data-wf-form="prompts"><label for="wb-instructions">可优化指令</label><textarea id="wb-instructions" name="instructions" rows="7" maxlength="16000" placeholder="例如：面向俄罗斯家庭；图片突出真实使用场景；文字简洁，避免夸张宣传。">${esc(prompt.instructions||'')}</textarea><label for="wb-reason">本次调整原因</label><input id="wb-reason" name="reason" maxlength="1000" required placeholder="根据哪次商品结果调整，解决什么问题"><div class="wb-form-footer"><span class="wb-check">每次任务均要求 Codex 检查软件界面与输出</span><button class="button primary" type="submit">保存提示词新版本</button></div></form>
  <details><summary>版本记录（${prompt.history?.length||0}）</summary>${(prompt.history||[]).map(p=>`<article class="wb-version"><b>v${esc(p.version)}</b> ${time(p.created_at)}<p>${esc(p.reason)}</p><pre class="wb-json">${esc(p.instructions)}</pre></article>`).join('')||'<p>尚未自定义，使用固定转换要求。</p>'}</details></section>`;
}
export function renderMediaSettings(wf={}) {
  const c=wf.media||{};
  return `<details class="wb-media"><summary>图片自动托管 · ${c.configured?'已配置':'选填，使用已托管图片时无需配置'}</summary><p>使用你自己的 S3 兼容存储，支持路径式 endpoint。公开地址需指向该桶的文件根目录；软件逐张核对最终字节。密钥仅存本次服务内存。</p><form data-wf-form="media" class="form-grid">${[['endpoint','S3 Endpoint','https://s3.example.com','url'],['bucket','Bucket 桶名','product-images','text'],['region','Region 地区','auto / us-east-1','text'],['public_base','公开图片根地址','https://images.example.com','url'],['access_key_id','Access Key ID','','password'],['secret_access_key','Secret Access Key','','password']].map(([name,label,placeholder,type])=>`<label>${label}<input name="${name}" type="${type}" value="${type==='password'?'':esc(c[name]||'')}" placeholder="${placeholder}" required autocomplete="off"></label>`).join('')}<button class="button primary" type="submit">保存本次图片托管设置</button></form></details>`;
}
export function installWorkbench({api,refresh,getState,getWorkflow,toast,copy,publish,prepareDownload}) {
  let handling=false;
  let choosingVariant=null;
  let variantSelection={};
  let multiVariantState={selected:{},axis:'volume',axisLabel:'容量',values:{},included:[]};
  let editableImages=null;
  async function perform(button,fn){if(button?.disabled)return;if(button)button.disabled=true;handling=true;try{await fn();}catch(error){toast(error.message,'error');}finally{handling=false;if(button?.isConnected)button.disabled=false;}}
  function dialog(title,content){let d=document.querySelector('#wb-dialog');if(!d){d=document.createElement('dialog');d.id='wb-dialog';d.className='dialog wide';document.body.append(d);}d.innerHTML=`<div class="dialog-heading"><h2>${title}</h2>${btn('close-dialog','关闭')}</div>${content}`;d.showModal();return d;}
  document.addEventListener('submit',event=>{
    const form=event.target.closest('[data-wf-form]');if(!form)return;event.preventDefault();
    const data=Object.fromEntries(new FormData(form));
    perform(form.querySelector('button[type=submit]'),async()=>{
      const kind=form.dataset.wfForm;
      if(kind==='capture'){
        const result=await api('/api/capture-jobs',{url:data.url});
        if(form.querySelector('input[name="url"]')===document.activeElement)document.activeElement.blur();
        await refresh();
        const connected=getWorkflow().extension?.connected;
        toast(connected?'采集任务已建立，等待插件领取（通常约30秒）；进度和手动打开入口见下方。':'采集任务已排队，但暂未检测到已配对插件。请检查插件与配对码，或使用下方“手动打开商品页”。',connected?'success':'error');
      }
      if(kind==='prompts'){await api('/api/prompts',data);await refresh();toast('提示词已保存新版本；新任务立即生效。','success');}
      if(kind==='media'){await api('/api/media-config',data);form.reset();await refresh();toast('媒体设置已保存到本次服务内存。','success');}
      if(kind==='stock-reconcile'){await api(`/api/products/${form.dataset.id}/stock-reconcile`,{operation_id:form.dataset.operation,outcome:data.outcome,evidence:data.evidence,confirm:'VERIFIED'});document.querySelector('#wb-dialog').close();await refresh();toast('核对已记录，没有自动重传库存。','success');}
      if(kind==='stock'){const result=await api(`/api/products/${form.dataset.id}/stock`,{warehouse_id:Number(data.warehouse_id),stock:Number(data.stock)});await refresh();toast(result.updated?'库存请求已成功，请再核验平台可售状态。':JSON.stringify(result.errors),result.updated?'success':'error');document.querySelector('#wb-dialog').close();}
    });
  });
  document.addEventListener('change',event=>{
    if(event.target.matches('[data-wf-rule-axis]')){
      const next=event.target.value;
      multiVariantState.axis=next;
      multiVariantState.dirty=true;
      multiVariantState.axisLabel=ozonAxisLabels[next]||'自定义';
      const candidates=multiVariantState.recommendation?.candidates?.filter(a=>a.axis===next)||[];
      multiVariantState.attributeId=multiVariantState.recommendation?.evidence==='live'&&candidates.length===1?candidates[0].id:null;
      multiVariantState.values={};
      const product=getState().products.find(p=>p.id===choosingVariant);
      const view=document.querySelector('#wb-dialog .wb-sku-picker');
      if(product&&view)view.outerHTML=renderMultiVariantPicker(product,multiVariantState);
      return;
    }
    if(event.target.matches('[data-wf-aspect-id]')){
      const candidate=multiVariantState.recommendation?.candidates?.find(c=>String(c.id)===event.target.value);
      if(candidate){
        multiVariantState.axis=candidate.axis;
        multiVariantState.attributeId=candidate.id;
        multiVariantState.axisLabel=ozonAxisLabels[candidate.axis]||'自定义';
        multiVariantState.dirty=true;
        multiVariantState.values={};
        const product=getState().products.find(p=>p.id===choosingVariant);
        const view=document.querySelector('#wb-dialog .wb-sku-picker');
        if(product&&view)view.outerHTML=renderMultiVariantPicker(product,multiVariantState);
      }
      return;
    }
    if(event.target.matches('[data-wf-axis-label]'))multiVariantState.axisLabel=event.target.value;
    if(event.target.matches('[data-wf-rule-notes]')){multiVariantState.notes=event.target.value;return;}
    if(event.target.matches('[data-wf-variant-include], [data-wf-variant-value]')){
      const product=getState().products.find(p=>p.id===choosingVariant);
      const combos=combinationsOf(multiVariantState.selected,product?.source?.variant_groups||[])||[];
      const index=Number(event.target.getAttribute('data-wf-variant-include')??event.target.getAttribute('data-wf-variant-value'));
      const key=JSON.stringify(combos[index]||[]);
      if(event.target.matches('[data-wf-variant-value]'))multiVariantState.values[key]=event.target.value;
      else {
        const chosen=new Set(multiVariantState.included);
        if(event.target.checked)chosen.add(key);else chosen.delete(key);
        multiVariantState.included=[...chosen];
      }
      return;
    }
    if(!event.target.matches('[data-wf-upload]'))return;
    const input=event.target,file=input.files?.[0];if(!file)return;
    perform(null,async()=>{if(file.size>60*1024*1024)throw new Error('完整转换包超过60 MB，请缩小批次。');const data=JSON.parse((await file.text()).replace(/^\uFEFF/,''));if(data.kind!=='ozon-conversion-bundle')throw new Error('请选择包含图片与审核的 ozon-conversion-bundle 完整结果包。');const check=await api('/api/conversion-bundles?dry_run=1',data);if(!check.can_apply)throw new Error('该商品已提交或锁定，不能重复导入发布。');const result=await api('/api/conversion-bundles',data);await refresh();toast(`已导入 ${result.imported} 款完整图文，请检查后上架。`,'success');});
  });
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-wf-action]');if(!button)return;
    const action=button.dataset.wfAction,id=button.dataset.id;
    // Publishing uses the existing validation flow, which owns its busy state.
    if(action==='prepare'){prepareDownload(id,button);return;}
    if(action==='publish'){publish(id,button).catch(error=>toast(error.message,'error'));return;}
    perform(button,async()=>{
      if(action==='product-delete'){
        const product=getState().products.find(p=>p.id===id);
        if(!product)throw new Error('商品不存在，请刷新重试。');
        if(['submitted','submitting','imported','unknown'].includes(product.status))throw new Error('该商品已提交或状态待核实，不能删除本机追溯记录。请使用“移出工作区”。');
        const name=product.source?.title||'未命名商品';
        if(!confirm(`确定删除 ${productLabel(product)}（${name.slice(0,50)}）的本机商品记录吗？\n\n删除后无法在工作区直接恢复。该操作不访问 Ozon，也不等于清除磁盘上的历史 ZIP 或图片文件。建议先下载 ZIP 备份。`))return;
        const result=await api(`/api/products/${encodeURIComponent(id)}`,{},'DELETE');
        await refresh();
        toast(result.deleted?'本机商品记录已删除；Ozon 未发生变化。':'未能确认删除结果，请刷新检查。',result.deleted?'success':'error');
        return;
      }
      if(action==='product-archive'||action==='product-restore'){
        const product=getState().products.find(p=>p.id===id);
        if(!product)throw new Error('商品不存在，请刷新重试。');
        const hidden=action==='product-archive';
        if(hidden&&!confirm(`将 ${productLabel(product)} 移出工作区吗？\n\n此操作不会删除 Ozon 线上商品，也不会删除本机商品记录、库存或历史回执。可以在“已移出工作区”中恢复。`))return;
        const result=await api(`/api/products/${encodeURIComponent(id)}/workspace-visibility`,{hidden});
        await refresh();
        toast(result.note|| (hidden?'已移出工作区，可恢复。':'已恢复到工作区。'),'success');
        return;
      }
      if(action==='variant'){
        const product=getState().products.find(p=>p.id===id);
        if(!product)throw new Error('商品不存在，请刷新页面。');
        if(['submitting','submitted','imported','unknown'].includes(product.status))throw new Error('商品已有上架或不明确的 Ozon 任务，禁止修改销售规格。');
        choosingVariant=id;
        variantSelection=Object.fromEntries((product.source?.selected_variant||[]).map(item=>[item.name,item.value]));
        const values=product.source?.variant_groups?.flatMap(g=>g.values.map(v=>v.label))||[];
        const guessVolume=values.some(v=>/(?:\d+(?:\.\d+)?)\s*(?:ml|毫升|升|l)/i.test(v));
        const groupNames=(product.source?.variant_groups||[]).map(g=>g.name);
        const guessColor=groupNames.some(name=>/^(颜色|颜色分类|色号)$/.test(name));
        const guessSize=groupNames.some(name=>/^(尺寸|尺码)$/.test(name));
        const inferred=guessVolume?'volume':guessColor?'color':guessSize?'size':'custom';
        multiVariantState={selected:{},axis:inferred,axisLabel:ozonAxisLabels[inferred]||'自定义',attributeId:null,values:{},included:[],recommendation:null,dirty:false};
        dialog(`${productLabel(product)} · 多选销售规格`,renderMultiVariantPicker(product,multiVariantState));
        // No Ozon credentials leave a transparent heuristic; live data, when
        // available, overrides unmodified defaults only.
        try{
          const evidence=await api(`/api/products/${encodeURIComponent(id)}/ozon-variant-rules`,{});
          if(choosingVariant===id&&document.querySelector('#wb-dialog[open] .wb-sku-picker')){
            multiVariantState.recommendation=evidence;
            if(!multiVariantState.dirty&&evidence.suggested_axis){
              multiVariantState.axis=evidence.suggested_axis;
              multiVariantState.axisLabel=ozonAxisLabels[evidence.suggested_axis]||'自定义';
              const candidates=evidence.candidates.filter(c=>c.axis===evidence.suggested_axis);
              multiVariantState.attributeId=evidence.evidence==='live'&&candidates.length===1?candidates[0].id:null;
            }
            document.querySelector('#wb-dialog .wb-sku-picker').outerHTML=renderMultiVariantPicker(product,multiVariantState);
          }
        }catch(error){toast('Ozon 变体规则推荐暂不可用：'+error.message,'error');}
        return;
      }
      if(action==='variant-multi-choice'){
        const product=getState().products.find(p=>p.id===id);
        if(!product||choosingVariant!==id)throw new Error('销售规格选择已过期，请重新打开。');
        const group=product.source?.variant_groups?.[Number(button.dataset.groupIndex)];
        const value=button.dataset.optionLabel;
        if(!group?.values.some(o=>o.label===value))throw new Error('不是当前拼多多商品的真实规格选项。');
        const current=new Set(multiVariantState.selected[group.name]||[]);
        if(current.has(value))current.delete(value);else current.add(value);
        multiVariantState.selected[group.name]=[...current];
        multiVariantState.included=[];
        const view=document.querySelector('#wb-dialog .wb-sku-picker');
        if(view)view.outerHTML=renderMultiVariantPicker(product,multiVariantState);
        return;
      }
      if(action==='variant-multi-save'){
        const product=getState().products.find(p=>p.id===id);
        if(!product||choosingVariant!==id)throw new Error('销售规格选择已过期，请重新打开。');
        const holder=document.querySelector('#wb-dialog .wb-sku-picker');
        const groups=product.source.variant_groups||[];
        const combos=combinationsOf(multiVariantState.selected,groups,20,product.source?.sku_combinations||[]);
        if(!combos?.length)throw new Error('请至少勾选一个有效进货组合，最多20个。');
        const axis=holder.querySelector('[data-wf-rule-axis]')?.value||multiVariantState.axis;
        const axis_label=holder.querySelector('[data-wf-axis-label]')?.value.trim();
        const attribute_id=holder.querySelector('[data-wf-aspect-id]')?.value||null;
        if(multiVariantState.recommendation?.evidence==='live'&&!multiVariantState.recommendation.candidates.some(c=>String(c.id)===attribute_id&&c.axis===axis))throw new Error('选定的 Ozon 属性不是当前类目的真实变体属性，请重新选择。');
        const notes=holder.querySelector('[data-wf-rule-notes]')?.value.trim()||'';
        const variants=combos.map((selection,index)=>({selection,ozon_value:holder.querySelector(`[data-wf-variant-value="${index}"]`)?.value.trim(),include:holder.querySelector(`[data-wf-variant-include="${index}"]`)?.checked})).filter(item=>item.include);
        if(!variants.length)throw new Error('请勾选至少一行实际要出售的规格组合。');
        const result=await api(`/api/products/${encodeURIComponent(id)}/variants`,{axis,axis_label,notes,...(attribute_id?{attribute_id:Number(attribute_id)}:{}),variants:variants.map(({include,...item})=>item)});
        choosingVariant=null;
        document.querySelector('#wb-dialog')?.close();
        await refresh();
        const created=result.created||[];
        if(created.length&&getWorkflow().capabilities?.codex?.available){
          let started=0,failed=0;
          for(const child of created){
            try{await api(`/api/products/${encodeURIComponent(child.id)}/pipeline`,{ui_check:true});started++;}
            catch{failed++;}
          }
          await refresh();
          toast(`已建立 ${created.length} 个新规格、沿用 ${result.reused?.length||0} 个；自动启动 Codex ${started} 个${failed?'，失败 '+failed+' 个，请到商品卡片重试':''}。`,failed?'error':'success');
        }else toast(`已建立 ${created.length} 个新规格、沿用 ${result.reused?.length||0} 个；${created.length?'本机 Codex 未就绪，请到商品卡片启动转换。':'没有创建重复商品。'}`,'success');
        return;
      }
      if(action==='variant-choice'){
        const product=getState().products.find(p=>p.id===id);
        if(!product||choosingVariant!==id)throw new Error('规格选择已过期，请重新打开。');
        const index=Number(button.dataset.variantGroupIndex);
        const group=product.source?.variant_groups?.[index],label=button.dataset.variantLabel;
        if(!group?.values.some(item=>item.label===label))throw new Error('规格选项已经变化，请重新采集。');
        variantSelection[group.name]=label;
        const holder=document.querySelector('#wb-dialog .wb-sku-picker');
        if(holder)holder.outerHTML=renderVariantPicker(product,variantSelection);
        return;
      }
      if(action==='variant-save'){
        const product=getState().products.find(p=>p.id===id);
        if(!product||choosingVariant!==id)throw new Error('规格选择已过期，请重新打开。');
        const groups=product.source?.variant_groups||[];
        if(!groups.length||!groups.every(g=>g.values.some(o=>o.label===variantSelection[g.name])))throw new Error('请完成所有规格选择；未采集到的选项不能自行编造。');
        const selected_variant=groups.map(group=>({name:group.name,value:variantSelection[group.name]}));
        await api(`/api/products/${encodeURIComponent(id)}`,{source:{...product.source,selected_variant}},'PATCH');
        choosingVariant=null;
        document.querySelector('#wb-dialog')?.close();
        await refresh();
        if(getWorkflow().capabilities?.codex?.available){
          try{
            await api(`/api/products/${encodeURIComponent(id)}/pipeline`,{ui_check:true});
            await refresh();toast('已保存规格并开始 Codex 自动转换；其他信息将自动核对，无法证实的继续标记待补。','success');
          }catch(error){toast('规格已保存，但自动转换未启动：'+error.message+'。可从商品卡片重新启动自动转换。','error');}
        }else{
          toast('规格已保存。当前没有可用的本机 Codex 自动转换能力，请检查 Codex 登录/安装状态。','error');
        }
        return;
      }
      if(action==='choose-import'){document.querySelector('#wb-file-upload').click();return;}
      if(action==='close-dialog'){document.querySelector('#wb-dialog').close();return;}
      if(action==='copy-handoff'){await copy(document.querySelector('#wb-handoff-text').value,'任务已复制，可粘贴到 Codex。');return;}
      if(action==='edit-image'){
        const product=getState().products.find(p=>p.id===id);
        if(!product?.draft||['submitting','submitted','imported','unknown'].includes(product.status))
          throw new Error('请先转换成草稿，未提交 Ozon 的商品才允许编辑图片。');
        const materials=await api(`/api/products/${encodeURIComponent(id)}/materials`,undefined,'GET');
        const images=(materials.images||[]).filter(image=>image.status==='cached'
          &&/^[a-f0-9]{64}$/.test(image.sha256)
          &&['source','supplemental','converted_reference'].includes(image.origin));
        const unique=[...new Map(images.map(image=>[image.sha256,image])).values()];
        if(!unique.length)throw new Error('没有已下载的真实图片，请先整理商品资料。');
        editableImages={product_id:id,source_hash:materials.source_hash,images:unique,ocrRecords:materials.image_text?.records||[]};
        dialog('选择需要编辑的真实图片',`<p>按当前 SKU 的已验证图片选择，不能混用其他 SKU。编辑不会覆盖原图，也不能替代最终视觉审核。</p>
          <div class="wb-edit-image-list">${unique.map((image,index)=>`<button type="button" class="wb-edit-thumbnail" data-wf-action="image-edit-select" data-id="${esc(id)}" data-image-sha="${esc(image.sha256)}">
            <img src="/api/products/${encodeURIComponent(id)}/materials-image/${image.sha256}" alt="图片 ${index+1}" loading="lazy">
            <span>图片 ${index+1} · ${esc(image.origin==='converted_reference'?'已有成品':'来源图片')} · ${esc(image.sha256.slice(0,10))}</span>
          </button>`).join('')}</div>`);
        return;
      }
      if(action==='image-edit-select'){
        if(!editableImages||editableImages.product_id!==id)throw new Error('图片选择已失效，请重新打开。');
        const sourceSha=button.dataset.imageSha;
        if(!editableImages.images.some(image=>image.sha256===sourceSha))throw new Error('选中图片不存在。');
        const product=getState().products.find(p=>p.id===id);
        if(!product||product.sourceHash!==editableImages.source_hash)throw new Error('来源已变化，请重新打开图片。');
        document.querySelector('#wb-dialog')?.close();
        dialog('本机图片编辑 · 选区遮盖及俄语文字',`<div id="wb-image-editor"></div>`);
        const aiStatus=await api('/api/ai-image-status',undefined,'GET');
        await mountImageEditor(document.querySelector('#wb-image-editor'),{
          aiStatus,src:`/api/products/${encodeURIComponent(id)}/materials-image/${sourceSha}`,
          sourceSha,sourceHash:product.sourceHash,revision:product.revision,
          ocrRegions:editableImages.ocrRecords.find(record=>record.image_sha256===sourceSha)?.text_regions||[],
          selectedVariant:product.source?.selected_variant||[],
          onAiPreview:async payload=>api(`/api/products/${encodeURIComponent(id)}/ai-image-preview`,payload),
          onAiApply:async payload=>{
            const result=await api(`/api/products/${encodeURIComponent(id)}/ai-image-apply`,payload);
            document.querySelector('#wb-dialog')?.close();
            await refresh();
            toast('AI 修图已保存为待审核 PNG；旧图片托管与视觉审核失效。','success');
            return result;
          },
          onSave:async payload=>{
            const result=await api(`/api/products/${encodeURIComponent(id)}/image-edit`,payload);
            document.querySelector('#wb-dialog')?.close();
            await refresh();
            toast(`已保存 ${result.width}×${result.height} PNG；请重新托管并审核最终图片。`,'success');
          }
        });
        return;
      }
      if(action==='image-plan'){
        const plan=await api(`/api/products/${encodeURIComponent(id)}/image-work-plan`,undefined,'GET');
        dialog('当前商品 · 图片处理及审核清单',renderImageWorkPlan(plan));
        return;
      }
      if(action==='pipeline'){
        const result=await api(`/api/products/${encodeURIComponent(id)}/pipeline`,{ui_check:true});
        await refresh();toast(result.skipped?'已有转换稿，请继续完善资料。':'已开始整理图片、OCR 和 AI 转换，可在操作记录查看结果。','success');return;
      }
      if(action==='pipeline-host'){
        if(!getWorkflow().media?.configured)throw new Error('请先展开图片自动托管并配置 S3 存储。');
        const result=await api(`/api/products/${encodeURIComponent(id)}/pipeline`,{ui_check:true,auto_host:true});
        await refresh();
        toast(result.skipped?'转换内容已存在，图片已托管或仍需视觉复核。':'已安排 AI 转换及自动托管；最终图片仍需逐张审核，不会自动上架。','success');
        return;
      }
      if(action==='handoff'){
        const result=await api(`/api/products/${id}/codex`,{mode:'manual',ui_check:true});await refresh();
        dialog('资料已准备好，交给 Codex',`<p>当前提示词 v${esc(result.prompt_version)}。复制以下任务到 Codex，完成后点击“读取结果”；也可以启动本机自动转换。</p>${result.missing?.length?`<div class="notice warning">仍有 ${result.missing.length} 张图缺失，请先检查资料清单。</div>`:''}<textarea id="wb-handoff-text" rows="5" readonly>${esc(result.prompt)}</textarea><div class="wb-dialog-actions">${btn('copy-handoff','复制任务','','primary')}${btn('automatic','自动转换并导回',id)}<button class="button secondary" data-action="load-result" data-id="${result.batch.id}">读取 Codex 结果</button></div>`);return;
      }
      if(['ocr','automatic','host'].includes(action)){
        const suffix={ocr:'ocr',automatic:'codex',host:'host-images'}[action];
        await api(`/api/products/${id}/${suffix}`,action==='automatic'?{mode:'automatic',ui_check:true}:{});
        document.querySelector('#wb-dialog')?.close();await refresh();toast('任务已开始，可在操作记录中检查进度。');return;
      }
      if(action==='status'){const result=await api(`/api/products/${id}/publication-status`,{});await refresh();dialog('Ozon 平台核验',`<p>${esc(result.summary.note)}</p><pre class="wb-json">${esc(JSON.stringify(result.summary,null,2))}</pre>`);return;}
      if(action==='stock-reconcile'){
        const operation=getState().products.find(p=>p.id===id)?.stockOperation;
        if(operation?.status!=='unknown')throw new Error('请刷新后检查库存状态。');
        dialog('核对结果不明确的库存操作',`<p>请先在卖家后台核对该货号、仓库 ${esc(operation.warehouse_id)}，以及上次请求数量 ${esc(operation.stock)}。保存核对只解除拦截，不重新发送库存。</p><form data-wf-form="stock-reconcile" data-id="${esc(id)}" data-operation="${esc(operation.id)}"><label>后台核对结果<select name="outcome" required><option value="">请选择实际核对结果</option><option value="applied">上次库存已应用</option><option value="not_applied">上次库存未应用</option></select></label><label>核对依据<textarea name="evidence" minlength="10" maxlength="2000" required placeholder="记录货号、仓库、当前库存与核对时间"></textarea></label><button class="button primary" type="submit">记录已核对结果</button></form>`);return;
      }
      if(action==='stock'){
        let warehouses;try{warehouses=await api('/api/ozon/warehouses',{});}catch(error){warehouses={error:error.message};}
        dialog('设置真实仓库库存',`<p>此操作会修改 Ozon 库存。填写实际可履约数量；不从商品套装件数推算库存。</p><details><summary>查看平台仓库列表</summary><pre class="wb-json">${esc(JSON.stringify(warehouses,null,2))}</pre></details><form data-wf-form="stock" data-id="${id}"><label>仓库 ID<input name="warehouse_id" type="number" min="1" required></label><label>可售库存<input name="stock" type="number" min="0" required></label><button class="button primary" type="submit">提交这件商品的库存</button></form>`);return;
      }
      if(action.startsWith('capture-')){await api(`/api/capture-jobs/${id}/${action==='capture-retry'?'retry':'cancel'}`,{});await refresh();return;}
      if(action==='apply-suggestion'){
        const suggestion=getWorkflow().tasks.find(t=>t.id===id)?.output?.prompt_suggestion;
        if(!suggestion)throw new Error('没有可用的提示词建议。');
        dialog('检查提示词优化',`<p>固定发布规则继续生效，保存后生成新版本。</p><form data-wf-form="prompts"><label>优化后的指令<textarea name="instructions" rows="8">${esc(suggestion.instructions)}</textarea></label><label>修改原因<input name="reason" value="${esc(suggestion.reason)}" required></label><button class="button primary" type="submit">应用为新版本</button></form>`);
      }
    });
  });
  let polling=false;
  setInterval(async()=>{
    if(polling||handling||document.hidden)return;
    const wf=getWorkflow();
    if(!wf.captures?.some(j=>['queued','opening','waiting_user'].includes(j.status))&&!wf.tasks?.some(t=>t.status==='running'))return;
    polling=true;
    try{
      const editing=document.querySelector('dialog[open]')||document.activeElement?.matches('input,textarea,select')||document.querySelector('details[open]');
      if(!editing)await refresh();
      else{
        // Keep job status alive without discarding text the operator is editing.
        const response=await fetch('/api/workflow',{cache:'no-store'});
        if(!response.ok)return;
        const latest=await response.json();
        Object.assign(getWorkflow(),latest);
        const status=document.querySelector('#wb-capture-status');
        if(status)status.outerHTML=renderCaptureStatus(latest);
        const activity=document.querySelector('.wb-activity');
        if(activity&&!activity.querySelector('details[open]'))activity.outerHTML=renderActivity(latest);
      }
    }catch{}finally{polling=false;}
  },5000);
}
