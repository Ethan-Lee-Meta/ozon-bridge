import test from 'node:test';
import assert from 'node:assert/strict';
import { auditLiveTargets } from '../lib/live-acceptance.mjs';
const sha='a'.repeat(64);
const group=[{name:'容量/赠品',values:[{label:'250ml+送漏斗'},{label:'500ml+送杯子'}]}];
const rows=[
 {selection:[{name:'容量/赠品',value:'250ml+送漏斗'}],source_sku_id:'PDD-101',image:'https://pddpic.com/250.png'},
 {selection:[{name:'容量/赠品',value:'500ml+送杯子'}],source_sku_id:'PDD-102',image:'https://pddpic.com/500.png'}
];
const source=(id,title,extras={})=>{
 const {source:sourcePatch={},...rest}=extras;
 return {
   id,productNo:id==='nine'?9:10,sourceHash:sha,
   source:{url:'https://mobile.yangkeduo.com/goods1.html?goods_id='+(id==='nine'?'853664129919':'120099999'),
     title,capturedAt:'2026-10-26T10:00:00Z',variant_groups:group,sku_combinations:rows,...sourcePatch},
   ...rest
 };
};
const chosen=(name,value,skuId)=>({id:skuId,variantParentId:'flask',productNo:Number(skuId.slice(-1))+10,
  sourceHash:sha,status:'converted',source:{url:'https://mobile.yangkeduo.com/goods1.html?goods_id=120099999',
  title:'不锈钢酒壶',selected_variant:[{name,value}],ozon_variant:{axis:'volume',value:value.includes('250')?'250 ml':'500 ml'}},
  draft:{offer_id:skuId,name:'Фляга',description:'Стальная фляга для путешествий.',images:[],missing_fields:[],attributes:[]},convertedImages:[],contentReview:null});
const evidence=(id)=>({
  product_id:id,source_hash:sha,
  images:[{sha256:'b'.repeat(64),origin:'source',status:'cached'}],
  manifest:{images:[{sku_relevance:'selected_sku',sha256:'b'.repeat(64)}],missing:[],complete:true},
  image_text:{records:[{image_sha256:'b'.repeat(64)}]}
});
test('real two-item report separates PDD source proof from Ozon publish, never marks live account checked',()=>{
 const flask=source('flask','户外不锈钢酒壶');
 const nine=source('nine','商品#0009',{source:{selected_variant:rows[0].selection}});
 const children=[chosen('容量/赠品','250ml+送漏斗','child1'),chosen('容量/赠品','500ml+送杯子','child2')];
 const data=auditLiveTargets({products:[nine,flask,...children]},{nine:evidence('nine'),child1:evidence('child1'),child2:evidence('child2')});
 assert.equal(data.targets.length,2);
 assert.equal(data.targets[0].checks.find(x=>x.code==='pdd_goods_identity').status,'passed');
 assert.equal(data.targets[1].selected_child_skus,2);
 assert.equal(data.targets[1].checks.find(x=>x.code==='flask_multi_select').status,'passed');
 assert.equal(data.targets[1].children[0].checks.find(x=>x.code==='sku_selection').status,'passed');
 assert.equal(data.targets[1].children[1].checks.find(x=>x.code==='ozon_variant_mapping').status,'passed');
 assert.equal(data.live_pdd_session_verified,false);
 assert.equal(data.live_ozon_preflight_verified,false);
 assert.equal(data.ozon_published_by_audit,false);
 assert.equal(data.overall,'pending','unhosted photos and missing review must remain unfinished');
 assert.equal(JSON.stringify(data).includes('Bearer '),false);
});
test('wrong goods_id, fabricated sku combinations and missing material block or flag acceptance',()=>{
 const nine=source('nine','需核实的产品',{source:{url:'https://mobile.yangkeduo.com/goods1.html?goods_id=111',
   selected_variant:[{name:'容量',value:'999ml'}],variant_groups:[] ,sku_combinations:[]}});
 const report=auditLiveTargets({products:[nine]},{});
 const testNine=report.targets[0];
 assert.equal(testNine.checks.find(x=>x.code==='pdd_goods_identity').status,'blocked');
 assert.equal(testNine.checks.find(x=>x.code==='pdd_sku_options').status,'blocked');
 assert.equal(testNine.children[0].checks.find(x=>x.code==='cross_variant_image').status,'pending');
 assert.equal(report.targets[1].found,false);
 assert.equal(report.overall,'blocked');
});
test('the audit refuses ambiguous wine flask identity and never substitutes another product',()=>{
 const nine=source('nine','9');
 const flask=source('flask','酒壶');
 const second=source('flask2','便携酒壶',{source:{url:'https://mobile.yangkeduo.com/goods.html?goods_id=12345678'}});
 const result=auditLiveTargets({products:[nine,flask,second]});
 assert.equal(result.targets[1].found,false);
 assert.match(result.targets[1].checks[0].detail,/多个/);
});
test('other SKU image in a verified manifest fails separation audit even when cached count is correct',()=>{
 const nine=source('nine','goods 9',{source:{selected_variant:rows[0].selection}});
 const material=evidence('nine');
 material.manifest.images.push({sku_relevance:'other_sku',sha256:'c'.repeat(64)});
 const result=auditLiveTargets({products:[nine]},{nine:material});
 assert.equal(result.targets[0].children[0].checks.find(x=>x.code==='cross_variant_image').status,'failed');
 assert.equal(result.overall,'blocked');
});


test('flask must have distinct numeric capacities, not two different gifts for one capacity',()=>{
 const nine=source('nine','unrelated');
 const flask=source('flask','不锈钢酒壶');
 const c1=chosen('容量/赠品','250ml+送漏斗','child1');
 const c2=chosen('容量/赠品','500ml+送杯子','child2');
 c2.source.ozon_variant.value='250 ml';
 const audit=auditLiveTargets({products:[nine,flask,c1,c2]});
 assert.equal(audit.targets[1].checks.find(x=>x.code==='flask_capacity_uniqueness').status,'pending');
});
test('one identical product cannot be misreported as both #0009 and independent flask',()=>{
 const nine=source('nine','不锈钢酒壶');
 const result=auditLiveTargets({products:[nine]});
 assert.equal(result.targets[0].found,true);
 assert.equal(result.targets[1].found,false);
 assert.match(result.targets[1].checks[0].detail,/同一条/);
});
test('published draft text policy blockers detect shipping and returns claims from real existing copy',()=>{
 const nine=source('nine','test',{source:{selected_variant:rows[0].selection}});
 nine.draft={name:'Фляга',description:'Бесплатная доставка завтра и возврат без причин',attributes:[],missing_fields:[],images:[]};
 const result=auditLiveTargets({products:[nine]},{nine:evidence('nine')});
 assert.equal(result.targets[0].children[0].checks.find(x=>x.code==='russian_text_policy').status,'failed');
 assert.equal(result.overall,'blocked');
});


test('REAL ARCHIVE REGRESSION: audit flags selected 约5斤 wine flask mislabeled as 5000ml',()=>{
 const parent=source('flask','不锈钢酒壶',{source:{variant_groups:[{
   name:'容量',values:[{label:'约5斤酒壶送4杯1斗'}]
 }],sku_combinations:[]}});
 const child=chosen('容量','约5斤酒壶送4杯1斗','child1');
 child.source.ozon_variant.value='5000ml';
 const result=auditLiveTargets({products:[source('nine','雪机'),parent,child]});
 const check=result.targets[1].children[0].checks.find(x=>x.code==='capacity_source_consistency');
 assert.equal(check.status,'failed');
 assert.match(check.detail,/不能直接换算/);
 assert.equal(result.overall,'blocked');
});
