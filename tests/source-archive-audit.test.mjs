import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createZip} from '../lib/zip.mjs';
import {sourceHash,normalizeSource} from '../lib/capture.mjs';
import {readSourceZip,auditSourceArchive} from '../lib/source-archive-audit.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const json=value=>Buffer.from(JSON.stringify(value,null,2)+'\n','utf8');
const image=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex');
const makeZip=(src,{ocr=false,badManifest=false}={})=>{
  const source=normalizeSource(src),id='sample-archive',digest=sourceHash(source);
  const filename='images/source/001-'+hash(image).slice(0,12)+'.png';
  const textRecord={image_sha256:hash(image),source_url:source.images[0],
    raw_text:'容量500ml',corrected_text:'容量500ml',language:'zh',method:'manual',
    checked_at:new Date().toISOString(),findings:[]};
  const inputs=[
    {name:'source.json',bytes:json({schema_version:'1.0',kind:'pdd-source',products:[source]})},
    {name:'image-text.json',bytes:json({schema_version:'1.0',kind:'product-image-text',id,source_hash:digest,records:ocr?[textRecord]:[]})},
    {name:filename,bytes:image}
  ];
  const manifest={
    schema_version:'1.0',kind:'product-source-manifest',id,source_hash:digest,complete:true,missing:[],
    images:[{role:'source',filename,sha256:hash(image),bytes:image.length,media_type:'image/png',source_url:source.images[0]}],
    files:inputs.map(file=>({filename:file.name,bytes:file.bytes.length,sha256:badManifest?'0'.repeat(64):hash(file.bytes)}))
  };
  const pkg={id,source_hash:digest,kind:'product-source-bundle'};
  return createZip([...inputs,{name:'manifest.json',bytes:json(manifest)},
    {name:'product-source-bundle.json',bytes:json(pkg)}]);
};
const make0009=()=>({url:'https://mobile.yangkeduo.com/goods1.html?goods_id=853664129919',
  title:'【亚特】家用电动扫雪机',images:['https://img.pddpic.com/snow.png'],
  specs:['品牌: YAT/亚特'],price:'¥100'});
const makeFlask=()=>({url:'https://mobile.yangkeduo.com/goods1.html?goods_id=538578519342',
  title:'不锈钢酒壶',images:['https://img.pddpic.com/flask.png'],
  specs:['品牌: 时尚厨房'],price:'¥50',
  variant_groups:[{name:'容量',values:[{label:'约5斤酒壶送4杯1斗'},{label:'已拼6798件'}]}],
  selected_variant:[{name:'容量',value:'约5斤酒壶送4杯1斗'}],
  ozon_variant:{axis:'volume',axis_label:'容量',value:'5000ml',family_key:'PDD-FLASK-REVIEW'}
});
test('read-only legacy #0009 archive distinguishes verified image from absent SKU/OCR and supplier brand',()=>{
  const input=makeZip(make0009());
  const result=auditSourceArchive(input,{expectedGoodsId:'853664129919'});
  const checks=Object.fromEntries(result.checks.map(c=>[c.code,c.status]));
  assert.equal(checks.manifest_file_hashes,'passed');
  assert.equal(checks.original_images,'passed');
  assert.equal(checks.source_version_binding,'passed');
  assert.equal(checks.real_sku_rows,'blocked');
  assert.equal(checks.ocr_records,'blocked');
  assert.equal(result.source_brand_claim,'YAT/亚特');
  assert.equal(result.publication_ready,false);
  assert.equal(result.overall,'blocked');
  assert.equal(result.live_ozon_verified,false);
});
test('read-only flask archive blocks invented kg-to-ml and absent source SKU rows',()=>{
  const result=auditSourceArchive(makeZip(makeFlask()),{expectedGoodsId:'538578519342'});
  assert.equal(result.checks.find(x=>x.code==='capacity_mapping').status,'blocked');
  assert.match(result.checks.find(x=>x.code==='capacity_mapping').detail,/不能直接换算/);
  assert.equal(result.checks.find(x=>x.code==='selected_sku_binding').status,'blocked');
  assert.equal(result.checks.find(x=>x.code==='sku_options_without_sales_counters').status,'blocked');
  assert.equal(result.publication_ready,false);
});
test('source ZIP audit validates actual bytes, not filename or manifest.complete claims',()=>{
  const broken=makeZip(make0009(),{badManifest:true});
  const reported=auditSourceArchive(broken);
  assert.equal(reported.checks.find(x=>x.code==='manifest_file_hashes').status,'blocked');
  const buf=makeZip(make0009());
  const index=buf.indexOf(Buffer.from('PK\x01\x02','binary'));
  assert.ok(index>=0);
  buf.writeUInt32LE((buf.readUInt32LE(index+16)^0x01000000)>>>0,index+16);
  assert.throws(()=>readSourceZip(buf),/CRC32|校验失败/);
});
test('valid archived flask ZIP remains blocked once 48-hour browser capture window expires',()=>{
  const archived=makeFlask();archived.capturedAt='2026-10-21T11:42:11.688Z';
  const now=Date.parse('2026-10-27T09:39:00Z');
  const old=auditSourceArchive(makeZip(archived),{expectedGoodsId:'538578519342',clock:now});
  const recency=old.checks.find(c=>c.code==='fresh_browser_capture');
  assert.equal(recency.status,'blocked');
  assert.match(recency.detail,/2026-10-21/);
  assert.equal(old.overall,'blocked');
  const fresh=make0009();fresh.capturedAt='2026-10-27T01:05:01.141Z';
  const current=auditSourceArchive(makeZip(fresh),{expectedGoodsId:'853664129919',clock:now});
  assert.equal(current.checks.find(c=>c.code==='fresh_browser_capture').status,'passed');
});

test('source ZIP audit requires exact original product identity, without network or publication',()=>{
  const result=auditSourceArchive(makeZip(make0009()),{expectedGoodsId:'538578519342'});
  assert.equal(result.checks.find(c=>c.code==='goods_identity').status,'blocked');
  assert.equal(result.ozon_published,false);
});
