import { InputError } from './formats.mjs';

const axes=new Set(['volume','color','size','quantity','model','custom']);
const clean=(v,max)=>typeof v==='string'?v.trim().slice(0,max):'';
export const MAX_VARIANTS=20;

export function normalizeVariantPlan(source,raw) {
  const groups=source?.variant_groups||[];
  if(!groups.length) throw new InputError('先从拼多多商品的规格弹层采集真实选项。');
  if(!raw||!axes.has(raw.axis)) throw new InputError('请选择在 Ozon 展示的规格类型。');
  const axisLabel=clean(raw.axis_label,40);
  if(!axisLabel)throw new InputError('Ozon 规格属性名称不能为空。');
  const notes=clean(raw.notes||'',500);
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
    if(unique.has(key))throw new InputError('不能重复创建相同的采购规格组合。');
    unique.add(key);
    const ozonValue=clean(entry.ozon_value,100);
    if(!ozonValue)throw new InputError(`请给第${index+1}个组合填写 Ozon 展示值，或选择可自动识别的规格。`);
    if(values.has(ozonValue.toLowerCase()))throw new InputError('多个进货规格的 Ozon 展示值重复，买家无法区分，请修改或只选一款。');
    values.add(ozonValue.toLowerCase());
    return {selection:normalized,ozon_value:ozonValue,key};
  });
  return {axis:raw.axis,axis_label:axisLabel,notes,variants};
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
