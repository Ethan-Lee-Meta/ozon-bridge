import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {Store} from '../lib/store.mjs';
import {createApp} from '../server.mjs';

async function temp(t) {
  const folder=await mkdtemp(path.join(os.tmpdir(),'ozon-product-no-test-'));
  t.after(async()=>{assert.ok(path.basename(folder).startsWith('ozon-product-no-test-'));await rm(folder,{recursive:true,force:true});});
  return folder;
}

test('old stored products receive monotonic display numbers once, independent of list order and restart',async t=>{
  const directory=await temp(t);
  const original={schema_version:'1.0',settings:{clientId:''},products:[
    {id:'new',createdAt:'2026-10-21T08:00:00Z',source:{title:'新坐垫'},status:'collected'},
    {id:'old',createdAt:'2026-10-18T08:00:00Z',source:{title:'旧坐垫'},status:'collected'}
  ],batches:[],jobs:[]};
  await writeFile(path.join(directory,'store.json'),JSON.stringify(original));
  const store=await new Store(directory).init();
  const numbers=Object.fromEntries(store.state.products.map(p=>[p.id,p.productNo]));
  assert.deepEqual(numbers,{new:2,old:1});
  assert.equal(store.state.settings.nextProductNo,3);
  const reload=await new Store(directory).init();
  assert.deepEqual(Object.fromEntries(reload.state.products.map(p=>[p.id,p.productNo])),numbers);
  assert.equal(reload.state.settings.nextProductNo,3);
  const written=JSON.parse(await readFile(path.join(directory,'store.json'),'utf8'));
  assert.equal(written.products.length,2);
  assert.equal(written.settings.nextProductNo,3);
});

test('newly captured products get unique stable numbers; repeated source and deletion never renumber or reuse',async t=>{
  const directory=await temp(t),app=await createApp({directory,port:0});
  await app.listen();t.after(async()=>app.close());
  const base=`http://127.0.0.1:${app.port}`,token=(await(await fetch(base+'/api/state')).json()).csrfToken;
  async function send(route,method,body){
    const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json','X-App-Token':token},body:JSON.stringify(body)});
    const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;
  }
  const source=n=>({url:`https://mobile.yangkeduo.com/goods1.html?goods_id=${n}`,title:`测试坐垫${n}`,images:['https://img.pddpic.com/seat.jpg'],specs:['颜色:灰色'],price:'12.8'});
  const a=(await send('/api/capture','POST',source(111))).product;
  const b=(await send('/api/capture','POST',source(222))).product;
  assert.deepEqual([a.productNo,b.productNo],[1,2]);
  const repeated=await send('/api/capture','POST',source(111));
  assert.equal(repeated.product.productNo,1);
  assert.equal(repeated.duplicate,true);
  await send(`/api/products/${a.id}`,'DELETE',{});
  const c=(await send('/api/capture','POST',source(333))).product;
  assert.equal(c.productNo,3);
  assert.equal(app.store.state.products.find(p=>p.id===b.id).productNo,2);
});

test('existing product numbers are preserved during migration; new numbers do not collide',async t=>{
  const directory=await temp(t);
  const initial={schema_version:'1.0',settings:{nextProductNo:2},products:[
    {id:'product-b',productNo:8,createdAt:'2026-10-01'},
    {id:'product-a',productNo:8,createdAt:'2026-09-01'},
    {id:'product-c',createdAt:'2026-08-01'}
  ],batches:[],jobs:[]};
  await writeFile(path.join(directory,'store.json'),JSON.stringify(initial));
  const store=await new Store(directory).init();
  const numbers=store.state.products.map(p=>p.productNo);
  assert.equal(new Set(numbers).size,3);
  assert.equal(store.state.products[0].productNo,8);
  assert.ok(store.state.settings.nextProductNo>Math.max(...numbers));
});

test('workspace archive and restore preserve imported Ozon records, status, number and revision',async t=>{
  const directory=await temp(t),app=await createApp({directory,port:0});
  await app.listen();t.after(async()=>app.close());
  const base=`http://127.0.0.1:${app.port}`;
  const token=(await (await fetch(base+'/api/state')).json()).csrfToken;
  async function request(route,method='GET',payload){
    const response=await fetch(base+route,{method,headers:method==='GET'?{}:{'Content-Type':'application/json','X-App-Token':token},...(method==='GET'?{}:{body:JSON.stringify(payload||{})})});
    const data=await response.json();return {status:response.status,data};
  }
  const source={url:'https://mobile.yangkeduo.com/goods.html?goods_id=123',title:'坐垫测试',images:['https://img.pddpic.com/product/seat.png'],specs:[],price:'12.8'};
  const first=await request('/api/capture','POST',source);
  assert.equal(first.status,200);
  const id=first.data.product.id;
  await app.store.transact(state=>{
    const product=state.products.find(p=>p.id===id);
    product.status='imported';
    product.ozonProductId=54321;
    product.ozonSku='987654321';
    product.taskId='platform-task';
  });
  const before=structuredClone(app.store.state.products.find(p=>p.id===id));
  const deletion=await request(`/api/products/${id}`,'DELETE',{});
  assert.equal(deletion.status,409);
  const archive=await request(`/api/products/${id}/workspace-visibility`,'POST',{hidden:true});
  assert.equal(archive.status,200,JSON.stringify(archive.data));
  assert.equal(archive.data.hidden,true);
  const hidden=app.store.state.products.find(p=>p.id===id);
  assert.equal(hidden.archivedFromWorkbench,true);
  for(const key of ['id','productNo','sourceHash','status','ozonProductId','ozonSku','taskId','revision']) assert.deepEqual(hidden[key],before[key],key);
  const persisted=JSON.parse(await readFile(path.join(directory,'store.json'),'utf8'));
  assert.equal(persisted.products.find(p=>p.id===id).archivedFromWorkbench,true);
  const unchanged=await request(`/api/products/${id}/workspace-visibility`,'POST',{hidden:'true'});
  assert.equal(unchanged.status,400);
  assert.equal(app.store.state.products.find(p=>p.id===id).archivedFromWorkbench,true);
  const restored=await request(`/api/products/${id}/workspace-visibility`,'POST',{hidden:false});
  assert.equal(restored.status,200);
  assert.equal(app.store.state.products.find(p=>p.id===id).archivedFromWorkbench,false);
  assert.equal(app.store.state.products.find(p=>p.id===id).ozonProductId,54321);
  const reloaded=await new Store(directory).init();
  assert.equal(reloaded.state.products.find(p=>p.id===id).productNo,before.productNo);
  assert.equal(reloaded.state.products.find(p=>p.id===id).archivedFromWorkbench,false);
});

test('running local conversion is protected from irreversible product deletion',async t=>{
  const directory=await temp(t),app=await createApp({directory,port:0});
  await app.listen();t.after(async()=>app.close());
  const base=`http://127.0.0.1:${app.port}`;
  const init=await (await fetch(base+'/api/state')).json(),token=init.csrfToken;
  const headers={'Content-Type':'application/json','X-App-Token':token};
  const source={url:'https://mobile.yangkeduo.com/goods.html?goods_id=999',title:'工作中',images:[],specs:[],price:''};
  const created=await (await fetch(base+'/api/capture',{method:'POST',headers,body:JSON.stringify(source)})).json();
  const id=created.product.id;
  await app.store.transact(s=>s.workflowTasks.push({id:'active-task',product_id:id,status:'running',created_at:new Date().toISOString()}));
  const response=await fetch(base+`/api/products/${id}`,{method:'DELETE',headers,body:'{}'});
  assert.equal(response.status,409);
  assert.ok(app.store.state.products.some(p=>p.id===id));
});
