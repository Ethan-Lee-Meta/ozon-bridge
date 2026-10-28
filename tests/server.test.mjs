// Integration tests use actual HTTP requests to an ephemeral loopback server.
// Every Ozon transport is mocked locally; no Ozon account or internet is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createApp } from '../server.mjs';
import { pendingContentReview } from '../lib/content-policy.mjs';

const API_KEY = 'mock-only-server-secret-DO-NOT-PERSIST';
const IMAGE_BYTES = Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1]);
const IMAGE_SHA = createHash('sha256').update(IMAGE_BYTES).digest('hex');
const imageOptions = { fetchImpl: async () => new Response(IMAGE_BYTES, { headers: { 'Content-Type': 'image/jpeg' } }) };
const META = [
  { id: 4191, name: 'Аннотация', is_required: false, dictionary_id: 0, is_collection: false },
  { id: 100, name: 'Материал', is_required: true, dictionary_id: 25, is_collection: false },
  { id: 85, name: 'Бренд', is_required: true, dictionary_id: 1, is_collection: false },
];
const mockResponse = (data, status = 200) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(data) });
const source = (n = 1) => ({
  url: `https://mobile.yangkeduo.com/goods.html?goods_id=${100000 + n}`,
  title: `真实资料测试商品 ${n}`, description: `来源文字 ${n}`, price: '19.9',
  images: [`https://img.pddpic.com/product-${n}.jpg`], specs: ['颜色：透明'],
  capturedAt: '2026-10-15T00:00:00.000Z', warnings: [],
});
const draft = (n = 1) => ({
  offer_id: `TEST-SKU-${n}`, name: `Контейнер ${n}`, description: `Прозрачный контейнер ${n}.`,
  price: '499.90', currency_code: 'RUB', description_category_id: 123, type_id: 456,
  depth: 200, width: 100, height: 80, dimension_unit: 'mm', weight: 250, weight_unit: 'g',
  images: [`https://img.pddpic.com/product-${n}.jpg`],
  attributes: [{ id: 100, values: [{ dictionary_value_id: 888, value: 'Пластик' }] }, { id: 85, values: [{ dictionary_value_id: 999, value: 'Нет бренда' }] }], missing_fields: [],
});

function makeOzonMock(overrides = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    assert.equal(new URL(url).origin, 'https://api-seller.ozon.ru');
    const route = new URL(url).pathname;
    const body = JSON.parse(init.body);
    calls.push({ route, body });
    if (overrides[route]) return overrides[route](body, init);
    if (route === '/v1/description-category/tree') return mockResponse({ result: [{ description_category_id: 123, category_name: 'Дом', children: [{ type_id: 456, type_name: 'Контейнер' }] }] });
    if (route === '/v1/description-category/attribute') return mockResponse({ result: META });
    if (route === '/v1/description-category/attribute/values') return mockResponse({ result: body.attribute_id === 85 ? [{ id: 999, value: 'Нет бренда' }] : [{ id: 888, value: 'Пластик' }], has_next: false });
    if (route === '/v3/product/import') return mockResponse({ result: { task_id: 7654321 } });
    if (route === '/v1/product/import/info') return mockResponse({ result: { items: [{ offer_id: 'TEST-SKU-1', status: 'imported', product_id: 111, errors: [] }] } });
    assert.fail(`Unexpected mocked Ozon route ${route}`);
  };
  return { calls, fetchImpl };
}

async function safeCleanup(directory) {
  const resolved = path.resolve(directory);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()), 'cleanup remains directly inside OS temporary directory');
  assert.ok(path.basename(resolved).startsWith('ozon-bridge-server-test-'), 'cleanup only removes this test-owned prefix');
  await rm(resolved, { recursive: true, force: true });
}

async function fixture(t, overrides = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ozon-bridge-server-test-'));
  const ozonMock = makeOzonMock(overrides);
  let app;
  t.after(async () => { if (app) await app.close(); await safeCleanup(directory); });
  app = await createApp({ directory, port: 0, ozonOptions: { fetchImpl: ozonMock.fetchImpl, timeoutMs: 50 }, imageOptions });
  await app.listen();
  const context = {
    directory, ozonMock,
    get app() { return app; },
    get base() { return `http://127.0.0.1:${app.port}`; },
    token: '',
    async request(route, { method = 'GET', body, token = true, headers = {}, raw = false } = {}) {
      const response = await fetch(context.base + route, {
        method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-App-Token': context.token } : {}), ...headers },
        ...(body !== undefined ? { body: raw ? body : JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: response.status, data, headers: response.headers, text };
    },
    async state() { return (await context.request('/api/state')).data; },
    async restart() {
      await app.close();
      app = await createApp({ directory, port: 0, ozonOptions: { fetchImpl: ozonMock.fetchImpl, timeoutMs: 50 }, imageOptions });
      await app.listen();
      context.token = (await context.state()).csrfToken;
    },
  };
  context.token = (await context.state()).csrfToken;
  return context;
}

async function capture(context, n = 1) {
  const result = await context.request('/api/capture', { method: 'POST', body: source(n) });
  assert.equal(result.status, 200, result.text);
  return result.data.product;
}
async function createBatch(context, products) {
  const result = await context.request('/api/batches', { method: 'POST', body: { ids: products.map(p => p.id) } });
  assert.equal(result.status, 200, result.text);
  return result.data.batch;
}
const conversion = (batch, products, drafts = products.map((_, i) => draft(i + 1))) => ({
  schema_version: '1.0', kind: 'ozon-conversion', batch_id: batch.id,
  products: products.map((product, index) => ({ id: product.id, source_hash: product.sourceHash, draft: drafts[index] })),
});
async function saveCredentials(context) {
  const result = await context.request('/api/settings', { method: 'POST', body: { clientId: '123456', apiKey: API_KEY } });
  assert.equal(result.status, 200, result.text);
}
async function prepared(context, count = 1) {
  const products = [];
  for (let n = 1; n <= count; n++) {
    const product = await capture(context, n);
    const listing = await context.request(`/api/products/${product.id}/listing-context`);
    listing.data.market = { status: 'verified', evidence: ['https://manufacturer.example/ru/catalog 俄罗斯销售和适用证据（模拟）'], checked_at: new Date().toISOString() };
    const saved = await context.request(`/api/products/${product.id}/listing-context`, { method: 'POST', body: listing.data });
    assert.equal(saved.status, 200, saved.text); products.push(saved.data.product);
  }
  const batch = await createBatch(context, products);
  const imported = await context.request('/api/conversions', { method: 'POST', body: conversion(batch, products) });
  assert.equal(imported.status, 200, imported.text);
  await approveContent(context);
  await saveCredentials(context);
  return { products, batch, ids: products.map(p => p.id) };
}

function passedReview(product) {
  const review = pendingContentReview(product);
  const checked = new Date().toISOString();
  review.brand = { mode: 'no_brand', product_unbranded: true, evidence: '模拟供应商无标规格与实物、包装核查记录。', attribute_id: 85, dictionary_value_id: 999, value: 'Нет бренда', dictionary_checked_at: checked, dictionary_source: 'https://api-seller.ozon.ru/v1/description-category/attribute/values category=123 type=456 attribute=85' };
  review.text = { status: 'passed', checked_at: checked, removed_claims: [], findings: [] };
  review.market = { ...review.market, status: 'passed', checked_at: checked };
  review.fitment = { ...review.fitment, status: product.listingContext?.product_type === 'automotive' ? 'passed' : 'not_applicable', checked_at: checked };
  review.images = review.images.map(image => ({ ...image, sha256: IMAGE_SHA, visual_status: 'passed', checked_at: checked, watermark: false, other_brand: false, shop_platform: false, shipping_promise: false, license_plate: false, return_promise: false }));
  review.publish_ready = true; review.blocking_issues = [];
  return review;
}
async function approveContent(context, ids) {
  const products = (await context.state()).products.filter(product => product.draft && (!ids || ids.includes(product.id)));
  const result = await context.request('/api/content-reviews', { method: 'POST', body: { schema_version: '1.0', kind: 'ozon-content-review', products: products.map(passedReview) } });
  assert.equal(result.status, 200, result.text);
}

test('HTTP content policy: missing/pending review blocks upload and current-version sidecar persists', async t => {
  const context = await fixture(t);
  const { products, ids } = await prepared(context);
  const p = (await context.state()).products.find(product => product.id === ids[0]);
  assert.equal(p.contentReview.publish_ready, true);
  const template = await context.request(`/api/products/${p.id}/content-review-template`);
  assert.equal(template.status, 200);
  assert.equal(template.data.products[0].publish_ready, false);
  assert.equal(template.data.products[0].images[0].sha256, '');
  const pending = await context.request('/api/content-reviews', { method: 'POST', body: template.data });
  assert.equal(pending.status, 200, pending.text);
  const pendingCheck = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.equal(pendingCheck.data.validationToken, null);
  assert.ok(pendingCheck.data.results[0].errors.some(error => error.includes('尚未明确审核通过')));
  const edit = await context.request(`/api/products/${products[0].id}`, { method: 'PATCH', body: { draft: draft(1) } });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.product.contentReview, null);
  const missing = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.equal(missing.data.validationToken, null);
  assert.ok(missing.data.results[0].errors.some(error => error.includes('内容审核侧车')));
  assert.equal(context.ozonMock.calls.filter(call => call.route === '/v3/product/import').length, 0);
});

test('HTTP content policy: sidecar imports reject stale draft hashes and image order atomically', async t => {
  const context = await fixture(t);
  const { ids } = await prepared(context, 2);
  const products = (await context.state()).products.filter(product => ids.includes(product.id));
  const before = products.map(product => product.revision);
  const records = products.map(passedReview);
  records[1].draft_sha256 = 'f'.repeat(64);
  const stale = await context.request('/api/content-reviews', { method: 'POST', body: { schema_version: '1.0', kind: 'ozon-content-review', products: records } });
  assert.equal(stale.status, 409, stale.text);
  assert.deepEqual((await context.state()).products.filter(product => ids.includes(product.id)).map(product => product.revision), before);
  const invalid = passedReview(products[0]); invalid.images[0].url = 'https://ir-3.ozone.ru/another-final.jpg';
  const mismatch = await context.request('/api/content-reviews', { method: 'POST', body: { schema_version: '1.0', kind: 'ozon-content-review', products: [invalid] } });
  assert.equal(mismatch.status, 409);
  assert.match(mismatch.data.error, /顺序一致/);
});

test('HTTP + MOCK policy: forged no-brand dictionary value and text claims cannot obtain token', async t => {
  const context = await fixture(t);
  const { ids } = await prepared(context);
  const changed = draft(1); changed.attributes.find(attribute => attribute.id === 85).values[0].dictionary_value_id = 12345;
  assert.equal((await context.request(`/api/products/${ids[0]}`, { method: 'PATCH', body: { draft: changed } })).status, 200);
  const p = (await context.state()).products[0];
  const record = passedReview(p); record.brand.dictionary_value_id = 12345;
  assert.equal((await context.request('/api/content-reviews', { method: 'POST', body: { schema_version: '1.0', kind: 'ozon-content-review', products: [record] } })).status, 200);
  const forged = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.equal(forged.data.validationToken, null);
  assert.ok(forged.data.results[0].errors.some(error => error.includes('品牌字典未确认')));
  const marketing = draft(1); marketing.description = 'Ships within 24 hours from our official store';
  await context.request(`/api/products/${ids[0]}`, { method: 'PATCH', body: { draft: marketing } });
  await approveContent(context);
  const text = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.equal(text.data.validationToken, null);
  assert.ok(text.data.results[0].errors.some(error => error.includes('发货')));
});

test('HTTP + MOCK policy: finding the reviewed no-brand ID stops a large live dictionary immediately', async t => {
  const context = await fixture(t, { '/v1/description-category/attribute/values': body => {
    assert.equal(body.attribute_id, 85);
    assert.equal(body.last_value_id, 0);
    return mockResponse({ result: [{ id: 999, value: 'Нет бренда' }], has_next: true });
  } });
  const { ids } = await prepared(context);
  const result = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.ok(result.data.validationToken, result.text);
  assert.equal(context.ozonMock.calls.filter(call => call.route === '/v1/description-category/attribute/values').length, 1);
});

test('HTTP + MOCK policy: image cache tampering and revised review invalidate a validated upload', async t => {
  const context = await fixture(t);
  const { ids } = await prepared(context);
  const check = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.ok(check.data.validationToken, check.text);
  const root = path.join(context.directory, 'images', ids[0], 'review');
  const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
  await writeFile(path.join(root, manifest.files[0].path), Buffer.from('changed bytes'));
  const body = { ids, validationToken: check.data.validationToken, confirmation: 'UPLOAD' };
  const tampered = await context.request('/api/ozon/submit', { method: 'POST', body });
  assert.equal(tampered.status, 409, tampered.text);
  assert.match(tampered.data.error, /审核图片已变化/);
  await approveContent(context);
  const stale = await context.request('/api/ozon/submit', { method: 'POST', body });
  assert.equal(stale.status, 409);
  assert.equal(context.ozonMock.calls.filter(call => call.route === '/v3/product/import').length, 0);
  assert.equal((await context.state()).jobs.length, 0);
});

test('HTTP content policy: already imported products cannot be republished or receive new sidecars', async t => {
  const context = await fixture(t);
  const { ids } = await prepared(context);
  await context.app.store.transact(state => { state.products[0].status = 'imported'; });
  const check = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.equal(check.data.validationToken, null);
  assert.ok(check.data.results[0].errors.some(error => error.includes('不会再次发布')));
  const record = passedReview((await context.state()).products[0]);
  const sidecar = await context.request('/api/content-reviews', { method: 'POST', body: { schema_version: '1.0', kind: 'ozon-content-review', products: [record] } });
  assert.equal(sidecar.status, 409);
  assert.equal(context.ozonMock.calls.filter(call => call.route === '/v3/product/import').length, 0);
});

test('HTTP context: fixed format, evidence binding, source hash invalidation and local handoff trace are enforced', async t => {
  const context = await fixture(t);
  const { products, ids, batch } = await prepared(context);
  const before = (await context.state()).products[0];
  const downloadedSchema = await context.request('/api/templates/listing-context-schema');
  assert.equal(downloadedSchema.status, 200);
  assert.equal(downloadedSchema.data.properties.kind.const, 'product-listing-context');
  assert.equal((await context.request('/api/codex-guide/rules')).status, 200);
  const exported = await context.request(`/api/products/${ids[0]}/listing-context`);
  exported.data.procurement.search_terms = ['中国同款 收纳盒 透明'];
  const changed = await context.request(`/api/products/${ids[0]}/listing-context`, { method: 'POST', body: exported.data });
  assert.equal(changed.status, 200, changed.text);
  const p = changed.data.product;
  assert.notEqual(p.sourceHash, before.sourceHash);
  assert.equal(p.draft, null); assert.equal(p.contentReview, null); assert.equal(p.status, 'collected');
  assert.equal(p.sellerOfferId, before.draft.offer_id, 'changing local context preserves the seller offer identity');
  const stale = await context.request('/api/conversions', { method: 'POST', body: conversion(batch, products) });
  assert.equal(stale.status, 409);
  const nextBatch = await createBatch(context, [p]);
  const input = JSON.parse(await readFile(nextBatch.inputPath, 'utf8'));
  assert.deepEqual(input.products[0].local_traceability.procurement.search_terms, ['中国同款 收纳盒 透明']);
  assert.equal(input.products[0].suggested_offer_id, before.draft.offer_id);
  assert.match(input.products[0].listing_context_sha256, /^[a-f0-9]{64}$/);
  const refresh = await context.request(`/api/products/${ids[0]}/listing-context`);
  const stable = await context.request(`/api/products/${ids[0]}/listing-context`, { method: 'POST', body: refresh.data });
  assert.equal(stable.status, 200); assert.equal(stable.data.product.sourceHash, p.sourceHash);
  assert.equal(stable.data.product.revision, p.revision, 'identical context saves do not create a new product version');
});

test('HTTP context: imported products accept local trace edits but all republish/reset/delete routes reject atomically', async t => {
  const context = await fixture(t);
  const { ids, products, batch } = await prepared(context);
  await context.app.store.transact(state => { state.products[0].status = 'imported'; state.products[0].ozonProductId = 111; });
  const before = (await context.state()).products[0];
  const listing = (await context.request(`/api/products/${ids[0]}/listing-context`)).data;
  listing.procurement.search_terms = ['透明收纳盒 国内同款'];
  listing.ozon_reference = { sku: '999', product_id: 111, product_url: 'https://ozon.ru/product/999/', verified_at: new Date().toISOString(), source: '实际后台核对（模拟）' };
  const save = await context.request(`/api/products/${ids[0]}/listing-context`, { method: 'POST', body: listing });
  assert.equal(save.status, 200, save.text); assert.equal(save.data.local_only, true);
  const after = save.data.product;
  for (const key of ['sourceHash', 'draft', 'contentReview', 'revision', 'status', 'listingContext']) assert.deepEqual(after[key], before[key], key);
  assert.deepEqual(after.localListingContext.procurement.search_terms, ['透明收纳盒 国内同款']);
  assert.equal(after.ozonReference.sku, '999'); assert.equal(after.ozonSku, undefined, 'manual reference does not impersonate an API SKU receipt');
  const editable = (await context.request(`/api/products/${ids[0]}/listing-context`)).data;
  assert.deepEqual(editable.procurement.search_terms, ['透明收纳盒 国内同款']);
  const exported = await createBatch(context, [after]);
  const input = JSON.parse(await readFile(exported.inputPath, 'utf8'));
  assert.deepEqual(input.products[0].listing_context.procurement.search_terms, before.listingContext.procurement.search_terms);
  assert.deepEqual(input.products[0].local_traceability.procurement.search_terms, ['透明收纳盒 国内同款']);
  assert.equal(input.products[0].local_traceability.ozon_reference.sku, '999');
  for (const [route, method, body] of [
    [`/api/products/${ids[0]}`, 'PATCH', { draft: draft(2) }],
    [`/api/products/${ids[0]}`, 'PATCH', { source: { ...source(), title: '改变来源标题' } }],
    ['/api/capture', 'POST', { ...source(), title: '改变来源标题' }],
    ['/api/conversions', 'POST', conversion(batch, products)],
    [`/api/products/${ids[0]}/supplemental`, 'POST', { schema_version: '1.0', kind: 'product-supplemental', id: ids[0], source_hash: before.sourceHash, description: '改变补充介绍', images: [] }],
    [`/api/products/${ids[0]}`, 'DELETE', {}],
  ]) {
    const blocked = await context.request(route, { method, body });
    assert.equal(blocked.status, 409, `${route}: ${blocked.text}`);
  }
  const retained = (await context.state()).products[0];
  for (const key of ['sourceHash', 'draft', 'contentReview', 'revision', 'status', 'listingContext', 'localListingContext', 'ozonReference']) assert.deepEqual(retained[key], after[key], key);
  assert.equal(context.ozonMock.calls.filter(call => call.route === '/v3/product/import').length, 0);
});

test('HTTP + MOCK OZON: later contradictory import receipts cannot downgrade or reidentify imported products', async t => {
  let items = [{ offer_id: 'TEST-SKU-1', status: 'imported', product_id: 111, sku: 999, errors: [] }];
  const context = await fixture(t, { '/v1/product/import/info': () => mockResponse({ result: { items } }) });
  const { ids } = await prepared(context);
  const check = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  const submitted = await context.request('/api/ozon/submit', { method: 'POST', body: { ids, validationToken: check.data.validationToken, confirmation: 'UPLOAD' } });
  assert.equal(submitted.status, 200, submitted.text);
  const refresh = () => context.request(`/api/ozon/jobs/${submitted.data.job.id}/refresh`, { method: 'POST', body: {} });
  assert.equal((await refresh()).data.job.status, 'completed');
  for (const variant of [[], [{ offer_id: 'TEST-SKU-1', status: 'pending', product_id: 111, errors: [] }], [{ offer_id: 'TEST-SKU-1', status: 'failed', errors: [{ message: 'later inconsistent result' }] }], [{ offer_id: 'TEST-SKU-1', status: 'imported', product_id: 222, sku: 888, errors: [] }]]) {
    items = variant;
    const result = await refresh();
    assert.equal(result.status, 200, result.text); assert.equal(result.data.job.status, 'error');
    assert.ok(result.data.job.errors.some(message => message.includes('历史状态/身份不一致')));
    const p = (await context.state()).products[0];
    assert.equal(p.status, 'imported'); assert.equal(p.ozonProductId, 111); assert.equal(p.ozonSku, 999);
    assert.equal((await context.request(`/api/products/${ids[0]}`, { method: 'PATCH', body: { draft: draft(2) } })).status, 409);
  }
  assert.equal(context.ozonMock.calls.filter(call => call.route === '/v3/product/import').length, 1);
});

test('HTTP package estimates: fixed format, provenance, policy switch and stale upload token are enforced', async t => {
  const context = await fixture(t);
  const { products, ids } = await prepared(context);
  const changed = draft();
  changed.parameter_evidence = { weight: { kind: 'estimated', value: changed.weight, basis: '按产品本体加纸箱和缓冲材料估算。', confidence: 'medium', range: { min: 200, max: 300 } } };
  const patch = await context.request(`/api/products/${products[0].id}`, { method: 'PATCH', body: { draft: changed } });
  assert.equal(patch.status, 200, patch.text);
  await approveContent(context);
  const allowed = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.ok(allowed.data.validationToken, allowed.text);
  assert.ok(allowed.data.results[0].warnings.some(w => w.includes('估算参数')));
  assert.equal(allowed.data.items[0].parameter_evidence, undefined);
  const batch = await createBatch(context, [(await context.state()).products[0]]);
  const input = JSON.parse(await readFile(batch.inputPath, 'utf8'));
  assert.equal(input.package_estimation, 'allowed_with_evidence');
  assert.match(await readFile(batch.promptPath, 'utf8'), /同款或相近商品/);
  assert.equal((await context.request('/api/settings', { method: 'POST', body: { allowEstimates: 'yes' } })).status, 400);
  assert.equal((await context.request('/api/settings', { method: 'POST', body: { allowEstimates: false } })).status, 200);
  const denied = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.equal(denied.data.validationToken, null);
  const stale = await context.request('/api/ozon/submit', { method: 'POST', body: { ids, validationToken: allowed.data.validationToken, confirmation: 'UPLOAD' } });
  assert.equal(stale.status, 409);
  assert.equal(context.ozonMock.calls.filter(c => c.route === '/v3/product/import').length, 0);
});

test('HTTP recovery: unknown import can only unlock after explicit merchant reconciliation', async t => {
  const context = await fixture(t, { '/v3/product/import': () => { throw new Error('simulated network failure'); } });
  const { ids } = await prepared(context);
  const preflight = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  await context.request('/api/ozon/submit', { method: 'POST', body: { ids, validationToken: preflight.data.validationToken, confirmation: 'UPLOAD' } });
  const job = (await context.state()).jobs[0];
  assert.equal(job.status, 'unknown');
  assert.equal((await context.request(`/api/ozon/jobs/${job.id}/reconcile`, { method: 'POST', body: {} })).status, 400);
  const switched = await context.request('/api/settings', { method: 'POST', body: { clientId: '99999' } });
  assert.equal(switched.status, 409);
  const unlock = await context.request(`/api/ozon/jobs/${job.id}/reconcile`, { method: 'POST', body: { confirmation: 'CONFIRMED_NOT_IMPORTED' } });
  assert.equal(unlock.status, 200, unlock.text);
  assert.equal((await context.state()).products[0].status, 'converted');
  assert.equal(context.ozonMock.calls.filter(c => c.route === '/v3/product/import').length, 1, 'manual unlock never resends');
  const next = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.ok(next.data.validationToken);
});

test('HTTP recovery: merchant can attach verified task ID to an unknown import and read its result', async t => {
  const context = await fixture(t, { '/v3/product/import': () => { throw new Error('simulated timeout'); } });
  const { ids } = await prepared(context);
  const preflight = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  await context.request('/api/ozon/submit', { method: 'POST', body: { ids, validationToken: preflight.data.validationToken, confirmation: 'UPLOAD' } });
  const job = (await context.state()).jobs[0];
  assert.equal((await context.request(`/api/ozon/jobs/${job.id}/reconcile`, { method: 'POST', body: { confirmation: 'ATTACH_VERIFIED_TASK', taskId: -1 } })).status, 400);
  const attached = await context.request(`/api/ozon/jobs/${job.id}/reconcile`, { method: 'POST', body: { confirmation: 'ATTACH_VERIFIED_TASK', taskId: 7654321 } });
  assert.equal(attached.status, 200, attached.text);
  const refreshed = await context.request(`/api/ozon/jobs/${job.id}/refresh`, { method: 'POST', body: {} });
  assert.equal(refreshed.data.job.status, 'completed');
  assert.equal((await context.state()).products[0].status, 'imported');
  assert.equal(context.ozonMock.calls.filter(c => c.route === '/v3/product/import').length, 1);
});

test('HTTP + MOCK OZON: capture → fixed batch export → conversion → validate → submit once → status', async t => {
  const context = await fixture(t);
  let product = await capture(context);
  assert.match(product.sourceHash, /^[a-f0-9]{64}$/);
  const duplicate = await context.request('/api/capture', { method: 'POST', body: source() });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.duplicate, true);
  const listing = await context.request(`/api/products/${product.id}/listing-context`);
  listing.data.market = { status: 'verified', evidence: ['https://manufacturer.example/ru/catalog 俄罗斯销售和适用证据（模拟）'], checked_at: new Date().toISOString() };
  const market = await context.request(`/api/products/${product.id}/listing-context`, { method: 'POST', body: listing.data });
  assert.equal(market.status, 200, market.text); product = market.data.product;
  const batch = await createBatch(context, [product]);
  const input = await context.request(`/api/batches/${batch.id}/input`);
  assert.equal(input.status, 200);
  assert.match(input.headers.get('content-disposition'), /codex-input\.json/);
  assert.equal(input.data.schema_version, '1.0');
  assert.equal(input.data.kind, 'codex-input');
  assert.equal(input.data.batch_id, batch.id);
  assert.equal(input.data.products[0].source_hash, product.sourceHash);
  const schema = await context.request(`/api/batches/${batch.id}/schema`);
  assert.equal(schema.status, 200);
  assert.ok(schema.data.$defs.draft.required.includes('missing_fields'));
  const prompt = await context.request(`/api/batches/${batch.id}/prompt`);
  assert.equal(prompt.status, 200);
  assert.match(prompt.text, /不登录或提交到 Ozon/);
  assert.ok(prompt.text.includes(batch.skillPath));
  assert.ok(prompt.text.includes(batch.notesPath));
  const skill = await readFile(batch.skillPath, 'utf8');
  assert.ok(skill.startsWith('---'));
  const helper = await readFile(batch.helperPath, 'utf8');
  assert.ok(helper.length > 0);
  for (const name of ['prompt', 'guide']) {
    const reference = await context.request(`/api/codex-guide/${name}`);
    assert.equal(reference.status, 200);
    assert.match(reference.headers.get('content-type'), /text\/markdown/);
    assert.ok(reference.text.length > 1000);
  }
  const result = conversion(batch, [product]);
  await writeFile(batch.resultPath, '\uFEFF' + JSON.stringify(result), 'utf8');
  const load = await context.request(`/api/batches/${batch.id}/load-result`, { method: 'POST', body: {} });
  assert.equal(load.status, 200, load.text);
  assert.equal(load.data.imported, 1);
  await approveContent(context);
  const beforeKey = await context.request('/api/ozon/validate', { method: 'POST', body: { ids: [product.id] } });
  assert.equal(beforeKey.data.validationToken, null);
  assert.equal(context.ozonMock.calls.length, 0);
  await saveCredentials(context);
  const check = await context.request('/api/ozon/validate', { method: 'POST', body: { ids: [product.id] } });
  assert.equal(check.status, 200, check.text);
  assert.equal(check.data.results[0].valid, true, check.text);
  assert.ok(check.data.validationToken);
  assert.ok(check.data.items[0].attributes.some(a => a.id === 4191));
  const uploadBody = { ids: [product.id], validationToken: check.data.validationToken, confirmation: 'UPLOAD' };
  const submit = await context.request('/api/ozon/submit', { method: 'POST', body: uploadBody });
  assert.equal(submit.status, 200, submit.text);
  assert.equal(submit.data.taskId, 7654321);
  assert.match(submit.data.note, /不代表商品已审核或可售/);
  assert.equal(submit.data.job.status, 'submitted');
  const replay = await context.request('/api/ozon/submit', { method: 'POST', body: uploadBody });
  assert.equal(replay.status, 409);
  assert.equal(context.ozonMock.calls.filter(c => c.route === '/v3/product/import').length, 1);
  const upload = context.ozonMock.calls.find(c => c.route === '/v3/product/import').body;
  assert.equal(upload.items[0].description, undefined);
  assert.equal(upload.items[0].images360, undefined);
  assert.equal(upload.items[0].missing_fields, undefined);
  const refresh = await context.request(`/api/ozon/jobs/${submit.data.job.id}/refresh`, { method: 'POST', body: {} });
  assert.equal(refresh.status, 200, refresh.text);
  assert.equal(refresh.data.result.items[0].status, 'imported');
  const state = await context.state();
  assert.equal(state.products[0].status, 'imported');
  assert.equal(state.products[0].ozonProductId, 111);
  assert.equal(state.products[0].onSale, undefined);
});

test('HTTP + MOCK OZON: mixed imported/failed/skipped results remain inspectable', async t => {
  const context = await fixture(t, { '/v1/product/import/info': () => mockResponse({ result: { items: [
    { offer_id: 'TEST-SKU-1', status: 'imported', product_id: 111, errors: [] },
    { offer_id: 'TEST-SKU-2', status: 'failed', errors: [{ code: 'INVALID_ATTRIBUTE', message: 'Wrong value' }] },
    { offer_id: 'TEST-SKU-3', status: 'skipped', errors: [] },
  ] } }) });
  const { ids } = await prepared(context, 3);
  const checked = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.ok(checked.data.validationToken, checked.text);
  assert.equal(context.ozonMock.calls.filter(c => c.route === '/v1/description-category/attribute').length, 1, 'same category metadata fetched once in this validation');
  const submitted = await context.request('/api/ozon/submit', { method: 'POST', body: { ids, validationToken: checked.data.validationToken, confirmation: 'UPLOAD' } });
  assert.equal(submitted.status, 200, submitted.text);
  const status = await context.request(`/api/ozon/jobs/${submitted.data.job.id}/refresh`, { method: 'POST', body: {} });
  assert.equal(status.status, 200);
  assert.deepEqual(status.data.job.result.items.map(item => item.status), ['imported', 'failed', 'skipped']);
  const state = await context.state();
  const byOffer = new Map(state.products.map(product => [product.draft.offer_id, product]));
  assert.equal(byOffer.get('TEST-SKU-1').status, 'imported');
  assert.equal(byOffer.get('TEST-SKU-2').status, 'error');
  assert.match(byOffer.get('TEST-SKU-2').errors[0], /INVALID_ATTRIBUTE/);
  assert.equal(byOffer.get('TEST-SKU-3').status, 'error');
  assert.match(byOffer.get('TEST-SKU-3').errors[0], /skipped/);
  assert.equal(status.data.job.status, 'error');
});

test('HTTP formats: invalid envelopes, versions, type, batch and malformed JSON fail', async t => {
  const context = await fixture(t);
  const product = await capture(context);
  const batch = await createBatch(context, [product]);
  const good = conversion(batch, [product]);
  for (const body of [null, [], {}, { ...good, schema_version: '9.9' }, { ...good, kind: 'pdd-source' }, { ...good, products: [] }, { ...good, products: [good.products[0], good.products[0]] }]) {
    const result = await context.request('/api/conversions', { method: 'POST', body });
    assert.equal(result.status, 400, result.text);
  }
  const badBatch = await context.request('/api/conversions', { method: 'POST', body: { ...good, batch_id: 'not-a-real-batch' } });
  assert.equal(badBatch.status, 404);
  const malformed = await context.request('/api/conversions', { method: 'POST', body: '```json\n{}\n```', raw: true });
  assert.equal(malformed.status, 400);
  assert.match(malformed.data.error, /JSON 无法解析/);
  assert.equal((await context.state()).products[0].draft, null);
});

test('HTTP formats: all records validate before conversion import mutates any product', async t => {
  const context = await fixture(t);
  const products = [await capture(context, 1), await capture(context, 2)];
  const batch = await createBatch(context, products);
  const invalid = conversion(batch, products);
  invalid.products[1].draft.unknown = 'unexpected field';
  const result = await context.request('/api/conversions', { method: 'POST', body: invalid });
  assert.equal(result.status, 400, result.text);
  const state = await context.state();
  assert.ok(state.products.every(product => product.draft === null));
  assert.ok(state.products.every(product => product.revision === 1));
  assert.equal(state.batches[0].status, 'exported');
});

test('HTTP formats: missing required conversion draft keys and envelope extras are rejected', async t => {
  const context = await fixture(t);
  const product = await capture(context);
  const batch = await createBatch(context, [product]);
  const good = conversion(batch, [product]);
  for (const body of [
    { ...good, extra: 'not in fixed schema' },
    { ...good, products: [{ ...good.products[0], extra: true }] },
    { ...good, products: [{ ...good.products[0], draft: {} }] },
  ]) {
    const result = await context.request('/api/conversions', { method: 'POST', body });
    assert.equal(result.status, 400, `Fixed schema must be enforced: ${result.text}`);
  }
});

test('HTTP provenance: wrong batch member and stale source hash block atomic conversion', async t => {
  const context = await fixture(t);
  const products = [await capture(context, 1), await capture(context, 2)];
  const batch = await createBatch(context, [products[0]]);
  const wrong = await context.request('/api/conversions', { method: 'POST', body: conversion(batch, [products[1]]) });
  assert.equal(wrong.status, 400, wrong.text);
  const changed = await context.request(`/api/products/${products[0].id}`, { method: 'PATCH', body: { source: { ...source(1), title: '来源已修改' } } });
  assert.equal(changed.status, 200, changed.text);
  const stale = await context.request('/api/conversions', { method: 'POST', body: conversion(batch, [products[0]]) });
  assert.equal(stale.status, 409, stale.text);
  assert.match(stale.data.error, /source_hash/);
  assert.ok((await context.state()).products.every(product => product.draft === null));
});

test('HTTP provenance: source edit clears conversion and invalidates prior submit token', async t => {
  const context = await fixture(t);
  const { products, ids } = await prepared(context);
  const check = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  assert.ok(check.data.validationToken, check.text);
  const edit = await context.request(`/api/products/${products[0].id}`, { method: 'PATCH', body: { source: { ...source(1), description: '新的真实参数' } } });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.product.draft, null);
  assert.equal(edit.data.product.status, 'collected');
  const submit = await context.request('/api/ozon/submit', { method: 'POST', body: { ids, validationToken: check.data.validationToken, confirmation: 'UPLOAD' } });
  assert.equal(submit.status, 409, submit.text);
  assert.equal(context.ozonMock.calls.filter(call => call.route === '/v3/product/import').length, 0);
});

test('HTTP security: CSRF, origin, Host and extension pairing gates are enforced', async t => {
  const context = await fixture(t);
  const state = await context.state();
  const extension = `chrome-extension://${'a'.repeat(32)}`;
  const csrf = await context.request('/api/demo', { method: 'POST', body: {}, token: false });
  assert.equal(csrf.status, 403);
  const evil = await context.request('/api/settings', { method: 'POST', body: {}, headers: { Origin: 'https://evil.test' } });
  assert.equal(evil.status, 403);
  // Fetch/undici rewrites Host. Use raw HTTP to actually send the hostile header.
  const hostStatus = await new Promise((resolve, reject) => {
    const request = http.get(context.base + '/api/state', { headers: { Host: 'evil.test' } }, response => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
  });
  assert.equal(hostStatus, 403);
  const preflight = await context.request('/api/capture', { method: 'OPTIONS', token: false, headers: { Origin: extension } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), extension);
  const unpaired = await context.request('/api/capture', { method: 'POST', body: source(), token: false, headers: { Origin: extension, Authorization: 'Bearer wrong' } });
  assert.equal(unpaired.status, 403);
  const paired = await context.request('/api/capture', { method: 'POST', body: source(), token: false, headers: { Origin: extension, Authorization: `Bearer ${state.settings.pairToken}` } });
  assert.equal(paired.status, 200, paired.text);
  assert.equal(paired.headers.get('access-control-allow-origin'), extension);
  const extensionState = await context.request('/api/state', { token: false, headers: { Origin: extension } });
  assert.equal(extensionState.status, 403);
  const wrongContentType = await context.request('/api/demo', { method: 'POST', body: {}, headers: { 'Content-Type': 'text/plain' } });
  assert.equal(wrongContentType.status, 415);
});

test('HTTP + MOCK OZON: sample records and duplicate offers cannot receive upload token', async t => {
  const context = await fixture(t);
  const sample = await context.request('/api/demo', { method: 'POST', body: {} });
  assert.equal(sample.status, 200);
  const sampleId = sample.data.product.id;
  const edit = await context.request(`/api/products/${sampleId}`, { method: 'PATCH', body: { draft: draft(90) } });
  assert.equal(edit.status, 200);
  await saveCredentials(context);
  const sampleCheck = await context.request('/api/ozon/validate', { method: 'POST', body: { ids: [sampleId] } });
  assert.equal(sampleCheck.data.validationToken, null);
  assert.ok(sampleCheck.data.results[0].errors.some(error => error.includes('示例商品')));
  const products = [await capture(context, 1), await capture(context, 2)];
  const batch = await createBatch(context, products);
  const imported = await context.request('/api/conversions', { method: 'POST', body: conversion(batch, products, [draft(1), draft(1)]) });
  assert.equal(imported.status, 200, imported.text);
  const check = await context.request('/api/ozon/validate', { method: 'POST', body: { ids: products.map(p => p.id) } });
  assert.equal(check.data.validationToken, null);
  assert.ok(check.data.results.every(result => result.errors.some(error => error.includes('offer_id'))));
});

test('HTTP + MOCK OZON: API key stays out of state, disk, backup and remote error messages', async t => {
  const context = await fixture(t, { '/v3/product/import': () => mockResponse({ message: `Unauthorized key ${API_KEY}` }, 403) });
  const { ids } = await prepared(context);
  const state = await context.request('/api/state');
  assert.equal(state.data.settings.hasApiKey, true);
  assert.ok(!state.text.includes(API_KEY));
  const check = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  const failed = await context.request('/api/ozon/submit', { method: 'POST', body: { ids, validationToken: check.data.validationToken, confirmation: 'UPLOAD' } });
  assert.equal(failed.status, 502, failed.text);
  assert.ok(!failed.text.includes(API_KEY));
  const backup = await context.request('/api/backup');
  assert.equal(backup.status, 200);
  assert.ok(!backup.text.includes(API_KEY));
  assert.ok(!backup.text.includes(state.data.settings.pairToken));
  async function scan(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await scan(file);
      else assert.ok(!(await readFile(file, 'utf8')).includes(API_KEY), `API key must not be persisted in ${entry.name}`);
    }
  }
  await scan(context.directory);
  await context.restart();
  assert.equal((await context.state()).settings.hasApiKey, false);
  assert.equal((await context.state()).settings.clientId, '123456');
});

test('HTTP + MOCK OZON: ambiguous write is locked, cannot replay and cannot auto-query without task ID', async t => {
  const context = await fixture(t, { '/v3/product/import': async () => { throw new Error('mock transport disconnected'); } });
  const { ids } = await prepared(context);
  const check = await context.request('/api/ozon/validate', { method: 'POST', body: { ids } });
  const upload = { ids, validationToken: check.data.validationToken, confirmation: 'UPLOAD' };
  const result = await context.request('/api/ozon/submit', { method: 'POST', body: upload });
  assert.equal(result.status, 502, result.text);
  assert.equal(result.data.ambiguous, true);
  const state = await context.state();
  assert.equal(state.jobs[0].status, 'unknown');
  assert.equal(state.products[0].status, 'unknown');
  const replay = await context.request('/api/ozon/submit', { method: 'POST', body: upload });
  assert.equal(replay.status, 409);
  const refresh = await context.request(`/api/ozon/jobs/${state.jobs[0].id}/refresh`, { method: 'POST', body: {} });
  assert.equal(refresh.status, 409);
  const edit = await context.request(`/api/products/${ids[0]}`, { method: 'PATCH', body: { draft: draft(2) } });
  assert.equal(edit.status, 409);
  assert.equal(context.ozonMock.calls.filter(call => call.route === '/v3/product/import').length, 1);
});

test('HTTP recovery: interrupted submitting job becomes unknown after restart and remains protected', async t => {
  const context = await fixture(t);
  const { ids } = await prepared(context);
  await context.app.store.transact(state => {
    state.products[0].status = 'submitting';
    state.jobs.push({ id: 'interrupted-test-job', productIds: ids, offers: ['TEST-SKU-1'], status: 'submitting', taskId: null, errors: [] });
  });
  const previousToken = context.token;
  await context.restart();
  const state = await context.state();
  assert.equal(state.jobs[0].status, 'unknown');
  assert.equal(state.products[0].status, 'unknown');
  assert.equal(state.settings.hasApiKey, false);
  assert.notEqual(context.token, previousToken);
  const deleteProduct = await context.request(`/api/products/${ids[0]}`, { method: 'DELETE', body: {} });
  assert.equal(deleteProduct.status, 409);
  const oldSession = await context.request('/api/demo', { method: 'POST', body: {}, headers: { 'X-App-Token': previousToken } });
  assert.equal(oldSession.status, 403);
});

test('HTTP + MOCK legacy omit_brand blocks even when the live category allows omission', async t => {
  for (const required of [false,true]) {
    const context=await fixture(t,{'/v1/description-category/attribute':()=>mockResponse({result:META.map(m=>m.id===85?{...m,is_required:required}:m)})});
    const {ids}=await prepared(context);
    const changed=draft(1);changed.attributes=changed.attributes.filter(a=>a.id!==85);
    assert.equal((await context.request(`/api/products/${ids[0]}`,{method:'PATCH',body:{draft:changed}})).status,200);
    const p=(await context.state()).products[0],r=passedReview(p);
    r.brand={mode:'omit_brand',product_unbranded:false,evidence:'用户要求保留货源，发布内容去品牌；不宣称实物无品牌。',attribute_id:null,dictionary_value_id:null,value:'',dictionary_checked_at:null,dictionary_source:''};
    const save=()=>context.request('/api/content-reviews',{method:'POST',body:{schema_version:'1.0',kind:'ozon-content-review',products:[r]}});
    assert.equal((await save()).status,200);
    const check=await context.request('/api/ozon/validate',{method:'POST',body:{ids}});
    assert.equal(check.data.validationToken,null,check.text);
    assert.ok(check.data.results[0].errors.some(e=>e.includes('Ozon 品牌属性明确填写无品牌')));
    assert.equal(context.ozonMock.calls.filter(c=>c.route==='/v1/description-category/attribute/values').length,0);
    if(required)assert.ok(check.data.results[0].errors.some(e=>e.includes('强制填写品牌')));
    else{
      assert.equal(check.data.items[0].attributes.some(a=>a.id===85),false);
      r.images[0].sha256='a'.repeat(64);assert.equal((await save()).status,200);
      const bad=await context.request('/api/ozon/validate',{method:'POST',body:{ids}});
      assert.equal(bad.data.validationToken,null,'brand omission must not skip final image byte validation');
    }
  }
});


test('HTTP + MOCK legacy brand omission cannot obtain or bypass a publish validation token', async t => {
  const context = await fixture(t, {
    '/v1/description-category/attribute': () => mockResponse({result:META.map(m => m.id===85 ? {...m,is_required:false} : m)}),
  });
  const {ids}=await prepared(context);
  const changed=draft(1);
  changed.attributes=changed.attributes.filter(a=>a.id!==85);
  assert.equal((await context.request(`/api/products/${ids[0]}`, {method:'PATCH',body:{draft:changed}})).status,200);
  const p=(await context.state()).products[0],review=passedReview(p);
  review.brand={mode:'omit_brand',product_unbranded:false,evidence:'来源商品保留品牌证据，当前类别允许省略品牌属性。',attribute_id:null,dictionary_value_id:null,value:'',dictionary_checked_at:null,dictionary_source:''};
  assert.equal((await context.request('/api/content-reviews',{method:'POST',body:{schema_version:'1.0',kind:'ozon-content-review',products:[review]}})).status,200);
  const check=await context.request('/api/ozon/validate',{method:'POST',body:{ids}});
  assert.equal(check.data.validationToken,null,check.text);
  const submit=await context.request('/api/ozon/submit',{method:'POST',body:{ids,validationToken:'missing',confirmation:'UPLOAD'}});
  assert.equal(submit.status,409,submit.text);
  assert.equal(context.ozonMock.calls.filter(c=>c.route==='/v3/product/import').length,0);
});


test('HTTP + MOCK no-brand preflight accepts unknown physical branding and no packaging evidence',async t=>{
  const context=await fixture(t);
  const {ids}=await prepared(context);
  const p=(await context.state()).products[0],review=passedReview(p);
  review.brand.product_unbranded=null;review.brand.evidence='';
  assert.equal((await context.request('/api/content-reviews',{method:'POST',body:{schema_version:'1.0',kind:'ozon-content-review',products:[review]}})).status,200);
  const check=await context.request('/api/ozon/validate',{method:'POST',body:{ids}});
  assert.ok(check.data.validationToken,check.text);
  assert.equal(context.ozonMock.calls.filter(c=>c.route==='/v3/product/import').length,0);
});


test('HTTP + MOCK brand preflight searches a dictionary value missing from the first page',async t=>{
  const context=await fixture(t,{
    '/v1/description-category/attribute/values':()=>mockResponse({result:[{id:123,value:'Other'}],has_next:true}),
    '/v1/description-category/attribute/values/search':()=>mockResponse({result:[{id:999,value:'Нет бренда'}]})
  });
  const {ids}=await prepared(context);const check=await context.request('/api/ozon/validate',{method:'POST',body:{ids}});
  assert.ok(check.data.validationToken,check.text);
  assert.equal(context.ozonMock.calls.filter(x=>x.route==='/v1/description-category/attribute/values').length,1);
  assert.equal(context.ozonMock.calls.filter(x=>x.route.endsWith('/values/search')).length,1);
});
