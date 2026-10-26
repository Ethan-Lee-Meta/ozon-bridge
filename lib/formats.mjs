export const VERSION = '1.0';
export class InputError extends Error { constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; } }
export function envelope(data, kind) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new InputError('文件必须是 JSON 对象。');
  if (data.schema_version !== VERSION) throw new InputError(`格式版本不支持：需要 schema_version: "${VERSION}"。`);
  if (data.kind !== kind) throw new InputError(`文件类型不匹配：需要 kind: "${kind}"，收到 ${JSON.stringify(data.kind ?? null)}。`);
  if (!Array.isArray(data.products) || !data.products.length || data.products.length > 100) throw new InputError('products 必须包含 1–100 条商品。请分批处理。');
  return data.products;
}
export function selectProducts(state, ids) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) throw new InputError('请选择 1–100 个不同的商品。');
  return ids.map(id => { const p = state.products.find(p => p.id === id); if (!p) throw new InputError(`商品不存在：${id}`, 404); return p; });
}
export const conversionSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: '商品桥 Codex 转换结果 v1.0',
  type: 'object', additionalProperties: false,
  required: ['schema_version', 'kind', 'batch_id', 'products'],
  properties: {
    schema_version: { const: VERSION }, kind: { const: 'ozon-conversion' }, batch_id: { type: 'string' },
    products: { type: 'array', minItems: 1, maxItems: 100, items: {
      type: 'object', additionalProperties: false, required: ['id', 'source_hash', 'draft'],
      properties: { id: { type: 'string' }, source_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' }, draft: { $ref: '#/$defs/draft' } }
    } }
  },
  $defs: { draft: {
    type: 'object', additionalProperties: false,
    required: ['offer_id', 'name', 'description', 'price', 'currency_code', 'description_category_id', 'type_id', 'depth', 'width', 'height', 'dimension_unit', 'weight', 'weight_unit', 'images', 'attributes', 'missing_fields'],
    properties: {
      offer_id: { type: 'string', maxLength: 50 }, name: { type: 'string', maxLength: 500 }, description: { type: 'string', maxLength: 20000 },
      price: { type: ['string', 'null'] }, currency_code: { type: 'string' }, vat: { type: 'string' }, barcode: { type: 'string' }, description_category_id: { type: ['integer', 'null'] }, type_id: { type: ['integer', 'null'] },
      depth: { type: ['number', 'null'] }, width: { type: ['number', 'null'] }, height: { type: ['number', 'null'] }, dimension_unit: { enum: ['mm', 'cm', 'in'] },
      weight: { type: ['number', 'null'] }, weight_unit: { enum: ['g', 'kg', 'lb'] },
      images: { type: 'array', maxItems: 30, items: { type: 'string' } },
      parameter_evidence: { type: 'object', additionalProperties: false, properties: Object.fromEntries(['depth', 'width', 'height', 'weight'].map(key => [key, { type: 'object', additionalProperties: false, required: ['kind', 'value', 'basis', 'confidence'], properties: {
        kind: { enum: ['measured', 'supplier', 'similar_product', 'estimated'] }, value: { type: 'number', minimum: 0 }, basis: { type: 'string', maxLength: 1200 }, confidence: { enum: ['low', 'medium', 'high'] }, source_urls: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 2048 } }, range: { type: 'object', additionalProperties: false, required: ['min', 'max'], properties: { min: { type: 'number', minimum: 0 }, max: { type: 'number', minimum: 0 } } }
      } }])) },
      attributes: { type: 'array', maxItems: 500, items: { type: 'object', additionalProperties: false, required: ['id', 'values'], properties: {
        id: { type: 'integer', minimum: 1 }, complex_id: { type: 'integer', minimum: 0 }, values: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false, properties: { dictionary_value_id: { type: 'integer', minimum: 0 }, value: { type: ['string', 'number', 'boolean'] } } } }
      } } }, missing_fields: { type: 'array', maxItems: 100, items: { type: 'string' } }
    }
  } }
};
export const sourceSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', title: '商品桥采集格式 v1.0', type: 'object', additionalProperties: false,
  required: ['schema_version', 'kind', 'products'], properties: {
    schema_version: { const: VERSION }, kind: { const: 'pdd-source' },
    products: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', required: ['url', 'title'], additionalProperties: false, properties: {
      url: { type: 'string' }, title: { type: 'string', maxLength: 300 }, description: { type: 'string', maxLength: 12000 },
      images: { type: 'array', maxItems: 40, items: { type: 'string' } }, specs: { type: 'array', maxItems: 80, items: { type: 'string' } },
      variant_groups: { type: 'array', maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['name','values'], properties: { name: { type: 'string', minLength: 1, maxLength: 40 }, values: { type: 'array', minItems: 1, maxItems: 36, items: { type: 'object', additionalProperties: false, required: ['label'], properties: { label: { type: 'string', minLength: 1, maxLength: 100 }, image: { type: 'string', maxLength: 2048 } } } } } } },
      sku_combinations: {"type":"array","maxItems":1000,"items":{"type":"object","additionalProperties":false,"required":["selection"],"properties":{"selection":{"type":"array","minItems":1,"maxItems":8,"items":{"type":"object","additionalProperties":false,"required":["name","value"],"properties":{"name":{"type":"string","minLength":1,"maxLength":40},"value":{"type":"string","minLength":1,"maxLength":100}}}},"source_sku_id":{"type":"string","pattern":"^\\d{1,50}$"},"image":{"type":"string","maxLength":2048},"price_evidence":{"type":"object","additionalProperties":false,"required":["field","raw"],"properties":{"field":{"enum":["group_price","normal_price","sku_price"]},"raw":{"type":"string","maxLength":30}}},"stock_evidence":{"type":"object","additionalProperties":false,"required":["field","raw"],"properties":{"field":{"const":"quantity"},"raw":{"type":"integer","minimum":0}}}}}},
      selected_variant: { type: 'array', maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['name','value'], properties: { name: { type: 'string', minLength: 1, maxLength: 40 }, value: { type: 'string', minLength: 1, maxLength: 100 } } } },
      ozon_variant: {"type":"object","additionalProperties":false,"required":["axis","axis_label","value","family_key","notes"],"properties":{"axis":{"enum":["volume","color","size","quantity","model","custom","weight","scent","diameter","memory","cover","pattern"]},"axis_label":{"type":"string","minLength":1,"maxLength":40},"value":{"type":"string","minLength":1,"maxLength":100},"family_key":{"type":"string","pattern":"^PDD-[A-Z0-9-]{1,60}$"},"notes":{"type":"string","maxLength":500},"attribute_id":{"type":"integer","minimum":1}}},
      price: { type: 'string' }, capturedAt: { type: 'string' }, warnings: { type: 'array', items: { type: 'string' } }
    } } }
  }
};
const DRAFT_FIELDS = new Set(Object.keys(conversionSchema.$defs.draft.properties));
export function checkDraftShape(draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new InputError('draft 必须是对象。');
  for (const key of Object.keys(draft)) if (!DRAFT_FIELDS.has(key)) throw new InputError(`未知的 draft 字段：${key}。请使用软件提供的固定格式。`);
  for (const key of ['offer_id', 'name', 'description', 'currency_code', 'dimension_unit', 'weight_unit', 'vat', 'barcode']) if (draft[key] !== undefined && typeof draft[key] !== 'string') throw new InputError(`${key} 必须是字符串。`);
  if (draft.name?.length > 500 || draft.description?.length > 20000 || draft.offer_id?.length > 50) throw new InputError('标题、描述或 offer_id 超出格式长度。');
  for (const key of ['description_category_id', 'type_id', 'depth', 'width', 'height', 'weight']) if (draft[key] !== undefined && draft[key] !== null && (!Number.isFinite(draft[key]) || draft[key] <= 0)) throw new InputError(`${key} 必须是正数或 null。`);
  for (const key of ['description_category_id', 'type_id']) if (draft[key] != null && !Number.isSafeInteger(draft[key])) throw new InputError(`${key} 必须是整数或 null。`);
  if (draft.price !== undefined && draft.price !== null && typeof draft.price !== 'string') throw new InputError('price 必须是十进制字符串或 null。');
  for (const key of ['images', 'attributes', 'missing_fields']) if (draft[key] !== undefined && !Array.isArray(draft[key])) throw new InputError(`${key} 必须是数组。`);
  if (draft.parameter_evidence !== undefined) validateSchema(draft.parameter_evidence, conversionSchema.$defs.draft.properties.parameter_evidence);
  if (draft.images?.some(v => typeof v !== 'string') || draft.missing_fields?.some(v => typeof v !== 'string')) throw new InputError('images 和 missing_fields 只能包含字符串。');
  if ((draft.images?.length || 0) > 30 || (draft.attributes?.length || 0) > 500 || (draft.missing_fields?.length || 0) > 100) throw new InputError('图片、属性或待补充字段过多。');
  for (const attribute of draft.attributes || []) {
    if (!attribute || !Number.isSafeInteger(attribute.id) || attribute.id <= 0 || !Array.isArray(attribute.values) || attribute.values.length === 0 || attribute.values.length > 100) throw new InputError('每条 attributes 需要正整数 id 和非空 values。');
    if (Object.keys(attribute).some(k => !['id', 'complex_id', 'values'].includes(k))) throw new InputError('存在未知属性结构字段。');
    if (attribute.complex_id !== undefined && (!Number.isSafeInteger(attribute.complex_id) || attribute.complex_id < 0)) throw new InputError('complex_id 必须是非负整数。');
    for (const value of attribute.values) {
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['dictionary_value_id', 'value'].includes(k))) throw new InputError('属性值格式错误。');
      if (value.dictionary_value_id !== undefined && (!Number.isSafeInteger(value.dictionary_value_id) || value.dictionary_value_id < 0)) throw new InputError('dictionary_value_id 必须是非负整数。');
      if (value.value !== undefined && !['string', 'number', 'boolean'].includes(typeof value.value)) throw new InputError('属性 value 必须为字符串、数字或布尔值。');
    }
  }
  return structuredClone(draft);
}
export function sourceTemplate() {
  return { schema_version: VERSION, kind: 'pdd-source', products: [{ url: 'https://mobile.yangkeduo.com/goods.html?goods_id=123456789', title: '请替换为实际商品标题', description: '请替换为采集的商品说明', images: [], specs: [], price: '', warnings: ['这是格式模板，不是真实商品数据；请替换全部内容。'] }] };
}
export function blankDraft(id = 'YOUR-PRODUCT-ID') {
  return { offer_id: `PDD-${id.slice(0, 12)}`, name: '', description: '', price: null, currency_code: 'RUB', description_category_id: null, type_id: null, depth: null, width: null, height: null, dimension_unit: 'mm', weight: null, weight_unit: 'g', images: [], attributes: [], parameter_evidence: {}, missing_fields: ['price', 'description_category_id', 'type_id', 'depth', 'width', 'height', 'weight', 'category_required_attributes'] };
}

// Implements the small, explicitly supported JSON Schema vocabulary above.
// Exported file contracts and runtime checks share one source of truth.
export function validateSchema(value, schema, root = schema, at = '$') {
  if (schema.$ref) {
    const target = schema.$ref.split('/').slice(1).reduce((node, key) => node?.[key], root);
    if (!target) throw new Error('Invalid internal schema reference');
    return validateSchema(value, target, root, at);
  }
  const fail = message => { throw new InputError(`${at}: ${message}`); };
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' && Number.isInteger(value) ? 'integer' : typeof value;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (schema.type && !types.some(type => type === actual || type === 'number' && actual === 'integer')) fail(`格式应为 ${types.join(' 或 ')}。`);
  if ('const' in schema && value !== schema.const) fail(`固定值应为 ${JSON.stringify(schema.const)}。`);
  if (schema.enum && !schema.enum.includes(value)) fail(`只能使用 ${schema.enum.join('、')}。`);
  if (typeof value === 'string') {
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail(`文本不能超过 ${schema.maxLength} 个字符。`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) fail('文本不符合格式。请保留原批次中的值。');
  }
  if (typeof value === 'number' && (!Number.isFinite(value) || schema.minimum !== undefined && value < schema.minimum)) fail('数字无效或低于允许范围。');
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems || schema.maxItems !== undefined && value.length > schema.maxItems) fail(`数组数量应为 ${schema.minItems ?? 0}–${schema.maxItems ?? '不限'}。`);
    if (schema.items) value.forEach((entry, index) => validateSchema(entry, schema.items, root, `${at}[${index}]`));
  } else if (value !== null && typeof value === 'object') {
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) fail(`缺少必填格式字段 ${key}。缺失的商品参数应保留字段并填 null。`);
    for (const [key, entry] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties || {}, key)) { if (schema.additionalProperties === false) fail(`未知字段 ${key}。`); }
      else validateSchema(entry, schema.properties[key], root, `${at}.${key}`);
    }
  }
  return value;
}
