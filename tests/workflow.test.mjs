import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createApp } from '../server.mjs';
import { recognizeImages } from '../lib/local-ocr.mjs';
import { blankDraft } from '../lib/formats.mjs';
import { pendingContentReview, textPolicyFindings } from '../lib/content-policy.mjs';
import { publicationSummary } from '../lib/publication.mjs';
import { isResolvedHostingMissingField } from '../lib/workflow.mjs';
import { renderProductContent } from '../lib/product-bundle.mjs';
import { validateMediaConfig, publicMediaConfig, uploadMedia } from '../lib/media-host.mjs';

const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex');
const sha=createHash('sha256').update(png).digest('hex');
const source={url:'https://mobile.yangkeduo.com/goods.html?goods_id=1234567',title:'测试原始商品',description:'供应商说明',images:['https://img.pddpic.com/workflow.png'],specs:['红色'],price:'20'};
async function fixture(t,overrides={}){
  const directory=await mkdtemp(path.join(os.tmpdir(),'bridge-workflow-test-'));
  const {ozonOptions={fetchImpl:async()=>{throw new Error('Live Ozon forbidden');}},...workflowOverrides}=overrides;
  let imageCalls=0;
  const app=await createApp({directory,port:0,imageOptions:{fetchImpl:async()=>{imageCalls++;return new Response(png,{headers:{'Content-Type':'image/png'}});}},ozonOptions,workflowOptions:{ocrOptions:{capability:{available:true,engine:'test'},runner:async()=>({text:'规格：红色',languages:['zh-Hans']})},...workflowOverrides}});
  await app.listen();
  t.after(async()=>{await app.close();assert.ok(path.basename(directory).startsWith('bridge-workflow-test-'));await rm(directory,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.port}`,session=await fetch(base+'/api/state').then(r=>r.json());
  async function request(route,body,headers={}){
    const response=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-App-Token':session.csrfToken,...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}return {status:response.status,data};
  }
  async function capture(){return (await request('/api/capture',source)).data.product;}
  return {app,request,capture,directory,base,session,get imageCalls(){return imageCalls;}};
}

test('link jobs require supported URLs, paired extension lease and matching goods; completion prepares images and local OCR',async t=>{
  const f=await fixture(t);
  assert.equal((await f.request('/api/capture-jobs',{url:'https://evil.example/goods.html?goods_id=1'})).status,400);
  const job=(await f.request('/api/capture-jobs',{url:source.url})).data.job;
  const unauth=await fetch(f.base+'/api/extension/claim',{method:'POST',headers:{'Content-Type':'application/json',Origin:'chrome-extension://'+'a'.repeat(32)},body:'{}'});
  assert.equal(unauth.status,403);
  const extension={'X-App-Token':'',Authorization:`Bearer ${f.session.settings.pairToken}`,Origin:'chrome-extension://'+'a'.repeat(32)};
  const claimed=await f.request('/api/extension/claim',{},extension);assert.equal(claimed.status,200);assert.equal(claimed.data.job.id,job.id);
  assert.equal((await f.request(`/api/extension/capture/${job.id}`,{lease:claimed.data.job.lease,source:{...source,url:source.url.replace('1234567','7654321')}},extension)).status,409);
  const done=await f.request(`/api/extension/capture/${job.id}`,{lease:claimed.data.job.lease,source},extension);assert.equal(done.status,200,JSON.stringify(done.data));
  await f.app.workflow.waitForIdle();
  const p=f.app.store.state.products[0];assert.equal(p.imageText.records[0].raw_text,'规格：红色');assert.equal(p.imageText.records[0].corrected_text,'');assert.equal(p.imageText.records[0].method,'local_ocr');
  assert.equal(f.app.store.state.workflowTasks[0].status,'completed');assert.equal(f.imageCalls,1,'second export reuses verified downloaded bytes');
  const again=await f.request(`/api/extension/capture/${job.id}`,{lease:claimed.data.job.lease,source},extension);assert.equal(again.status,409);
  const wf=(await f.request('/api/workflow')).data;assert.equal(wf.extension.connected,true);assert.equal(wf.captures[0].lease,undefined);assert.equal(JSON.stringify(wf).includes(f.session.settings.pairToken),false);
});


test('capture claim failures remain visible and can be retried without accepting the old lease',async t=>{
  const f=await fixture(t);
  const job=(await f.request('/api/capture-jobs',{url:source.url})).data.job;
  assert.equal(job.status,'queued');
  let wf=(await f.request('/api/workflow')).data;
  assert.equal(wf.extension.connected,false);
  assert.equal(wf.captures[0].status,'queued');
  const headers={'X-App-Token':'',Authorization:`Bearer ${f.session.settings.pairToken}`,Origin:'chrome-extension://'+'a'.repeat(32)};
  const first=(await f.request('/api/extension/claim',{},headers)).data.job;
  assert.equal(first.status,'opening');
  const reported=await f.request(`/api/extension/capture/${job.id}`,{lease:first.lease,message:'插件无法创建新标签页，请手动打开商品页。'},headers);
  assert.equal(reported.status,200);
  assert.equal(reported.data.job.status,'waiting_user');
  wf=(await f.request('/api/workflow')).data;
  assert.match(wf.captures[0].message,/无法创建新标签页/);
  assert.equal(wf.captures[0].lease,undefined);
  const retried=await f.request(`/api/capture-jobs/${job.id}/retry`,{});
  assert.equal(retried.status,200);
  assert.equal(retried.data.job.status,'queued');
  const second=(await f.request('/api/extension/claim',{},headers)).data.job;
  assert.notEqual(second.lease,first.lease);
  const old=await f.request(`/api/extension/capture/${job.id}`,{lease:first.lease,source},headers);
  assert.equal(old.status,409);
  const done=await f.request(`/api/extension/capture/${job.id}`,{lease:second.lease,source},headers);
  assert.equal(done.status,200,JSON.stringify(done.data));
  await f.app.workflow.waitForIdle();
  assert.equal(f.app.store.state.captureJobs[0].status,'completed');
});


test('chosen PDD variant persists to source bundle, invalidates old draft and rejects nonexistent selections',async t=>{
  const f=await fixture(t);
  const groups=[{name:'颜色',values:[{label:'灰色'},{label:'黑色'}]},{name:'尺寸',values:[{label:'40×40 cm'},{label:'45×45 cm'}]}];
  const created=await f.request('/api/capture',{...source,variant_groups:groups});
  assert.equal(created.status,200,JSON.stringify(created.data));
  const product=created.data.product;
  const draft={...blankDraft(product.id),name:'Подушка',description:'Описание'};
  const edited=await fetch(f.base+`/api/products/${product.id}`,{method:'PATCH',headers:{'Content-Type':'application/json','X-App-Token':f.session.csrfToken},body:JSON.stringify({draft})});
  assert.equal(edited.status,200);
  const selected=[{name:'颜色',value:'灰色'},{name:'尺寸',value:'40×40 cm'}];
  const bad=await fetch(f.base+`/api/products/${product.id}`,{method:'PATCH',headers:{'Content-Type':'application/json','X-App-Token':f.session.csrfToken},body:JSON.stringify({source:{...created.data.product.source,selected_variant:[{name:'颜色',value:'红色'},{name:'尺寸',value:'40×40 cm'}]}})});
  assert.equal(bad.status,400);
  assert.equal(f.app.store.state.products[0].draft.name,'Подушка');
  const response=await fetch(f.base+`/api/products/${product.id}`,{method:'PATCH',headers:{'Content-Type':'application/json','X-App-Token':f.session.csrfToken},body:JSON.stringify({source:{...created.data.product.source,selected_variant:selected}})});
  assert.equal(response.status,200,await response.text());
  const after=f.app.store.state.products[0];
  assert.equal(after.id,product.id);
  assert.equal(after.productNo,product.productNo);
  assert.deepEqual(after.source.selected_variant,selected);
  const repeated=await f.request('/api/capture',{...source,variant_groups:groups});
  assert.equal(repeated.status,200);
  assert.deepEqual(repeated.data.product.source.selected_variant,selected,'same-option recapture must preserve the existing user choice');
  assert.equal(after.draft,null);
  assert.notEqual(after.sourceHash,product.sourceHash);
  assert.match(renderProductContent(after,{records:[]}),/颜色：灰色/);
  assert.match(renderProductContent(after,{records:[]}),/尺寸：40×40 cm/);
  const bundle=await f.request(`/api/products/${product.id}/source-package`,{});
  assert.equal(bundle.status,200,JSON.stringify(bundle.data));
  const sourceJson=await f.request(`/api/products/${product.id}/source-package.json`);
  assert.equal(sourceJson.status,200);
  assert.deepEqual(sourceJson.data.source.selected_variant,selected);
});

test('prepare exposes partial OCR failure and preserves original evidence',async t=>{
  const f=await fixture(t,{ocrOptions:{capability:{available:true,engine:'test'},runner:async()=>{throw new Error('Image unreadable');}}});
  const p=await f.capture();const started=await f.request(`/api/products/${p.id}/prepare`,{});assert.equal(started.status,200);
  await f.app.workflow.waitForIdle();
  const task=f.app.store.state.workflowTasks[0];assert.equal(task.status,'needs_attention');assert.equal(task.output.ocr.recognized,0);assert.equal(task.output.ocr.errors.length,1);assert.deepEqual(f.app.store.state.products[0].source.images,source.images);
});

test('handoff freezes user prompt, includes real files/schema, and batch load reads complete image bundle',async t=>{
  const f=await fixture(t),p=await f.capture();
  assert.equal((await f.request('/api/prompts',{instructions:'使用真实厨房场景',reason:'测试保存'})).status,200);
  const handoff=await f.request(`/api/products/${p.id}/codex`,{mode:'manual',ui_check:true});assert.equal(handoff.status,200,JSON.stringify(handoff.data));
  const batch=handoff.data.batch,folder=path.dirname(batch.inputPath);
  assert.match(await readFile(batch.promptPath,'utf8'),/使用真实厨房场景/);assert.match(await readFile(batch.promptPath,'utf8'),/不得为通过校验降低规则/);
  assert.equal(JSON.parse(await readFile(path.join(folder,'conversion-bundle.schema.json'),'utf8')).title,'Ozon 完整转换结果包 v1.0');
  await f.request('/api/prompts',{instructions:'后来新的要求',reason:'再次修改'});
  assert.doesNotMatch(await readFile(batch.promptPath,'utf8'),/后来新的要求/);
  const draft={...blankDraft(p.id),name:'Товар',description:'Описание товара'};
  const bundle={schema_version:'1.0',kind:'ozon-conversion-bundle',batch_id:batch.id,products:[{id:p.id,source_hash:p.sourceHash,draft,images:[{filename:'edited.png',sha256:sha,content_base64:png.toString('base64')}],content_review:pendingContentReview({...p,draft}),notes:'待托管和审核'}]};
  await writeFile(batch.bundleResultPath,JSON.stringify(bundle));
  const result=await f.request(`/api/batches/${batch.id}/load-result`,{});assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.assets,1);assert.equal(f.app.store.state.products[0].convertedImages.length,1);
});

test('automatic Codex roundtrip uses the same importer, preserves pending image hosting, and versions prompt improvements',async t=>{
  let f;
  f=await fixture(t,{codexOptions:{capability:{available:true,executable:'mock'},run:async({cwd})=>{
    const input=JSON.parse(await readFile(path.join(cwd,'codex-input.json'),'utf8')),p=f.app.store.state.products[0];
    const draft={...blankDraft(p.id),name:'Контейнер',description:'Описание контейнера'};
    const bundle={schema_version:'1.0',kind:'ozon-conversion-bundle',batch_id:input.batch_id,products:[{id:p.id,source_hash:p.sourceHash,draft,images:[{filename:'edited.png',sha256:sha,content_base64:png.toString('base64')}],content_review:pendingContentReview({...p,draft}),notes:'模拟模型输出，不是实际发布'}]};
    await writeFile(path.join(cwd,'ozon-conversion-bundle.json'),JSON.stringify(bundle));
    await writeFile(path.join(cwd,'prompt-improvement.json'),JSON.stringify({instructions:'补充尺寸核对',reason:'本次输入没有实测尺寸'}));return {usage:{input_tokens:100,output_tokens:50}};
  }}});
  const p=await f.capture();assert.equal((await f.request(`/api/products/${p.id}/codex`,{mode:'automatic'})).status,200);
  await f.app.workflow.waitForIdle();
  const task=f.app.store.state.workflowTasks[0];assert.equal(task.status,'completed',JSON.stringify(task));assert.equal(task.output.imported.assets,1);assert.equal(task.output.prompt_version_applied,'2');assert.equal(f.app.store.state.products[0].draft.missing_fields.includes('converted_images_public_urls'),true);assert.equal(f.app.store.state.jobs.length,0);
});

test('OCR byte mismatch and failure never create invented text records',async t=>{
  const f=await fixture(t),filename=path.join(f.directory,'ocr.png');await writeFile(filename,png);
  const result=await recognizeImages([{path:filename,sha256:'f'.repeat(64),source_url:''}],{capability:{available:true,engine:'mock'},runner:async()=>{throw new Error('must not reach engine');}});
  assert.equal(result.records.length,0);assert.match(result.errors[0].message,/摘要/);
});

test('S3 upload signs bytes, verifies actual public content, redacts settings and rejects mismatch/private config',async()=>{
  const config={endpoint:'https://s3.example.com',bucket:'product-images',region:'auto',access_key_id:'example-access',secret_access_key:'example-secret',public_base:'https://cdn.example.com/images'};
  assert.equal(JSON.stringify(publicMediaConfig(config)).includes('example-secret'),false);
  assert.throws(()=>validateMediaConfig({...config,endpoint:'https://127.0.0.1'}));
  assert.throws(()=>validateMediaConfig({...config,public_base:'https://user:password@cdn.example.com'}));
  const requests=[];
  const options={checkHost:async()=>{},now:new Date('2026-10-18T00:00:00Z'),fetchImpl:async(url,init={})=>{requests.push({url,init});return init.method==='PUT'?new Response('',{status:200}):new Response(png,{headers:{'content-type':'image/png'}});}};
  const output=await uploadMedia({config,productId:'test-product',asset:{bytes:png,sha256:sha,extension:'png'}},options);
  assert.equal(output.sha256,sha);assert.match(requests[0].init.headers.Authorization,/AWS4-HMAC-SHA256 Credential=example-access\/20261018\/auto\/s3\/aws4_request/);assert.deepEqual(requests[0].init.body,png);assert.ok(output.url.startsWith(config.public_base+'/test-product/'));
  await assert.rejects(uploadMedia({config,productId:'test-product',asset:{bytes:png,sha256:sha,extension:'png'}},{...options,fetchImpl:async(_url,init={})=>init.method==='PUT'?new Response(''):new Response(Buffer.from('different'),{headers:{'content-type':'image/png'}})}),/变化/);
});


test('verified image hosting removes two redundant URL placeholders but preserves unrelated review findings',()=>{
  const pending=[
    'images：3张本机成品待公开托管及最终URL字节复核',
    'converted_images_public_urls',
    'selected_variant：灰色规格尚未核实',
    'images：仍缺少说明书图片且尚未视觉审核',
    'brand_omission：需要真实无品牌核实',
  ];
  const remaining=pending.filter(x=>!isResolvedHostingMissingField(x));
  assert.equal(remaining.length,3);
  assert.ok(remaining.some(x=>x.startsWith('selected_variant')));
  assert.ok(remaining.some(x=>x.startsWith('images：仍缺少')));
  assert.ok(remaining.some(x=>x.startsWith('brand_omission')));
});

test('publication status cannot infer sale from import acceptance or unknown stocks; policy rejects support and returns',()=>{
  assert.equal(publicationSummary({offer_id:'x',statuses:{status:'imported'}}).stage,'pending_verification');
  assert.equal(publicationSummary({statuses:{status:'sale',is_created:true}}).stage,'pending_verification');
  assert.equal(publicationSummary({statuses:{status:'sale',is_created:true},stocks:{has_stock:false}}).stage,'stock_missing');
  assert.equal(publicationSummary({statuses:{status:'sale',is_created:true},stocks:{has_stock:true}}).stage,'on_sale');
  for(const description of ['Свяжитесь с продавцом.','Служба поддержки поможет.','Возврат товара по правилам магазина.'])assert.ok(textPolicyFindings({name:'Контейнер',description,attributes:[]}).length,description);
  assert.deepEqual(textPolicyFindings({name:'Аксессуар для Samsung',description:'Совместим с моделью Samsung.',attributes:[]}),[]);
});

test('simultaneous workflow requests create only one running worker per product',async t=>{
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,{ocrOptions:{capability:{available:true,engine:'test'},runner:async()=>{await gate;return {text:'实际文字'};}}});
  const p=await f.capture();
  try {
    const responses=await Promise.all([f.request(`/api/products/${p.id}/prepare`,{}),f.request(`/api/products/${p.id}/prepare`,{})]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    assert.equal(f.app.store.state.workflowTasks.length,1);
  }finally{release();}
  await f.app.workflow.waitForIdle();assert.equal(f.app.store.state.workflowTasks[0].status,'completed');
});

test('ambiguous stock write cannot retry or change shop until explicitly reconciled; successful writes match warehouse',async t=>{
  const calls=[];let fail=true;
  const f=await fixture(t,{ozonOptions:{fetchImpl:async(url,init)=>{
    const body=JSON.parse(init.body);calls.push({url,body});
    if(fail)throw new Error('simulated connection lost');
    return new Response(JSON.stringify({result:[{...body.stocks[0],updated:true,errors:[]}]}),{headers:{'content-type':'application/json'}});
  }}});
  const p=await f.capture();
  // A test-only fixture emulates a previously imported product; no live API involved.
  await f.app.store.transact(state=>{state.products[0].status='imported';state.products[0].sellerOfferId='TEST-STOCK';});
  await f.request('/api/settings',{clientId:'12345',apiKey:'test-key'});
  const route=`/api/products/${p.id}/stock`,reconcile=`/api/products/${p.id}/stock-reconcile`;
  assert.equal((await f.request(route,{warehouse_id:123,stock:7})).status,502);
  const operation=f.app.store.state.products[0].stockOperation;assert.equal(operation.status,'unknown');
  assert.equal((await f.request(route,{warehouse_id:123,stock:7})).status,409);
  assert.equal((await f.request('/api/settings',{clientId:'67890'})).status,409);assert.equal(calls.length,1);
  assert.equal((await f.request(reconcile,{operation_id:operation.id,outcome:'not_applied',evidence:'未核对'})).status,400);
  assert.equal((await f.request(reconcile,{operation_id:'stale',outcome:'not_applied',evidence:'后台核对货号 TEST-STOCK 仓库123库存0',confirm:'VERIFIED'})).status,409);
  assert.equal((await f.request(reconcile,{operation_id:operation.id,outcome:'not_applied',evidence:'后台核对货号 TEST-STOCK 仓库123库存0',confirm:'VERIFIED'})).status,200);
  assert.equal(calls.length,1,'reconciliation never sends another stock request');
  fail=false;assert.equal((await f.request(route,{warehouse_id:123,stock:7})).status,200);
  assert.deepEqual(calls[1].body,{stocks:[{offer_id:'TEST-STOCK',warehouse_id:123,stock:7}]});
  assert.equal(f.app.store.state.products[0].stockOperation.status,'completed');assert.equal(f.app.store.state.products[0].stockHistory.length,2);
});

test('ps share capture binds token or paired browser resolved goods ID instead of matching only page paths',async t=>{
  const f=await fixture(t);
  const url='https://mobile.yangkeduo.com/goods2.html?ps=kGOuTjCXKj';
  const job=(await f.request('/api/capture-jobs',{url})).data.job;
  const extension={'X-App-Token':'',Authorization:`Bearer ${f.session.settings.pairToken}`,Origin:'chrome-extension://'+'a'.repeat(32)};
  const claimed=(await f.request('/api/extension/claim',{},extension)).data.job;
  const route=`/api/extension/capture/${job.id}`,lease=claimed.lease;
  assert.equal((await f.request(route,{lease,source:{...source,url:url.replace('kGOuTjCXKj','different-product')}},extension)).status,409);
  assert.equal((await f.request(route,{lease,source},extension)).status,409,'resolved goods ID needs tab evidence');
  assert.equal((await f.request(route,{lease,source,navigation:{requested_url:url,page_url:source.url.replace('1234567','7654321')}},extension)).status,409);
  assert.equal((await f.request(route,{lease,source,navigation:{requested_url:url,page_url:source.url}},extension)).status,200);
  await f.app.workflow.waitForIdle();
  assert.equal(f.app.store.state.captureJobs[0].navigation.identity_method,'paired_browser_redirect');
  assert.equal(f.app.store.state.products[0].source.url,source.url);
});


test('single pipeline call prepares assets, converts, and never publishes',async t=>{
  let f;
  f=await fixture(t,{codexOptions:{capability:{available:true,executable:'mock'},run:async({cwd})=>{
    const input=JSON.parse(await readFile(path.join(cwd,'codex-input.json'),'utf8')),p=f.app.store.state.products[0];
    const draft={...blankDraft(p.id),name:'Контейнер',description:'Описание контейнера'};
    await writeFile(path.join(cwd,'ozon-conversion-bundle.json'),JSON.stringify({
      schema_version:'1.0',kind:'ozon-conversion-bundle',batch_id:input.batch_id,
      products:[{id:p.id,source_hash:p.sourceHash,draft,images:[{filename:'edited.png',sha256:sha,content_base64:png.toString('base64')}],content_review:pendingContentReview({...p,draft}),notes:'测试'}]
    }));
    return {usage:{input_tokens:25,output_tokens:5}};
  }}});
  const product=await f.capture();
  const response=await f.request(`/api/products/${product.id}/pipeline`,{ui_check:true});
  assert.equal(response.status,200,JSON.stringify(response.data));
  assert.equal(response.data.task.type,'pipeline');
  await f.app.workflow.waitForIdle();
  const task=f.app.store.state.workflowTasks[0];
  assert.equal(task.status,'completed',JSON.stringify(task));
  assert.equal(task.output.phase,'converted');
  assert.equal(f.app.store.state.products[0].status,'converted');
  assert.equal(f.app.store.state.jobs.length,0);
});


test('pipeline reuses a current converted draft and requires explicit force to run model again',async t=>{
  let f,modelCalls=0;
  f=await fixture(t,{codexOptions:{capability:{available:true,executable:'mock'},run:async({cwd})=>{
    modelCalls++;
    const taskInstructions=await readFile(path.join(cwd,'CODEX-TASK.md'),'utf8');
    assert.match(taskInstructions,/商品桥精简自动转换任务/);
    assert.match(taskInstructions,/无品牌/);
    assert.match(taskInstructions,/禁止混用其他 SKU 图片/);
    assert.match(taskInstructions,/绝不自动发布/);
    assert.doesNotMatch(taskInstructions,/## 详细参考（以以上完整包要求优先）/);
    assert.ok(taskInstructions.length<6000,'automated task should be short enough to reduce initial model context');
    const input=JSON.parse(await readFile(path.join(cwd,'codex-input.json'),'utf8'));
    const product=f.app.store.state.products[0],draft={...blankDraft(product.id),name:'Контейнер',description:'Описание'};
    const converted={schema_version:'1.0',kind:'ozon-conversion-bundle',batch_id:input.batch_id,products:[{
      id:product.id,source_hash:product.sourceHash,draft,
      images:[{filename:'edited.png',sha256:sha,content_base64:png.toString('base64')}],
      content_review:pendingContentReview({...product,draft}),notes:'mock'
    }]};
    await writeFile(path.join(cwd,'ozon-conversion-bundle.json'),JSON.stringify(converted));
    return {usage:{input_tokens:50,output_tokens:10}};
  }}});
  const product=await f.capture();
  const url='/api/products/'+product.id+'/pipeline';
  const started=await f.request(url,{ui_check:true});
  assert.equal(started.status,200);
  await f.app.workflow.waitForIdle();
  assert.equal(modelCalls,1);
  assert.equal(f.app.store.state.products[0].status,'converted');

  const before=f.app.store.state.workflowTasks.length;
  const reused=await f.request(url,{ui_check:true});
  assert.equal(reused.status,200);
  assert.equal(reused.data.skipped,true);
  assert.equal(reused.data.task,undefined);
  assert.equal(reused.data.source_hash,product.sourceHash);
  assert.equal(f.app.store.state.workflowTasks.length,before);
  assert.equal(modelCalls,1);
  const forced=await f.request(url,{ui_check:true,force:true});
  assert.equal(forced.status,200,JSON.stringify(forced.data));
  assert.equal(forced.data.skipped,undefined);
  assert.ok(forced.data.task?.id);
  await f.app.workflow.waitForIdle();
  assert.equal(modelCalls,2);
});


test('read-only image plan binds original bytes and OCR without granting a visual pass',async t=>{
  const f=await fixture(t),p=await f.capture();
  const prep=await f.request('/api/products/'+p.id+'/prepare',{});
  assert.equal(prep.status,200);
  await f.app.workflow.waitForIdle();
  const result=await f.request('/api/products/'+p.id+'/image-work-plan');
  assert.equal(result.status,200);
  assert.equal(result.data.id,p.id);
  assert.equal(result.data.source_hash,p.sourceHash);
  assert.equal(result.data.items.length,1);
  assert.equal(result.data.items[0].sha256,sha);
  assert.equal(result.data.items[0].visual_review_passed,false);
  assert.equal(result.data.publish_ready,false);
  const task=f.app.store.state.workflowTasks.at(0);
  assert.equal(task.status,'completed');
  assert.equal(result.data.items[0].text_recorded,true);
});

test('pipeline refuses AI call when OCR fails even though original images were backed up',async t=>{
  let calls=0;
  const f=await fixture(t,{ocrOptions:{capability:{available:true,engine:'test'},runner:async()=>{throw new Error('OCR unreadable');}},
    codexOptions:{capability:{available:true,executable:'mock'},run:async()=>{calls++;throw new Error('must not run');}}});
  const p=await f.capture(),response=await f.request('/api/products/'+p.id+'/pipeline',{});
  assert.equal(response.status,200);
  await f.app.workflow.waitForIdle();
  const task=f.app.store.state.workflowTasks[0];
  assert.equal(task.status,'needs_attention');
  assert.equal(task.output.phase,'prepare');
  assert.equal(task.output.prepared.complete,false);
  assert.equal(calls,0);
  assert.equal(f.app.store.state.products[0].draft,null);
});

test('automatic image hosting requires opt-in configuration before any AI token usage',async t=>{
  let calls=0;
  const f=await fixture(t,{codexOptions:{capability:{available:true,executable:'mock'},run:async()=>{calls++;}}});
  const p=await f.capture(),response=await f.request('/api/products/'+p.id+'/pipeline',{auto_host:true});
  assert.equal(response.status,400);
  assert.match(response.data.error,/存储|托管/);
  assert.equal(calls,0);
  assert.equal(f.app.store.state.workflowTasks.length,0);
});

test('configured auto-host runs after conversion and resets visual review; rerun reuses converted source',async t=>{
  let f,modelCalls=0,puts=0,gets=0;
  f=await fixture(t,{mediaOptions:{checkHost:async()=>{},fetchImpl:async(url,options={})=>{
    if(options.method==='PUT'){puts++;return new Response(null,{status:200});}
    gets++;return new Response(png,{headers:{'content-type':'image/png'}});
  }},codexOptions:{capability:{available:true,executable:'mock'},run:async({cwd})=>{
    modelCalls++;
    const input=JSON.parse(await readFile(path.join(cwd,'codex-input.json'),'utf8')),p=f.app.store.state.products[0];
    const draft={...blankDraft(p.id),name:'Товар',description:'Описание товара'};
    const bundle={schema_version:'1.0',kind:'ozon-conversion-bundle',batch_id:input.batch_id,products:[{
      id:p.id,source_hash:p.sourceHash,draft,
      images:[{filename:'edited.png',sha256:sha,content_base64:png.toString('base64')}],
      content_review:pendingContentReview({...p,draft}),notes:'generated, not visually approved'
    }]};
    await writeFile(path.join(cwd,'ozon-conversion-bundle.json'),JSON.stringify(bundle));
    return {usage:{input_tokens:30,output_tokens:15}};
  }}});
  const config={endpoint:'https://s3.example.com',bucket:'product-images',region:'auto',access_key_id:'mock-access',secret_access_key:'mock-secret',public_base:'https://cdn.example.com/images'};
  assert.equal((await f.request('/api/media-config',config)).status,200);
  const p=await f.capture(),route='/api/products/'+p.id+'/pipeline';
  const started=await f.request(route,{auto_host:true,ui_check:true});
  assert.equal(started.status,200,JSON.stringify(started.data));
  await f.app.workflow.waitForIdle();
  const task=f.app.store.state.workflowTasks[0];
  assert.equal(task.status,'completed',JSON.stringify(task));
  assert.equal(task.output.phase,'converted');
  assert.equal(task.output.hosting.images.length,1);
  assert.equal(modelCalls,1);
  assert.equal(puts,1);
  assert.equal(gets,1);
  const current=f.app.store.state.products[0];
  assert.equal(current.convertedImages.length,1);
  assert.deepEqual(current.draft.images,current.convertedImages.map(x=>x.url));
  assert.match(current.draft.images[0],/^https:\/\/cdn.example.com\/images\//);
  assert.equal(current.contentReview,null,'CDN URL update must invalidate old review');
  assert.equal(f.app.store.state.jobs.length,0,'not an Ozon publish');
  const rerun=await f.request(route,{auto_host:true});
  assert.equal(rerun.status,200);
  assert.equal(rerun.data.skipped,true);
  assert.equal(modelCalls,1);
  assert.equal(puts,1);
});


test('browser PNG edit saves new current-SKU asset, retains supplier bytes, and invalidates old review',async t=>{
  const f=await fixture(t),p=await f.capture();
  const prep=await f.request('/api/products/'+p.id+'/prepare',{});
  assert.equal(prep.status,200);await f.app.workflow.waitForIdle();
  const draft={...blankDraft(p.id),name:'Товар',description:'Описание'};
  const patch=await fetch(f.base+'/api/products/'+p.id,{method:'PATCH',
    headers:{'Content-Type':'application/json','X-App-Token':f.session.csrfToken},
    body:JSON.stringify({draft})});
  assert.equal(patch.status,200,await patch.text());
  const current=f.app.store.snapshot().products[0];
  const materials=await f.request('/api/products/'+p.id+'/materials');
  const chosen=materials.data.images.find(image=>image.origin==='source'&&image.status==='cached');
  assert.ok(chosen?.sha256);
  const editedPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8//8/AwMDEwMDAwMDAwAkBgMB/DXemwAAAABJRU5ErkJggg==','base64');
  const payload={source_hash:current.sourceHash,source_sha256:chosen.sha256,revision:current.revision,
    operations:[{kind:'cover',x:0.1,y:0.1,width:0.3,height:0.2,color:'#ffffff'},
      {kind:'text',x:0.52,y:0.6,width:0.4,height:0.15,color:'#ffffff',text:'Объём: 500 мл'}],
    content_base64:editedPng.toString('base64')};
  const result=await f.request('/api/products/'+p.id+'/image-edit',payload);
  assert.equal(result.status,200,JSON.stringify(result.data));
  const digest=createHash('sha256').update(editedPng).digest('hex');
  assert.equal(result.data.sha256,digest);
  assert.equal(result.data.review_required,true);
  assert.equal(result.data.publish_ready,false);
  assert.equal(result.data.asset_count,1);
  const after=f.app.store.snapshot().products[0];
  assert.equal(after.contentReview,null);
  assert.deepEqual(after.draft.images,[]);
  assert.ok(after.draft.missing_fields.includes('converted_images_public_urls'));
  assert.equal(after.convertedImages[0].sha256,digest);
  assert.equal(after.imageEditHistory[0].source_sha256,chosen.sha256);
  assert.equal(after.imageEditHistory[0].output_sha256,digest);
  assert.equal(after.imageEditHistory[0].operations.length,2,'multiple reviewed regions are stored atomically');
  assert.equal(after.imageEditHistory[0].operations[1].text,'Объём: 500 мл');
  assert.equal(after.contentReview,null,'batch image edits must invalidate stale review');
  assert.equal(after.sourceHash,current.sourceHash);
  assert.equal(f.app.store.state.jobs.length,0);
  const preview=await fetch(f.base+'/api/products/'+p.id+'/materials-image/'+digest);
  assert.equal(preview.status,200);
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()),editedPng);
  const old=await fetch(f.base+'/api/products/'+p.id+'/materials-image/'+chosen.sha256);
  assert.deepEqual(Buffer.from(await old.arrayBuffer()),png,'source image must remain intact');
  const stale=await f.request('/api/products/'+p.id+'/image-edit',payload);
  assert.equal(stale.status,409,'stale revision prevents overwriting new work');
  const bad=await f.request('/api/products/'+p.id+'/image-edit',{...payload,revision:after.revision,source_sha256:'f'.repeat(64)});
  assert.equal(bad.status,409,'foreign image bytes are not current-SKU edit inputs');
});


test('local OCR text rectangles survive image-text storage and materials API for exactly this SKU',async t=>{
  const region={text:'规格 500 ml',x:0.18,y:0.32,width:0.44,height:0.08,confidence:0.94};
  const f=await fixture(t,{ocrOptions:{capability:{available:true,engine:'test'},runner:async()=>({
    text:'规格 500 ml',regions:[region],languages:['zh-Hans','en']
  })}});
  const p=await f.capture();
  const task=await f.request('/api/products/'+p.id+'/prepare',{});
  assert.equal(task.status,200);
  await f.app.workflow.waitForIdle();
  const current=f.app.store.snapshot().products[0];
  assert.deepEqual(current.imageText.records[0].text_regions,[region]);
  assert.equal(current.imageText.records[0].image_sha256,sha);
  const materials=await f.request('/api/products/'+p.id+'/materials');
  assert.equal(materials.status,200);
  assert.equal(materials.data.source_hash,current.sourceHash);
  assert.deepEqual(materials.data.image_text.records[0].text_regions,[region]);
  const other=await f.request('/api/products/'+p.id+'/image-work-plan');
  assert.equal(other.status,200);
  assert.equal(other.data.publish_ready,false,'OCR rectangles do not automatically approve images');
});


test('legacy local OCR text gains location boxes once without replacing corrections or repeating work',async t=>{
  let calls=0;
  const f=await fixture(t,{ocrOptions:{capability:{available:true,engine:'test'},runner:async()=>{
    calls++;return {text:'原文 500 ml',languages:['zh-Hans'],regions:[{
      text:'原文 500 ml',x:0.2,y:0.25,width:0.4,height:0.1,confidence:0.92
    }]};
  }}});
  const p=await f.capture();
  assert.equal((await f.request('/api/products/'+p.id+'/prepare',{})).status,200);
  await f.app.workflow.waitForIdle();
  assert.equal(calls,1);
  await f.app.store.transact(state=>{
    const r=state.products[0].imageText.records[0];
    r.corrected_text='人工已经校正的参数';
    delete r.text_regions; // Simulate pre-upgrade OCR record.
  });
  assert.equal((await f.request('/api/products/'+p.id+'/ocr',{})).status,200);
  await f.app.workflow.waitForIdle();
  const record=f.app.store.state.products[0].imageText.records[0];
  assert.equal(record.corrected_text,'人工已经校正的参数');
  assert.equal(record.raw_text,'原文 500 ml');
  assert.equal(record.text_regions.length,1);
  assert.equal(record.text_regions[0].y,0.25);
  assert.equal(calls,2);
  assert.equal((await f.request('/api/products/'+p.id+'/ocr',{})).status,200);
  await f.app.workflow.waitForIdle();
  assert.equal(calls,2,'current version contains checked region metadata and should reuse it');
});


test('download-and-organize records real image progress and distinguishes OCR from source image backup',async t=>{
  const f=await fixture(t);
  const p=await f.capture();
  const result=await f.request('/api/products/'+p.id+'/prepare',{});
  assert.equal(result.status,200);
  await f.app.workflow.waitForIdle();
  const task=f.app.store.state.workflowTasks.find(x=>x.product_id===p.id&&x.type==='prepare');
  assert.equal(task.status,'completed',JSON.stringify(task));
  assert.equal(task.image_progress.done,1);
  assert.equal(task.image_progress.total,1);
  assert.equal(task.image_progress.downloaded,1);
  assert.equal(task.image_progress.failed,0);
  assert.equal(task.output.download.complete,true);
  assert.equal(task.output.download.saved,1);
  assert.equal(task.output.download.missing,0);
  assert.equal(task.output.phase,'prepared');
  assert.equal(task.output.evidence.image_backup.complete,true);
  assert.equal(task.output.evidence.sku.state,'no_option_groups');
  assert.equal(task.output.evidence.publication_ready,false);
  assert.match(task.output.note,/真实 SKU 仍未核实/);
});

test('missing local OCR does not make verified downloaded source images disappear or claim complete',async t=>{
  const f=await fixture(t,{ocrOptions:{capability:{available:false,engine:null,message:'Tesseract not installed'}}});
  const p=await f.capture();
  const started=await f.request('/api/products/'+p.id+'/prepare',{});
  assert.equal(started.status,200);
  await f.app.workflow.waitForIdle();
  const task=f.app.store.state.workflowTasks.find(x=>x.product_id===p.id&&x.type==='prepare');
  assert.equal(task.status,'needs_attention');
  assert.equal(task.output.download.complete,true);
  assert.equal(task.output.download.saved,1);
  assert.equal(task.output.phase,'ocr');
  assert.match(task.output.note,/原图已备份/);
  assert.match(task.output.ocr.error,/Tesseract/);
  const exported=await f.request('/api/products/'+p.id+'/source-package.json');
  assert.equal(exported.status,200);
  assert.equal(exported.data.manifest.image_count,1);
  assert.equal(exported.data.manifest.complete,true);
});


test('compact agent API resolves display number, persists bounded feedback and writes a focused handoff',async t=>{
  const f=await fixture(t),p=await f.capture();
  let task=await f.request(`/api/products/${p.productNo}/agent-task`);
  assert.equal(task.status,200);assert.equal(task.data.id,p.id);
  for(const key of [f.session.csrfToken,f.session.settings.pairToken])assert.equal(JSON.stringify(task.data).includes(key),false);
  const feedback={source_hash:p.sourceHash,stage:'images',issue_code:'ocr_noise',observed:'供应商图混有承诺',verification:'原始证据保留，成品逐图审核'};
  assert.equal((await f.request(`/api/products/${p.id}/agent-feedback`,feedback)).data.saved,true);
  assert.equal((await f.request(`/api/products/${p.id}/agent-feedback`,{...feedback,source_hash:'0'.repeat(64)})).status,409);
  task=await f.request(`/api/products/${p.id}/agent-task`);
  assert.equal(task.data.feedback[0].issue_code,'ocr_noise');
  const handoff=(await f.request(`/api/products/${p.id}/codex`,{mode:'manual'})).data;
  const folder=path.dirname(handoff.batch.inputPath);
  const brief=JSON.parse(await readFile(path.join(folder,'AI-INPUT.json'),'utf8'));
  const prompt=await readFile(path.join(folder,'CODEX-TASK.md'),'utf8');
  assert.equal(brief.id,p.id);assert.equal(brief.source_hash,p.sourceHash);
  assert.match(prompt,/先读 AI-INPUT.json/);assert.ok(prompt.length<6000);
  const latest=(await f.request(`/api/products/${p.id}/agent-task`)).data;
  assert.equal(latest.artifacts.input,path.join(folder,'AI-INPUT.json'));
  const exported=(await f.request(`/api/products/${p.id}/source-package.json`)).data;
  assert.ok(exported.prompt.length<6000);assert.match(exported.prompt,/AI-INPUT.json/);
  assert.ok(exported.manifest.files.some(x=>x.filename==='AI-INPUT.json'));
  assert.ok(exported.manifest.files.some(x=>x.filename==='previous-result.json'));
  assert.equal(f.app.store.state.jobs.length,0);
});

test('automatic conversion rejects an unchosen multi-model source before any model call',async t=>{
  let calls=0;
  const f=await fixture(t,{codexOptions:{capability:{available:true},run:async()=>{calls++;}}});
  const p=(await f.request('/api/capture',{...source,variant_groups:[{name:'型号',values:[{label:'大号'},{label:'小号'}]}]})).data.product;
  assert.equal((await f.request(`/api/products/${p.id}/pipeline`,{})).status,409);
  assert.equal((await f.request(`/api/products/${p.id}/codex`,{mode:'automatic'})).status,409);
  assert.equal(calls,0);assert.equal(f.app.store.state.jobs.length,0);
});


test('new AI handoff removes physical-brand verification while retaining actual Ozon dictionary and image rules',async t=>{
  const f=await fixture(t),p=await f.capture();
  const result=(await f.request(`/api/products/${p.id}/codex`,{mode:'manual'})).data;
  const folder=path.dirname(result.batch.inputPath);
  const prompt=await readFile(path.join(folder,'CODEX-TASK.md'),'utf8');
  const brief=JSON.parse(await readFile(path.join(folder,'AI-INPUT.json'),'utf8'));
  assert.match(prompt,/不要求实物或包装无品牌证明/);
  assert.doesNotMatch(prompt,/只有确认实际销售商品无品牌|品牌必须核实实物/);
  assert.match(brief.decisions.brand,/Physical item\/packaging verification is not required/);
  assert.match(prompt,/字典/);assert.match(prompt,/逐张/);
});


test('REAL API regression: price_sent with explicit selling status, approved review and stock is on sale',()=>{
  const item={statuses:{status:'price_sent',status_name:'Продается',moderate_status:'approved',validation_status:'success',is_created:true},stocks:{has_stock:true},visibility_details:{has_price:true},errors:[]};
  assert.equal(publicationSummary(item).stage,'on_sale');
  assert.equal(publicationSummary({...item,statuses:{...item.statuses,status_name:'Готов к продаже'}}).stage,'pending_verification');
  assert.equal(publicationSummary({...item,statuses:{...item.statuses,is_created:false},stocks:{has_stock:false}}).stage,'pending_verification');
  assert.equal(publicationSummary({...item,visibility_details:{has_price:false}}).stage,'pending_verification');
  assert.equal(publicationSummary({...item,statuses:{...item.statuses,moderate_status:'pending'}}).stage,'pending_verification');
});
