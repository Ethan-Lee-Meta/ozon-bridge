import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {createApp} from '../server.mjs';
import {sendToWorkbench} from '../extension/send-flow.mjs';

const source={url:'https://mobile.yangkeduo.com/goods1.html?goods_id=538578519342',
  title:'不锈钢酒壶',description:'供应商资料',images:['https://img.pddpic.com/flask.png'],
  specs:['品牌: 时尚厨房'],price:'20'};
const response=(status,value)=>({ok:status>=200&&status<300,status,
  async json(){return value;}});

test('real local HTTP capture acknowledges persisted flask and reuses same goods ID without duplicates',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'bridge-send-receipt-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const app=await createApp({directory,port:0});await app.listen();t.after(()=>app.close());
  const url='http://127.0.0.1:'+app.port;
  const state=await(await fetch(url+'/api/state')).json();
  const send=()=>sendToWorkbench({source,token:state.settings.pairToken,base:url});
  const first=await send();
  assert.ok(first.productId);
  assert.equal(first.productNo,1);
  assert.equal(first.goodsId,'538578519342');
  assert.equal(first.duplicate,false);
  const saved=(await(await fetch(url+'/api/state')).json()).products;
  assert.equal(saved.length,1);
  assert.equal(saved[0].source.url,source.url);
  const again=await send();
  assert.equal(again.productId,first.productId);
  assert.equal(again.duplicate,true);
  assert.equal((await(await fetch(url+'/api/state')).json()).products.length,1);
});
test('real paired extension lease persists goods and returns numbered product receipt',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'bridge-sender-lease-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const app=await createApp({directory,port:0});await app.listen();t.after(()=>app.close());
  const url='http://127.0.0.1:'+app.port;
  const state=await(await fetch(url+'/api/state')).json();
  const csrf={'X-App-Token':state.csrfToken};
  const token=state.settings.pairToken;
  const response=await fetch(url+'/api/capture-jobs',{method:'POST',headers:{'Content-Type':'application/json',...csrf},body:JSON.stringify({url:source.url})});
  assert.equal(response.status,200);
  const created=(await response.json()).job;
  const claimedResponse=await fetch(url+'/api/extension/claim',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:'{}'});
  assert.equal(claimedResponse.status,200);
  const lease=(await claimedResponse.json()).job;
  assert.equal(lease.id,created.id);
  const receipt=await sendToWorkbench({source:{...source,images:[]},token,base:url,task:lease,pageUrl:source.url});
  assert.equal(receipt.usedTask,true);
  assert.equal(receipt.productNo,1);
  assert.ok(receipt.productId);
  await app.workflow.waitForIdle();
  const updated=await(await fetch(url+'/api/state')).json();
  assert.equal(updated.products.length,1);
  assert.equal(updated.products[0].id,receipt.productId);
  assert.equal(updated.products[0].source.url,source.url);
  const wf=await(await fetch(url+'/api/workflow')).json();
  assert.equal(wf.captures[0].status,'completed');
});

test('leased task confirms saved product_id, not absent product details',async()=>{
  const calls=[];
  const mock=async(url,init)=>{
    calls.push({url,body:JSON.parse(init.body)});
    return response(200,{product_id:'saved-flask-id',task:{id:'local-prep'}});
  };
  const task={id:'claim-1',lease:'lease-1',url:source.url};
  const result=await sendToWorkbench({source,token:'abc',task,pageUrl:source.url,fetchImpl:mock});
  assert.equal(result.productId,'saved-flask-id');
  assert.equal(result.usedTask,true);
  assert.equal(calls.length,1);
  assert.ok(calls[0].url.endsWith('/api/extension/capture/claim-1'));
  assert.equal(calls[0].body.lease,'lease-1');
});
test('expired task lease gets one safe standalone retry only when server names lease expiration',async()=>{
  const calls=[];
  const mock=async(url)=>{
    calls.push(url);
    return calls.length===1?response(409,{error:{message:'采集任务已过期或已经完成。'}}):
      response(200,{product:{id:'saved-01',productNo:9,source:{url:source.url}}});
  };
  const result=await sendToWorkbench({source,token:'abc',
    task:{id:'old-lease',lease:'expired',url:source.url},fetchImpl:mock});
  assert.equal(result.recovered,true);
  assert.equal(result.productId,'saved-01');
  assert.equal(calls.length,2);
  assert.ok(calls[1].endsWith('/api/capture'));
});
test('stale popup preview cannot be sent while a different PDD item is active',async()=>{
  await assert.rejects(sendToWorkbench({source,token:'abc',
    pageUrl:'https://mobile.yangkeduo.com/goods1.html?goods_id=853664129919',
    fetchImpl:async()=>{throw Error('must not send');}}),/当前标签页商品 ID 与采集预览不一致/);
});

test('old task from another goods ID is never assigned the flask payload',async()=>{
  const calls=[];
  const mock=async(url,request)=>{
    calls.push({url,body:JSON.parse(request.body)});
    return response(200,{product:{id:'flask-01',productNo:10,source:{url:source.url}}});
  };
  const result=await sendToWorkbench({source,token:'abc',
    task:{id:'other',lease:'old',url:'https://mobile.yangkeduo.com/goods1.html?goods_id=853664129919'},
    fetchImpl:mock});
  assert.equal(result.detached,true);
  assert.equal(calls.length,1);
  assert.ok(calls[0].url.endsWith('/api/capture'));
  assert.equal(calls[0].body.url,source.url);
});
test('HTTP 200 without an actual product receipt is NOT a successful send',async()=>{
  await assert.rejects(sendToWorkbench({source,token:'abc',
    fetchImpl:async()=>response(200,{ok:true,message:'queued'})}),/缺少可核对的商品保存回执/);
  await assert.rejects(sendToWorkbench({source,token:'abc',
    fetchImpl:async()=>response(200,{product:{id:'wrong',source:{url:'https://mobile.yangkeduo.com/goods1.html?goods_id=123456'}}})}),/缺少可核对的商品保存回执/);
});
test('invalid token, server refusal and unrelated 409 never silently retry or falsely report success',async()=>{
  await assert.rejects(sendToWorkbench({source,token:'abc',fetchImpl:async()=>response(403,{error:'bad auth'})}),/重新从工作台复制配对码/);
  let calls=0;
  await assert.rejects(sendToWorkbench({source,token:'abc',
    task:{id:'claim',lease:'one',url:source.url},
    fetchImpl:async()=>{calls++;return response(409,{error:'商品来源身份不匹配'});}}),/未保存商品/);
  assert.equal(calls,1);
});
