// Injected into the PDD page MAIN world. Chrome's ordinary isolated content
// world cannot read window.rawData, so this function reads only known SKU fields
// and returns a small sanitised snapshot. Never copy cookies, tokens or raw state.
// Self-contained: chrome.scripting.executeScript serializes just this function.
export function inspectPddPageSkuState() {
  const current = new URL(location.href);
  if (!['yangkeduo.com','pinduoduo.com','pdd.com'].some(d=>current.hostname===d||current.hostname.endsWith('.'+d)) ||
      !/\/(?:goods\d*|goods[-_]detail|item|product)(?:\.html?|\/|$)/i.test(current.pathname)) return null;
  const pageId = current.searchParams.get('goods_id') || current.searchParams.get('goodsId') || '';
  if (!/^\d{1,30}$/.test(pageId)) return null;
  const data = window.rawData;
  const product = data?.store?.initDataObj?.goods ||
      data?.store?.initDataObj?.goodsInfo ||
      window.__INITIAL_STATE__?.goods ||
      window.__NEXT_DATA__?.props?.pageProps?.goods ||
      null;
  if (!product || typeof product !== 'object') return null;
  const identity=product.goods_id||product.goodsId||product.goodsID;
  if (identity!=null && String(identity)!==pageId) return null;
  const clean=(value,limit=100)=>typeof value==='string'||typeof value==='number'?String(value).replace(/[\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().slice(0,limit):'';
  const groups=[], names=new Map();
  const add=(name,value,image='')=>{
    name=clean(name).slice(0,40);value=clean(value);
    if (!name||!value||name===value||value.length>100) return;
    if (!names.has(name)){if(groups.length>=8)return;const group={name,values:[]};groups.push(group);names.set(name,group);}
    const group=names.get(name);
    if(group.values.some(v=>v.label===value)||group.values.length>=36)return;
    let normalized='';
    if(typeof image==='string'&&image.trim()&&image.length<2048) {
      try{
        const url=new URL(image,current.href);
        if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.port)normalized=url.href;
      }catch{}
    }
    group.values.push({label:value,...(normalized?{image:normalized}:{})});
  };
  const arrays=[
    product.sku,product.skus,product.sku_list,product.skuList,
    product.skuData?.skuList,product.skuData?.sku,product.skuInfo?.skuList,
    product.sku_info?.sku_list,product.goodsSku?.skuList,product.goods_sku?.sku_list,
  ].filter(Array.isArray);
  // SKU combinations are the preferred evidence: each row is an actual
  // purchasable combination rather than a guessed cartesian product.
  let skuRows=0;
  for(const list of arrays.slice(0,5)){
    for(const sku of list.slice(0,1000)){
      if(!sku||typeof sku!=='object')continue;
      const parts=[sku.specs,sku.spec_list,sku.specList].find(Array.isArray);
      if(parts?.length){
        let hit=0;
        for(const part of parts.slice(0,8)){
          const name=part?.spec_key||part?.parent_name||part?.specKey||part?.name;
          const value=part?.spec_value||part?.spec_name||part?.specValue||part?.value;
          if(name&&value){add(name,value,part?.thumb_url||part?.image||'');hit++;}
        }
        if(hit)skuRows++;
      }else{
        const text=clean(sku.props_names||sku.properties_name||sku.propertiesName||'',1000);
        let hit=0;
        if(text) for(const pair of text.split(';').slice(0,8)){
          const match=pair.match(/^(?:(?:\d+:){2})?([^:：]{1,40})[:：](.{1,100})$/);
          if(match){add(match[1],match[2],sku?.sku_img||sku?.thumb_url||'');hit++;}
        }
        if(hit)skuRows++;
      }
    }
    if(skuRows)break;
  }
  // Some storefronts expose explicit SKU selector value pools rather than a
  // SKU row list. Use only declared spec keys/values under the goods object.
  if(!skuRows){
    const specPools=[product.sku_spec,product.skuSpec,product.sku_specs,product.skuSpecs].find(Array.isArray);
    if(specPools)for(const spec of specPools.slice(0,8)){
      const name=spec?.spec_key||spec?.specKey||spec?.name;
      const values=[spec?.values,spec?.spec_values,spec?.options].find(Array.isArray)||[];
      for(const value of values.slice(0,36)) add(name,typeof value==='string'?value:value?.spec_value||value?.value||value?.name,value?.thumb_url||value?.image||'');
    }
  }
  if(!groups.length)return null;
  return {goods_id:pageId,variant_groups:groups.filter(g=>g.values.length),sku_rows:skuRows,source:'page_state'};
}
