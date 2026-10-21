import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, writeFile, rm, link } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { blankDraft } from '../lib/formats.mjs';
import { prepareConversion, validateConversion, runCli } from '../scripts/codex-handoff.mjs';

function input(count = 1) {
  return {
    schema_version: '1.0', kind: 'codex-input', batch_id: 'test-offline-batch', package_estimation: 'allowed_with_evidence',
    products: Array.from({ length: count }, (_, index) => ({ id: `product-${index + 1}`, source_hash: String(index + 1).repeat(64), suggested_offer_id: `PDD-${index + 1}`, source: { title: '原商品', price: '19.9', images: [`https://images.vendor.com/${index + 1}.jpg`] }, previous_draft: null })),
    output_template: { schema_version: '1.0', kind: 'ozon-conversion', batch_id: 'test-offline-batch', products: [{ id: 'COPY-INPUT-ID', source_hash: 'COPY-INPUT-SOURCE-HASH', draft: blankDraft() }] },
    category_context: {},
  };
}
function completed(source) {
  const result = prepareConversion(source);
  result.products.forEach(({ draft }, index) => Object.assign(draft, { offer_id: `SKU-${index + 1}`, name: 'Органайзер', description: '', price: '499', currency_code: 'RUB', description_category_id: 123, type_id: 456, depth: 200, width: 100, height: 80, weight: 250, missing_fields: [] }));
  return result;
}
const evidence = (kind, value = 250) => ({ kind, value, basis: '产品净重加纸箱与缓冲材料；非实测毛重。', confidence: 'medium', range: { min: 230, max: 300 } });
async function files(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ozon-handoff-helper-test-'));
  t.after(async () => {
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('ozon-handoff-helper-test-'));
    await rm(resolved, { recursive: true, force: true });
  });
  const inputPath = path.join(directory, 'codex-input.json');
  const resultPath = path.join(directory, 'ozon-conversion.json');
  await writeFile(inputPath, '\uFEFF' + JSON.stringify(input()), 'utf8');
  return { directory, inputPath, resultPath };
}

test('offline prepare keeps identities and images but never treats source price or template RUB as confirmed sale data', () => {
  const source = input(2);
  source.products[0].source.images = Array.from({ length: 35 }, (_, i) => `https://images.vendor.com/${i}.jpg`);
  const snapshot = structuredClone(source);
  const prepared = prepareConversion(source);
  assert.equal(prepared.products[0].draft.price, null);
  assert.equal(prepared.products[0].draft.currency_code, '');
  assert.equal(prepared.products[0].draft.images.length, 30);
  assert.deepEqual(prepared.products.map(product => [product.id, product.source_hash, product.draft.offer_id]), source.products.map(product => [product.id, product.source_hash, product.suggested_offer_id]));
  for (const key of ['price', 'currency_code', 'description_category_id', 'type_id', 'depth', 'width', 'height', 'weight']) assert.ok(prepared.products[0].draft.missing_fields.includes(key));
  assert.deepEqual(source, snapshot, 'input object is not mutated');
});

test('offline prepare reuses previous authored content, currency, images and evidence without overwriting it with source data', () => {
  const source = input();
  source.products[0].previous_draft = completed(source).products[0].draft;
  Object.assign(source.products[0].previous_draft, { offer_id: 'EXISTING-SKU', currency_code: 'CNY', images: ['https://cdn.vendor.com/localized.jpg'], parameter_evidence: { weight: evidence('estimated') } });
  const draft = prepareConversion(source).products[0].draft;
  assert.equal(draft.offer_id, 'EXISTING-SKU');
  assert.equal(draft.price, '499');
  assert.equal(draft.currency_code, 'CNY');
  assert.deepEqual(draft.images, ['https://cdn.vendor.com/localized.jpg']);
  assert.equal(draft.parameter_evidence.weight.kind, 'estimated');
  assert.deepEqual(draft.missing_fields, []);
});

test('offline validate accepts business-incomplete handoff and a changed record order while keeping upload pending', () => {
  const source = input(2);
  const result = prepareConversion(source);
  result.products.reverse();
  const checked = validateConversion(source, result);
  assert.equal(checked.importable, true);
  assert.equal(checked.locally_complete, false);
  assert.equal(checked.upload_ready, false);
  assert.ok(checked.products.every(product => product.remaining.some(problem => problem.includes('price'))));
});

test('offline validate rejects wrong batch, missing, duplicate, foreign records and source hashes', () => {
  const source = input(2);
  const good = prepareConversion(source);
  for (const mutate of [
    result => { result.batch_id = 'wrong'; },
    result => { result.products.pop(); },
    result => { result.products[1] = structuredClone(result.products[0]); },
    result => { result.products[0].id = 'foreign'; },
    result => { result.products[0].source_hash = 'f'.repeat(64); },
  ]) {
    const result = structuredClone(good);
    mutate(result);
    assert.throws(() => validateConversion(source, result));
  }
});

test('offline fixed result format rejects missing keys, unknown fields and numeric price', () => {
  const source = input();
  const good = prepareConversion(source);
  for (const mutate of [
    result => { delete result.products[0].draft.currency_code; },
    result => { result.products[0].draft.extra = true; },
    result => { result.products[0].draft.price = 12; },
    result => { result.products[0].draft.weight = -1; },
  ]) {
    const result = structuredClone(good);
    mutate(result);
    assert.throws(() => validateConversion(source, result));
  }
});

test('offline evidence must match draft values, use positive inclusive ranges and contain a basis', () => {
  const source = input();
  const good = completed(source);
  good.products[0].draft.parameter_evidence = { weight: evidence('estimated') };
  assert.equal(validateConversion(source, good).estimated_fields, 1);
  for (const mutate of [
    item => { item.value = 251; },
    item => { item.range.min = 251; },
    item => { item.range.max = 249; },
    item => { item.range.min = 0; },
    item => { item.basis = '   '; },
  ]) {
    const result = structuredClone(good);
    mutate(result.products[0].draft.parameter_evidence.weight);
    assert.throws(() => validateConversion(source, result), /weight/);
  }
});

test('offline batch estimation switch rejects estimated and similar packaging; allows explicit supplier evidence', () => {
  const source = input();
  source.package_estimation = 'measured_or_supplier_only';
  const result = completed(source);
  for (const kind of ['estimated', 'similar_product']) {
    result.products[0].draft.parameter_evidence = { weight: evidence(kind) };
    assert.throws(() => validateConversion(source, result), /只允许实测或供应商/);
  }
  result.products[0].draft.parameter_evidence.weight = evidence('supplier');
  assert.equal(validateConversion(source, result).importable, true);
});

test('offline business validation uses category context and catches duplicate offer IDs without rejecting handoff', () => {
  const source = input(2);
  source.category_context['123:456'] = { attributes: [{ id: 85, name: 'Бренд', dictionary_id: 10, is_required: true }] };
  const result = completed(source);
  result.products[1].draft.offer_id = result.products[0].draft.offer_id;
  const checked = validateConversion(source, result);
  assert.equal(checked.importable, true);
  assert.ok(checked.products.every(product => product.remaining.some(issue => issue.includes('85')) && product.remaining.some(issue => issue.includes('offer_id'))));
});

test('offline CLI accepts BOM, refuses accidental overwrite, and requires explicit --force', async t => {
  const fixture = await files(t);
  const lines = [];
  const emit = line => lines.push(JSON.parse(line));
  assert.equal(await runCli(['prepare', '--input', fixture.inputPath, '--output', fixture.resultPath], emit), 0);
  const first = await readFile(fixture.resultPath, 'utf8');
  assert.equal(await runCli(['prepare', '--input', fixture.inputPath, '--output', fixture.resultPath], emit), 1);
  assert.equal(await readFile(fixture.resultPath, 'utf8'), first);
  assert.match(lines.at(-1).error, /--force/);
  assert.equal(await runCli(['prepare', '--input', fixture.inputPath, '--output', fixture.resultPath, '--force'], emit), 0);
  assert.equal(await runCli(['validate', '--input', fixture.inputPath, '--result', fixture.resultPath], emit), 0);
  assert.equal(lines.at(-1).importable, true);
  assert.equal(lines.at(-1).locally_complete, false);
  assert.ok(!JSON.stringify(lines).includes('https://images.vendor.com'), 'no repeated image URLs in CLI summary');
});

test('offline CLI cannot overwrite the source itself or a hard link even with --force', async t => {
  const fixture = await files(t);
  const original = await readFile(fixture.inputPath, 'utf8');
  const alias = path.join(fixture.directory, 'source-alias.json');
  await link(fixture.inputPath, alias);
  for (const outputPath of [fixture.inputPath, alias]) assert.equal(await runCli(['prepare', '--input', fixture.inputPath, '--output', outputPath, '--force'], () => {}), 1);
  assert.equal(await readFile(fixture.inputPath, 'utf8'), original);
});

test('offline executable CLI gives exit 0 for incomplete content and exit 1 for malformed result JSON', async t => {
  const fixture = await files(t);
  await writeFile(fixture.resultPath, JSON.stringify(prepareConversion(input())), 'utf8');
  const cli = fileURLToPath(new URL('../scripts/codex-handoff.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [cli, 'validate', '--input', fixture.inputPath, '--result', fixture.resultPath], { encoding: 'utf8' });
  const incomplete = run();
  assert.equal(incomplete.status, 0, incomplete.stderr);
  assert.equal(JSON.parse(incomplete.stdout).importable, true);
  await writeFile(fixture.resultPath, '```json\n{}\n```', 'utf8');
  const malformed = run();
  assert.equal(malformed.status, 1, malformed.stderr);
  assert.match(JSON.parse(malformed.stdout).error, /JSON 无法解析/);
});
