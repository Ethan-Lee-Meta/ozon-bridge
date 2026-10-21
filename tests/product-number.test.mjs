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
