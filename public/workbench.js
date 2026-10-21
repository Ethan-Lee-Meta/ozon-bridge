const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const time=value=>value?new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
const btn=(action,label,id='',kind='secondary')=>`<button type="button" class="button ${kind}" data-wf-action="${action}" data-id="${esc(id)}">${label}</button>`;
const stages={collected:'等待整理 / 转换',converted:'已导入 · 待检查',submitted:'已提交 · 等待回执',submitting:'正在提交',imported:'已导入 Ozon · 待核验',error:'需要处理',unknown:'结果待确认'};
const taskTypes={prepare:'下载与整理',ocr:'本机文字识别',codex:'Codex 自动转换','host-images':'图片托管'};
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
function selectedVariantText(product){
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
  ${products.length?`<div class="wb-product-grid">${products.map(p=>productCard(p,wf)).join('')}</div>`:`<div class="wb-empty"><span>↗</span><h3>工作区当前没有商品</h3><p>可以通过上方链接采集新商品，也可以从下方恢复已移出的商品。</p><button class="button secondary" data-action="demo">用示例了解流程</button></div>`}
  ${archived.length?`<details class="wb-archived"><summary>已移出工作区 · ${archived.length} 件（可恢复）</summary><div class="wb-archived-list">${archived.map(p=>`<div class="wb-archived-entry"><div><b>${esc(productLabel(p))}</b><span>${esc(p.source?.title||'未命名商品')}</span></div>${btn('product-restore','恢复到工作区',p.id,'secondary')}</div>`).join('')}</div></details>`:''}</section>
  ${renderActivity(wf)}
  <div class="wb-bottom-note">软件下载、打包、上传和本机 OCR 不调用模型；Codex 阅读、检查、转换和生成图片会消耗用量。</div>`;
}
function productCard(p,wf){
  const busy=wf.tasks?.find(t=>t.product_id===p.id&&t.status==='running');
  const published=['submitted','submitting','imported','unknown'].includes(p.status);
  const main=p.status==='imported'?btn('status','核验可售状态',p.id,'primary'):published?btn('status','查看平台状态',p.id,'primary'):p.draft?btn('publish','检查并上架',p.id,'primary'):p.imageText?.records?.length?btn('handoff','交给 Codex 转换',p.id,'primary'):btn('prepare','下载并整理资料',p.id,'primary');
  const variantAvailable=(p.source?.variant_groups||[]).length>0;
  const variantChosen=Array.isArray(p.source?.selected_variant)&&p.source.selected_variant.length===p.source?.variant_groups?.length&&variantAvailable;
  const cached=p.imageText?.records?.find(r=>r.source_url===p.source?.images?.[0]);
  const converted=p.convertedImages?.[0];
  const image=converted?`/api/products/${p.id}/materials-image/${converted.sha256}`:cached?`/api/products/${p.id}/materials-image/${cached.image_sha256}`:imageUrl(p.source?.images?.[0]);
  const problems=(p.errors||[]).map(message=>({kind:'error',raw:typeof message==='string'?message:JSON.stringify(message)}));
  const missing=(p.draft?.missing_fields||[]).map(message=>({kind:'missing',...classifyMissingField(message)}));
  const issueCount=problems.length+missing.length;
  const phase=p.publication?.summary?.stage==='on_sale'?'平台已核验可售':stages[p.status]||'待处理';
  return `<article class="wb-product"><div class="wb-product-top"><div class="wb-cover">${image?`<img src="${esc(image)}" alt="${converted?'俄语转换图预览':'商品原图'}" loading="lazy" referrerpolicy="no-referrer">`:'<span>暂无图片</span>'}</div><div class="wb-product-intro"><span class="wb-badge ${p.sample?'sample':''}">${p.sample?'示例 · 不会真实发布':esc(phase)}</span><span class="wb-product-number">${esc(productLabel(p))}</span><h3>${esc(p.source?.title||'未命名商品')}</h3>${p.draft?.name?`<p class="wb-russian">${esc(p.draft.name)}</p>`:''}<p class="wb-product-variant">${esc(selectedVariantText(p))}</p><p class="wb-product-count">${p.source?.images?.length||0} 张候选原图 <i>·</i> ${p.imageText?.records?.length||0} 张已有识别记录${p.convertedImages?.length?` <i>·</i> ${p.convertedImages.length} 张转换成品图`:""}</p></div></div>
  ${busy?`<div class="wb-progress"><span class="spinner"></span>${esc(busy.message)}</div>`:''}${issueCount?`<details class="wb-issues"><summary>${issueCount} 项需要处理 · 按阶段查看修复入口</summary><div class="wb-issues-note">这是草稿待补资料，不等于 Ozon 平台报错。修复后需重新检查草稿，不能仅删除提示文字。</div><ul>${problems.map(item=>`<li class="wb-issue"><strong>程序提示</strong><p>${esc(item.raw)}</p></li>`).join('')}${missing.map(item=>`<li class="wb-issue"><strong>${esc(item.stage)}</strong><p class="wb-issue-description">${esc(item.raw)}</p><p class="wb-issue-guidance">${esc(item.hint)}</p>${issueAction(item,p.id)}</li>`).join('')}</ul></details>`:''}
  <div class="wb-product-actions">${!published?btn('variant',variantChosen?'更改销售规格':'选择销售规格',p.id,variantChosen?'secondary':'primary'):''}${busy?'<button class="button primary" disabled>任务进行中…</button>':main}<button class="button secondary" data-action="view-materials" data-id="${esc(p.id)}">查看全部资料</button><button class="row-link" data-action="download-source-package" data-id="${esc(p.id)}">下载 ZIP ↓</button></div>
  <div class="wb-product-management">${busy?'<span class="wb-deletion-disabled">任务进行中，暂不可删除</span>':published?btn('product-archive','移出工作区',p.id,'danger-text'):btn('product-delete','删除商品',p.id,'danger-text')}</div>
  <details class="wb-more"><summary>更多操作与高级资料</summary><div class="wb-more-actions">${!published?`${btn('ocr','识别图片文字',p.id)}${btn('handoff','复制 Codex 任务',p.id)}${btn('automatic','自动转换并导回',p.id)}${btn('host','托管转换图片',p.id)}`:''}<button class="button secondary" data-action="edit" data-id="${p.id}">编辑 / 审核</button><button class="button secondary" data-action="listing-context" data-id="${p.id}">采购与适配</button>${p.status==='imported'?`${btn('stock','设置仓库库存',p.id)}${p.stockOperation?.status==='unknown'?btn('stock-reconcile','核对上次库存操作',p.id):''}${btn('status','查询平台状态',p.id)}`:''}</div>${p.publication?`<pre class="wb-json">${esc(JSON.stringify(p.publication.summary,null,2))}</pre>`:''}</details></article>`;
}
export function renderActivity(wf={}) {
  const entries=[...(wf.captures||[]).map(t=>({...t,type:'capture'})),...(wf.tasks||[])].sort((a,b)=>b.created_at.localeCompare(a.created_at)).slice(0,20);
  return `<section class="wb-activity"><div class="wb-section-title"><div><h2>操作记录</h2><p>同一份记录，检查手动与自动操作的真实结果。</p></div><span>${entries.length} 条最近记录</span></div>${entries.length?entries.map(t=>`<article class="wb-log"><span class="wb-log-dot ${esc(t.status)}"></span><div><div class="wb-log-title"><b>${esc(t.type==='capture'?'链接采集':taskTypes[t.type]||t.type)}</b><span>${esc(taskStates[t.status]||t.status)}</span><time>${time(t.created_at)}</time></div><p>${esc(t.error||(t.type==='capture'&&t.status==='completed'?'商品采集完成；下载与识字结果见独立整理记录。':t.message)||'')}</p>${t.type==='capture'?`<a href="${esc(t.url)}" target="_blank" rel="noopener noreferrer">查看本次商品链接 ↗</a>`:''}${t.type==='capture'&&['waiting_user','queued','opening'].includes(t.status)?`<div class="actions">${btn('capture-retry','重新领取',t.id)}${btn('capture-cancel','取消',t.id)}</div>`:''}${t.output||t.navigation?`<details><summary>查看输出与检查结果</summary><pre class="wb-json">${esc(JSON.stringify(t.output||t.navigation,null,2))}</pre></details>`:''}${t.output?.prompt_suggestion?btn('apply-suggestion','检查并应用提示词优化',t.id):''}</div></article>`).join(''):'<p class="wb-empty-log">还没有操作记录。采集、识别和转换后会显示在这里。</p>'}</section>`;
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
export function installWorkbench({api,refresh,getState,getWorkflow,toast,copy,publish}) {
  let handling=false;
  let choosingVariant=null;
  let variantSelection={};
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
    if(!event.target.matches('[data-wf-upload]'))return;
    const input=event.target,file=input.files?.[0];if(!file)return;
    perform(null,async()=>{if(file.size>60*1024*1024)throw new Error('完整转换包超过60 MB，请缩小批次。');const data=JSON.parse((await file.text()).replace(/^\uFEFF/,''));if(data.kind!=='ozon-conversion-bundle')throw new Error('请选择包含图片与审核的 ozon-conversion-bundle 完整结果包。');const check=await api('/api/conversion-bundles?dry_run=1',data);if(!check.can_apply)throw new Error('该商品已提交或锁定，不能重复导入发布。');const result=await api('/api/conversion-bundles',data);await refresh();toast(`已导入 ${result.imported} 款完整图文，请检查后上架。`,'success');});
  });
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-wf-action]');if(!button)return;
    const action=button.dataset.wfAction,id=button.dataset.id;
    // Publishing uses the existing validation flow, which owns its busy state.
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
        dialog(`${productLabel(product)} · 选择销售规格`,renderVariantPicker(product,variantSelection));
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
            await api(`/api/products/${encodeURIComponent(id)}/codex`,{mode:'automatic',ui_check:true});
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
      if(action==='handoff'){
        const result=await api(`/api/products/${id}/codex`,{mode:'manual',ui_check:true});await refresh();
        dialog('资料已准备好，交给 Codex',`<p>当前提示词 v${esc(result.prompt_version)}。复制以下任务到 Codex，完成后点击“读取结果”；也可以启动本机自动转换。</p>${result.missing?.length?`<div class="notice warning">仍有 ${result.missing.length} 张图缺失，请先检查资料清单。</div>`:''}<textarea id="wb-handoff-text" rows="5" readonly>${esc(result.prompt)}</textarea><div class="wb-dialog-actions">${btn('copy-handoff','复制任务','','primary')}${btn('automatic','自动转换并导回',id)}<button class="button secondary" data-action="load-result" data-id="${result.batch.id}">读取 Codex 结果</button></div>`);return;
      }
      if(['prepare','ocr','automatic','host'].includes(action)){
        const suffix={prepare:'prepare',ocr:'ocr',automatic:'codex',host:'host-images'}[action];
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
