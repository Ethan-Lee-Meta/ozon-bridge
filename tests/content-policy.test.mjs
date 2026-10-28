import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { canonicalDraftJson, draftSha256, pendingContentReview, validateContentReviewEnvelope, checkReviewBinding, validateContentReview, textPolicyFindings, verifyContentReviewImages } from '../lib/content-policy.mjs';

const JPEG = Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1]);
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const META = [{ id: 85, name: 'Бренд', dictionary_id: 1 }];
const DICT = [{ id: 999, value: 'Нет бренда' }, { id: 1000, value: 'Geely' }];
function product() {
  return { id: 'test-policy-product', sourceHash: 'a'.repeat(64), source: { url: 'https://mobile.yangkeduo.com/goods.html?goods_id=123456', title: '原始 Geely 取证资料', description: '原店铺水印可留作原始证据' }, draft: {
    name: 'Коврик для Geely Monjaro KX11', description: 'Подходит для Geely Monjaro. Без логотипа.',
    images: ['https://ir-3.ozone.ru/s3/tmp/final-product.jpg'], attributes: [{ id: 85, values: [{ dictionary_value_id: 999, value: 'Нет бренда' }] }],
  }, listingContext: { product_type: 'generic', procurement: { search_terms: [], source_urls: [] }, market: { status: 'verified', evidence: ['https://manufacturer.example/ru/catalog 配件在俄罗斯销售并适用的人工核查记录'], checked_at: new Date().toISOString() }, fitment: null } };
}
function approved(p = product()) {
  const record = pendingContentReview(p), now = new Date().toISOString();
  record.brand = { mode: 'no_brand', product_unbranded: true, evidence: '模拟供应商无标规格与对应实物、包装核查记录。', attribute_id: 85, dictionary_value_id: 999, value: 'Нет бренда', dictionary_checked_at: now, dictionary_source: 'Ozon /v1/description-category/attribute/values category=123 type=456 attribute=85' };
  record.text = { status: 'passed', checked_at: now, removed_claims: ['删除原平台宣传。'], findings: [] };
  record.market = { ...record.market, status: 'passed', checked_at: now };
  record.fitment = { ...record.fitment, status: p.listingContext.product_type === 'generic' ? 'not_applicable' : 'passed', checked_at: now };
  record.images = record.images.map(image => ({ ...image, sha256: sha(JPEG), visual_status: 'passed', checked_at: now, watermark: false, other_brand: false, shop_platform: false, shipping_promise: false, license_plate: false, return_promise: false }));
  record.publish_ready = true; record.blocking_issues = [];
  return record;
}
async function temp(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ozon-content-policy-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('ozon-content-policy-test-'));
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}
const fetchJpeg = async () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });

test('review: canonical JSON ignores object insertion order and retains image/attribute array order', () => {
  assert.equal(canonicalDraftJson({ z: [{ b: 2, a: 1 }], a: '俄语' }), '{"a":"俄语","z":[{"a":1,"b":2}]}');
  assert.equal(draftSha256({ b: 2, a: 1 }), draftSha256({ a: 1, b: 2 }));
  assert.notEqual(draftSha256([1, 2]), draftSha256([2, 1]));
  for (const value of [undefined, NaN, Infinity, { x: undefined }]) assert.throws(() => canonicalDraftJson(value));
});

test('review: pending template is schema-valid and cannot pass publishing checks', () => {
  const p = product(), record = pendingContentReview(p);
  assert.equal(record.brand.mode, 'no_brand', 'new drafts request the category real no-brand dictionary by default');
  assert.equal(record.brand.product_unbranded, null, 'PDD source title is not proof of the selected physical SKU brand');
  assert.equal(record.images[0].watermark, null);
  assert.equal(record.images[0].sha256, '');
  validateContentReviewEnvelope({ schema_version: '1.0', kind: 'ozon-content-review', products: [record] });
  assert.equal(validateContentReview(record, p).valid, false);
});

test('review: strict envelope rejects unknown fields, versions, duplicate IDs and fake statuses', () => {
  const record = approved();
  const envelope = { schema_version: '1.0', kind: 'ozon-content-review', products: [record] };
  for (const invalid of [{ ...envelope, extra: true }, { ...envelope, schema_version: '2.0' }, { ...envelope, products: [record, record] }, { ...envelope, products: [{ ...record, images: [{ ...record.images[0], visual_status: 'approved' }] }] }]) assert.throws(() => validateContentReviewEnvelope(invalid));
});

test('review: draft identity, source hash and every final image in exact order are mandatory', () => {
  const p = product(), record = approved(p);
  for (const altered of [{ ...record, id: 'other' }, { ...record, source_hash: 'b'.repeat(64) }, { ...record, draft_sha256: 'c'.repeat(64) }, { ...record, images: [] }, { ...record, images: [{ ...record.images[0], url: 'https://img.pddpic.com/original.png' }] }]) assert.throws(() => checkReviewBinding(altered, p));
  p.draft.images.push('https://ir-3.ozone.ru/s3/tmp/second.jpg');
  const two = approved(p); two.images.reverse();
  assert.throws(() => checkReviewBinding(two, p));
});

test('review: true no-brand ID and label must match the current live category dictionary and draft', () => {
  const p = product(), record = approved(p);
  assert.equal(validateContentReview(record, p, { attributes: META, brandDictionaryValues: DICT }).valid, true);
  for (const patch of [{ dictionary_value_id: 123 }, { attribute_id: 100 }, { value: 'Geely' }, { dictionary_checked_at: null }, { dictionary_source: '' }]) assert.equal(validateContentReview({ ...record, brand: { ...record.brand, ...patch } }, p, { attributes: META, brandDictionaryValues: DICT }).valid, false);
  assert.equal(validateContentReview(record, p, { attributes: [{ id: 85, name: 'Бренд', dictionary_id: 0 }], brandDictionaryValues: DICT }).valid, false);
  assert.equal(validateContentReview(record, p, { attributes: META, brandDictionaryValues: [{ id: 999, value: 'Geely' }] }).valid, false);
  const duplicate = product(); duplicate.draft.attributes.push(structuredClone(duplicate.draft.attributes[0]));
  assert.equal(validateContentReview(approved(duplicate), duplicate).valid, false);
});

test('review: physical-brand metadata is optional and does not gate a valid Ozon no-brand listing', () => {
  const p = product(), record = approved(p);
  for (const patch of [{ product_unbranded: false }, { product_unbranded: null }, { product_unbranded: undefined }, { evidence: '' }, { evidence: '  ' }]) {
    const brand = { ...record.brand, ...patch };
    if (brand.product_unbranded === undefined) delete brand.product_unbranded;
    const review = { ...record, brand };
    validateContentReviewEnvelope({ schema_version: '1.0', kind: 'ozon-content-review', products: [review] });
    const result = validateContentReview(review, p, { attributes: META, brandDictionaryValues: DICT });
    assert.equal(result.valid, true,JSON.stringify(result));
    assert.equal(result.errors.some(message => message.includes('实物无品牌')),false);
  }
});

test('review: legacy sidecars remain readable but still need context and plate/return checks before publication', () => {
  const p = product(), legacy = approved(p);
  delete legacy.market; delete legacy.fitment;
  delete legacy.brand.product_unbranded; delete legacy.brand.evidence;
  for (const image of legacy.images) { delete image.license_plate; delete image.return_promise; }
  validateContentReviewEnvelope({ schema_version: '1.0', kind: 'ozon-content-review', products: [legacy] });
  assert.equal(checkReviewBinding(legacy, p), legacy);
  const result = validateContentReview(legacy, p);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(message => message.includes('俄罗斯市场')));
  assert.equal(result.errors.some(message => message.includes('实物无品牌')),false);
  assert.ok(result.errors.some(message => message.includes('车牌')));
});

test('review: compatible Geely/Monjaro/KX11 text is allowed and source evidence is untouched', () => {
  const p = product();
  assert.deepEqual(textPolicyFindings(p.draft), []);
  assert.equal(validateContentReview(approved(p), p).valid, true);
  assert.match(p.source.description, /店铺水印/);
});

test('review: platform/shop/shipping promises are blocked even when sidecar claims passed', () => {
  for (const text of ['拼多多旗舰店', 'Available on Amazon', 'Наш официальный магазин', '24小时内发货', 'Доставка за 3 дня', 'Free shipping', 'Ships within 24 hours', 'Бесплатная доставка', 'Быстрая доставка', 'Отправка завтра', 'Возврат без причины', 'Бесплатный возврат', 'Возврат в течение 7 дней', 'Free returns', '7天无理由退货']) {
    const p = product(); p.draft.description = text;
    const checked = validateContentReview(approved(p), p);
    assert.equal(checked.valid, false, text);
    assert.ok(checked.errors.some(message => /平台|店铺|发货|退货/.test(message)), text);
  }
});

test('review: text status, findings, each visual flag and declared readiness all block independently', () => {
  const p = product(), record = approved(p);
  for (const text of [{ ...record.text, status: 'pending' }, { ...record.text, status: 'blocked' }, { ...record.text, checked_at: null }, { ...record.text, findings: ['未清理'] }]) assert.equal(validateContentReview({ ...record, text }, p).valid, false);
  for (const key of ['watermark', 'other_brand', 'shop_platform', 'shipping_promise', 'license_plate', 'return_promise']) for (const value of [true, null]) assert.equal(validateContentReview({ ...record, images: [{ ...record.images[0], [key]: value }] }, p).valid, false);
  for (const image of [{ ...record.images[0], visual_status: 'pending' }, { ...record.images[0], sha256: null }, { ...record.images[0], findings: ['logo'] }]) assert.equal(validateContentReview({ ...record, images: [image] }, p).valid, false);
  assert.equal(validateContentReview({ ...record, publish_ready: false }, p).valid, false);
  assert.equal(validateContentReview({ ...record, blocking_issues: ['待办'] }, p).valid, false);
});

test('MOCK final CDN: Ozon JPEG bytes are verified instead of original uploaded PNG, cache rechecked', async t => {
  const directory = await temp(t), p = product(), record = approved(p);
  let calls = 0;
  const fetchImpl = async url => { calls++; assert.equal(url, p.draft.images[0]); return fetchJpeg(); };
  const refreshed = await verifyContentReviewImages(record, p, directory, { refresh: true, fetchImpl });
  assert.equal(refreshed.valid, true, refreshed.errors.join('\n'));
  const cached = await verifyContentReviewImages(record, p, directory);
  assert.equal(cached.valid, true, cached.errors.join('\n'));
  assert.equal(calls, 1, 'submit cache read does not download again');
  const wrongPng = { ...record, images: [{ ...record.images[0], sha256: sha(PNG) }] };
  assert.equal((await verifyContentReviewImages(wrongPng, p, directory, { refresh: true, fetchImpl })).valid, false);
  assert.equal((await verifyContentReviewImages(record, p, directory)).valid, false, 'failed refresh invalidates old success cache');
});

test('MOCK final CDN: cache byte tampering invalidates reviewed image', async t => {
  const directory = await temp(t), p = product(), record = approved(p);
  assert.equal((await verifyContentReviewImages(record, p, directory, { refresh: true, fetchImpl: fetchJpeg })).valid, true);
  const root = path.join(directory, 'images', p.id, 'review');
  const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
  await writeFile(path.join(root, manifest.files[0].path), PNG);
  assert.equal((await verifyContentReviewImages(record, p, directory)).valid, false);
});

test('MOCK final CDN: arbitrary hosts/redirects, HTML, oversize and fetch timeout cannot pass', async t => {
  const directory = await temp(t);
  for (const url of ['https://evil.test/a.jpg', 'http://ir-3.ozone.ru/a.jpg', 'https://127.0.0.1/a.jpg', 'https://ir-3.ozone.ru.evil.com/a.jpg']) {
    const p = product(); p.draft.images = [url];
    assert.equal((await verifyContentReviewImages(approved(p), p, directory, { refresh: true, fetchImpl: () => assert.fail('must not fetch') })).valid, false);
  }
  const p = product(), record = approved(p);
  for (const fetchImpl of [
    async () => new Response('', { status: 302, headers: { Location: 'https://evil.test/a.jpg' } }),
    async () => new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } }),
    async () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(21 * 1024 * 1024) } }),
    async () => new Promise(() => {}),
  ]) assert.equal((await verifyContentReviewImages(record, p, directory, { refresh: true, fetchImpl, timeoutMs: 10 })).valid, false);
});

test('legacy omit_brand stays readable but cannot satisfy the unbranded-only publishing rule', () => {
  const p=product();p.draft.attributes=[];
  const r=approved(p);
  r.brand={mode:'omit_brand',product_unbranded:false,evidence:'原始货源有品牌；按用户要求仅清理发布内容，来源证据留本机。',attribute_id:null,dictionary_value_id:null,value:'',dictionary_checked_at:null,dictionary_source:''};
  assert.equal(validateContentReview(r,p,{attributes:META}).valid,false);
  assert.ok(validateContentReview(r,p,{attributes:META}).errors.some(e=>e.includes('Ozon 品牌属性明确填写无品牌')));
  assert.equal(validateContentReview(r,p).valid,false);
  assert.ok(validateContentReview(r,p,{attributes:[{...META[0],is_required:true}]}).errors.some(e=>e.includes('强制填写品牌')));
  p.draft.attributes=[{id:85,values:[{value:'Hidden brand'}]}];r.draft_sha256=draftSha256(p.draft);
  assert.ok(validateContentReview(r,p,{attributes:META}).errors.some(e=>e.includes('仍含品牌属性')));
  p.draft.attributes=[];r.draft_sha256=draftSha256(p.draft);r.brand.value='Нет бренда';
  assert.ok(validateContentReview(r,p,{attributes:META}).errors.some(e=>e.includes('伪造')));
});


test('shipping promises without numeric deadlines are also rejected',()=>{
  for(const text of ['Надежная доставка по всей России','Отправляем транспортной компанией','Доставим до двери','We ship worldwide']){
    const p=product();p.draft.description='Описание товара. '+text;
    assert.ok(textPolicyFindings(p.draft).some(x=>/承诺/.test(x)),text);
  }
});
