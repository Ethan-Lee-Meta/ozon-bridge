import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {createApp} from '../server.mjs';
import {normalizeVariantPlan,suggestedOzonValue,validateOzonVariantGroup,capacityMappingIssue} from '../lib/variant-plan.mjs';
import {normalizeSource,sourceHash} from '../lib/capture.mjs';

const url='https://mobile.yangkeduo.com/goods.html?goods_id=555555';
const source={
 url,title:'不锈钢户外酒壶 多款容量',images:['https://img.pddpic.com/flask.jpg'],price:'12.8',
 specs:['材质:不锈钢'],
 variant_groups:[{name:'容量/赠品',values:[{label:'250ml+送漏斗'},{label:'500ml+送酒杯'},{label:'1000ml+礼盒'}]}],
};
const variants=[['250ml+送漏斗','250 ml'],['500ml+送酒杯','500 ml'],['1000ml+礼盒','1000 ml']].map(([value,ozon_value])=>({selection:[{name:'容量/赠品',value}],ozon_value}));
const payload={axis:'volume',axis_label:'容量',notes:'赠品只在核实后写入对应款式的图文，绝不出现在规格名中',variants};
test('volume mapping strips gifts from Ozon variant name without inventing a purchase offer price',()=>{
 assert.equal(suggestedOzonValue([{name:'型号',value:'500ml送酒杯'}],'volume'),'500 ml');
 assert.equal(suggestedOzonValue([{name:'型号',value:'250毫升送漏斗'}],'volume'),'250 ml');
 assert.equal(suggestedOzonValue([{name:'型号',value:'礼盒套装'}],'volume'),'');
 assert.deepEqual(normalizeVariantPlan(source,payload).variants.map(x=>x.ozon_value),['250 ml','500 ml','1000 ml']);
 assert.throws(()=>normalizeVariantPlan(source,{...payload,variants:[variants[0],{...variants[1],ozon_value:'250 ml'}]}),/重复|容量映射缺少证据/);
 assert.throws(()=>normalizeVariantPlan(source,{...payload,variants:[{selection:[{name:'容量/赠品',value:'不存在'}],ozon_value:'500 ml'}]}),/虚构/);
 assert.throws(()=>normalizeVariantPlan(source,{...payload,variants:[variants[0],variants[0]]}),/重复/);
});
test('source hash and schema bind Ozon presentation rule to a real PDD variant',()=>{
 const normalized=normalizeSource({...source,selected_variant:variants[0].selection,ozon_variant:{axis:'volume',axis_label:'容量',value:'250 ml',family_key:'PDD-TEST123',notes:'赠品不进规格'}});
 assert.equal(normalized.ozon_variant.value,'250 ml');
 assert.notEqual(sourceHash(normalized),sourceHash({...normalized,ozon_variant:{...normalized.ozon_variant,value:'300 ml'}}));
 assert.throws(()=>normalizeSource({...source,ozon_variant:{axis:'volume',axis_label:'容量',value:'250 ml',family_key:'PDD-TEST',notes:''}}),/完整/);
});
test('live Ozon metadata and common model/volume attribute are required for joint publication',()=>{
 const attrs=[{id:9048,name:'Объединить в одной карточке',is_aspect:false},{id:52,name:'Объем, мл',is_aspect:true,dictionary_id:0}];
 const make=(id,value,kind='ok')=>({id,variantParentId:'parent',source:{ozon_variant:{axis:'volume',axis_label:'容量',value,family_key:'PDD-FLASK',notes:''}},draft:{description_category_id:123,type_id:456,attributes:kind==='ok'?[{id:9048,values:[{value:'Фляга туристическая F1'}]},{id:52,values:[{value}]}]:[] }});
 const p=make('a','250 ml'),q=make('b','500 ml');
 assert.deepEqual(validateOzonVariantGroup(p,[p,q],['a','b'],attrs),[]);
 const branded={mode:'no_brand',attribute_id:85,dictionary_value_id:126745801};
 p.contentReview={brand:{...branded,product_unbranded:false}};q.contentReview={brand:{...branded,product_unbranded:null}};
 assert.deepEqual(validateOzonVariantGroup(p,[p,q],['a','b'],attrs),[],'legacy physical-brand metadata is not a grouping gate');
 assert.deepEqual(validateOzonVariantGroup(p,[p],['a'],attrs),[],'single SKU can be listed standalone without implying multiple variants');
 assert.ok(validateOzonVariantGroup(p,[p,q],['a'],attrs).some(x=>x.includes('整组')));
 assert.ok(validateOzonVariantGroup(p,[p,q],['a','b'],[]).some(x=>x.includes('实时')));
 assert.ok(validateOzonVariantGroup(p,[p,q],['a','b'],attrs.slice(1)).some(x=>x.includes('9048')));
 assert.ok(validateOzonVariantGroup(p,[p,q],['a','b'],[{...attrs[0]},{...attrs[1],is_aspect:false}]).some(x=>x.includes('is_aspect')));
 assert.ok(validateOzonVariantGroup(p,[p,{...q,draft:{...q.draft,attributes:[]}}],['a','b'],attrs).some(x=>x.includes('型号')));
});
test('HTTP creates each PDD choice as independent Ozon child SKU and refuses duplicates/false combinations',async t=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'pdd-variant-group-test-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const app=await createApp({directory,port:0});await app.listen();t.after(()=>app.close());
 const base=`http://127.0.0.1:${app.port}`,token=(await(await fetch(base+'/api/state')).json()).csrfToken;
 const request=async(route,method='GET',body)=>{
   const response=await fetch(base+route,{method,headers:method==='GET'?{}:{'Content-Type':'application/json','X-App-Token':token},...(method==='GET'?{}:{body:JSON.stringify(body||{})})});
   return {status:response.status,data:await response.json()};
 };
 const a=await request('/api/capture','POST',source);
 assert.equal(a.status,200);
 const parentId=a.data.product.id;
 const invalid=await request(`/api/products/${parentId}/variants`,'POST',{...payload,variants:[variants[0],{...variants[1],ozon_value:'250 ml'}]});
 assert.equal(invalid.status,400);
 assert.equal(app.store.state.products.length,1);
 const result=await request(`/api/products/${parentId}/variants`,'POST',payload);
 assert.equal(result.status,200,JSON.stringify(result.data));
 assert.equal(result.data.created.length,3);
 assert.equal(result.data.reused.length,0);
 assert.equal(app.store.state.products.length,4);
 const parent=app.store.state.products.find(p=>p.id===parentId);
 assert.equal(parent.variantSourceOnly,true);
 const children=app.store.state.products.filter(p=>p.variantParentId===parentId);
 assert.equal(children.length,3);
 assert.equal(new Set(children.map(p=>p.id)).size,3);
 assert.equal(new Set(children.map(p=>p.productNo)).size,3);
 assert.equal(new Set(children.map(p=>p.sourceHash)).size,3);
 assert.equal(new Set(children.map(p=>p.variantFamilyKey)).size,1);
 assert.deepEqual(children.map(p=>p.source.ozon_variant.value).sort(),['1000 ml','250 ml','500 ml']);
 assert.ok(children.every(p=>p.source.selected_variant.length===1));
 assert.ok(children.every(p=>p.draft===null));
 const repeat=await request(`/api/products/${parentId}/variants`,'POST',payload);
 assert.equal(repeat.status,200);
 assert.equal(repeat.data.created.length,0);
 assert.equal(repeat.data.reused.length,3);
 const recapture=await request('/api/capture','POST',{...source,title:'另一个完全不同的酒壶'});
 assert.equal(recapture.status,409);
 const parentDelete=await request(`/api/products/${parentId}`,'DELETE',{});
 assert.equal(parentDelete.status,409);
 const invalidChild=await request(`/api/products/${parentId}/variants`,'POST',{...payload,variants:[{selection:[{name:'容量/赠品',value:'虚构规格'}],ozon_value:'777 ml'}]});
 assert.equal(invalidChild.status,400);
 const validateParent=await request('/api/ozon/validate','POST',{ids:[parentId]});
 assert.equal(validateParent.status,200);
 assert.ok(validateParent.data.results[0].errors.some(e=>e.includes('货源母商品')));
 const childJson=await request(`/api/products/${children[0].id}/source-package.json`);
 assert.equal(childJson.status,200);
 assert.equal(childJson.data.source.ozon_variant.family_key,children[0].variantFamilyKey);
 assert.equal(childJson.data.source.selected_variant[0].value,children[0].source.selected_variant[0].value);
 const validateOne=await request('/api/ozon/validate','POST',{ids:[children[0].id]});
 assert.ok(validateOne.data.results[0].errors.some(e=>e.includes('整组')));
});


test('verified SKU rows reject fabricated cartesian combinations and preserve raw price evidence',()=>{
  const matrix=normalizeSource({
    ...source,variant_groups:[
      {name:'容量',values:[{label:'250ml'},{label:'500ml'}]},
      {name:'颜色',values:[{label:'银色'},{label:'黑色'}]}
    ],
    sku_combinations:[
      {source_sku_id:'100',selection:[{name:'容量',value:'250ml'},{name:'颜色',value:'银色'}],image:'https://img.pddpic.com/250.jpg',price_evidence:{field:'group_price',raw:'2990'}},
      {source_sku_id:'200',selection:[{name:'容量',value:'500ml'},{name:'颜色',value:'黑色'}],image:'https://img.pddpic.com/500.jpg',price_evidence:{field:'group_price',raw:'3990'}}
    ]
  });
  const verified=[{selection:matrix.sku_combinations[0].selection,ozon_value:'250 ml'},{selection:matrix.sku_combinations[1].selection,ozon_value:'500 ml'}];
  const args={axis:'volume',axis_label:'容量',variants:verified};
  assert.equal(normalizeVariantPlan(matrix,args).variants.length,2);
  assert.throws(()=>normalizeVariantPlan(matrix,{...args,variants:[{selection:[{name:'容量',value:'250ml'},{name:'颜色',value:'黑色'}],ozon_value:'250 ml'}]}),/真实 SKU/);
  assert.throws(()=>normalizeSource({...matrix,selected_variant:[{name:'容量',value:'250ml'},{name:'颜色',value:'黑色'}]}),/真实 SKU/);
  assert.deepEqual(normalizeSource({...matrix,selected_variant:verified[0].selection}).sku_combinations[0].price_evidence,{field:'group_price',raw:'2990'});
  assert.notEqual(sourceHash(matrix),sourceHash({...matrix,sku_combinations:[{...matrix.sku_combinations[0],price_evidence:{field:'group_price',raw:'2991'}},matrix.sku_combinations[1]]}));
  assert.throws(()=>normalizeSource({...matrix,sku_combinations:[matrix.sku_combinations[0],matrix.sku_combinations[0]]}),/不能重复/);
  assert.throws(()=>normalizeSource({...matrix,sku_combinations:[{...matrix.sku_combinations[0],source_sku_id:'secret'}]}),/编号无效/);
});

test('HTTP variant creation rejects rows absent from the real SKU list',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'pdd-verified-variants-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const app=await createApp({directory,port:0});await app.listen();t.after(()=>app.close());
  const base=`http://127.0.0.1:${app.port}`,token=(await(await fetch(base+'/api/state')).json()).csrfToken;
  const skuSource={...source,variant_groups:[{name:'颜色',values:[{label:'黑色'},{label:'白色'}]},{name:'尺码',values:[{label:'M'},{label:'L'}]}],
    sku_combinations:[{selection:[{name:'颜色',value:'黑色'},{name:'尺码',value:'M'}],source_sku_id:'101',image:'https://img.pddpic.com/black.jpg'},
      {selection:[{name:'颜色',value:'白色'},{name:'尺码',value:'L'}],source_sku_id:'102',image:'https://img.pddpic.com/white.jpg'}]};
  const req=async(route,data)=>{const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-App-Token':token},body:JSON.stringify(data)});return {status:r.status,body:await r.json()};};
  const parent=(await req('/api/capture',skuSource)).body.product;
  const uri=`/api/products/${parent.id}/variants`;
  const wrong=await req(uri,{axis:'color',axis_label:'颜色',variants:[{selection:[{name:'颜色',value:'黑色'},{name:'尺码',value:'L'}],ozon_value:'黑色'}]});
  assert.equal(wrong.status,400);
  const good=await req(uri,{axis:'color',axis_label:'颜色',variants:[{selection:skuSource.sku_combinations[0].selection,ozon_value:'黑色'}]});
  assert.equal(good.status,200,JSON.stringify(good.body));
  const child=app.store.state.products.find(v=>v.variantParentId===parent.id);
  assert.equal(child.source.images[0],'https://img.pddpic.com/black.jpg');
  assert.equal(child.source.sku_combinations.length,2);
});


test('REAL ARCHIVE REGRESSION: selected 约5斤酒壶 cannot be mapped to 5000ml without verified supplier capacity',()=>{
  const selection=[{name:'容量',value:'约5斤酒壶送4杯1斗'}];
  assert.match(capacityMappingIssue(selection,'5000ml'),/不能直接换算/);
  const supplier={url,title:'不锈钢酒壶',variant_groups:[{name:'容量',values:[{label:selection[0].value}]}]};
  assert.throws(()=>normalizeVariantPlan(supplier,{
    axis:'volume',axis_label:'容量',
    variants:[{selection,ozon_value:'5000ml'}]
  }),/容量映射缺少证据/);
  const archivedChild={id:'flask-from-real-archive',
    source:{selected_variant:selection,ozon_variant:{axis:'volume',value:'5000ml'}}};
  assert.ok(validateOzonVariantGroup(archivedChild,[archivedChild],[archivedChild.id],[])
    .some(x=>x.includes('不能直接换算')),'even one child must not pass with unverified wrong mL');
});
test('exact explicit 250ml and 0.5升 mappings remain supported; contradictory source capacities fail',()=>{
  assert.equal(capacityMappingIssue([{name:'容量',value:'250ml送漏斗'}],'250 ml'),null);
  assert.equal(capacityMappingIssue([{name:'容量',value:'0.5升 送杯子'}],'500ml'),null);
  assert.match(capacityMappingIssue([{name:'容量',value:'250ml送漏斗'}],'500ml'),/不一致/);
  assert.match(capacityMappingIssue([{name:'容量',value:'250ml+500ml 套装'}],'750ml'),/多个/);
  assert.equal(capacityMappingIssue([{name:'颜色',value:'银色'}],'500ml'),null,
    'only contradictory or mass-trade sizes are auto-blocked; other unknowns still require manual review');
});
