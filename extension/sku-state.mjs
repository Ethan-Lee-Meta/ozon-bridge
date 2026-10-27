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
  // Dynamic PDD pages can retain a lightweight `goods` object while their
  // complete SKU data lives in `goodsInfo` or another known initial state.
  // Reject stale goods IDs *per candidate* instead of rejecting the entire
  // current product merely because the first candidate was stale.
  const candidates=[
    data?.store?.initDataObj?.goods,
    data?.store?.initDataObj?.goodsInfo,
    window.__INITIAL_STATE__?.goods,
    window.__NEXT_DATA__?.props?.pageProps?.goods
  ].filter(value=>value&&typeof value==='object'&&!Array.isArray(value))
    .filter(value=>{
      const id=value.goods_id??value.goodsId??value.goodsID;
      return id==null||String(id)===pageId;
    });
  // A nonempty sku array can contain just IDs or placeholders. Prefer a
  // candidate with *parseable* option evidence over an earlier skeleton.
  const skuArrays=value=>[
    value.sku,value.skus,value.sku_list,value.skuList,
    value.skuData?.skuList,value.skuData?.sku,value.skuInfo?.skuList,
    value.sku_info?.sku_list,value.goodsSku?.skuList,value.goods_sku?.sku_list,
  ].filter(Array.isArray);
  const parseableRow=sku=>{
    if(!sku||typeof sku!=='object')return false;
    const parts=[sku.specs,sku.spec_list,sku.specList].find(Array.isArray);
    if(parts?.some(p=>(p?.spec_key||p?.parent_name||p?.specKey||p?.name)
      &&(p?.spec_value||p?.spec_name||p?.specValue||p?.value)))return true;
    return typeof (sku.props_names||sku.properties_name||sku.propertiesName)==='string'
      &&/(?:^|;)(?:(?:\d+:){2})?[^:：;]{1,40}[:：][^;]{1,100}/.test(sku.props_names||sku.properties_name||sku.propertiesName);
  };
  const score=value=>{
    if(skuArrays(value).some(rows=>rows.slice(0,1000).some(parseableRow)))return 2;
    const pools=[value.sku_spec,value.skuSpec,value.sku_specs,value.skuSpecs];
    if(pools.some(pool=>Array.isArray(pool)&&pool.some(s=>{
      const values=[s?.values,s?.spec_values,s?.options].find(Array.isArray);
      return (s?.spec_key||s?.specKey||s?.name)&&values?.length;
    })))return 1;
    return 0;
  };
  // Only candidates matching the current goods_id (or those without a known
  // identity) can compete. An explicit goods_id match wins over identity-less snapshots;
  // within each identity class, parsed rows beat mere option pools.
  const ranked=candidates.map(value=>({value,quality:score(value),
    exact:String(value.goods_id??value.goodsId??value.goodsID??'')===pageId}))
    .filter(item=>item.quality>0)
    .sort((a,b)=>Number(b.exact)-Number(a.exact)||b.quality-a.quality);
  const product=ranked[0]?.value||null;
  if(!product)return null;
  const clean=(value,limit=100)=>typeof value==='string'||typeof value==='number'?String(value).replace(/[\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().slice(0,limit):'';
  const groups=[], names=new Map(), combinations=[];
  // PDD may expose sales counters among DOM chips or option pools. They are
  // never product specifications, even when placed under a "容量" heading.
  const salesCounter=/^(?:已拼|已售|月销|月售|累计已售|累计销量|已有|仅剩|剩余)\s*[\d.,万千百+]+\s*(?:件|人|单|笔|份|个|套|台|箱|瓶|双|组)?(?:起|\+)?$/;
  const add=(name,value,image='')=>{
    name=clean(name).slice(0,40);value=clean(value);
    if (!name||!value||name===value||value.length>100||salesCounter.test(value)) return;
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
      const selection=[],candidateImages=[];
      const parts=[sku.specs,sku.spec_list,sku.specList].find(Array.isArray);
      if(parts?.length){
        let hit=0;
        for(const part of parts.slice(0,8)){
          const name=part?.spec_key||part?.parent_name||part?.specKey||part?.name;
          const value=part?.spec_value||part?.spec_name||part?.specValue||part?.value;
          if(name&&value){
            const thumb=part?.thumb_url||part?.image||'';
            add(name,value,thumb);
            selection.push({name:clean(name,40),value:clean(value)});
            if(typeof thumb==='string'&&thumb.trim())candidateImages.push(thumb);
            hit++;
          }
        }
        if(hit)skuRows++;
      }else{
        const text=clean(sku.props_names||sku.properties_name||sku.propertiesName||'',1000);
        let hit=0;
        if(text) for(const pair of text.split(';').slice(0,8)){
          const match=pair.match(/^(?:(?:\d+:){2})?([^:：]{1,40})[:：](.{1,100})$/);
          if(match){add(match[1],match[2]);selection.push({name:clean(match[1],40),value:clean(match[2])});hit++;}
        }
        if(hit)skuRows++;
      }
      // A real SKU row is evidence. Option pools never imply cartesian combinations.
      if(selection.length&&selection.length<=8&&new Set(selection.map(s=>s.name)).size===selection.length){
        const entry={selection}, sid=sku.sku_id??sku.skuId;
        if((typeof sid==='number'||typeof sid==='string')&&/^\d{1,50}$/.test(String(sid)))entry.source_sku_id=String(sid);
        const validImage=value=>{
          if(typeof value!=='string'||!value.trim()||value.length>=2048)return '';
          try{
            const url=new URL(value,current.href);
            if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.port
              &&!url.pathname.match(/\/(?:goods\d*|goods[-_]detail|item|product)\.html?$/i))return url.href;
          }catch{}
          return '';
        };
        const explicit=validImage(sku.sku_img||sku.skuImg||sku.thumb_url||sku.thumbUrl||'');
        const candidates=[...new Set(candidateImages.map(validImage).filter(Boolean))];
        // Do not assign one option's image to the SKU if multiple different
        // option thumbnails exist and there is no actual SKU-level image.
        const image=explicit||(candidates.length===1?candidates[0]:'');
        if(image)entry.image=image;
        for(const field of ['group_price','normal_price','sku_price'])if((typeof sku[field]==='number'||typeof sku[field]==='string')&&/^\d+(?:\.\d+)?$/.test(String(sku[field]))){entry.price_evidence={field,raw:String(sku[field])};break;}
        if(Number.isSafeInteger(sku.quantity)&&sku.quantity>=0)entry.stock_evidence={field:'quantity',raw:sku.quantity};
        combinations.push(entry);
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
  const realGroups=groups.filter(g=>g.values.length);
  const verified=combinations.filter(row=>row.selection.length===realGroups.length&&realGroups.every(g=>row.selection.some(v=>v.name===g.name&&g.values.some(o=>o.label===v.value))));
  const unique=new Map();
  for(const row of verified){const key=JSON.stringify(realGroups.map(g=>row.selection.find(s=>s.name===g.name).value));if(!unique.has(key))unique.set(key,{...row,selection:realGroups.map(g=>row.selection.find(s=>s.name===g.name))});}
  return {goods_id:pageId,variant_groups:realGroups,sku_rows:skuRows,...(unique.size?{sku_combinations:[...unique.values()]}:{}),source:'page_state'};
}


// A tiny structural diagnostic for genuinely logged-in PDD pages when a SKU
// chooser cannot be parsed. It NEVER copies page text, cookies, user info,
// raw JS state, stock, prices, images, tokens or account identifiers.
// chrome.scripting.executeScript(MAIN) serializes this function alone.
export function inspectPddSkuDiagnostic(){
  const current=new URL(location.href);
  if(!['yangkeduo.com','pinduoduo.com','pdd.com'].some(d=>current.hostname===d||current.hostname.endsWith('.'+d))||
      !/\/(?:goods\d*|goods[-_]detail|item|product)(?:\.html?|\/|$)/i.test(current.pathname))
    return null;
  const id=current.searchParams.get('goods_id')||current.searchParams.get('goodsId')||'';
  if(!/^\d{1,30}$/.test(id))return null;
  const candidates=[
    ['rawData.store.initDataObj.goods',window.rawData?.store?.initDataObj?.goods],
    ['rawData.store.initDataObj.goodsInfo',window.rawData?.store?.initDataObj?.goodsInfo],
    ['initialState.goods',window.__INITIAL_STATE__?.goods],
    ['nextData.pageProps.goods',window.__NEXT_DATA__?.props?.pageProps?.goods]
  ];
  const permittedSkuKeys=['sku','skus','sku_list','skuList'];
  let productShapes=0,skuLists=0,skuRows=0,specPools=0;
  for(const [,entry]of candidates){
    if(!entry||typeof entry!=='object')continue;
    const identity=entry.goods_id??entry.goodsId??entry.goodsID;
    if(identity!==undefined&&String(identity)!==id)continue;
    productShapes++;
    for(const key of permittedSkuKeys){
      if(Array.isArray(entry[key])){skuLists++;skuRows+=Math.min(1000,entry[key].length);}
    }
    for(const nested of [entry.skuData,entry.skuInfo,entry.sku_info,entry.goodsSku,entry.goods_sku]){
      if(!nested||typeof nested!=='object')continue;
      for(const key of permittedSkuKeys){
        if(Array.isArray(nested[key])){skuLists++;skuRows+=Math.min(1000,nested[key].length);}
      }
    }
    if([entry.sku_spec,entry.skuSpec,entry.sku_specs,entry.skuSpecs].some(Array.isArray))specPools++;
  }
  return {goods_id:id,product_candidates:productShapes,
    sku_arrays:Math.min(skuLists,99),sku_rows:Math.min(skuRows,999),option_pools:Math.min(specPools,99),
    reason:productShapes===0?'no_supported_product_state':skuRows===0&&specPools===0
      ?'no_supported_sku_data':'present_but_not_parsed'};
}
