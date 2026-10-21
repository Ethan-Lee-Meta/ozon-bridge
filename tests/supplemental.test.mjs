import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { parseSupplemental, persistSupplemental, supplementalExport, readSupplementalImage, effectiveSourceHash } from '../lib/supplemental.mjs';
import { normalizeSource, sourceHash } from '../lib/capture.mjs';
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex');
const source=normalizeSource({url:'https://mobile.yangkeduo.com/goods.html?goods_id=707642811520',title:'汽车侧窗晴雨挡',description:'待核对采购SKU',images:[],specs:[],price:''});
const product=()=>({id:'product-01',source,sourceHash:sourceHash(source)});
const input=(p=product())=>({schema_version:'1.0',kind:'product-supplemental',id:p.id,source_hash:p.sourceHash,description:'用户提供的参考介绍',images:[{filename:'车窗.png',content_base64:png.toString('base64')}]});

test('补充图文 round trip 保存字节、固定格式、无 base64 的交接元数据',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'bridge-supplement-'));
  try {
    const p=product();p.supplemental=await persistSupplemental(directory,p.id,parseSupplemental(input(p),p));
    p.sourceHash=effectiveSourceHash(p.source,p.supplemental);
    assert.equal(p.supplemental.images[0].buffer,undefined);
    assert.equal(p.supplemental.images[0].content_base64,undefined);
    const out=await supplementalExport(directory,p);
    assert.equal(out.source_hash,p.sourceHash);assert.equal(out.images[0].content_base64,png.toString('base64'));
    assert.deepEqual((await readSupplementalImage(directory,p,out.images[0].sha256)).bytes,png);
    const kept=parseSupplemental({...out,images:out.images.map(({content_base64,...i})=>i)},p);
    assert.equal(kept.images[0].sha256,p.supplemental.images[0].sha256);
    assert.equal(effectiveSourceHash(p.source,kept),p.sourceHash);
    await writeFile(p.supplemental.images[0].path,'corrupted');
    await assert.rejects(readSupplementalImage(directory,p,out.images[0].sha256),/损坏/);
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('补充图文改变来源哈希，空补充兼容原哈希且不受捕获时间影响',()=>{
  const p=product();assert.equal(effectiveSourceHash(source,null),p.sourceHash);
  assert.equal(effectiveSourceHash(source,{description:'',images:[]}),p.sourceHash);
  const a=parseSupplemental(input(p),p);
  assert.notEqual(effectiveSourceHash(source,a),p.sourceHash);
  assert.notEqual(effectiveSourceHash(source,a),effectiveSourceHash(source,{...a,description:'更改介绍'}));
  assert.equal(effectiveSourceHash({...source,capturedAt:new Date().toISOString()},a),effectiveSourceHash(source,a));
});

test('补充件拒绝过期绑定、未知字段、重复图与未存在的引用',()=>{
  const p=product(),good=input(p);
  assert.throws(()=>parseSupplemental({...good,id:'wrong'},p),/过期/);
  assert.throws(()=>parseSupplemental({...good,source_hash:'0'.repeat(64)},p),/过期/);
  assert.throws(()=>parseSupplemental({...good,stock:100},p),/未知字段/);
  assert.throws(()=>parseSupplemental({...good,images:[good.images[0],good.images[0]]},p),/重复/);
  assert.throws(()=>parseSupplemental({...good,images:[{filename:'x.png',sha256:'0'.repeat(64)}]},p),/不存在/);
});

test('补充件拒绝假图片、非法 base64、路径文件名与摘要错误',()=>{
  const p=product(),good=input(p),bad=image=>({...good,images:[image]});
  assert.throws(()=>parseSupplemental(bad({filename:'evil.png',content_base64:Buffer.from('<script>bad()</script>').toString('base64')}),p),/真实 PNG/);
  assert.throws(()=>parseSupplemental(bad({filename:'a.png',content_base64:'a==='}),p),/base64/);
  assert.throws(()=>parseSupplemental(bad({...good.images[0],filename:'../a.png'}),p),/路径/);
  assert.throws(()=>parseSupplemental(bad({...good.images[0],sha256:'0'.repeat(64)}),p),/SHA-256/);
});

test('大图解析不发生正则栈溢出且执行字节限制',()=>{
  const p=product(),good=input(p);const big=Buffer.alloc(1024*1024,5);png.copy(big);
  assert.equal(parseSupplemental({...good,images:[{filename:'big.png',content_base64:big.toString('base64')}]},p).images[0].bytes,big.length);
  const huge=Buffer.alloc(10*1024*1024+1,5);png.copy(huge);
  assert.throws(()=>parseSupplemental({...good,images:[{filename:'huge.png',content_base64:huge.toString('base64')}]},p),/10 MB/);
});
