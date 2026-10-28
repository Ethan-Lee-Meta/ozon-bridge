// All transport tests in this file use local mocks. No Ozon request is made.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  requestOzon, getCategoryTree, getAttributes, getAttributeValues, searchAttributeValues, getWarehouses,
  importProducts, getImportInfo, testConnection, validateDraft, isPublicImageUrl,
} from '../lib/ozon.mjs';

const credentials = { clientId: '123456', apiKey: 'mock-key-DO-NOT-PRINT' };
const metadata = [
  { id: 4191, name: 'Аннотация', is_required: false, dictionary_id: 0, is_collection: false },
  { id: 100, name: 'Материал', is_required: true, dictionary_id: 20, is_collection: false },
  { id: 101, name: 'Количество', is_required: true, dictionary_id: 0, is_collection: false },
];
const draft = () => ({
  offer_id: 'BRIDGE-001', name: 'Контейнер для хранения', description: 'Прозрачный контейнер для хранения.',
  price: '499.90', currency_code: 'RUB', description_category_id: 123, type_id: 456,
  depth: 200, width: 100, height: 80, dimension_unit: 'mm', weight: 250, weight_unit: 'g',
  images: ['https://images.vendor.com/product-001.jpg'],
  attributes: [{ id: 100, values: [{ dictionary_value_id: 888, value: 'Пластик' }] }, { id: 101, values: [{ value: 0 }] }],
  missing_fields: [],
});
const response = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(payload) });
const mocked = (payload, status = 200) => ({ fetchImpl: async () => response(payload, status) });

test('MOCK: fixed origin, POST headers, JSON body and redirects disabled', async () => {
  let call;
  const result = await requestOzon('/v1/description-category/tree', { language: 'RU' }, credentials, {
    fetchImpl: async (...args) => { call = args; return response({ result: [] }); },
  });
  assert.deepEqual(result, { result: [] });
  assert.equal(call[0], 'https://api-seller.ozon.ru/v1/description-category/tree');
  assert.equal(call[1].method, 'POST');
  assert.equal(call[1].headers['Api-Key'], credentials.apiKey);
  assert.equal(call[1].redirect, 'error');
  assert.deepEqual(JSON.parse(call[1].body), { language: 'RU' });
});

test('MOCK: arbitrary endpoints and URL injection are blocked before network', async () => {
  for (const path of ['https://evil.test/v3/product/import', '//evil.test', '/v1/product/import/stocks', '/v3/product/import?url=evil', '/v3/../product/import']) {
    await assert.rejects(requestOzon(path, {}, credentials, { fetchImpl: () => assert.fail('network must not run') }), { code: 'ENDPOINT_NOT_ALLOWED' });
  }
});

test('MOCK: malformed credentials do not trigger network and are never echoed', async () => {
  for (const input of [undefined, {}, { clientId: 'x', apiKey: credentials.apiKey }, { clientId: '123', apiKey: '' }, { clientId: '123', apiKey: 'key\r\nInjected: yes' }, { clientId: ['123'], apiKey: credentials.apiKey }, { clientId: '123', apiKey: { value: credentials.apiKey } }]) {
    await assert.rejects(requestOzon('/v1/description-category/tree', {}, input, { fetchImpl: () => assert.fail('network must not run') }), error => {
      assert.ok(['CREDENTIALS_REQUIRED', 'INVALID_CREDENTIALS'].includes(error.code));
      assert.ok(!error.message.includes(credentials.apiKey));
      assert.ok(!error.message.includes('Injected'));
      return true;
    });
  }
});

test('MOCK: error body cannot expose credentials', async () => {
  await assert.rejects(requestOzon('/v1/description-category/tree', {}, credentials, mocked({ message: `failed ${credentials.clientId} Api-Key=${credentials.apiKey}` }, 403)), error => {
    assert.equal(error.code, 'AUTHORIZATION_FAILED');
    assert.ok(!error.message.includes(credentials.apiKey));
    assert.ok(!error.message.includes(credentials.clientId));
    assert.equal(error.status, 403);
    return true;
  });
});

test('MOCK: non-JSON authorization rejection has safe known outcome', async () => {
  await assert.rejects(requestOzon('/v3/product/import', {}, credentials, { fetchImpl: async () => ({ ok: false, status: 401, text: async () => `<html>${credentials.apiKey}</html>` }) }), error => {
    assert.equal(error.code, 'AUTHORIZATION_FAILED');
    assert.equal(error.ambiguous, false);
    assert.ok(!error.message.includes(credentials.apiKey));
    return true;
  });
});

test('MOCK: read timeouts are bounded even when fetch ignores AbortSignal', async () => {
  await assert.rejects(requestOzon('/v1/description-category/tree', {}, credentials, { timeoutMs: 10, fetchImpl: () => new Promise(() => {}) }), error => {
    assert.equal(error.code, 'TIMEOUT');
    assert.equal(error.retryable, true);
    assert.equal(error.ambiguous, false);
    return true;
  });
});

test('MOCK: write timeout is ambiguous and performs exactly one attempt', async () => {
  let calls = 0;
  await assert.rejects(requestOzon('/v3/product/import', {}, credentials, { timeoutMs: 10, fetchImpl: () => { calls++; return new Promise(() => {}); } }), error => {
    assert.equal(error.code, 'REQUEST_OUTCOME_UNKNOWN');
    assert.equal(error.ambiguous, true);
    assert.equal(error.retryable, false);
    assert.match(error.message, /勿直接重复提交/);
    return true;
  });
  assert.equal(calls, 1);
});

test('MOCK: response body consumption is also covered by deadline', async () => {
  await assert.rejects(requestOzon('/v3/product/import', {}, credentials, { timeoutMs: 10, fetchImpl: async () => ({ ok: true, status: 200, text: () => new Promise(() => {}) }) }), { code: 'REQUEST_OUTCOME_UNKNOWN' });
});

test('MOCK: write network failures, 5xx and malformed success are never retried', async () => {
  for (const fetchImpl of [
    async () => { throw new Error(`headers: ${credentials.apiKey}`); },
    async () => response({ message: credentials.apiKey }, 502),
    async () => ({ ok: true, status: 200, text: async () => 'bad json' }),
  ]) {
    let calls = 0;
    await assert.rejects(requestOzon('/v3/product/import', {}, credentials, { fetchImpl: (...args) => { calls++; return fetchImpl(...args); } }), error => {
      assert.equal(error.code, 'REQUEST_OUTCOME_UNKNOWN');
      assert.ok(!error.message.includes(credentials.apiKey));
      assert.equal(error.retryable, false);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('MOCK: 429 on reads is retryable but adapter still attempts only once', async () => {
  let calls = 0;
  await assert.rejects(requestOzon('/v1/description-category/tree', {}, credentials, { fetchImpl: async () => { calls++; return response({ message: 'Rate limit' }, 429); } }), error => error.retryable === true && error.status === 429);
  assert.equal(calls, 1);
});

test('MOCK: category wrappers and connection retain exact response contract', async () => {
  const payload = { result: [{ description_category_id: 123, category_name: 'Дом', children: [] }] };
  assert.deepEqual(await getCategoryTree(credentials, mocked(payload)), payload);
  const connection = await testConnection(credentials, mocked(payload));
  assert.equal(connection.ok, true);
  assert.equal(connection.categoryCount, 1);
  assert.match(connection.message, /上传权限需由实际提交验证/);
  const attrs = await getAttributes(credentials, { description_category_id: '123', type_id: 456, evil: 'ignored' }, {
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).pathname, '/v1/description-category/attribute');
      assert.deepEqual(JSON.parse(init.body), { description_category_id: 123, type_id: 456, language: 'RU' });
      return response({ result: metadata });
    },
  });
  assert.deepEqual(attrs.result, metadata);
});

test('MOCK: malformed category result is rejected', async () => {
  for (const payload of [{}, { result: {} }, { result: null }, { code: 0, message: 'unexpected' }]) {
    await assert.rejects(getCategoryTree(credentials, mocked(payload)), { code: 'INVALID_RESPONSE' });
  }
});

test('MOCK: dictionary requests have fixed fields and validated pagination', async () => {
  const body = { description_category_id: 123, type_id: 456, attribute_id: 100, last_value_id: 987, limit: 20, ignored: true };
  await getAttributeValues(credentials, body, {
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).pathname, '/v1/description-category/attribute/values');
      assert.deepEqual(JSON.parse(init.body), { description_category_id: 123, type_id: 456, attribute_id: 100, language: 'RU', last_value_id: 987, limit: 20 });
      return response({ result: [{ id: 888, value: 'Пластик' }], has_next: true });
    },
  });
  for (const patch of [{ attribute_id: 0 }, { last_value_id: -1 }, { limit: 0 }, { limit: 2001 }, { type_id: false }]) {
    await assert.rejects(getAttributeValues(credentials, { ...body, ...patch }, { fetchImpl: () => assert.fail('network must not run') }), { code: 'INVALID_REQUEST' });
  }
});

test('draft: produces strict API item and maps description using live metadata', () => {
  const input = { ...draft(), images360: ['https://evil.test'], premium_price: '1', stock: 99, source_url: 'https://pinduoduo.com', internal: 'excluded' };
  const result = validateDraft(input, { requiredAttributes: metadata });
  assert.equal(result.valid, true, result.errors.join('\n'));
  assert.equal(result.item.description, undefined);
  assert.equal(result.item.images360, undefined);
  assert.equal(result.item.premium_price, undefined);
  assert.equal(result.item.stock, undefined);
  assert.equal(result.item.source_url, undefined);
  assert.equal(result.item.internal, undefined);
  assert.deepEqual(result.item.attributes.find(a => a.id === 4191), { id: 4191, complex_id: 0, values: [{ value: input.description }] });
  assert.deepEqual(input.attributes, draft().attributes, 'input is not mutated');
});

test('draft: missing metadata is explicit and description is never dropped silently', () => {
  const result = validateDraft(draft());
  assert.equal(result.valid, false);
  assert.ok(result.warnings.some(message => message.includes('实时类目属性')));
  assert.ok(result.errors.some(message => message.includes('描述属性')));
  const empty = validateDraft(draft(), { requiredAttributes: [] });
  assert.equal(empty.valid, false);
});

test('draft: description conflicts with explicit attribute are rejected', () => {
  const input = draft();
  input.attributes.push({ id: 4191, values: [{ value: 'Другой текст' }] });
  const result = validateDraft(input, { requiredAttributes: metadata });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(message => message.includes('不一致')));
});

test('draft: description can use a named category attribute without assuming 4191', () => {
  const result = validateDraft(draft(), { requiredAttributes: [{ id: 900, name: 'Описание товара' }, ...metadata.filter(a => a.id !== 4191)] });
  assert.equal(result.valid, true, result.errors.join('\n'));
  assert.ok(result.item.attributes.some(a => a.id === 900));
});

test('draft: required zero and false values remain valid strings', () => {
  for (const value of [0, false]) {
    const input = draft();
    input.attributes[1].values[0].value = value;
    const result = validateDraft(input, { requiredAttributes: metadata });
    assert.equal(result.valid, true, result.errors.join('\n'));
    assert.equal(result.item.attributes.find(a => a.id === 101).values[0].value, String(value));
  }
});

test('draft: missing required attributes and empty values fail', () => {
  for (const attributes of [[], [{ id: 100, values: [] }], [{ id: 100, values: [{}] }], [{ id: 101, values: [{ value: '' }] }]]) {
    const result = validateDraft({ ...draft(), attributes }, { requiredAttributes: metadata });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some(message => message.includes('必填属性')));
  }
});

test('draft: dictionary attributes require positive integer dictionary IDs', () => {
  for (const value of [{ value: 'Пластик' }, { dictionary_value_id: 0 }, { dictionary_value_id: -3 }, { dictionary_value_id: 1.5 }, { dictionary_value_id: true }, { dictionary_value_id: [123] }]) {
    const input = draft();
    input.attributes[0].values = [value];
    assert.equal(validateDraft(input, { requiredAttributes: metadata }).valid, false);
  }
});

test('draft: zero dictionary sentinel is omitted for free text, but never satisfies a required dictionary attribute', () => {
  const input = draft();
  input.attributes.find(a => a.id === 101).values = [{ dictionary_value_id: 0, value: 'Подтвержденный текст' }];
  const checked = validateDraft(input, { requiredAttributes: metadata });
  assert.equal(checked.valid, true, checked.errors.join(';'));
  assert.deepEqual(checked.item.attributes.find(a => a.id === 101).values, [{ value: 'Подтвержденный текст' }]);
  input.attributes[0].values = [{ dictionary_value_id: 0, value: 'Пластик' }];
  assert.equal(validateDraft(input, { requiredAttributes: metadata }).valid, false);
});

test('draft: unknown, duplicate and multiple non-collection attributes fail', () => {
  for (const extra of [
    { id: 999, values: [{ value: 'unknown' }] },
    { id: 100, values: [{ dictionary_value_id: 889 }] },
    { id: 101, complex_id: -1, values: [{ value: 'bad' }] },
  ]) {
    const input = draft(); input.attributes.push(extra);
    assert.equal(validateDraft(input, { requiredAttributes: metadata }).valid, false);
  }
  const input = draft(); input.attributes[0].values.push({ dictionary_value_id: 889 });
  assert.equal(validateDraft(input, { requiredAttributes: metadata }).valid, false);
});

test('draft: positive package dimensions and weight are mandatory', () => {
  for (const key of ['depth', 'width', 'height', 'weight']) {
    for (const value of [undefined, null, '', 0, -1, false, [], [100], 'NaN', Infinity]) {
      const result = validateDraft({ ...draft(), [key]: value }, { requiredAttributes: metadata });
      assert.equal(result.valid, false, `${key} ${String(value)} must fail`);
      assert.ok(result.errors.some(message => message.startsWith(key)));
    }
  }
  for (const patch of [{ dimension_unit: 'm' }, { weight_unit: 'ton' }]) assert.equal(validateDraft({ ...draft(), ...patch }, { requiredAttributes: metadata }).valid, false);
});

test('draft: supported package estimates retain warnings while evidence stays out of Ozon payload', () => {
  const input = draft();
  input.parameter_evidence = { weight: { kind: 'estimated', value: 250, basis: '同款净重加上纸箱缓冲材料。', confidence: 'medium', range: { min: 200, max: 300 }, source_urls: ['https://supplier.example.com/product'] } };
  const result = validateDraft(input, { requiredAttributes: metadata, allowEstimates: true });
  assert.equal(result.valid, true, result.errors.join(';'));
  assert.ok(result.warnings.some(v => v.includes('估算参数 weight=250')));
  assert.equal(result.item.parameter_evidence, undefined);
  assert.equal(result.item.weight, 250);
  assert.equal(validateDraft(input, { requiredAttributes: metadata, allowEstimates: false }).valid, false);
});

test('draft: mismatched estimate values, invalid ranges and incomplete evidence cannot pass', () => {
  for (const evidence of [{ kind: 'estimated', value: 999, basis: 'test', confidence: 'medium' }, { kind: 'estimated', value: 250, basis: 'test', confidence: 'medium', range: { min: 300, max: 400 } }, { kind: 'estimated', value: 250, basis: 123, confidence: 'medium' }]) {
    assert.equal(validateDraft({ ...draft(), parameter_evidence: { weight: evidence } }, { requiredAttributes: metadata }).valid, false);
  }
});

test('draft: price, currency, IDs and stable offer must be explicit', () => {
  for (const patch of [{ price: '1,000' }, { price: 0 }, { price: '-2' }, { price: '1.001' }, { currency_code: '' }, { currency_code: 'JPY' }, { offer_id: '' }, { offer_id: 'x'.repeat(51) }, { description_category_id: false }, { type_id: [456] }]) {
    assert.equal(validateDraft({ ...draft(), ...patch }, { requiredAttributes: metadata }).valid, false, JSON.stringify(patch));
  }
  assert.equal(validateDraft({ ...draft(), currency_code: 'cny' }, { requiredAttributes: metadata }).item.currency_code, 'CNY');
});

test('draft: local, private, IP, credentialed and non-HTTPS image URLs are rejected', () => {
  const invalid = [
    'file:///C:/photo.jpg', 'http://cdn.vendor.com/a.jpg', '/assets/a.jpg', 'data:image/png;base64,a',
    'https://localhost/a.jpg', 'https://a.localhost/a.jpg', 'https://host.local/a.jpg', 'https://host.internal/a.jpg',
    'https://127.0.0.1/a.jpg', 'https://192.168.1.1/a.jpg', 'https://8.8.8.8/a.jpg', 'https://[::1]/a.jpg',
    'https://0x7f000001/a.jpg', 'https://2130706433/a.jpg', 'https://user:pass@cdn.vendor.com/a.jpg',
    'https://cdn.vendor.com:8443/a.jpg', 'https://foo/a.jpg', 'https://cdn.vendor.com/a b.jpg',
  ];
  for (const url of invalid) {
    assert.equal(isPublicImageUrl(url), false, url);
    assert.equal(validateDraft({ ...draft(), images: [url] }, { requiredAttributes: metadata }).valid, false, url);
  }
  assert.equal(isPublicImageUrl('https://cdn.vendor.com/a.jpg?signature=abc%2B123'), true);
});

test('draft: missing, duplicate images, outstanding fields and sample mode block submission', () => {
  for (const patch of [{ images: [] }, { images: [draft().images[0], draft().images[0]] }, { missing_fields: ['包装重量'] }, { attributes: {} }, { missing_fields: 'oops' }]) {
    assert.equal(validateDraft({ ...draft(), ...patch }, { requiredAttributes: metadata }).valid, false);
  }
  assert.equal(validateDraft(draft(), { requiredAttributes: metadata, sample: true }).valid, false);
});

test('MOCK: import returns acceptance task ID only, and payload excludes app/deprecated fields', async () => {
  const item = validateDraft(draft(), { requiredAttributes: metadata }).item;
  const payload = { result: { task_id: 81234 } };
  const result = await importProducts(credentials, [{ ...item, images360: ['old'], internal: true }], {
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api-seller.ozon.ru/v3/product/import');
      const body = JSON.parse(init.body);
      assert.deepEqual(body, { items: [item] });
      assert.equal(body.items[0].images360, undefined);
      assert.equal(body.items[0].internal, undefined);
      return response(payload);
    },
  });
  assert.deepEqual(result, payload);
  assert.equal(result.published, undefined);
});

test('MOCK: import empty/oversize/duplicate/invalid batches fail before network', async () => {
  const item = validateDraft(draft(), { requiredAttributes: metadata }).item;
  for (const items of [[], Array.from({ length: 101 }, (_, n) => ({ ...item, offer_id: `SKU-${n}` })), [item, item], [{ ...item, weight: 0 }]]) {
    await assert.rejects(importProducts(credentials, items, { fetchImpl: () => assert.fail('network must not run') }), { code: 'INVALID_REQUEST' });
  }
});

test('MOCK: unexpected import success is ambiguous and requires reconciliation', async () => {
  const item = validateDraft(draft(), { requiredAttributes: metadata }).item;
  for (const payload of [{}, { result: {} }, { result: { task_id: 0 } }, { result: { task_id: 'bad' } }]) {
    await assert.rejects(importProducts(credentials, [item], mocked(payload)), { code: 'REQUEST_OUTCOME_UNKNOWN', ambiguous: true, retryable: false });
  }
});

test('MOCK: import info preserves per-item statuses and errors without claiming sale availability', async () => {
  const payload = { result: { items: [
    { offer_id: 'A', status: 'imported', product_id: 123, errors: [] },
    { offer_id: 'B', status: 'failed', errors: [{ code: 'INVALID_ATTRIBUTE', message: 'Check value' }] },
    { offer_id: 'C', status: 'skipped', errors: [] },
  ] } };
  const result = await getImportInfo(credentials, '81234', {
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).pathname, '/v1/product/import/info');
      assert.deepEqual(JSON.parse(init.body), { task_id: 81234 });
      return response(payload);
    },
  });
  assert.deepEqual(result, payload);
  assert.equal(result.published, undefined);
  await assert.rejects(getImportInfo(credentials, 0, mocked(payload)), { code: 'INVALID_REQUEST' });
  await assert.rejects(getImportInfo(credentials, 81234, mocked({ result: {} })), { code: 'INVALID_RESPONSE' });
});

test('draft: more than 15 images produces a Seller API compatibility warning', () => {
  const input={...draft(),images:Array.from({length:16},(_,i)=>`https://images.vendor.com/photo-${i}.jpg`)};
  const checked=validateDraft(input,{requiredAttributes:metadata});
  assert.ok(checked.warnings.some(w=>w.includes('超过15张发布图片')));
});


test('MOCK: current warehouse v2 and bounded dictionary search never use the retired warehouse route',async()=>{
  const calls=[];const options={fetchImpl:async(url,init)=>{calls.push({route:new URL(url).pathname,body:JSON.parse(init.body)});return response({result:[]});}};
  await getWarehouses(credentials,options);
  await searchAttributeValues(credentials,{description_category_id:123,type_id:456,attribute_id:85,value:'Нет бренда'},options);
  assert.equal(calls[0].route,'/v2/warehouse/list');assert.deepEqual(calls[0].body,{limit:100,offset:0});
  assert.equal(calls[1].route,'/v1/description-category/attribute/values/search');assert.equal(calls[1].body.value,'Нет бренда');
  await assert.rejects(searchAttributeValues(credentials,{description_category_id:123,type_id:456,attribute_id:85,value:'x'},options),/搜索/);
  assert.equal(calls.length,2);
});
