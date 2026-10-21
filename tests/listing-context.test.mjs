import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { listingContextSchema, listingContextExport, listingContextSha256, parseListingContext, validateListingContext } from '../lib/listing-context.mjs';
import { contentReviewSchema, pendingContentReview, textPolicyFindings, validateContentReview } from '../lib/content-policy.mjs';
import { effectiveSourceHash } from '../lib/supplemental.mjs';
import { sourceHash } from '../lib/capture.mjs';

const now = () => new Date().toISOString();
const verified = () => ({ status: 'verified', checked_at: now(), evidence: ['https://manufacturer.example/ru/model 实际市场与适配核查记录（模拟）'] });
function product() {
  const source = { url: 'https://mobile.yangkeduo.com/goods2.html?goods_id=123456', title: '采购来源原名', description: '来源说明', images: [], specs: [], price: '24' };
  return { id: 'context-product', source, sourceHash: sourceHash(source), draft: { name: 'Набор для Geely Monjaro', description: 'Подходит для Geely Monjaro KX11.', images: [], attributes: [] } };
}
function automotive(p = product()) {
  const context = listingContextExport(p);
  context.product_type = 'automotive'; context.market = verified();
  context.fitment = { ...verified(), cn: { brand: '吉利', model: '星越L', generation: 'KX11', year_from: 2021, year_to: 2024, body: 'SUV', facelift: '仅初款' }, ru: { brand: 'Geely', model: 'Monjaro', generation: 'KX11', year_from: 2023, year_to: 2024, body: 'SUV', facelift: 'Дорестайлинг' } };
  return context;
}

test('context: default keeps original procurement link and cannot assert Russian suitability', () => {
  const p = product(), context = listingContextExport(p);
  assert.deepEqual(context.procurement.source_urls, [p.source.url]);
  assert.equal(context.product_type, 'generic'); assert.equal(context.fitment, null);
  assert.equal(validateListingContext(p).valid, false);
  assert.equal(effectiveSourceHash(p.source, null), p.sourceHash, 'legacy source-only hash stays unchanged');
});

test('context: canonical hash covers procurement, Russian market and precise CN/RU fitment without circular metadata', () => {
  const p = product(), context = automotive(p), parsed = parseListingContext(context, p);
  const base = listingContextSha256(parsed);
  assert.equal(base, listingContextSha256({ ...context, id: 'other', source_hash: 'f'.repeat(64) }));
  const reordered = Object.fromEntries(Object.entries(parsed).reverse());
  assert.equal(base, listingContextSha256(reordered));
  for (const mutate of [v => v.procurement.search_terms.push('星越L 晴雨挡'), v => v.market.evidence.push('https://merchant.example/new'), v => v.fitment.ru.year_to++, v => { v.product_type = 'generic'; v.fitment = null; }]) {
    const changed = structuredClone(parsed); mutate(changed);
    assert.notEqual(base, listingContextSha256(changed));
    assert.notEqual(effectiveSourceHash(p.source, null, parsed), effectiveSourceHash(p.source, null, changed));
  }
  assert.equal(validateListingContext({ ...p, listingContext: parsed }).valid, true, 'localized names and market years need not match strings');
});

test('context: fixed contract rejects stale binding, unknown keys, unsafe procurement URLs and unsubstantiated verified claims', () => {
  const p = product(), context = automotive(p);
  for (const change of [v => { v.id = 'other'; }, v => { v.source_hash = 'b'.repeat(64); }, v => { v.extra = true; }, v => { v.procurement.source_urls = ['javascript:alert(1)']; }, v => { v.procurement.source_urls = ['https://user:secret@merchant.example/p']; }, v => { v.market.evidence = ['仅声称核实，没有实际来源']; }, v => { v.market.checked_at = null; }, v => { v.fitment.checked_at = '2999-01-01T00:00:00Z'; }]) {
    const changed = structuredClone(context); change(changed);
    assert.throws(() => parseListingContext(changed, p));
  }
  context.market.status = 'pending'; context.market.evidence = []; context.market.checked_at = null;
  assert.equal(parseListingContext(context, p).market.status, 'pending', 'unknown data can be saved honestly');
});

test('context: automotive suitability requires exact generation, years, body, facelift and evidence for both markets', () => {
  const p = product(), base = parseListingContext(automotive(p), p);
  for (const change of [v => { v.fitment.status = 'pending'; }, v => { v.fitment.cn.generation = ''; }, v => { v.fitment.ru.body = ''; }, v => { v.fitment.ru.facelift = ''; }, v => { v.fitment.ru.year_from = null; }, v => { v.fitment.cn.year_to = 2020; }, v => { v.fitment.ru.year_to = 9999; }, v => { v.product_type = 'generic'; }]) {
    const changed = structuredClone(base); change(changed);
    assert.equal(validateListingContext({ ...p, listingContext: changed }).valid, false);
  }
  const ready = { ...p, listingContext: base };
  assert.deepEqual(textPolicyFindings(ready.draft, base), []);
  assert.ok(textPolicyFindings({ ...ready.draft, name: 'Дефлекторы для Xingyue L' }, { ...base, fitment: { ...base.fitment, cn: { ...base.fitment.cn, model: 'Xingyue L' } } }).some(message => message.includes('中国车型名')));
  assert.ok(textPolicyFindings({ ...ready.draft, name: 'Дефлекторы', description: 'Для автомобиля KX11.' }, base).some(message => message.includes('俄罗斯适配车型')));
});

test('context: local imported tracing and actual Ozon SKU remain distinct from immutable publication context', () => {
  const p = product(), original = parseListingContext(automotive(p), p);
  p.listingContext = original; p.status = 'imported'; p.ozonProductId = 111; p.ozonSku = '999';
  p.localListingContext = { ...structuredClone(original), procurement: { search_terms: ['中文采购词'], source_urls: [p.source.url] } };
  assert.deepEqual(listingContextExport(p).procurement.search_terms, []);
  assert.deepEqual(listingContextExport(p, { forEditing: true }).procurement.search_terms, ['中文采购词']);
  const context = listingContextExport(p, { forEditing: true });
  context.ozon_reference = { sku: '999', product_id: 111, product_url: 'https://www.ozon.ru/product/model-name-999/', verified_at: now(), source: '实际卖家后台与商品页核对记录（模拟）' };
  assert.doesNotThrow(() => parseListingContext(context, p));
  for (const patch of [{ sku: '111' }, { product_id: 999 }, { product_url: 'https://ozon.ru/app/prices/manager/111' }, { product_url: 'https://ozon.ru.evil.test/product/999' }, { product_url: 'https://ozon.ru/product/111' }, { verified_at: null }]) assert.throws(() => parseListingContext({ ...context, ozon_reference: { ...context.ozon_reference, ...patch } }, p));
});

test('context: every newly generated review binds market and fitment to the exact context digest', () => {
  const p = product(); p.listingContext = parseListingContext(automotive(p), p);
  const review = pendingContentReview(p);
  assert.equal(review.market.context_sha256, listingContextSha256(p.listingContext));
  assert.equal(review.fitment.context_sha256, review.market.context_sha256);
  assert.equal(review.fitment.status, 'pending');
  p.listingContext.market.evidence.push('https://merchant.example/new-evidence');
  assert.ok(validateContentReview(review, p).errors.some(message => message.includes('当前发布上下文')));
});

test('schemas: shipped fixed JSON contracts exactly match the runtime download schemas', async () => {
  for (const [filename, schema] of [['product-listing-context.schema.json', listingContextSchema], ['content-review.schema.json', contentReviewSchema]]) {
    assert.deepEqual(JSON.parse(await readFile(new URL(`../schemas/${filename}`, import.meta.url), 'utf8')), schema, filename);
  }
});
