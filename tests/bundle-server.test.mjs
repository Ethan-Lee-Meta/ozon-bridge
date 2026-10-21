// Real loopback HTTP, test-owned temporary files, mocked image/Ozon transports.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { createApp } from '../server.mjs';
import { blankDraft } from '../lib/formats.mjs';
import { pendingContentReview, draftSha256 } from '../lib/content-policy.mjs';

const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');
const sha = createHash('sha256').update(png).digest('hex');
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ozon-bundle-server-')); let ozonCalls = 0;
  const app = await createApp({ directory, port: 0, ozonOptions: { fetchImpl: async () => { ozonCalls++; throw new Error('No live Ozon allowed'); } }, imageOptions: { fetchImpl: async () => new Response(png, { headers: { 'Content-Type': 'image/png' } }) } });
  await app.listen();
  t.after(async () => { await app.close(); assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir())); assert.ok(path.basename(directory).startsWith('ozon-bundle-server-')); await rm(directory, { recursive: true, force: true }); assert.equal(ozonCalls, 0); });
  const base = `http://127.0.0.1:${app.port}`, token = (await (await fetch(base + '/api/state')).json()).csrfToken;
  async function request(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(base + route, { method, headers: { 'X-App-Token': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const bytes = Buffer.from(await response.arrayBuffer()); let data; try { data = JSON.parse(bytes.toString()); } catch { data = bytes; }
    return { status: response.status, data, bytes, headers: response.headers };
  }
  async function capture(n = 1) {
    const result = await request('/api/capture', { url: `https://mobile.yangkeduo.com/goods2.html?goods_id=${100000 + n}`, title: `测试清洁配件 ${n}`, description: '选择七件套，原始来源资料仅作证据。', images: [`https://img.pddpic.com/test-${n}.png`], specs: ['1主刷、2边刷、2滤网、2拖布'], price: '24' });
    assert.equal(result.status, 200); return result.data.product;
  }
  return { app, request, capture, directory, current: id => app.store.snapshot().products.find(p => p.id === id) };
}
function imageText(p) { return { schema_version: '1.0', kind: 'product-image-text', id: p.id, source_hash: p.sourceHash, records: [{ image_sha256: sha, source_url: p.source.images[0], raw_text: '组合2 七件套', corrected_text: '组合2：主刷1、边刷2、滤网2、拖布2。', language: 'zh-CN', method: 'codex_visual', checked_at: new Date().toISOString(), findings: [] }] }; }
function result(p, batch) {
  const draft = { ...blankDraft(p.id), offer_id: `MOCK-${p.id.slice(0, 8)}`, name: 'Комплект аксессуаров', description: 'Набор из семи предметов.', price: '294.74', currency_code: 'CNY' };
  return { schema_version: '1.0', kind: 'ozon-conversion-bundle', batch_id: batch, products: [{ id: p.id, source_hash: p.sourceHash, draft, images: [{ filename: 'edited.png', sha256: sha, content_base64: png.toString('base64') }], content_review: pendingContentReview({ ...p, draft }), notes: '图片未托管，不能发布。' }] };
}

test('bundle HTTP: one export contains actual source image bytes, text, OCR, context and schemas; previews are product-scoped', async t => {
  const f = await fixture(t), p = await f.capture();
  const prepared = await f.request(`/api/products/${p.id}/source-package`, {});
  assert.equal(prepared.status, 200, JSON.stringify(prepared.data)); assert.ok(prepared.data.batch_id); assert.equal(prepared.data.manifest.complete, true); assert.equal(prepared.data.manifest.image_count, 1);
  assert.equal((await f.request(`/api/products/${p.id}/image-text`, imageText(p))).status, 200);
  const fresh = await f.request(`/api/products/${p.id}/source-package`, {});
  const exported = await f.request(`/api/products/${p.id}/source-package.json`);
  assert.equal(exported.status, 200); assert.equal(exported.data.batch_id, fresh.data.batch_id);
  assert.equal(exported.data.images[0].content_base64, png.toString('base64')); assert.equal(exported.data.image_text.records[0].image_sha256, sha);
  assert.match(exported.data.content_markdown, /原始来源资料/); assert.match(exported.data.content_markdown, /主刷1/);
  const zip = await f.request(`/api/products/${p.id}/source-package`); assert.equal(zip.status, 200); assert.equal(zip.headers.get('content-type'), 'application/zip'); assert.equal(zip.bytes.readUInt32LE(0), 0x04034b50);
  const materials = await f.request(`/api/products/${p.id}/materials`); assert.equal(materials.data.images[0].sha256, sha); assert.equal(materials.data.images[0].status, 'cached'); assert.equal(materials.data.images[0].content_base64, undefined);
  assert.deepEqual((await f.request(materials.data.images[0].local_url)).bytes, png);
  assert.equal((await f.request(`/api/products/${p.id}/materials-image/${'f'.repeat(64)}`)).status, 404);
});

test('bundle HTTP: source-byte OCR binding, old-batch rejection and atomic edited-image import remain truthful', async t => {
  const f = await fixture(t), p = await f.capture();
  const oldBatch = (await f.request(`/api/products/${p.id}/source-package`, {})).data.batch_id;
  const wrong = imageText(p); wrong.records[0].image_sha256 = '0'.repeat(64);
  assert.equal((await f.request(`/api/products/${p.id}/image-text`, wrong)).status, 409); assert.equal(f.current(p.id).imageText, undefined);
  const originalHash = p.sourceHash;
  assert.equal((await f.request(`/api/products/${p.id}/image-text`, imageText(p))).status, 200); assert.equal(f.current(p.id).sourceHash, originalHash);
  const stale = result(f.current(p.id), oldBatch);
  assert.equal((await f.request('/api/conversion-bundles', stale)).status, 409);
  const prepared = await f.request(`/api/products/${p.id}/source-package`, {}), current = f.current(p.id), input = result(current, prepared.data.batch_id);
  const checked = await f.request('/api/conversion-bundles?dry_run=1', input); assert.equal(checked.status, 200); assert.equal(checked.data.can_apply, true); assert.equal(checked.data.pending_assets, true);
  assert.equal(f.current(p.id).draft, null);
  await assert.rejects(readdir(path.join(f.directory, 'converted', p.id)), { code: 'ENOENT' });
  const applied = await f.request('/api/conversion-bundles', input); assert.equal(applied.status, 200, JSON.stringify(applied.data)); assert.equal(applied.data.assets, 1);
  const saved = f.current(p.id); assert.equal(saved.status, 'converted'); assert.equal(saved.convertedImages[0].sha256, sha); assert.equal(saved.conversionNotes, input.products[0].notes);
  assert.ok(saved.draft.missing_fields.includes('converted_images_public_urls')); assert.equal(saved.contentReview.publish_ready, false); assert.equal(saved.contentReview.draft_sha256, draftSha256(saved.draft)); assert.equal(saved.sourceHash, originalHash);
  const materials = await f.request(`/api/products/${p.id}/materials`); assert.ok(materials.data.images.some(image => image.origin === 'converted_reference' && image.sha256 === sha));
});

test('bundle HTTP: locked product can be checked without mutation, but cannot accept a new result', async t => {
  const f = await fixture(t), p = await f.capture(), batch = (await f.request(`/api/products/${p.id}/source-package`, {})).data.batch_id, input = result(p, batch);
  await f.app.store.transact(state => { state.products[0].status = 'unknown'; });
  const before = f.current(p.id), dry = await f.request('/api/conversion-bundles?dry_run=1', input);
  assert.equal(dry.status, 200); assert.equal(dry.data.can_apply, false); assert.deepEqual(dry.data.blocked_product_ids, [p.id]); assert.deepEqual(f.current(p.id), before);
  assert.equal((await f.request('/api/conversion-bundles', input)).status, 409); assert.deepEqual(f.current(p.id), before);
  assert.equal((await f.request(`/api/products/${p.id}/image-text`, imageText(p))).status, 409);
});

test('bundle HTTP: multi-product failure never partially applies earlier valid records', async t => {
  const f = await fixture(t), p1 = await f.capture(1), p2 = await f.capture(2);
  const batch = (await f.request('/api/batches', { ids: [p1.id, p2.id] })).data.batch.id;
  const input = result(p1, batch); input.products.push(result(p2, batch).products[0]);
  input.products[1].images[0].sha256 = 'f'.repeat(64);
  const before = f.app.store.snapshot().products;
  assert.equal((await f.request('/api/conversion-bundles', input)).status, 409); assert.deepEqual(f.app.store.snapshot().products, before);
  await assert.rejects(readdir(path.join(f.directory, 'converted')), { code: 'ENOENT' });
});

test('bundle HTTP: clearing OCR records keeps empty hash compatible with fresh batch snapshots', async t => {
  const f = await fixture(t), p = await f.capture();
  await f.request(`/api/products/${p.id}/source-package`, {});
  assert.equal((await f.request(`/api/products/${p.id}/image-text`, imageText(p))).status, 200);
  const empty = imageText(p); empty.records = [];
  assert.equal((await f.request(`/api/products/${p.id}/image-text`, empty)).status, 200); assert.equal(f.current(p.id).imageTextHash, null);
  const batch = (await f.request(`/api/products/${p.id}/source-package`, {})).data.batch_id;
  assert.equal((await f.request('/api/conversion-bundles', result(f.current(p.id), batch))).status, 200);
});

test('bundle HTTP: supplemental OCR requires the actual same-product image bytes and supports empty/local source URL', async t => {
  const f = await fixture(t), p = await f.capture(), bytes = Buffer.concat([png, Buffer.from([1])]), digest = createHash('sha256').update(bytes).digest('hex');
  const supplemental = { schema_version: '1.0', kind: 'product-supplemental', id: p.id, source_hash: p.sourceHash, description: '供应商补充的套件介绍', images: [{ filename: 'supplement.png', content_base64: bytes.toString('base64') }] };
  assert.equal((await f.request(`/api/products/${p.id}/supplemental`, supplemental)).status, 200);
  const current = f.current(p.id), ocr = imageText(current); ocr.records[0].source_url = ''; ocr.records[0].image_sha256 = digest;
  assert.equal((await f.request(`/api/products/${p.id}/image-text`, ocr)).status, 200);
  ocr.records[0].source_url = `/api/products/${p.id}/supplemental-image/${digest}`;
  assert.equal((await f.request(`/api/products/${p.id}/image-text`, ocr)).status, 200);
  assert.equal(f.current(p.id).imageText.records[0].image_sha256, digest);
  const materials = await f.request(`/api/products/${p.id}/materials`);
  assert.equal(materials.data.supplemental.description, supplemental.description);
  const item = materials.data.images.find(image => image.origin === 'supplemental'); assert.equal(item.sha256, digest);
  assert.deepEqual((await f.request(item.local_url)).bytes, bytes);
  ocr.records[0].source_url = ''; ocr.records[0].image_sha256 = 'f'.repeat(64);
  assert.equal((await f.request(`/api/products/${p.id}/image-text`, ocr)).status, 400);
});
