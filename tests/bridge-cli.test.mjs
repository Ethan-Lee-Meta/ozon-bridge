import test from 'node:test';
import assert from 'node:assert/strict';
import { runBridgeCli, parseArguments, BRIDGE_ORIGIN } from '../scripts/bridge-cli.mjs';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const state = { csrfToken: 'csrf-private-example', settings: { apiKey: 'api-private-example', pairToken: 'pair-private-example' }, products: [{ id: 'product-01', status: 'converted', source: { title: '七件套' }, sourceHash: 'a'.repeat(64), draft: { offer_id: 'KIT-01' } }], jobs: [] };
function mocked(handler) { const calls = []; return { calls, fetchImpl: async (url, options = {}) => { assert.ok(url.startsWith(BRIDGE_ORIGIN + '/api/')); calls.push({ route: url.slice(BRIDGE_ORIGIN.length), ...options }); const value = await handler(url.slice(BRIDGE_ORIGIN.length), options); return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } }); } }; }

test('CLI 摘要不输出 key、pairToken 或 csrfToken；固定 loopback，不支持远端 origin', async () => {
  const mock = mocked(() => state), lines = [];
  await runBridgeCli(['list'], { ...mock, output: value => lines.push(JSON.stringify(value)) });
  const text = lines.join('\n'); assert.match(text, /KIT-01/); for (const secret of ['csrf-private-example','api-private-example','pair-private-example']) assert.equal(text.includes(secret), false);
  assert.throws(() => parseArguments(['list', '--origin', 'https://evil.example']), /未知/);
});

test('CLI validate 不暴露新鲜 validationToken，publish 无确认时完全不请求', async () => {
  const mock = mocked(route => route === '/api/state' ? state : { results: [{ id: 'product-01', valid: true }], validationToken: 'validation-private-example' }), lines = [];
  await runBridgeCli(['validate','--id','product-01'], { ...mock, output: value => lines.push(JSON.stringify(value)) });
  assert.equal(lines.join('').includes('validation-private-example'), false); assert.match(lines.join(''), /"valid":true/);
  const rejected = mocked(() => { throw new Error('must not fetch'); });
  await assert.rejects(runBridgeCli(['publish','--id','product-01'], { ...rejected }), /confirm PUBLISH/); assert.equal(rejected.calls.length, 0);
});

test('CLI publish 先当前校验再提交一次，同一 token 仅在内存中使用，不自动重试', async () => {
  const lines = [], mock = mocked(route => route === '/api/state' ? state : route === '/api/ozon/validate' ? { results: [{ valid: true }], validationToken: 'fresh-private-validation' } : { job: { id: 'job-01', status: 'submitted' }, taskId: 12345 });
  await runBridgeCli(['publish','--id','product-01','--confirm','PUBLISH'], { ...mock, output: value => lines.push(JSON.stringify(value)) });
  assert.deepEqual(mock.calls.map(call => call.route), ['/api/state','/api/ozon/validate','/api/ozon/submit']);
  assert.equal(mock.calls[2].headers['X-App-Token'], state.csrfToken); assert.equal(JSON.parse(mock.calls[2].body).validationToken, 'fresh-private-validation');
  assert.equal(lines.join('').includes('fresh-private-validation'), false); assert.match(lines.join(''), /12345/);
});

test('CLI 发布预检失败不提交，提交网络结果不确定不重试且提示先核对', async () => {
  const failing = mocked(route => route === '/api/state' ? state : { results: [{ valid: false, errors: ['图片待托管'] }], validationToken: null });
  await assert.rejects(runBridgeCli(['publish','--id','product-01','--confirm','PUBLISH'], { ...failing, output(){} }), /未通过/);
  assert.equal(failing.calls.some(call => call.route === '/api/ozon/submit'), false);
  let submits = 0;
  const mock = mocked(route => { if (route === '/api/state') return state; if (route === '/api/ozon/validate') return { results: [{ valid: true }], validationToken: 'fresh' }; submits++; throw new Error('network'); });
  await assert.rejects(runBridgeCli(['publish','--id','product-01','--confirm','PUBLISH'], { ...mock, output(){} }), /不要重试/); assert.equal(submits, 1);
});


test('CLI run schedules one server pipeline without publishing',async()=>{
  const mock=mocked(route=>route==='/api/state'?state:{task:{id:'pipeline-01',status:'running'}}),out=[];
  await runBridgeCli(['run','--id','product-01'],{...mock,output:value=>out.push(value)});
  assert.deepEqual(mock.calls.map(x=>x.route),['/api/state','/api/products/product-01/pipeline']);
  assert.equal(out[0].task_id,'pipeline-01');
  assert.equal(mock.calls.some(x=>x.route.includes('ozon/submit')),false);
});


test('single source SKU can be discovered and created by agent without scraping full state',async()=>{
  const parent={id:'parent-01',variantSourceOnly:false,source:{
    title:'不锈钢酒壶',variant_groups:[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]}],
    sku_combinations:[{selection:[{name:'容量',value:'250ml'}],source_sku_id:'123',image:'https://img.pddpic.com/250.jpg',price_evidence:{field:'group_price',raw:'2990'}}]
  }};
  const scoped={...state,products:[parent]},items=[];
  const mock=mocked((route,opts)=>route==='/api/state'?scoped:{parent_id:parent.id,created:[{id:'child-01'}],reused:[]});
  await runBridgeCli(['sku-options','--id',parent.id],{...mock,output:x=>items.push(x)});
  assert.equal(items[0].verified_combinations,1);
  assert.equal(items[0].combinations[0].source_sku_id,'123');
  assert.equal(JSON.stringify(items[0]).includes('https://img.pddpic.com'),false,'compact output must not repeat image URLs');
  assert.deepEqual(mock.calls.map(x=>x.route),['/api/state']);
});
test('family validate always includes all children; publish submits exactly once and never without confirmation',async()=>{
  const family={...state,products:[
    {id:'parent',variantSourceOnly:true,source:{title:'母商品'}},
    {id:'child-a',variantParentId:'parent',source:{title:'250ml'},status:'converted'},
    {id:'child-b',variantParentId:'parent',source:{title:'500ml'},status:'converted'}
  ]};
  const check=mocked(route=>route==='/api/state'?family:{results:[{id:'child-a',valid:false}],validationToken:null}),lines=[];
  await runBridgeCli(['validate','--id','child-a'],{...check,output:x=>lines.push(x)});
  assert.deepEqual(JSON.parse(check.calls.at(-1).body).ids,['child-a','child-b']);
  assert.equal(lines[0].valid,false);
  const none=mocked(()=>{throw new Error('No API calls allowed without --confirm');});
  await assert.rejects(runBridgeCli(['publish','--id','parent'],{...none}),/confirm PUBLISH/);
  assert.equal(none.calls.length,0);
  const post=mocked(route=>route==='/api/state'?family:route==='/api/ozon/validate'?{results:[{valid:true},{valid:true}],validationToken:'secret-live'}:{job:{id:'batch-01',status:'submitted'},taskId:123}),published=[];
  await runBridgeCli(['publish','--id','child-b','--confirm','PUBLISH'],{...post,output:x=>published.push(x)});
  assert.deepEqual(JSON.parse(post.calls.find(x=>x.route==='/api/ozon/validate').body).ids,['child-a','child-b']);
  assert.deepEqual(JSON.parse(post.calls.find(x=>x.route==='/api/ozon/submit').body).ids,['child-a','child-b']);
  assert.equal(post.calls.filter(x=>x.route==='/api/ozon/submit').length,1);
  assert.equal(JSON.stringify(published).includes('secret-live'),false);
});
test('parent run schedules each existing child but never parent; a child run is isolated',async()=>{
  const group={...state,products:[
    {id:'parent',variantSourceOnly:true,source:{}},
    {id:'one',variantParentId:'parent',source:{}},
    {id:'two',variantParentId:'parent',source:{}}
  ]};
  const mock=mocked(route=>route==='/api/state'?group:{task:{id:'task-01',status:'running'}}),out=[];
  await runBridgeCli(['run','--id','parent'],{...mock,output:x=>out.push(x)});
  assert.deepEqual(mock.calls.map(x=>x.route),['/api/state','/api/products/one/pipeline','/api/products/two/pipeline']);
  assert.equal(out[0].tasks.length,2);
  const isolated=mocked(route=>route==='/api/state'?group:{task:{id:'task-02',status:'running'}}),result=[];
  await runBridgeCli(['run','--id','one'],{...isolated,output:x=>result.push(x)});
  assert.deepEqual(isolated.calls.map(x=>x.route),['/api/state','/api/products/one/pipeline']);
  assert.equal(result[0].task_id,'task-02');
});
test('compact workflow hides prompts and secrets while returning task statuses',async()=>{
  const wf={
    prompts:{fixed_rules:'prompt-private-large',instructions:'not-for-agent-context'},extension:{connected:true},capabilities:{codex:{available:true}},
    captures:[{id:'capture-1',status:'completed',product_id:'x',message:'采集完成'}],
    tasks:[{id:'job-1',product_id:'x',type:'pipeline',status:'completed',output:{phase:'converted',usage:{input_tokens:100,output_tokens:50}}}]
  };
  const mock=mocked(()=>wf),out=[];
  await runBridgeCli(['workflow','--compact'],{...mock,output:x=>out.push(x)});
  assert.equal(out[0].codex_available,true);
  assert.equal(out[0].tasks[0].phase,'converted');
  assert.equal(out[0].tasks[0].usage.input_tokens,100);
  assert.ok(!JSON.stringify(out[0]).includes('prompt-private-large'));
  assert.ok(!JSON.stringify(out[0]).includes('not-for-agent-context'));
});


test('CLI run reports already-converted products as skipped; --force sends explicit rerun approval',async()=>{
  const mock=mocked(route=>route==='/api/state'?state:{skipped:true,note:'已有转换稿',source_hash:'a'.repeat(64)}),out=[];
  await runBridgeCli(['run','--id','product-01'],{...mock,output:x=>out.push(x)});
  assert.equal(out[0].tasks[0].status,'skipped');
  assert.equal(out[0].tasks[0].task_id,null);
  assert.equal(JSON.parse(mock.calls.at(-1).body).force,undefined);
  const forced=mocked(route=>route==='/api/state'?state:{task:{id:'new-run',status:'running'}}),results=[];
  await runBridgeCli(['run','--id','product-01','--force'],{...forced,output:x=>results.push(x)});
  assert.equal(JSON.parse(forced.calls.at(-1).body).force,true);
  assert.equal(results[0].tasks[0].task_id,'new-run');
});


test('CLI next summarizes verified local blockers without declaring publication readiness',async()=>{
  const model={...state,products:[
    {id:'parent',variantSourceOnly:true,source:{title:'酒壶'}},
    {id:'a',variantParentId:'parent',status:'collected',source:{}},
    {id:'b',variantParentId:'parent',status:'converted',draft:{missing_fields:['price: 采购价未核实','images: 待托管'],images:[]},source:{}},
    {id:'c',variantParentId:'parent',status:'converted',draft:{missing_fields:[],images:['https://cdn.example.com/photo.jpg']},contentReview:{publish_ready:true},source:{}}
  ]};
  const mock=mocked(()=>model),out=[];
  await runBridgeCli(['next','--id','parent'],{...mock,output:x=>out.push(x)});
  assert.deepEqual(out[0].products.map(p=>p.action),['run','resolve-missing','validate']);
  assert.equal(out[0].products[1].missing_count,2);
  assert.match(out[0].note,/不能替代实时 Ozon/);
  assert.deepEqual(mock.calls.map(c=>c.route),['/api/state']);
});


test('image-plan reads compact work list without secrets; --auto-host opts in explicitly',async()=>{
  const plan={id:'product-01',source_hash:'a'.repeat(64),publish_ready:false,items:[{sha256:'b'.repeat(64),actions:['check_brand_and_visual_content']}],missing:[]};
  const src=mocked(()=>plan),out=[];
  await runBridgeCli(['image-plan','--id','product-01'],{...src,output:x=>out.push(x)});
  assert.deepEqual(src.calls.map(x=>x.route),['/api/products/product-01/image-work-plan']);
  assert.equal(out[0].publish_ready,false);
  assert.equal(JSON.stringify(out).includes('csrf-private-example'),false);
  const mock=mocked(route=>route==='/api/state'?state:{task:{id:'convert-and-host',status:'running'}}),result=[];
  await runBridgeCli(['run','--id','product-01','--auto-host'],{...mock,output:x=>result.push(x)});
  assert.equal(JSON.parse(mock.calls.at(-1).body).auto_host,true);
  assert.equal(JSON.parse(mock.calls.at(-1).body).force,undefined);
  assert.equal(result[0].task_id,'convert-and-host');
  assert.throws(()=>parseArguments(['run','--unsupported']),/未知/);
});


test('CLI image-edit safely imports locally generated image data without printing source Base64',async t=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'bridge-edit-cli-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const filename=path.join(directory,'image-edit.json'),encoded=Buffer.from('not-a-real-png-only-cli-mock').toString('base64');
 const payload={source_hash:'a'.repeat(64),source_sha256:'b'.repeat(64),revision:9,
   operations:[{kind:'cover',x:0.1,y:0.1,width:0.2,height:0.2,color:'#ffffff'}],content_base64:encoded};
 await writeFile(filename,JSON.stringify(payload));
 const mock=mocked(route=>route==='/api/state'?state:({product_id:'product-01',sha256:'c'.repeat(64),source_sha256:payload.source_sha256,
   local_url:'/api/products/product-01/materials-image/'+'c'.repeat(64),
   revision:10,review_required:true,note:'保存成功'}));
 const out=[];
 await runBridgeCli(['image-edit','--id','product-01','--file',filename],{...mock,output:x=>out.push(x)});
 assert.equal(mock.calls.at(-1).route,'/api/products/product-01/image-edit');
 assert.equal(JSON.parse(mock.calls.at(-1).body).content_base64,encoded);
 assert.equal(out[0].review_required,true);
 assert.equal(out[0].publish_ready,false);
 assert.equal(JSON.stringify(out).includes(encoded),false);
});


test('two-product acceptance reads real local records and cached material manifests without POST or leaking tokens',async()=>{
 const nine={id:'pdd-9',productNo:9,sourceHash:'a'.repeat(64),
   source:{title:'原商品',url:'https://mobile.yangkeduo.com/goods1.html?goods_id=853664129919',
     capturedAt:'2026-10-26',variant_groups:[],images:[]}};
 const flask={id:'pdd-flask',productNo:24,sourceHash:'b'.repeat(64),
   source:{title:'金属酒壶',url:'https://mobile.yangkeduo.com/goods1.html?goods_id=123456789'}};
 const scoped={...state,products:[nine,flask]},seen=[],mock=mocked(route=>{
   if(route==='/api/state')return scoped;
   return {source_hash:route.includes('pdd-9')?'a'.repeat(64):'b'.repeat(64),images:[],
     manifest:{images:[],missing:[],complete:false},image_text:{records:[]}};
 });
 await runBridgeCli(['acceptance'],{...mock,output:x=>seen.push(x)});
 assert.deepEqual(mock.calls.map(x=>x.route),[
   '/api/state','/api/products/pdd-9/materials','/api/products/pdd-flask/materials'
 ]);
 assert.equal(mock.calls.every(x=>x.method==='GET'),true);
 assert.equal(seen[0].targets.length,2);
 assert.equal(seen[0].overall,'blocked');
 assert.equal(JSON.stringify(seen[0]).includes(state.settings.apiKey),false);
 assert.equal(JSON.stringify(seen[0]).includes(state.settings.pairToken),false);
 assert.equal(JSON.stringify(seen[0]).includes(state.csrfToken),false);
});


test('CLI task uses one small endpoint and accepts human product numbers',async()=>{
  const mock=mocked(()=>({id:'product-01',phase:'convert',next:{command:'run'}})),out=[];
  await runBridgeCli(['task','--id','0011'],{...mock,output:value=>out.push(value)});
  assert.deepEqual(mock.calls.map(x=>x.route),['/api/products/0011/agent-task']);
  assert.equal(out[0].phase,'convert');
});


test('CLI current warehouse response is compact and omits addresses, phones and yearly timetables',async()=>{
  const mock=mocked(route=>route==='/api/state'?state:{warehouses:[{warehouse_id:123,name:'Warehouse',status:'created',warehouse_type:'rfbs',phone:'private-phone',address_info:{address:'private-address'},timetable:{working_hours:Array(365).fill('detail')}}],has_next:false}),out=[];
  await runBridgeCli(['warehouses'],{...mock,output:x=>out.push(x)});
  assert.equal(out[0].warehouses[0].warehouse_id,123);assert.equal(out[0].warehouses[0].warehouse_type,'rfbs');
  assert.equal(JSON.stringify(out).includes('private-'),false);assert.ok(JSON.stringify(out).length<250);
});


test('CLI publication-status recognizes the actual Ozon selling response without dumping unrelated raw metadata',async()=>{
  const raw={id:987,offer_id:'SKU',statuses:{status:'price_sent',status_name:'Продается',moderate_status:'approved',validation_status:'success',is_created:true},stocks:{has_stock:true},visibility_details:{has_price:true},images:['https://ir-1.ozone.ru/a.jpg'],private_metadata:'omit-this'};
  const mock=mocked(route=>route==='/api/state'?state:{summary:{stage:'pending_verification'},raw}),out=[];
  await runBridgeCli(['publication-status','--id','product-01'],{...mock,output:x=>out.push(x)});
  assert.equal(out[0].summary.stage,'on_sale');assert.equal(out[0].images.length,1);assert.equal(JSON.stringify(out).includes('omit-this'),false);
});
