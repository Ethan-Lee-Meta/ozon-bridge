// Category-aware, conservative classification of Ozon Seller API attributes.
// Names are only suggestions; is_aspect===true is necessary for a verified
// variation axis. Other grouping modes (sets / similar / photo) are distinct.
export const AXIS_LABELS=Object.freeze({
  volume:'容量',color:'颜色',size:'尺寸',weight:'净含量/重量',
  quantity:'包装数量',scent:'香型',diameter:'直径',memory:'存储容量',
  cover:'装帧',pattern:'图案',model:'型号',custom:'其他属性'
});
const predicates={
  volume:/(?:^|\W)(?:объ[её]м|volume|capacity)(?:\W|$)|容量|容积|净含量.*(?:ml|毫升)/iu,
  color:/цвет|color|颜色|色彩/iu,
  size:/размер|size|尺码|尺寸|规格尺寸/iu,
  weight:/масса|вес|weight|净重|重量|克重/iu,
  quantity:/количество|штук|pack.?count|quantity|件数|包装数量|装数/iu,
  scent:/аромат|запах|scent|fragrance|香型|香味|气味/iu,
  diameter:/диаметр|diameter|直径/iu,
  memory:/памят|озу|memory|накопител|storage|存储|内存/iu,
  cover:/обложк|переплет|cover|binding|装帧|封面/iu,
  pattern:/рисунок|узор|pattern|图案|花型/iu,
  model:/модель|model|型号/iu
};
const normalize=value=>String(value??'').toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ').trim();

export function classifyOzonAttribute(attribute) {
  if(!attribute||!Number.isSafeInteger(Number(attribute.id))||Number(attribute.id)<=0)return null;
  const name=String(attribute.name||attribute.attribute_name||'').trim();
  if(!name)return null;
  // "Название модели/Объединить на одной карточке" is a shared grouping field,
  // not the dimension customers toggle between.
  if(/объединить|название модели|merge|grouping|同卡|合并/iu.test(name))return null;
  const axis=predicates.memory.test(name)?'memory':(Object.entries(predicates).find(([,test])=>test.test(name))?.[0]||'custom');
  return {id:Number(attribute.id),name,axis,label:AXIS_LABELS[axis],
    is_aspect:attribute.is_aspect===true,is_required:attribute.is_required===true,
    dictionary_id:Number(attribute.dictionary_id)||0,type:String(attribute.type||'')};
}
export function liveVariantAxes(attributes) {
  if(!Array.isArray(attributes))return [];
  return attributes.filter(attr=>attr?.is_aspect===true)
    .map(classifyOzonAttribute).filter(Boolean);
}
export function matchLiveAxis(attributes,axis,label=''){
  const candidates=liveVariantAxes(attributes);
  const byAxis=candidates.filter(entry=>axis==='custom' ? normalize(entry.name)===normalize(label) : entry.axis===axis);
  // One-to-one: do not infer which "size" field to use if a category has several.
  return byAxis.length===1 ? byAxis[0] : null;
}
const heuristics=[
  {test:/酒壶|水壶|水杯|水瓶|保温杯|饮料|洗发|乳液|收纳瓶|фляга|бутылка|bottle|flask|shampoo/iu,axes:['volume','color','quantity']},
  {test:/坐垫|椅垫|靠垫|枕头|枕套|床单|cushion|pillow|подушк/iu,axes:['size','color','quantity']},
  {test:/轮胎|外胎|电机轮|tyre|tire|шина/iu,axes:['size','diameter','model']},
  {test:/行李架|横杆|雨挡|挡雨板|车窗|汽车|roof rack|deflector|багажник/iu,axes:['color','size','model']},
  {test:/手机|存储|硬盘|switch|headphone|наушник|смартфон|ssd/iu,axes:['memory','color','model']},
  {test:/服装|衣服|T恤|衬衫|裤|鞋|裙|shirt|dress|ботинк|одежда/iu,axes:['size','color']},
  {test:/香水|香薰|精油|蜡烛|perfume|аромат/iu,axes:['scent','volume','color']},
  {test:/书籍|图书|книга|book/iu,axes:['cover','size']},
];
export function suggestVariantRules({title='',groupNames=[],attributes=null,categoryId=null,typeId=null}={}){
  const text=[title,...groupNames].join(' ');
  const fromCategory=liveVariantAxes(attributes);
  const heuristic=heuristics.find(h=>h.test.test(text))?.axes||['color','size','volume','quantity'];
  const sourceHint=groupNames.map(name=>classifyOzonAttribute({id:1,name})?.axis).filter(a=>a&&a!=='custom');
  const order=[...new Set([...sourceHint,...heuristic])];
  const ranked=attributes ? [...fromCategory].sort((a,b)=>{
    const score=x=>order.indexOf(x.axis)<0?999:order.indexOf(x.axis);
    return score(a)-score(b);
  }) : order.map(axis=>({axis,label:AXIS_LABELS[axis],name:AXIS_LABELS[axis],is_aspect:false,id:null,dictionary_id:0}));
  return {category_id:categoryId||null,type_id:typeId||null,
    evidence:attributes?'live':'heuristic',
    candidates:ranked,
    suggested_axis:ranked[0]?.axis||null,
    note:attributes?'仅列出此类目实际 is_aspect=true 的属性；仍需核实字典值、同型号和品牌，不能保证合并成功。':'仅按商品标题与采购分组推荐候选维度。必须连接 Ozon 并确认类目/type 的实时 is_aspect 属性，才能作为同卡变体依据。',
    grouping_modes:[{id:'model',label:'同型号变体',meaning:'同一型号、类目及品牌下按类目允许的 is_aspect 属性区分'}, {id:'set',label:'套装关联',meaning:'相关套装或配套商品，不等于同卡容量/颜色选择器'}, {id:'similar',label:'相似商品',meaning:'相关推荐，不等于同型号变体'}, {id:'photo',label:'图片关联商品',meaning:'图片中关联展示的商品，不等于SKU规格切换'}]
  };
}

const measurementUnits={
  volume:{ml:1,l:1000},
  weight:{g:1,kg:1000},
  diameter:{mm:1,cm:10},
};
function measurement(value,axis,attributeName='') {
  const units=measurementUnits[axis];
  if(!units)return null;
  const cleanNumber=String(value??'').trim().replace(/,/g,'.');
  const match=cleanNumber.match(/^(\d+(?:\.\d+)?)\s*(ml|мл|毫升|l|л|литр(?:а|ов)?|升|kg|кг|千克|公斤|g|гр|г|克|mm|мм|毫米|cm|см|厘米)?$/iu);
  if(!match)return null;
  const num=Number(match[1]);
  if(!Number.isFinite(num)||num<=0)return null;
  const unitString=(match[2]||'').toLowerCase();
  const canonical=unitString==='мл'||unitString==='毫升'?'ml'
    : ['л','литр','литра','литров','升'].includes(unitString)?'l'
    : ['кг','千克','公斤'].includes(unitString)?'kg'
    : ['гр','г','克'].includes(unitString)?'g'
    : ['мм','毫米'].includes(unitString)?'mm'
    : ['см','厘米'].includes(unitString)?'cm':unitString;
  let unit=canonical;
  if(!unit) {
    // A raw number "500" is a match only when the live Ozon field name
    // includes its unit, e.g. "Объем, мл"; otherwise it is ambiguous.
    const detected=String(attributeName||'').match(/(?:^|[,(/\s])(?:ml|мл|毫升|l|л|升|kg|кг|g|гр|г|mm|мм|cm|см)(?=$|[,)/\s])/iu);
    if(!detected)return null;
    const fieldUnit=detected[0].trim().toLowerCase();
    unit=({мл:'ml',毫升:'ml',л:'l',升:'l',кг:'kg',гр:'g',г:'g',мм:'mm',см:'cm'})[fieldUnit]||fieldUnit;
  }
  return units[unit]?num*units[unit]:null;
}
export function variationValuesEquivalent(expected,actual,axis,attributeName='') {
  const normal=value=>String(value??'').trim().toLowerCase().replace(/ё/g,'е').replace(/мл/g,'ml').replace(/\s+/g,'');
  if(normal(expected)===normal(actual))return true;
  const a=measurement(expected,axis,attributeName),b=measurement(actual,axis,attributeName);
  return a!==null&&b!==null&&Math.abs(a-b)<1e-6;
}
