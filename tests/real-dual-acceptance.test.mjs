import test from 'node:test';
import assert from 'node:assert/strict';
import {assessCapture,flaskVariantEvidence,unwrapCapture,goodsId,executeScratchAcceptance,GOODS_0009,REFERENCE_0009}
  from '../scripts/real-dual-acceptance.mjs';

const now=Date.parse('2026-10-26T12:20:00Z');
const clock=()=>new Date(now).toISOString();
const sku=(value,sid)=>({source_sku_id:String(sid),selection:[{name:'容量/赠品',value}],
  image:'https://img.pddpic.com/'+sid+'.jpg'});
const good0009=()=>({
 url:REFERENCE_0009,title:'来自真实浏览器的商品 #0009 测试样例',capturedAt:clock(),
 images:['https://img.pddpic.com/example-photo.jpg'],
 variant_groups:[{name:'款式',values:[{label:'标准款'},{label:'升级款'}]}],
 sku_combinations:[
  {source_sku_id:'100',selection:[{name:'款式',value:'标准款'}]},
  {source_sku_id:'200',selection:[{name:'款式',value:'升级款'}]}
 ]
});
const flaskUrl='https://mobile.yangkeduo.com/goods1.html?goods_id=98765432111';
const goodFlask=()=>({
 url:flaskUrl,title:'酒壶容量多选浏览器采集测试样例',capturedAt:clock(),
 images:['https://img.pddpic.com/flask.jpg'],
 variant_groups:[{name:'容量/赠品',values:[
  {label:'250ml+送漏斗'},{label:'500ml+送杯子'},{label:'1000ml+礼盒'}
 ]}],
 sku_combinations:[sku('250ml+送漏斗',301),sku('500ml+送杯子',302),sku('1000ml+礼盒',303)]
});
const assess=(source,label,expectedUrl)=>assessCapture({kind:'pdd-source',products:[source]},
 {label,expectedUrl,clock:now});
test('fixture test only: #0009 identity + fresh timestamp + real SKU rows pass provenance gates',()=>{
 const result=assess(good0009(),'0009',REFERENCE_0009);
 assert.equal(result.ready,true);
 assert.equal(result.good_id,undefined);
 assert.equal(result.goods_id,GOODS_0009);
 assert.ok(result.checks.every(x=>x.status==='passed'));
});
test('fixture test only: flask Ozon capacity values omit supplier gift tokens and stay SKU bound',()=>{
 const product=goodFlask(),result=assess(product,'flask',flaskUrl);
 assert.equal(result.ready,true,JSON.stringify(result.checks));
 assert.deepEqual(result.variantEvidence.capacity_values,['250 ml','500 ml','1000 ml']);
 assert.equal(result.variantEvidence.variants.length,3);
 assert.ok(result.variantEvidence.variants.every(x=>!/[赠送套餐礼盒]/.test(x.ozon_value)));
 assert.deepEqual(result.variantEvidence.variants[1].selection,[{name:'容量/赠品',value:'500ml+送杯子'}]);
});
test('cannot impersonate wine flask by changing title, missing genuine URL or mixing same goods_id',()=>{
 const wrong=assess(good0009(),'flask',flaskUrl);
 assert.equal(wrong.ready,false);
 assert.equal(wrong.checks.find(c=>c.stage==='goods_identity').status,'blocked');
 assert.equal(goodsId(flaskUrl),'98765432111');
 assert.throws(()=>unwrapCapture({kind:'pdd-source',products:[good0009(),goodFlask()]}),/只包含一件/);
});
test('fresh acceptance rejects stale or missing browser timestamps and missing actual SKU rows',()=>{
 const stale=good0009();stale.capturedAt='2026-10-20T00:00:00Z';
 assert.equal(assess(stale,'0009',REFERENCE_0009).checks.find(c=>c.stage==='fresh_browser_capture').status,'blocked');
 const lacking=good0009();lacking.sku_combinations=[];
 assert.equal(assess(lacking,'0009',REFERENCE_0009).checks.find(c=>c.stage==='real_sku_combination_rows').status,'blocked');
 const missing=good0009();delete missing.capturedAt;
 assert.equal(assess(missing,'0009',REFERENCE_0009).ready,false);
});
test('one capacity mapping can mask multiple real SKU rows and must remain blocked for human choice',()=>{
 const flask=goodFlask();
 flask.variant_groups=[{name:'容量/赠品',values:[{label:'250ml+送漏斗'},{label:'500ml+送杯子'},{label:'500ml+礼盒'}]}];
 flask.sku_combinations=[sku('250ml+送漏斗',301),sku('500ml+送杯子',302),sku('500ml+礼盒',303)];
 const result=flaskVariantEvidence(flask);
 assert.equal(result.ready,false);
 assert.match(result.issues.join(' '),/多个真实销售 SKU/);
});
test('HTTP from clean workspace imports only fixture sources, deduplicates and makes real-row volume child SKUs; never publishes',async()=>{
 const p=[assess(good0009(),'0009',REFERENCE_0009),assess(goodFlask(),'flask',flaskUrl)];
 assert.ok(p.every(x=>x.ready));
 const result=await executeScratchAcceptance(p,{prepare:false});
 assert.equal(result.posted_to_ozon,false);
 assert.equal(result.paid_ai_called,false);
 assert.equal(result.used_existing_store,false);
 assert.equal(result.steps.find(x=>x.stage==='flask_true_variants')?.status,'passed',JSON.stringify(result));
 assert.equal(result.created.filter(x=>x.label==='flask_sku').length,3);
 assert.equal(result.steps.find(x=>x.stage==='real_images_and_ocr')?.status,'not_run');
 assert.equal(result.steps.find(x=>x.stage==='ozon_submit_and_receipt')?.status,'not_run');
});
test('missing real SKU evidence blocks isolated HTTP import rather than treating fixture as verified live source',async()=>{
 const sample=good0009();sample.sku_combinations=[];
 const result=await executeScratchAcceptance([
   assess(sample,'0009',REFERENCE_0009),assess(goodFlask(),'flask',flaskUrl)
 ],{prepare:false});
 assert.equal(result.steps[0].stage,'scratch_http_import');
 assert.equal(result.steps[0].status,'blocked');
 assert.equal(result.posted_to_ozon,false);
});
