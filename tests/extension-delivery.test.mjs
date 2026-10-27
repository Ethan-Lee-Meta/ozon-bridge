import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createApp} from '../server.mjs';
import {sendToWorkbench} from '../extension/send-flow.mjs';
import {createDelivery} from '../extension/delivery.mjs';

const source={url:'https://mobile.yangkeduo.com/goods.html?goods_id=538578519342',title:'酒壶回归测试',images:[],specs:[],price:'20'};
async function fixture(t){
  const directory=await mkdtemp(path.join(os.tmpdir(),'bridge-delivery-'));
  const app=await createApp({directory,port:0});await app.listen();
  t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+app.port,state=await fetch(base+'/api/state').then(r=>r.json());
  const send=options=>sendToWorkbench({...options,base,fetchImpl:(url,init)=>fetch(url,{...init,headers:{...init.headers,Origin:'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'}})});
  const first=await send({source,token:state.settings.pairToken});
  await app.store.transact(s=>{const p=s.products[0];p.archivedFromWorkbench=true;p.status='imported';p.ozonProductId=123;p.draft={name:'existing draft'};});
  return {app,base,state,first,send,directory};
}

test('real extension POST restores archived imported product with original ID, number, draft and Ozon state',async t=>{
  const {app,send,state,first,directory}=await fixture(t);
  const before=structuredClone(app.store.state.products[0]);
  const receipt=await send({source,token:state.settings.pairToken});
  assert.equal(receipt.restored,true);assert.equal(receipt.archived,false);assert.equal(receipt.duplicate,true);
  assert.equal(receipt.productId,first.productId);assert.equal(receipt.productNo,first.productNo);
  assert.equal(app.store.state.products.length,1);
  const saved=JSON.parse(await readFile(path.join(directory,'store.json'),'utf8')).products[0];
  for(const key of ['id','productNo','source','sourceHash','revision','draft','status','ozonProductId'])assert.deepEqual(saved[key],before[key],key);
  assert.equal(saved.archivedFromWorkbench,false);
});

test('failed changed-source recapture leaves archived imported product untouched',async t=>{
  const {app,send,state}=await fixture(t);
  const before=structuredClone(app.store.state.products[0]);
  await assert.rejects(send({source:{...source,title:'changed'},token:state.settings.pairToken}),/409/);
  assert.deepEqual(app.store.state.products[0],before);
});

test('background delivery continues after popup caller disconnects and persists verified real HTTP receipt',async t=>{
  const {app,send,state,first}=await fixture(t);
  const local={pairToken:state.settings.pairToken,'capture-88':{id:'expired-task',lease:'old',url:source.url}};
  const storage={async get(keys){return Object.fromEntries(keys.map(k=>[k,local[k]]));},async set(v){Object.assign(local,structuredClone(v));},async remove(k){delete local[k];}};
  const deliver=createDelivery({storage,tabs:{get:async()=>({url:source.url})},send});
  // The service worker owns this promise; no popup callback or DOM is involved.
  const operation=deliver({source,tabId:88});
  await assert.rejects(deliver({source,tabId:88}),/正在发送/);
  const receipt=await operation;
  assert.equal(receipt.recovered,true);assert.equal(receipt.restored,true);
  assert.equal(local.lastSendStatus.status,'saved');assert.equal(local.lastSendStatus.productId,first.productId);
  assert.equal(local['capture-88'],undefined);assert.deepEqual(local.draft,source);
  assert.equal(app.store.state.products[0].archivedFromWorkbench,false);
});

test('background never stores a success when server omits receipt; retains preview and stale task on failure',async()=>{
  const local={pairToken:'pair','capture-88':{id:'job',lease:'lease',url:source.url}};
  const storage={async get(keys){return Object.fromEntries(keys.map(k=>[k,local[k]]));},async set(v){Object.assign(local,v);},async remove(k){delete local[k];}};
  const deliver=createDelivery({storage,tabs:{get:async()=>({url:source.url})},
    send:options=>sendToWorkbench({...options,fetchImpl:async()=>({ok:true,status:200,json:async()=>({ok:true})})})});
  await assert.rejects(deliver({source,tabId:88}),/缺少可核对/);
  assert.equal(local.lastSendStatus.status,'failed');assert.deepEqual(local.draft,source);
  assert.ok(local['capture-88']);
});
