// Mock-only state and ephemeral local HTTP; no live account or Ozon requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createApp } from '../server.mjs';
import { sourceHash } from '../lib/capture.mjs';
import { pendingContentReview } from '../lib/content-policy.mjs';
import { manualPublicationSchema, manualPublicationTemplate, applyManualPublication } from '../lib/manual-publication.mjs';

const now = () => new Date().toISOString();
function product(id = 'test-manual-product') {
  const source = { url: 'https://mobile.yangkeduo.com/goods2.html?goods_id=100001', title: '测试来源', description: '仅测试', specs: [], images: [], price: '24' };
  const p = { id, source, sourceHash: sourceHash(source), status: 'converted', sample: false, revision: 1, taskId: null,
    draft: { offer_id: `TEST-${id}`, name: 'Комплект щеток', description: 'Подходит для модели.', price: '294.74', currency_code: 'CNY', images: [], attributes: [], missing_fields: ['category_required_attributes'] } };
  p.contentReview = pendingContentReview(p);
  return p;
}
const state = p => ({ products: [p], jobs: [] });
function receipt(p, action = 'record_unknown') {
  const r = { ...manualPublicationTemplate(p), checked_at: now(), evidence: '测试中观察到卖家后台完成创建后网络中断，尚未取得可靠成功回执。', proof_files: ['seller-ui-network-error.jpg'] };
  r.action = action;
  if (action === 'record_verified') Object.assign(r, { confirmation: 'RECORD_VERIFIED_SELLER_UI_PUBLICATION', ozon_product_id: 12345, ozon_sku: '98765', product_url: 'https://ozon.ru/product/98765/', sale_status: 'on_sale', stock: { quantity: 100, warehouse_id: '10001', warehouse_name: 'Mock warehouse' }, evidence: '测试中在卖家后台按实际货号核对了真实商品 ID、买家 SKU、售价及仓库库存。' });
  if (action === 'verified_not_created') Object.assign(r, { confirmation: 'NOT_CREATED_VERIFIED_IN_SELLER_UI', evidence: '测试中卖家已明确核对商品列表、草稿和处理状态，确认原先后台尝试没有创建商品。' });
  return r;
}

test('manual receipt: schema artifact is exactly the runtime contract', async () => {
  assert.deepEqual(JSON.parse(await readFile(new URL('../schemas/ozon-manual-publication.schema.json', import.meta.url), 'utf8')), manualPublicationSchema);
});

test('manual receipt: uncertain real UI attempt locks creation and preserves immutable evidence', () => {
  const p = product(), s = state(p), saved = structuredClone({ draft: p.draft, review: p.contentReview, source: p.source, hash: p.sourceHash });
  const r = receipt(p), result = applyManualPublication(s, r, p.id);
  assert.equal(result.product.status, 'unknown'); assert.equal(p.publicationMethod, 'seller_ui'); assert.equal(p.manualPublication.status, 'unknown');
  assert.deepEqual({ draft: p.draft, review: p.contentReview, source: p.source, hash: p.sourceHash }, saved);
  assert.equal(p.taskId, null); assert.equal(p.ozonProductId, undefined); assert.equal(p.ozonSku, undefined);
  assert.throws(() => applyManualPublication(s, r, p.id), /已记录/);
});

test('manual receipt: actual verified identity resolves uncertainty without inventing API metadata', () => {
  const p = product(), s = state(p), oldReview = structuredClone(p.contentReview);
  applyManualPublication(s, receipt(p), p.id);
  const result = applyManualPublication(s, receipt(p, 'record_verified'), p.id);
  assert.equal(result.product.status, 'imported'); assert.equal(p.ozonSku, '98765'); assert.equal(p.ozonProductId, 12345);
  assert.equal(p.ozonReference.sku, '98765'); assert.equal(p.ozonReference.product_id, 12345);
  assert.equal(p.manualPublicationHistory.length, 2); assert.equal(p.manualPublicationHistory[0].status, 'unknown');
  assert.deepEqual(p.contentReview, oldReview); assert.equal(p.contentReview.publish_ready, false); assert.equal(p.contentReview.brand.dictionary_value_id, null);
  assert.equal(p.taskId, null); assert.equal(s.jobs.length, 0);
  assert.throws(() => applyManualPublication(s, receipt(p, 'record_verified'), p.id), /已有发布记录/);
});

test('manual receipt: only explicit verified-not-created action unlocks an uncertain UI attempt and history survives', () => {
  const p = product(), s = state(p);
  assert.throws(() => applyManualPublication(s, receipt(p, 'verified_not_created'), p.id), /只有/);
  applyManualPublication(s, receipt(p), p.id);
  const missing = receipt(p, 'verified_not_created'); missing.confirmation = 'RECORD_UNCERTAIN_SELLER_UI_ATTEMPT';
  assert.throws(() => applyManualPublication(s, missing, p.id), /确认值/);
  applyManualPublication(s, receipt(p, 'verified_not_created'), p.id);
  assert.equal(p.status, 'converted'); assert.equal(p.manualPublicationHistory.length, 2);
  assert.equal(p.manualPublicationHistory[0].status, 'unknown'); assert.equal(p.manualPublication.status, 'verified_not_created');
  assert.equal(p.ozonProductId, undefined);
});

test('manual receipt: stale, conflicting, unsafe or unsubstantiated records cannot change state', () => {
  for (const change of [r => { r.id = 'other'; }, r => { r.source_hash = 'f'.repeat(64); }, r => { r.draft_sha256 = 'f'.repeat(64); }, r => { r.offer_id = 'OTHER'; }, r => { r.price = '294.740'; }, r => { r.currency_code = 'RUB'; }, r => { r.extra = true; }, r => { r.checked_at = '2999-01-01T00:00:00Z'; }, r => { r.checked_at = ''; }, r => { r.evidence = '无依据'; }, r => { r.proof_files = ['../secret.txt']; }, r => { r.proof_files = ['a.jpg', 'a.jpg']; }, r => { r.proof_files = []; }, r => { r.ozon_product_id = 123; }, r => { r.sale_status = 'on_sale'; }]) {
    const p = product(), s = state(p), r = receipt(p), before = structuredClone(s); change(r);
    assert.throws(() => applyManualPublication(s, r, p.id)); assert.deepEqual(s, before);
  }
  for (const change of [r => { r.ozon_product_id = null; }, r => { r.ozon_sku = '12345'; }, r => { r.product_url = 'http://ozon.ru/product/98765'; }, r => { r.product_url = 'https://ozon.ru.evil.test/product/98765'; }, r => { r.product_url = 'https://user:secret@ozon.ru/product/98765'; }, r => { r.product_url += '?token=secret'; }, r => { r.product_url = 'https://seller.ozon.ru/app/prices/manager/12345/prices'; }, r => { r.stock.quantity = -1; }]) {
    const p = product(), s = state(p), r = receipt(p, 'record_verified'), before = structuredClone(s); change(r);
    assert.throws(() => applyManualPublication(s, r, p.id)); assert.deepEqual(s, before);
  }
});

test('manual receipt: uncertain API jobs and duplicate Ozon identities are never overwritten', () => {
  for (const status of ['submitting', 'submitted', 'unknown']) {
    const p = product(), s = state(p); s.jobs.push({ productIds: [p.id], status });
    assert.throws(() => applyManualPublication(s, receipt(p), p.id), /API 任务/);
  }
  const p = product(), s = state(p); p.status = 'unknown';
  assert.throws(() => applyManualPublication(s, receipt(p, 'record_verified'), p.id), /原任务/);
  p.status = 'converted'; s.products.push({ id: 'other', ozonProductId: 12345, ozonSku: '98765' });
  assert.throws(() => applyManualPublication(s, receipt(p, 'record_verified'), p.id), /另一条/);
});

test('manual receipt HTTP: CSRF, persistence, lock guards and verified UI identity work with zero Ozon calls', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ozon-manual-test-'));
  let calls = 0, app;
  t.after(async () => {
    if (app) await app.close();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('ozon-manual-test-'));
    await rm(directory, { recursive: true, force: true });
  });
  app = await createApp({ directory, port: 0, ozonOptions: { fetchImpl: async () => { calls++; throw new Error('No Ozon transport allowed'); } } });
  await app.listen();
  const p = product(); await app.store.transact(s => { s.products.push(p); });
  let base = `http://127.0.0.1:${app.port}`, token = (await (await fetch(base + '/api/state')).json()).csrfToken;
  const post = (route, data, auth = true) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { 'X-App-Token': token } : {}) }, body: JSON.stringify(data) });
  const route = `/api/products/${p.id}/manual-publication`;
  assert.equal((await post(route, receipt(p), false)).status, 403);
  assert.equal((await (await fetch(base + '/api/templates/manual-publication-schema')).json()).kind, undefined);
  const template = await (await fetch(base + route)).json(); assert.equal(template.kind, 'ozon-manual-publication'); assert.equal(template.id, p.id);
  assert.equal((await post(route, receipt(p))).status, 200);
  for (const [route, data, method] of [[`/api/products/${p.id}`, { draft: p.draft }, 'PATCH'], ['/api/content-reviews', { schema_version: '1.0', kind: 'ozon-content-review', products: [p.contentReview] }, 'POST']]) {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-App-Token': token }, body: JSON.stringify(data) });
    assert.equal(response.status, 409);
  }
  await app.close(); app = null;
  app = await createApp({ directory, port: 0 }); await app.listen(); base = `http://127.0.0.1:${app.port}`;
  const restarted = await (await fetch(base + '/api/state')).json(); token = restarted.csrfToken;
  assert.equal(restarted.products[0].status, 'unknown'); assert.equal(restarted.products[0].manualPublicationHistory.length, 1);
  assert.equal((await post(route, receipt(p, 'record_verified'))).status, 200);
  const actual = (await (await fetch(base + '/api/state')).json()).products[0];
  assert.equal(actual.status, 'imported'); assert.equal(actual.publicationMethod, 'seller_ui'); assert.equal(actual.ozonSku, '98765');
  assert.equal((await post(route, receipt(p, 'record_verified'))).status, 409);
  assert.equal(calls, 0);
});
