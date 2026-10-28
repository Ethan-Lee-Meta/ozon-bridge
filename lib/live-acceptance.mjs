import { textPolicyFindings, isNoBrand } from './content-policy.mjs';
import { capacityMappingIssue } from './variant-plan.mjs';

// Read-only evidence audit for the two specifically requested real PDD products.
// Every PASS is backed by locally stored real-source fields or actual cached bytes.
// It does not scrape a PDD account, call Ozon, generate content or publish anything.
const GOODS_0009='853664129919';
const FLASK=/(?:酒壶|随身壶|便携酒瓶|hip\s*flask|фляг)/iu;
const noGift=/(?:送|赠品|礼物|礼盒|漏斗|酒杯|套餐|配件)/u;
const isSha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/i.test(value);
function goodsId(url){
  if(typeof url!=='string')return null;
  try{
    const u=new URL(url);
    if(!['yangkeduo.com','pinduoduo.com','pdd.com'].some(host=>u.hostname===host||u.hostname.endsWith('.'+host)))return null;
    const id=u.searchParams.get('goods_id')||u.searchParams.get('goodsId');
    return /^\d{1,30}$/.test(id||'')?id:null;
  }catch{return null;}
}
const itemName=p=>String(p?.source?.title||'').slice(0,100);
function targetCandidates(products,target){
  if(target==='0009')return products.filter(p=>!p.variantParentId&&Number(p.productNo)===9);
  return products.filter(p=>!p.variantParentId&&FLASK.test(String(p.source?.title||'')));
}
const check=(code,status,detail)=>({code,status,detail});
const normalizedSelection=selection=>Array.isArray(selection)?
  selection.map(x=>String(x?.name||'').trim()+'\u0000'+String(x?.value||'').trim()).sort().join('\u0001'):'';
const publicImage=(url)=>typeof url==='string'&&/^https:\/\//i.test(url);
function auditChild(p,parent,material){
  const checks=[];
  const selection=p.source?.selected_variant;
  const rows=parent.source?.sku_combinations||[];
  const match=rows.find(row=>normalizedSelection(row.selection)===normalizedSelection(selection));
  checks.push(check('sku_selection',!selection?.length?'blocked':match?'passed':'pending',
    !selection?.length?'该销售子商品还没有明确选择真实采购规格。':
    match?'选项逐项匹配来源的真实 SKU 组合记录。':'子商品规格没有可对应的真实 SKU 组合行；不能冒充有可售组合证据。'));
  checks.push(check('sku_identity',match?.source_sku_id?'passed':'pending',
    match?.source_sku_id?'已记录本采购组合的源 SKU ID。':'未取得该组合的真实 SKU ID，采购价与库存不能据此确认。'));
  if(p.source?.ozon_variant){
    const axis=String(p.source.ozon_variant.axis||''),value=String(p.source.ozon_variant.value||'');
    checks.push(check('ozon_variant_mapping',axis==='volume'&&!noGift.test(value)?'passed':'pending',
      axis==='volume'&&!noGift.test(value)?'Ozon 展示属性已选择容量，未把赠品作为规格值；是否同卡仍需实际平台验证。':
      '检查 Ozon 容量/规格映射：赠品不能作为容量规格值。'));
  }else checks.push(check('ozon_variant_mapping','pending','未确认 Ozon 的容量规格映射与实时变体属性。'));
  if(p.source?.ozon_variant?.axis==='volume'){
    const issue=capacityMappingIssue(selection,p.source.ozon_variant.value);
    checks.push(check('capacity_source_consistency',issue?'failed':'passed',
      issue||'来源明确的容积单位与 Ozon 展示值未发现冲突；仍须核实实际容量和实物。'));
  }
  if(!isSha(p.sourceHash))checks.push(check('sku_source_digest','blocked','缺少当前 SKU 来源版本 SHA-256。'));
  else checks.push(check('sku_source_digest','passed','销售子 SKU 已绑定来源摘要。'));
  if(material?.source_hash&&material.source_hash!==p.sourceHash)
    checks.push(check('material_source_digest','failed','真实材料包的来源摘要与当前销售 SKU 不一致；可能使用过期图片。'));
  else checks.push(check('material_source_digest',material?.manifest?'passed':'pending',
    material?.manifest?'已读取当前 SKU 的本机材料清单。':'尚未取得当前 SKU 的本地资料清单；不能声明资料包通过。'));
  const output=material?.images||[];
  const manifestImages=material?.manifest?.images||[];
  const other=manifestImages.filter(image=>image.sku_relevance==='other_sku');
  const hasVerifiedManifest=Boolean(material?.manifest&&Array.isArray(material.manifest.images));
  checks.push(check('cross_variant_image',other.length?'failed':hasVerifiedManifest?'passed':'pending',
    other.length?'来源材料清单出现明确标记为其他 SKU 的图片。':
    hasVerifiedManifest?'来源清单未包含明确标记的其他 SKU 图片；共享图适用性仍需核实。':
    '无法读取带 SKU 关联标记的真实材料清单，不得宣称无串规格。'));
  const missing=output.filter(image=>image.status==='missing');
  checks.push(check('local_images',output.filter(image=>image.status==='cached').length&&missing.length===0?'passed':'pending',
    '实际本地备份 '+output.filter(image=>image.status==='cached').length+' 张，未成功备份 '+missing.length+' 张。'));
  const ocrRecords=material?.image_text?.records||[];
  const sourceImages=output.filter(image=>image.status==='cached'&&image.origin!=='converted_reference');
  checks.push(check('image_ocr',sourceImages.length&&sourceImages.every(image=>ocrRecords.some(rec=>rec.image_sha256===image.sha256))?'passed':'pending',
    '来源图 '+sourceImages.length+' 张，对应有真实 OCR 记录 '+sourceImages.filter(image=>ocrRecords.some(rec=>rec.image_sha256===image.sha256)).length+' 张。OCR 完成不代表内容或品牌已视觉核实。'));
  checks.push(check('russian_draft',p.draft?'passed':'pending',
    p.draft?'已经导入本 SKU 的独立 Ozon 草稿（并非商品已上架）。':'尚未导入当前来源的俄语 Ozon 草稿。'));
  if(p.draft){
    const findings=textPolicyFindings(p.draft,material?.listing_context);
    checks.push(check('russian_text_policy',findings.length?'failed':'passed',
      findings.length?'发布文案初筛发现 '+findings.length+' 处问题：'+findings.map(x=>x.slice(0,130)).join('；'):
      '发布标题、描述及属性通过本机俄文/平台/店铺/发退货承诺规则初筛；不能代替逐字人工审查。'));
    const brand=p.contentReview?.brand;
    const brandEvidence=brand?.mode==='no_brand'&&isNoBrand(brand.value)
      &&Number.isSafeInteger(brand.attribute_id)&&brand.attribute_id>0
      &&Number.isSafeInteger(brand.dictionary_value_id)&&brand.dictionary_value_id>0
      &&Boolean(brand.dictionary_checked_at&&brand.dictionary_source)
      &&p.draft.attributes?.some(a=>a.id===brand.attribute_id&&a.values?.some(v=>v.dictionary_value_id===brand.dictionary_value_id&&v.value===brand.value));
    checks.push(check('brand_evidence',brandEvidence?'passed':'pending',
      brandEvidence?'本机 Ozon 无品牌属性与字典审核记录匹配；最终仍需当前类目实时预检，不要求实物或包装品牌证明。':
      '尚未记录匹配的 Ozon 无品牌属性与字典核验，不要求实物或包装品牌证明。'));
    const missingFields=Array.isArray(p.draft.missing_fields)?p.draft.missing_fields:[];
    checks.push(check('draft_missing_fields',missingFields.length?'pending':'passed',
      '草稿待补字段数量 '+missingFields.length+'；只有最终平台预检才能确认字段真实有效。'));
    const assets=p.convertedImages||[];
    checks.push(check('final_image_hosting',assets.length&&assets.every(i=>isSha(i.sha256)&&publicImage(i.url))?'passed':'pending',
      '成品图 '+assets.length+' 张，具有 HTTPS 托管地址 '+assets.filter(i=>publicImage(i.url)).length+' 张；还需确认 CDN 字节核验和内容审查。'));
    checks.push(check('content_review',p.contentReview?.publish_ready===true?'passed':'pending',
      p.contentReview?.publish_ready===true?'本机存在内容审核标记；仍需当前版本和最终图像字节复核。':'未记录可确认通过的当前草稿品牌、宣传和逐张视觉审核。'));
  }
  return {product_id:p.id,product_no:p.productNo??null,status:p.status,selected_variant:Array.isArray(selection)?selection.map(x=>({name:String(x.name||'').slice(0,60),value:String(x.value||'').slice(0,100)})):[],
    source_sku_id:match?.source_sku_id||null,checks};
}
export function auditLiveTargets(state,materialById={}){
  if(!state||!Array.isArray(state.products))throw new Error('验收需要真实本机商品库快照。');
  const products=state.products,results=[];
  for(const target of ['0009','flask']){
    const possible=targetCandidates(products,target);
    if(possible.length!==1){
      results.push({target,found:false,product_id:null,product_no:target==='0009'?9:null,
        checks:[check('identify_product','blocked',possible.length?'匹配到多个酒壶/来源记录，需要在本机先明确是哪一条，不能随机选择。':
          target==='0009'?'本机没有编号 #0009 的商品记录；不能把 goods_id 当成已经完成的采集。':
            '本机未发现标题可识别为酒壶的货源记录；尚无真实酒壶源链接。')]});
      continue;
    }
    const p=possible[0],id=goodsId(p.source?.url),checks=[],expected=target==='0009'?GOODS_0009:null;
    if(target==='flask'&&Number(p.productNo)===9){
      results.push({target,found:false,product_id:null,product_no:null,
        checks:[check('identify_product','blocked','酒壶与商品 #0009 指向同一条本机货源记录；本轮要求两件不同商品，不能将一次采集当成两件验收。')]});
      continue;
    }
    if(target==='0009'){
      checks.push(check('pdd_goods_identity',id===expected?'passed':'blocked',
        id===expected?'当前 #0009 的来源链接确实包含 goods_id='+expected+'。':
        '本机 #0009 的商品来源 ID '+(id||'未记录')+' 与指定 '+expected+' 不符，禁止继续当作同一商品验收。'));
    }else checks.push(check('pdd_goods_identity',id?'passed':'blocked',
      id?'酒壶具有拼多多规范 goods_id。':'酒壶没有可校验的拼多多原始商品链接。'));
    checks.push(check('source_capture',p.source?.capturedAt&&p.source?.title?'passed':'pending',
      p.source?.capturedAt?'存在商品页标题和采集时间。':'缺少完整的真实页面采集时间/标题记录。'));
    const groups=p.source?.variant_groups||[],rows=p.source?.sku_combinations||[];
    checks.push(check('pdd_sku_options',groups.length?'passed':'blocked',
      groups.length?'采集到 '+groups.length+' 组来源规格选项。':'未从真实拼多多页面取得任何规格选项。'));
    checks.push(check('pdd_sku_rows',rows.length?'passed':'pending',
      rows.length?'采集到 '+rows.length+' 条来源 SKU 组合证据；仍需核实组合即时售价和库存。':
        '没有真实 SKU 组合行。仅凭颜色/容量选项不能声称所有组合真实可购买。'));
    const children=products.filter(x=>x.variantParentId===p.id);
    const singleReady=target==='0009'&&!children.length&&Array.isArray(p.source?.selected_variant)&&p.source.selected_variant.length>0;
    checks.push(check('selected_sales_skus',children.length||singleReady?'passed':'pending',
      children.length?'创建 '+children.length+' 条独立销售 SKU。':
      singleReady?'商品 #0009 已明确选择一款来源规格，按单 SKU 模式进行材料与草稿审核。':
      '还没有明确选择要销售的真实 SKU。'));
    if(target==='flask'){
      checks.push(check('flask_multi_select',children.length>=2?'passed':'pending',
        children.length>=2?'酒壶确实创建多个子 SKU，需逐条检查容量。':'酒壶计划按容量多选，尚未证实至少两款销售子 SKU。'));
      const capacities=children.map(c=>String(c.source?.ozon_variant?.value||'').replace(/\s+/g,'').toLowerCase());
      const validCapacities=capacities.every(value=>/^\d+(?:[.,]\d+)?(?:ml|мл|l|л)$/iu.test(value));
      checks.push(check('flask_capacity_uniqueness',children.length>=2&&validCapacities&&new Set(capacities).size===capacities.length?'passed':'pending',
        children.length>=2&&validCapacities&&new Set(capacities).size===capacities.length?
          '所有选中酒壶 SKU 的 Ozon 显示容量均明确且各不相同。':
          '未证明每款酒壶有不同的独立容量；不能用不同赠品或礼盒冒充容量变体。'));
    }
    const assessed=children.length?children:target==='0009'?[p]:[];
    const childReports=assessed.map(child=>auditChild(child,p,materialById[child.id]));
    const duplicateOffers=new Set(),duplicateKeys=new Set(),collision=[];
    for(const child of children){
      const offer=child.draft?.offer_id;
      if(offer){if(duplicateOffers.has(offer))collision.push('offer_id');duplicateOffers.add(offer);}
      const key=normalizedSelection(child.source?.selected_variant);
      if(key){if(duplicateKeys.has(key))collision.push('重复来源规格');duplicateKeys.add(key);}
    }
    checks.push(check('sku_uniqueness',collision.length?'failed':children.length?'passed':'pending',
      collision.length?'发现重复的销售货号或规格组合：'+[...new Set(collision)].join('、'):
        '不同销售 SKU 的规格与 offer_id 未发现明确重复；未填写的货号仍应补齐。'));
    const missingMaterial=assessed.filter(x=>!materialById[x.id]).map(x=>String(x.productNo??x.id).slice(0,80));
    if(missingMaterial.length)checks.push(check('local_material_access','pending',
      '无法读取子 SKU 的实际本地材料清单：'+missingMaterial.join('、')+'。'));
    results.push({target,found:true,product_id:p.id,product_no:p.productNo??null,
      source_goods_id:id,source_title:itemName(p),
      source_hash:isSha(p.sourceHash)?p.sourceHash:null,variant_groups:groups.length,real_sku_rows:rows.length,
      selected_child_skus:children.length,checks,children:childReports});
  }
  const statuses=results.flatMap(p=>[...p.checks,...(p.children||[]).flatMap(c=>c.checks)].map(c=>c.status));
  return {schema_version:'1.0',kind:'two-product-real-evidence-audit',
    checked_at:new Date().toISOString(),
    overall:statuses.some(s=>s==='blocked'||s==='failed')?'blocked':statuses.some(s=>s==='pending')?'pending':'local_evidence_complete',
    targets:results,live_pdd_session_verified:false,live_ozon_preflight_verified:false,ozon_published_by_audit:false,
    note:'本报告只读本机真实保存的商品记录、已缓存的图片和材料。通过仅指有对应字段或本地证据，不等于这次重新登录拼多多、实时 SKU 可买、Ozon 类目/价格通过或实际发布。'};
}
