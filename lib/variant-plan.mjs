import { InputError } from './formats.mjs';
import { liveVariantAxes,variationValuesEquivalent } from './ozon-variant-rules.mjs';

const axes=new Set(['volume','color','size','quantity','model','custom','weight','scent','diameter','memory','cover','pattern']);
const clean=(v,max)=>typeof v==='string'?v.trim().slice(0,max):'';
export const MAX_VARIANTS=20;

// Names like "约5斤酒壶" and "88盎司" do not establish an exact mL
// capacity. Mass-based Chinese trade sizes and volume labels must not be
// silently equated. Where the supplier explicitly shows mL/L, require an
// exact one-to-one mapping to the Ozon volume value.
const volumeMl = text => {
  const match=String(text||'').trim().match(/^(\d+(?:[.,]\d+)?)\s*(ml|毫升|l|升)$/iu);
  if(!match)return null;
  const value=Number(match[1].replace(',','.'));
  return Number.isFinite(value)&&value>0?value*(/^(?:l|升)$/iu.test(match[2])?1000:1):null;
};
const sourceCapacityMl = text => [...String(text||'').matchAll(/(?:^|[^\d])(\d+(?:[.,]\d+)?)\s*(ml|毫升|l|升)(?![a-z])/giu)]
  .map(match=>volumeMl(match[1]+match[2])).filter(x=>x!==null);
export function capacityMappingIssue(selection,ozonValue){
  const mapped=volumeMl(ozonValue);
  if(mapped===null)return null;
  const words=(selection||[]).map(s=>String(s?.value||''));
  const options=[...new Set(words.flatMap(sourceCapacityMl))];
  if(options.length){
    if(options.length!==1)return '来源选项提到了多个不同容量，不能确定 Ozon 的唯一容量值。';
    if(Math.abs(mapped-options[0])>0.001)return 'Ozon 容量 '+ozonValue+' 与来源明确标注的 '+options[0]+' ml 不一致，禁止错误映射。';
    return null;
  }
  if(words.some(text=>/(?:^|[^\d])\d+(?:[.,]\d+)?\s*(?:斤|两|盎司|(?:fl\s*)?oz)(?![a-z])/iu.test(text)))
    return '来源规格仅含“斤/两/盎司”等约量或质量单位，不能直接换算成 '+ozonValue+'。请向供货商核实实物的明确毫升容量，并选择有相应证据的来源规格。';
  return null;
}


export function normalizeVariantPlan(source,raw) {
  const groups=source?.variant_groups||[];
  if(!groups.length) throw new InputError('先从拼多多商品的规格弹层采集真实选项。');
  if(!raw||!axes.has(raw.axis)) throw new InputError('请选择在 Ozon 展示的规格类型。');
  const axisLabel=clean(raw.axis_label,40);
  if(!axisLabel)throw new InputError('Ozon 规格属性名称不能为空。');
  const notes=clean(raw.notes||'',500);
  const attributeId=raw.attribute_id==null?null:Number(raw.attribute_id);
  if(attributeId!==null&&(!Number.isSafeInteger(attributeId)||attributeId<=0))throw new InputError('Ozon 规格属性 ID 必须来自实际类目属性列表。');
  if(!Array.isArray(raw.variants)||!raw.variants.length||raw.variants.length>MAX_VARIANTS)throw new InputError(`每次只能选择 1–${MAX_VARIANTS} 个实际销售规格。`);
  const unique=new Set(),values=new Set();
  const variants=raw.variants.map((entry,index)=>{
    const selected=entry?.selection;
    if(!Array.isArray(selected)||selected.length!==groups.length)throw new InputError(`第${index+1}个销售组合未完成全部规格分组。`);
    const normalized=groups.map(group=>{
      const same=selected.filter(item=>item?.name===group.name);
      if(same.length!==1||!group.values.some(value=>value.label===same[0]?.value))throw new InputError(`第${index+1}个组合包含虚构、重复或无效的拼多多选项。`);
      return {name:group.name,value:same[0].value};
    });
    const key=JSON.stringify(normalized);
    if(source.sku_combinations?.length&&!source.sku_combinations.some(row=>JSON.stringify(row.selection)===key))throw new InputError('该规格组合不在拼多多真实 SKU 列表中，不能创建虚构组合。');
    if(unique.has(key))throw new InputError('不能重复创建相同的采购规格组合。');
    unique.add(key);
    const ozonValue=clean(entry.ozon_value,100);
    if(!ozonValue)throw new InputError(`请给第${index+1}个组合填写 Ozon 展示值，或选择可自动识别的规格。`);
    if(raw.axis==='volume'){
      const issue=capacityMappingIssue(normalized,ozonValue);
      if(issue)throw new InputError('第'+(index+1)+'个容量映射缺少证据：'+issue);
    }
    if(values.has(ozonValue.toLowerCase()))throw new InputError('多个进货规格的 Ozon 展示值重复，买家无法区分，请修改或只选一款。');
    values.add(ozonValue.toLowerCase());
    return {selection:normalized,ozon_value:ozonValue,key};
  });
  return {axis:raw.axis,axis_label:axisLabel,attribute_id:attributeId,notes,variants};
}

export function suggestedOzonValue(selection,axis) {
  const values=(selection||[]).map(x=>String(x.value||''));
  if(axis==='volume'){
    const matches=values.join(' ').match(/(?:^|[^\d])(?:\d+(?:\.\d+)?)\s*(?:毫升|ml|mL|升|l|L)(?![a-z])/gi)||[];
    const distinct=[...new Set(matches.map(s=>{
      const m=s.match(/(\d+(?:\.\d+)?)\s*(毫升|ml|升|l)/i);
      return m ? `${m[1]} ${/^(升|l)$/i.test(m[2])?'L':'ml'}` : '';
    }).filter(Boolean))];
    return distinct.length===1?distinct[0]:'';
  }
  return '';
}

/**
 * This is a conservative preflight gate, not a prediction of marketplace UI.
 * Reject a grouped publication unless real live category metadata and one-to-one
 * variant/model attributes were supplied in every SKU's independent draft.
 */
export function validateOzonVariantGroup(product,siblings,selectedIds,liveAttributes,verifiedDictionaries={}) {
  const mapping=product.source?.ozon_variant;
  if(!mapping)return [];
  const errors=[];
  if(mapping.axis==='volume'){
    const issue=capacityMappingIssue(product.source?.selected_variant,mapping.value);
    if(issue)errors.push('货源容量证据不一致：'+issue);
  }
  if(!Array.isArray(siblings)||!siblings.length)return [...errors,'该变体缺少本机货源组关联，请检查商品来源与SKU追溯。'];
  if(siblings?.length===1)return errors; // Standalone is okay, but unsupported capacity conversions remain blocked.
  if(siblings?.some(p=>!selectedIds.includes(p.id)))errors.push('此商品属于多规格组，请一次选择整组 SKU 做发布前核验，避免部分规格孤立上架。');
  if(siblings?.some(p=>!p.draft))errors.push('同组还有规格未完成转换；请先逐款生成独立草稿。');
  if(siblings?.some(p=>p.draft && product.draft && (p.draft.description_category_id!==product.draft.description_category_id||p.draft.type_id!==product.draft.type_id)))errors.push('同组规格不属于相同 Ozon 类目与商品类型，不能保证合并。');
  const brandSignature=p=>p.contentReview?.brand ? JSON.stringify([p.contentReview.brand.mode,p.contentReview.brand.attribute_id,p.contentReview.brand.dictionary_value_id,p.contentReview.brand.product_unbranded]) : null;
  const brand=brandSignature(product);
  if(brand&&siblings.some(p=>brandSignature(p)&&brandSignature(p)!==brand))errors.push('同组 SKU 的品牌审核或无品牌字典不一致，不能作为同一 Ozon 模型合并。');
  if(!Array.isArray(liveAttributes)||!liveAttributes.length){
    errors.push('尚未取得 Ozon 实时类目变体属性，不能确认可合并为同一卡片。');
    return errors;
  }
  const aspects=liveVariantAxes(liveAttributes);
  const choices=aspects.filter(a=>mapping.attribute_id!=null ? a.id===Number(mapping.attribute_id) : (mapping.axis==='custom'? a.name.toLowerCase().trim()===String(mapping.axis_label).toLowerCase().trim() : a.axis===mapping.axis));
  const match=choices.length===1?choices[0]:null;
  if(!match){
    if(!choices.length)errors.push(`当前 Ozon 实时类目中没有可确认的“${mapping.axis_label}”变体属性（必须 is_aspect=true）。不能将非变体商品参数当作买家切换规格。`);
    else errors.push(`当前类目存在多个“${mapping.axis_label}”候选属性；必须按实时属性 ID 选择，不能仅凭名称猜测。`);
  }else {
    const item=product.draft?.attributes?.find(a=>Number(a.id)===match.id);
    const vals=item?.values||[];
    if(!vals.length)errors.push(`本 SKU 缺少实际 Ozon 变体属性 ${match.id}（${match.name}）。`);
    else if(match.dictionary_id>0){
      const entries=verifiedDictionaries[match.id];
      if(!Array.isArray(entries))errors.push(`规格属性“${match.name}”为字典字段，但尚未查询 Ozon 实际字典选项，不能宣布组合正确。`);
      else if(!vals.some(v=>entries.some(entry=>Number(entry.id)===Number(v.dictionary_value_id) && variationValuesEquivalent(mapping.value,entry.value,mapping.axis,match.name))))errors.push(`本 SKU 的 Ozon 字典 ID 与预期展示值“${mapping.value}”不对应；请重新查询实际选项。`);
    }else{
      if(!vals.some(v=>variationValuesEquivalent(mapping.value,v.value,mapping.axis,match.name)))errors.push(`SKU 的“${match.name}”与设置的展示值“${mapping.value}”尚未匹配；需按该类目实际单位/类型修正。`);
    }
  }
  const modelAttribute=liveAttributes.find(a=>Number(a.id)===9048);
  if(!modelAttribute)errors.push('当前类目未确认支持同卡合并字段（如型号/合并属性）；不能假设属性 9048 可用，请核对 Seller 后台。');
  else {
    const modelValue=p=>p.draft?.attributes?.find(a=>Number(a.id)===9048)?.values?.find(v=>typeof v.value==='string')?.value?.trim();
    const parentName=modelValue(product);
    if(!parentName||siblings.some(p=>modelValue(p)!==parentName))errors.push('同组商品未设置一致的、当前类目允许的 Ozon 同卡型号/合并属性。');
  }
  return errors;
}
