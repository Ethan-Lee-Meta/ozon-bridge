import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { createZip, crc32, safeArchiveName } from '../lib/zip.mjs';
import { buildSourceBundle, parseConversionBundle, conversionBundleSchema, sourceBundleSchema } from '../lib/product-bundle.mjs';
import { normalizeSource, sourceHash } from '../lib/capture.mjs';
import { blankDraft, validateSchema } from '../lib/formats.mjs';
import { pendingContentReview, draftSha256 } from '../lib/content-policy.mjs';
import { pricingTemplate, calculatePrice } from '../lib/pricing.mjs';

const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const source = normalizeSource({ url: 'https://mobile.yangkeduo.com/goods2.html?goods_id=981119571241', title: '清洁机器人耗材七件套', images: ['https://img.pddpic.com/fixture.png'], specs: ['选定组合2，1主刷2边刷2滤网2拖布'], price: '24', description: '原始说明' });
function product() { return { id: 'bundle-product-01', source: structuredClone(source), sourceHash: sourceHash(source), status: 'collected' }; }
function result(p = product()) {
  const draft = { ...blankDraft(p.id), name: 'Комплект аксессуаров', description: 'Семь предметов для уборки.', images: [] };
  return { schema_version: '1.0', kind: 'ozon-conversion-bundle', batch_id: 'bundle-batch', products: [{ id: p.id, source_hash: p.sourceHash, draft, images: [{ filename: 'clean.png', sha256: hash(png), content_base64: png.toString('base64') }], content_review: pendingContentReview({ ...p, draft }), notes: '待托管图片，不是已完成发布。' }] };
}
async function sourceFixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bridge-bundle-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const p = product(), folder = path.join(directory, 'images', p.id);
  await mkdir(folder, { recursive: true });
  const image = path.join(folder, '001.png'); await writeFile(image, png);
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ product_id: p.id, files: [{ source: p.source.images[0], path: image, sha256: hash(png) }] }));
  return { directory, p, folder, image };
}

test('ZIP 标准 CRC32、UTF-8 中文名、store/deflate 和 central directory 可独立解析', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const original = [{ name: 'content.md', bytes: Buffer.from('repeat '.repeat(300)) }, { name: 'images/来源.png', bytes: png }];
  for (const compression of [false, true]) {
    const bytes = createZip(original, { compression });
    let offset = 0;
    for (const file of original) {
      assert.equal(bytes.readUInt32LE(offset), 0x04034b50);
      const method = bytes.readUInt16LE(offset + 8), compressedSize = bytes.readUInt32LE(offset + 18), nameSize = bytes.readUInt16LE(offset + 26);
      assert.equal(bytes.readUInt16LE(offset + 6) & 0x0800, 0x0800);
      assert.equal(bytes.subarray(offset + 30, offset + 30 + nameSize).toString('utf8'), file.name);
      const raw = bytes.subarray(offset + 30 + nameSize, offset + 30 + nameSize + compressedSize), restored = method === 8 ? inflateRawSync(raw) : raw;
      assert.deepEqual(restored, file.bytes); assert.equal(bytes.readUInt32LE(offset + 14), crc32(restored));
      offset += 30 + nameSize + compressedSize;
    }
    assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
    const end = bytes.length - 22;
    assert.equal(bytes.readUInt32LE(end), 0x06054b50); assert.equal(bytes.readUInt16LE(end + 10), 2); assert.equal(bytes.readUInt32LE(end + 16), offset);
  }
});

test('ZIP 拒绝路径跳转、Windows 设备名、控制字符、大小写重名和总量超限', () => {
  for (const name of ['../x', '/root/a', 'C:/x', 'a\\x', 'a/../x', 'a//x', 'a/NUL.png', 'x. ', 'a\u0000.png']) assert.throws(() => safeArchiveName(name));
  assert.throws(() => createZip([{ name: 'A.png', bytes: png }, { name: 'a.png', bytes: png }]), /重复/);
  assert.throws(() => createZip([{ name: 'a.png', bytes: png }], { maxBytes: 4 }), /限制/);
});

test('完整来源包合并图片、文字、OCR 和固定交接格式，Base64 JSON 与 ZIP 字节一致', async t => {
  const { directory, p } = await sourceFixture(t), supplementFolder = path.join(directory, 'supplements', p.id);
  await mkdir(supplementFolder, { recursive: true }); const supplementalPath = path.join(supplementFolder, 'supp.png'); await writeFile(supplementalPath, png);
  p.supplemental = { description: '人工补充选定规格，排除其它SKU', images: [{ filename: '附图.png', sha256: hash(png), extension: 'png', path: supplementalPath }] };
  const imageText = { schema_version: '1.0', kind: 'product-image-text', id: p.id, source_hash: p.sourceHash, records: [{ image_sha256: hash(png), source_url: p.source.images[0], raw_text: '原始图片上文字', corrected_text: '校正后的图片文字', language: 'zh', method: 'manual', checked_at: new Date().toISOString(), findings: [] }] };
  const built = await buildSourceBundle(p, { directory, batchId: 'actual-batch', imageText, includeBase64: true, prompt: '必须复核俄语及无品牌', guide: '完整转换包说明' });
  assert.equal(built.manifest.complete, true); assert.equal(built.manifest.image_count, 2); assert.equal(built.jsonPackage.batch_id, 'actual-batch');
  assert.equal(built.manifest.evidence.image_backup.complete,true);
  assert.equal(built.manifest.evidence.sku.state,'no_option_groups');
  assert.equal(built.manifest.evidence.ocr.state,'records_present');
  assert.equal(built.manifest.evidence.publication_ready,false);
  assert.match(built.jsonPackage.content_markdown,/真实 SKU：no_option_groups/);
  assert.equal(built.jsonPackage.images[0].content_base64, png.toString('base64')); assert.deepEqual(built.files.find(file => file.name === built.jsonPackage.images[1].filename).bytes, png);
  assert.match(built.jsonPackage.content_markdown, /原始说明/); assert.match(built.jsonPackage.content_markdown, /人工补充/); assert.match(built.jsonPackage.content_markdown, /校正后的图片文字/);
  for (const name of ['source.json', 'listing-context.json', 'image-text.json', 'content.md', 'CODEX-TASK.md', 'CODEX-GUIDE.md', 'manifest.json', 'conversion-bundle.schema.json']) assert.ok(built.files.some(file => file.name === name));
  for (const entry of built.manifest.files) assert.equal(hash(built.files.find(file => file.name === entry.filename).bytes), entry.sha256);
  validateSchema(built.jsonPackage, sourceBundleSchema);
  assert.ok(createZip(built.files).length > 0);
});

test('未备份、损坏、越界图像逐项报告 missing，禁止把缺图宣称完整', async t => {
  const { directory, p, folder } = await sourceFixture(t);
  p.source.images.push('https://img.pddpic.com/not-downloaded.png');
  let built = await buildSourceBundle(p, { directory }); assert.equal(built.manifest.complete, false); assert.equal(built.manifest.missing.length, 1);
  const outside = path.join(directory, 'private-key.png'); await writeFile(outside, png);
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ files: [{ source: p.source.images[0], path: outside }] }));
  built = await buildSourceBundle(p, { directory }); assert.equal(built.jsonPackage.images.length, 0); assert.match(built.manifest.missing[0].reason, /本商品目录/);
  assert.equal(built.files.some(file => file.name.includes('private')), false);
});

test('图片符号链接不能逃出商品目录，目录链接也不能越界', async t => {
  const { directory, p, folder } = await sourceFixture(t);
  const outside = path.join(directory, 'outside-folder'); await mkdir(outside); await writeFile(path.join(outside, 'private.png'), png);
  const linked = path.join(folder, 'linked-folder');
  // A junction exercises realpath containment on Windows without requiring the
  // privileged file-symlink permission; on Unix this is an ordinary directory link.
  try { await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir'); } catch (error) { if (['EPERM','EACCES'].includes(error.code)) return t.skip('当前文件系统不允许目录链接'); throw error; }
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ files: [{ source: p.source.images[0], path: path.join(linked, 'private.png') }] }));
  const built = await buildSourceBundle(p, { directory }); assert.equal(built.manifest.complete, false); assert.equal(built.jsonPackage.images.length, 0); assert.match(built.manifest.missing[0].reason, /符号链接/);
});

test('来源资料包明确限制单图大小，OCR 摘要过期拒绝', async t => {
  const { directory, p, image } = await sourceFixture(t);
  await writeFile(image, Buffer.alloc(10 * 1024 * 1024 + 1));
  const built = await buildSourceBundle(p, { directory }); assert.equal(built.manifest.complete, false); assert.match(built.manifest.missing[0].reason, /10 MB/);
  await assert.rejects(buildSourceBundle(p, { directory, imageText: { schema_version: '1.0', kind: 'product-image-text', id: p.id, source_hash: '0'.repeat(64), records: [] } }), /当前来源/);
});

test('转换包返回绑定的 draft/review/图片，未托管图保持待处理；解析不改动源商品', () => {
  const p = product(), before = structuredClone(p), value = result(p);
  validateSchema(value, conversionBundleSchema);
  const parsed = parseConversionBundle(value, [p]);
  assert.equal(parsed.pendingAssets, true); assert.deepEqual(parsed.assets[0].buffer, png); assert.equal(parsed.assets[0].productId, p.id);
  assert.equal(parsed.conversion.kind, 'ozon-conversion'); assert.equal(parsed.reviewEnvelope.kind, 'ozon-content-review'); assert.deepEqual(p, before);
  value.products[0].content_review.publish_ready = true; assert.throws(() => parseConversionBundle(value, [p]), /未托管/);
});

test('转换包拒绝过期 id/hash、审核摘要或图片顺序不一致、未知字段和已发布覆写', () => {
  const p = product(); let value = result(p);
  value.products[0].source_hash = '0'.repeat(64); assert.throws(() => parseConversionBundle(value, [p]), /过期/);
  value = result(p); value.products[0].content_review.draft_sha256 = '0'.repeat(64); assert.throws(() => parseConversionBundle(value, [p]), /draft_sha256/);
  value = result(p); value.products[0].draft.extra = true; assert.throws(() => parseConversionBundle(value, [p]), /未知字段/);
  value = result(p); value.products.push(value.products[0]); assert.throws(() => parseConversionBundle(value, [p]), /重复/);
  assert.throws(() => parseConversionBundle(result(p), [{ ...p, status: 'imported' }]), /已经发布/);
  assert.equal(parseConversionBundle(result(p), [{ ...p, status: 'imported' }], { allowLocked: true }).assets.length, 1);
});

test('转换包拒绝图片篡改、非法 Base64、SVG伪装、路径、扩展名、重复与总量超限', () => {
  const p = product(); const withImage = image => { const value = result(p); value.products[0].images = [image]; return value; }, good = result(p).products[0].images[0];
  assert.throws(() => parseConversionBundle(withImage({ ...good, sha256: '0'.repeat(64) }), [p]), /SHA-256/);
  assert.throws(() => parseConversionBundle(withImage({ ...good, content_base64: 'a===' }), [p]), /Base64|base64/);
  const svg = Buffer.from('<svg>fake-image</svg>'); assert.throws(() => parseConversionBundle(withImage({ ...good, sha256: hash(svg), content_base64: svg.toString('base64') }), [p]), /真实 PNG/);
  assert.throws(() => parseConversionBundle(withImage({ ...good, filename: '../bad.png' }), [p]), /路径/);
  assert.throws(() => parseConversionBundle(withImage({ ...good, filename: 'bad.jpg' }), [p]), /扩展名/);
  const duplicate = result(p); duplicate.products[0].images.push(good); assert.throws(() => parseConversionBundle(duplicate, [p]), /重复/);
  assert.throws(() => parseConversionBundle(result(p), [p], { maxTotalBytes: 2 }), /80 MB/);
});

test('已托管转换图片必须精确绑定公开 URL、最终字节审核和 draft.images', () => {
  const p = product(), value = result(p), record = value.products[0], url = 'https://ir-20.ozone.ru/s3/test/final.png';
  record.images[0].url = url; record.draft.images = [url]; record.content_review = pendingContentReview({ ...p, draft: record.draft }); record.content_review.images[0].sha256 = hash(png);
  assert.equal(parseConversionBundle(value, [p]).pendingAssets, false);
  record.content_review.images[0].sha256 = '0'.repeat(64); assert.throws(() => parseConversionBundle(value, [p]), /逐张一致/);
  record.images[0].url = 'http://127.0.0.1/local.png'; assert.throws(() => parseConversionBundle(value, [p]), /HTTPS URL/);
  record.images[0].url = url; record.content_review.images = []; assert.throws(() => parseConversionBundle(value, [p]), /逐张对应/);
});

test('定价报告必须来自绑定的定价输入，软件复算拒绝报告及售价篡改', () => {
  const p = product(), value = result(p), record = value.products[0], input = { ...pricingTemplate(), product_id: p.id, source_hash: p.sourceHash, currency_code: 'CNY' };
  for (const item of Object.values(input.fixed_costs)) Object.assign(item, { amount: 0, currency_code: 'CNY', basis: '本测试明确无此费用' });
  input.fixed_costs.purchase.amount = 24; for (const item of Object.values(input.sale_rates)) Object.assign(item, { rate: 0, basis: '本测试明确无此费用' });
  record.pricing_input = input; record.pricing_report = calculatePrice(input); record.draft.price = record.pricing_report.price; record.draft.currency_code = 'CNY'; record.content_review.draft_sha256 = draftSha256(record.draft);
  assert.equal(parseConversionBundle(value, [p]).extras[0].pricing_report.price, '32.00');
  record.pricing_report.price = '0.01'; assert.throws(() => parseConversionBundle(value, [p]), /重新计算/);
  record.pricing_report = calculatePrice(input); record.draft.price = '99.99'; record.content_review.draft_sha256 = draftSha256(record.draft); assert.throws(() => parseConversionBundle(value, [p]), /售价/);
});

test('Windows migrated image manifests resolve only this product suffix and still verify bytes',async t=>{
  const {directory,p,folder}=await sourceFixture(t);
  const manifest=path.join(folder,'manifest.json');
  const old=`C:\\Users\\example\\old-project\\data\\images\\${p.id}\\001.png`;
  await writeFile(manifest,JSON.stringify({product_id:p.id,files:[{source:p.source.images[0],path:old,sha256:hash(png)}]}));
  assert.equal((await buildSourceBundle(p,{directory})).manifest.image_count,1);
  await writeFile(manifest,JSON.stringify({product_id:p.id,files:[{source:p.source.images[0],path:old.replace(p.id,'another-product'),sha256:hash(png)}]}));
  assert.equal((await buildSourceBundle(p,{directory})).manifest.image_count,0);
  await writeFile(manifest,JSON.stringify({product_id:p.id,files:[{source:p.source.images[0],path:old,sha256:'f'.repeat(64)}]}));
  const bad=await buildSourceBundle(p,{directory});assert.equal(bad.manifest.image_count,0);assert.match(bad.manifest.missing[0].reason,/SHA-256/);
});


test('selected SKU bundle excludes other SKU imagery but retains provenance and all shared candidates',async t=>{
  const {directory,p,folder}=await sourceFixture(t);
  const common='https://img.pddpic.com/common.png',own='https://img.pddpic.com/250.png',other='https://img.pddpic.com/500.png';
  p.source=normalizeSource({...p.source,
    images:[own,other,common],
    variant_groups:[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]}],
    sku_combinations:[
      {source_sku_id:'111',selection:[{name:'容量',value:'250ml'}],image:own},
      {source_sku_id:'222',selection:[{name:'容量',value:'500ml'}],image:other}
    ],
    selected_variant:[{name:'容量',value:'250ml'}]
  });
  p.sourceHash=sourceHash(p.source);
  const files=[];
  for(const [index,url] of p.source.images.entries()){
    const filename=path.join(folder,'sku-'+index+'.png');
    await writeFile(filename,png);
    files.push({source:url,path:filename,sha256:hash(png)});
  }
  await writeFile(path.join(folder,'manifest.json'),JSON.stringify({product_id:p.id,files}));
  const bundle=await buildSourceBundle(p,{directory});
  assert.equal(bundle.manifest.complete,true);
  assert.deepEqual(bundle.jsonPackage.images.map(image=>[image.source_url,image.sku_relevance]),[
    [own,'selected_sku'],[common,'shared_unverified']
  ]);
  assert.ok(bundle.manifest.warnings.some(message=>message.includes('排除 1 张')));
  const original=JSON.parse(bundle.files.find(x=>x.name==='source.json').bytes.toString());
  assert.deepEqual(original.products[0].images,[own,other,common]);
  assert.equal(bundle.jsonPackage.content_markdown.includes('来源 SKU：111'),true);
});


test('REAL #0009 supplier brand stays traceable without a physical-brand publish gate',async t=>{
  const {directory,p}=await sourceFixture(t);
  p.source=normalizeSource({...p.source,title:'【亚特】家用电动扫雪机',specs:['品牌: YAT/亚特','产地: 中国大陆','材质: 铜']});
  p.sourceHash=sourceHash(p.source);
  const built=await buildSourceBundle(p,{directory});
  assert.equal(built.manifest.evidence.source_brand.status,'source_mentions_brand');
  assert.equal(built.manifest.evidence.source_brand.value,'YAT/亚特');
  assert.ok(built.manifest.warnings.some(w=>w.includes('不要求实物与包装无品牌证明')));
  assert.ok(built.jsonPackage.content_markdown.includes('来源品牌参数：YAT/亚特'));
  assert.equal(built.manifest.evidence.publication_ready,false);
});

test('SKU bundle cannot include another SKU thumbnail from a different PDD CDN transform',async t=>{
  const {directory,p,folder}=await sourceFixture(t);
  const own='https://img.pddpic.com/own.jpeg',other='https://img-2.pddpic.com/other.jpeg?imageMogr2/quality/90';
  p.source=normalizeSource({...p.source,images:[own,other],variant_groups:[{name:'容量',values:[{label:'1斤'},{label:'2斤'}]}],selected_variant:[{name:'容量',value:'1斤'}],sku_combinations:[{selection:[{name:'容量',value:'1斤'}],image:own},{selection:[{name:'容量',value:'2斤'}],image:'https://img.pddpic.com/other.jpeg'}]});
  p.sourceHash=sourceHash(p.source);
  const file=path.join(folder,'own.png');await writeFile(file,png);
  await writeFile(path.join(folder,'manifest.json'),JSON.stringify({files:[{source:own,path:file,sha256:hash(png)}]}));
  const bundle=await buildSourceBundle(p,{directory});
  assert.equal(bundle.manifest.complete,true);
  assert.deepEqual(bundle.jsonPackage.images.map(i=>i.source_url),[own]);
});
test('source no-brand claim is not elevated into proof of physical SKU branding',async t=>{
  const {directory,p}=await sourceFixture(t);
  p.source=normalizeSource({...p.source,specs:['品牌：无品牌']});
  p.sourceHash=sourceHash(p.source);
  const built=await buildSourceBundle(p,{directory});
  assert.equal(built.manifest.evidence.source_brand.status,'source_claims_unbranded');
  assert.equal(built.manifest.evidence.publication_ready,false);
  assert.ok(!built.manifest.warnings.some(w=>w.includes('标注品牌')));
});

test('real archived flask labels: image-complete ZIP with no real SKU rows or OCR is explicitly blocked',async t=>{
  const {directory,p}=await sourceFixture(t);
  p.source=normalizeSource({...p.source,title:'不锈钢酒壶',
    variant_groups:[{name:'容量',values:[{label:'约5斤酒壶送4杯1斗'},{label:'已拼6798件'}]}],
    selected_variant:[{name:'容量',value:'约5斤酒壶送4杯1斗'}],
    ozon_variant:{axis:'volume',axis_label:'容量',value:'5000ml',family_key:'PDD-FLASK-ARCHIVE',notes:''}
  });
  p.sourceHash=sourceHash(p.source);
  const built=await buildSourceBundle(p,{directory});
  assert.equal(built.manifest.complete,true,'legacy complete is ONLY image file backup');
  assert.deepEqual(built.manifest.missing,[]);
  assert.equal(built.manifest.evidence.sku.state,'no_real_sku_rows');
  assert.equal(built.manifest.evidence.sku.real_sku_rows,0);
  assert.equal(built.manifest.evidence.sku.selected_row_matched,false);
  assert.match(built.manifest.evidence.sku.capacity_mapping_issue,/不能直接换算/);
  assert.equal(built.manifest.evidence.ocr.state,'no_ocr_records');
  assert.equal(built.manifest.evidence.ocr.source_images_with_records,0);
  assert.equal(built.manifest.evidence.publication_ready,false);
  assert.match(built.manifest.warnings.join(' '),/来源 SKU 证据未齐/);
  assert.match(built.jsonPackage.content_markdown,/商品发布：未验收/);
  validateSchema(built.jsonPackage,sourceBundleSchema);
});
