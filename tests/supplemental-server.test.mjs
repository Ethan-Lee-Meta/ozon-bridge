import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../server.mjs';
import { blankDraft } from '../lib/formats.mjs';
const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex');
test('HTTP补充件实际往返、预览、哈希失效、重采集去重和Codex输入',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'ozon-supplement-http-'));
  let app;
  try {
    app=await createApp({directory,port:0});await app.listen();
    const base=`http://127.0.0.1:${app.port}`;let state=await fetch(base+'/api/state').then(r=>r.json());
    async function api(route,body,method='POST'){const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json','X-App-Token':state.csrfToken},...(body!==undefined?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()};}
    const source={url:'https://mobile.yangkeduo.com/goods.html?goods_id=707642811520',title:'车窗晴雨挡四片',images:[],price:'53',description:'来源事实',specs:[]};
    const captured=await api('/api/capture',source);const p=captured.data.product;
    const d=blankDraft(p.id);await api(`/api/products/${p.id}`,{draft:d},'PATCH');
    const body={schema_version:'1.0',kind:'product-supplemental',id:p.id,source_hash:p.sourceHash,description:'用户额外资料',images:[{filename:'test.png',content_base64:png.toString('base64')}]};
    const saved=await api(`/api/products/${p.id}/supplemental`,body);
    assert.equal(saved.status,200);assert.notEqual(saved.data.product.sourceHash,p.sourceHash);assert.equal(saved.data.product.draft,null);assert.equal(saved.data.product.contentReview,null);
    assert.equal((await api(`/api/products/${p.id}/supplemental`,body)).status,409);
    const current=saved.data.product;const exported=await api(`/api/products/${p.id}/supplemental`,undefined,'GET');assert.equal(exported.data.images[0].content_base64,png.toString('base64'));
    const raw=await fetch(`${base}/api/products/${p.id}/supplemental-image/${current.supplemental.images[0].sha256}`);assert.equal(raw.headers.get('content-type'),'image/png');assert.deepEqual(Buffer.from(await raw.arrayBuffer()),png);
    const duplicate=await api('/api/capture',source);assert.equal(duplicate.data.duplicate,true);assert.equal(duplicate.data.product.sourceHash,current.sourceHash);
    const batch=await api('/api/batches',{ids:[p.id]});const input=JSON.parse(await readFile(batch.data.batch.inputPath,'utf8'));
    assert.equal(input.products[0].source_hash,current.sourceHash);assert.equal(input.products[0].supplemental.description,'用户额外资料');
    assert.equal(input.products[0].supplemental.local_images.length,1);assert.equal(input.products[0].supplemental.local_images[0].content_base64,undefined);
    const replaced=await api(`/api/products/${p.id}/supplemental`,{...exported.data,description:'已修改',images:exported.data.images.map(({content_base64,...item})=>item)});
    assert.equal(replaced.status,200);assert.notEqual(replaced.data.product.sourceHash,current.sourceHash);
    assert.equal((await api(`/api/products/${p.id}/supplemental`,body, 'POST')).status,409);
  } finally {
    if(app)await app.close();
    assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('ozon-supplement-http-'));
    await rm(directory,{recursive:true,force:true});
  }
});
