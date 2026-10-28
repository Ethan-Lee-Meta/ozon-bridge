import { isIP } from 'node:net';

// The application deliberately supports only these Seller API operations.
// No credentials can be sent to a URL supplied by a browser or a draft.
export const OZON_ORIGIN = 'https://api-seller.ozon.ru';
const ALLOWED_PATHS = new Set([
  '/v1/description-category/tree',
  '/v1/description-category/attribute',
  '/v1/description-category/attribute/values',
  '/v1/description-category/attribute/values/search',
  '/v3/product/import',
  '/v1/product/import/info',
  '/v3/product/info/list',
  '/v2/warehouse/list',
  '/v2/products/stocks',
]);
const WRITE_PATHS = new Set(['/v3/product/import', '/v2/products/stocks']);
const CURRENCIES = new Set(['RUB', 'USD', 'EUR', 'CNY', 'BYN', 'KZT']);
const DIMENSION_UNITS = new Set(['mm', 'cm', 'in']);
const WEIGHT_UNITS = new Set(['g', 'kg', 'lb']);

export class OzonApiError extends Error {
  constructor(message, { code = 'OZON_ERROR', status = 0, ambiguous = false, retryable = false } = {}) {
    super(message);
    this.name = 'OzonApiError';
    this.code = code;
    this.status = status;
    this.ambiguous = ambiguous;
    this.retryable = retryable;
  }
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positiveId = value => (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
const positiveNumber = value => (typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()))) && Number.isFinite(Number(value)) && Number(value) > 0;
const hasValue = value => value !== undefined && value !== null && !(typeof value === 'string' && !value.trim());

function credentialsFor(credentials) {
  if (!object(credentials)) throw new OzonApiError('请先设置 Ozon Client-Id 和 Api-Key。', { code: 'CREDENTIALS_REQUIRED' });
  if (!['string', 'number'].includes(typeof credentials.clientId) || typeof credentials.apiKey !== 'string') throw new OzonApiError('Ozon 凭据格式不正确。', { code: 'INVALID_CREDENTIALS' });
  const clientId = String(credentials.clientId).trim();
  const apiKey = credentials.apiKey.trim();
  if (!/^\d+$/.test(clientId) || clientId.length > 40 || !apiKey || apiKey.length > 512 || /[\r\n\x00-\x1f\x7f]/.test(apiKey)) {
    throw new OzonApiError('Ozon 凭据格式不正确：Client-Id 应为数字，Api-Key 不能为空且不能含控制字符。', { code: 'INVALID_CREDENTIALS' });
  }
  return { clientId, apiKey };
}

function redact(message, credentials) {
  let text = String(message ?? 'Ozon 返回错误。');
  // Remote services and mocked transports may echo request headers in errors.
  for (const secret of [credentials.apiKey, credentials.clientId].filter(Boolean).sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join('[已隐藏]');
  }
  return text.replace(/(api[-_ ]?key\s*[:=]\s*)[^\s,;]+/gi, '$1[已隐藏]').slice(0, 700);
}

function outcomeError(path, code, status = 0, detail = '') {
  const ambiguous = WRITE_PATHS.has(path);
  if (ambiguous) {
    return new OzonApiError(`提交结果不确定，请先核对 Ozon 后台或导入任务状态，勿直接重复提交。${detail}`, {
      code: 'REQUEST_OUTCOME_UNKNOWN', status, ambiguous: true, retryable: false,
    });
  }
  return new OzonApiError(code === 'TIMEOUT' ? 'Ozon 请求超时，请稍后重试。' : `无法取得有效的 Ozon 响应。${detail}`, {
    code, status, retryable: code === 'TIMEOUT' || code === 'NETWORK_ERROR' || status >= 500,
  });
}

/** POST to a fixed origin. Performs exactly one attempt; never blindly retries imports. */
export async function requestOzon(path, body, credentials, options = {}) {
  if (!ALLOWED_PATHS.has(path)) throw new OzonApiError('不支持此 Ozon API 操作。', { code: 'ENDPOINT_NOT_ALLOWED' });
  if (!object(body)) throw new OzonApiError('Ozon 请求正文必须是 JSON 对象。', { code: 'INVALID_REQUEST' });
  const safeCredentials = credentialsFor(credentials);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new OzonApiError('当前 Node.js 不支持 fetch，请使用 Node.js 20 或更新版本。', { code: 'FETCH_UNAVAILABLE' });
  const timeoutMs = options.timeoutMs ?? 20000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new OzonApiError('请求超时时间必须介于 1 与 120000 毫秒。', { code: 'INVALID_REQUEST' });
  let encoded;
  try { encoded = JSON.stringify(body); } catch { throw new OzonApiError('Ozon 请求无法编码为 JSON。', { code: 'INVALID_REQUEST' }); }
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(outcomeError(path, 'TIMEOUT'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        let response;
        try {
          response = await fetchImpl(OZON_ORIGIN + path, {
            method: 'POST',
            headers: { 'Client-Id': safeCredentials.clientId, 'Api-Key': safeCredentials.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
            body: encoded,
            signal: controller.signal,
            redirect: 'error',
          });
        } catch {
          throw outcomeError(path, controller.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR');
        }
        let payload;
        try {
          // The deadline also covers response body consumption.
          const raw = await response.text();
          if (raw.length > 20_000_000) throw new Error('Response too large');
          payload = JSON.parse(raw);
        } catch {
          const status = Number(response?.status) || 0;
          if (!response?.ok && status >= 400 && status < 500) throw new OzonApiError(`Ozon HTTP ${status}：服务器未返回 JSON 错误信息。`, {
            code: status === 401 || status === 403 ? 'AUTHORIZATION_FAILED' : 'HTTP_ERROR', status,
            retryable: !WRITE_PATHS.has(path) && status === 429,
          });
          throw outcomeError(path, 'INVALID_RESPONSE', status);
        }
        if (!object(payload)) throw outcomeError(path, 'INVALID_RESPONSE', response.status);
        if (!response.ok) {
          const remoteMessage = redact(payload.message ?? payload.error ?? '请检查凭据、权限或提交字段。', safeCredentials);
          const status = Number(response.status) || 0;
          // A gateway/server error may arrive after Ozon accepted an import.
          if (WRITE_PATHS.has(path) && status >= 500) throw outcomeError(path, 'HTTP_ERROR', status);
          throw new OzonApiError(`Ozon HTTP ${status}：${remoteMessage}`, {
            code: status === 401 || status === 403 ? 'AUTHORIZATION_FAILED' : 'HTTP_ERROR',
            status, retryable: !WRITE_PATHS.has(path) && (status === 429 || status >= 500),
          });
        }
        return payload;
      })(),
      deadline,
    ]);
  } finally { clearTimeout(timer); }
}

function categoryIds(body) {
  if (!object(body) || !positiveId(body.description_category_id) || !positiveId(body.type_id)) {
    throw new OzonApiError('需要有效的 description_category_id 和 type_id。', { code: 'INVALID_REQUEST' });
  }
  return { description_category_id: Number(body.description_category_id), type_id: Number(body.type_id) };
}

function arrayResult(payload) {
  if (!Array.isArray(payload?.result)) throw new OzonApiError('Ozon 返回格式与预期不符，请核对当前 Seller API 文档。', { code: 'INVALID_RESPONSE' });
  return payload;
}

export async function getCategoryTree(credentials, options = {}) {
  return arrayResult(await requestOzon('/v1/description-category/tree', { language: 'RU' }, credentials, options));
}

export async function getAttributes(credentials, body, options = {}) {
  return arrayResult(await requestOzon('/v1/description-category/attribute', { ...categoryIds(body), language: 'RU' }, credentials, options));
}

export async function getAttributeValues(credentials, body, options = {}) {
  const ids = categoryIds(body);
  if (!positiveId(body.attribute_id)) throw new OzonApiError('需要有效的 attribute_id。', { code: 'INVALID_REQUEST' });
  const lastValueId = body.last_value_id ?? 0;
  const limit = body.limit ?? 100;
  if (!Number.isSafeInteger(Number(lastValueId)) || Number(lastValueId) < 0 || !Number.isSafeInteger(Number(limit)) || Number(limit) < 1 || Number(limit) > 2000) {
    throw new OzonApiError('字典分页参数不正确。', { code: 'INVALID_REQUEST' });
  }
  return arrayResult(await requestOzon('/v1/description-category/attribute/values', {
    ...ids, attribute_id: Number(body.attribute_id), language: 'RU', last_value_id: Number(lastValueId), limit: Number(limit),
  }, credentials, options));
}

// Official Seller API: dictionary search avoids scanning an entire brand catalogue.
export async function searchAttributeValues(credentials,body,options={}) {
  const ids=categoryIds(body),value=typeof body.value==='string'?body.value.trim():'';
  const limit=body.limit??100;
  if(!positiveId(body.attribute_id)||value.length<2||value.length>200||!Number.isSafeInteger(Number(limit))||Number(limit)<1||Number(limit)>100)
    throw new OzonApiError('属性搜索需要有效属性 ID、2–200 字搜索值和 1–100 条限制。',{code:'INVALID_REQUEST'});
  return arrayResult(await requestOzon('/v1/description-category/attribute/values/search',{...ids,attribute_id:Number(body.attribute_id),value,limit:Number(limit)},credentials,options));
}
// /v1/warehouse/list was retired on 2026-03-20; use its v2 replacement.
export async function getWarehouses(credentials,options={}) {
  return requestOzon('/v2/warehouse/list',{limit:100,offset:0},credentials,options);
}

export async function testConnection(credentials, options = {}) {
  const result = await getCategoryTree(credentials, options);
  return { ok: true, message: '凭据可读取 Ozon 类目；上传权限需由实际提交验证。', categoryCount: result.result.length };
}

/** An image is a remote asset; localhost files cannot be fetched by Ozon. */
export function isPublicImageUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
    if (isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|home|test|invalid|lan)$/.test(host)) return false;
    return !/^(?:0x[0-9a-f]+|\d+)$/i.test(host) && !/[\s\\]/.test(value);
  } catch { return false; }
}

function normalizeAttributes(source, errors) {
  if (source === undefined) return [];
  if (!Array.isArray(source)) { errors.push('attributes 必须是数组。'); return []; }
  const seen = new Set();
  const result = [];
  for (const [index, entry] of source.entries()) {
    const label = `attributes[${index}]`;
    if (!object(entry) || !positiveId(entry.id)) { errors.push(`${label}.id 必须为正整数。`); continue; }
    const complexId = entry.complex_id ?? 0;
    if (!Number.isSafeInteger(Number(complexId)) || Number(complexId) < 0 || typeof complexId === 'boolean') { errors.push(`${label}.complex_id 必须为非负整数。`); continue; }
    const key = `${entry.id}:${Number(complexId)}`;
    if (seen.has(key)) errors.push(`${label} 属性 ID 与 complex_id 重复。`);
    seen.add(key);
    const attribute = { id: Number(entry.id), complex_id: Number(complexId), values: [] };
    if (!Array.isArray(entry.values) || !entry.values.length) errors.push(`${label}.values 不能为空。`);
    for (const [valueIndex, value] of (Array.isArray(entry.values) ? entry.values : []).entries()) {
      const valueLabel = `${label}.values[${valueIndex}]`;
      if (!object(value)) { errors.push(`${valueLabel} 必须是对象。`); continue; }
      const normalized = {};
      if (value.dictionary_value_id !== undefined) {
        // Ozon examples use 0 alongside free text. It is not a dictionary ID;
        // omit it here, then category metadata requires a positive ID for dictionaries.
        if (value.dictionary_value_id === 0) { /* free-text sentinel */ }
        else if (!positiveId(value.dictionary_value_id)) errors.push(`${valueLabel}.dictionary_value_id 必须是正整数。`);
        else normalized.dictionary_value_id = Number(value.dictionary_value_id);
      }
      if (hasValue(value.value)) {
        if (!['string', 'number', 'boolean'].includes(typeof value.value) || (typeof value.value === 'number' && !Number.isFinite(value.value))) errors.push(`${valueLabel}.value 必须为文本、数字或布尔值。`);
        else normalized.value = String(value.value).trim();
      }
      if (!Object.keys(normalized).length) errors.push(`${valueLabel} 需要 value 或有效的 dictionary_value_id。`);
      attribute.values.push(normalized);
    }
    result.push(attribute);
  }
  return result;
}

/**
 * `requiredAttributes` is the complete live getAttributes().result array, not only
 * its required subset. Without it validation is a local preview, never a live preflight.
 */
export function validateDraft(draft, { requiredAttributes, sample = false, allowEstimates = true } = {}) {
  const errors = [];
  const warnings = [];
  const input = object(draft) ? draft : {};
  if (!object(draft)) errors.push('商品草稿必须是对象。');
  const metadataProvided = requiredAttributes !== undefined;
  const metadata = Array.isArray(requiredAttributes) ? requiredAttributes : [];
  if (metadataProvided && !Array.isArray(requiredAttributes)) errors.push('Ozon 类目属性数据格式不正确。');
  if (!metadataProvided) warnings.push('尚未核对实时类目属性；提交前必须读取 Ozon 类目属性。');
  if (sample) errors.push('示例商品仅供演示，复制并填写真实资料后才可提交。');
  if (Array.isArray(input.missing_fields) && input.missing_fields.length) errors.push(`仍有待补充字段：${input.missing_fields.map(String).join('、')}`);
  if (input.missing_fields !== undefined && !Array.isArray(input.missing_fields)) errors.push('missing_fields 必须是数组。');
  const offerId = typeof input.offer_id === 'string' ? input.offer_id.trim() : '';
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!offerId || offerId.length > 50 || /[\r\n\x00-\x1f]/.test(offerId)) errors.push('offer_id 必须是 1–50 个字符的稳定商家 SKU，且不能含控制字符。');
  if (!name || name.length > 500) errors.push('name 必须是 1–500 个字符的商品名称。');
  const price = typeof input.price === 'number' ? String(input.price) : String(input.price ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(price) || !positiveNumber(price)) errors.push('price 必须为大于零的价格，最多保留两位小数。');
  const currency = typeof input.currency_code === 'string' ? input.currency_code.trim().toUpperCase() : '';
  if (!CURRENCIES.has(currency)) errors.push('currency_code 必须明确选择 RUB、USD、EUR、CNY、BYN 或 KZT，并与 Ozon 合同币种一致。');
  else warnings.push('请确认价格币种与 Ozon 店铺合同一致；本工具不自动换汇。');
  for (const key of ['description_category_id', 'type_id']) if (!positiveId(input[key])) errors.push(`${key} 必须为从 Ozon 类目查询得到的正整数。`);
  for (const key of ['depth', 'width', 'height', 'weight']) {
    if (!positiveNumber(input[key])) errors.push(`${key} 需要大于零的包装参数；可以按已启用的估算规则补充并记录依据。`);
    const evidence = input.parameter_evidence?.[key];
    if (evidence) {
      if (!object(evidence) || !['measured', 'supplier', 'similar_product', 'estimated'].includes(evidence.kind) || Number(evidence.value) !== Number(input[key]) || typeof evidence.basis !== 'string' || !evidence.basis.trim() || !['low', 'medium', 'high'].includes(evidence.confidence)) errors.push(`${key} 参数来源记录不完整或与数值不一致。`);
      if (evidence.range && (!Number.isFinite(evidence.range.min) || !Number.isFinite(evidence.range.max) || evidence.range.min <= 0 || evidence.range.min > evidence.value || evidence.range.max < evidence.value)) errors.push(`${key} 的估算范围必须为正数且包含所选数值。`);
      if (['estimated', 'similar_product'].includes(evidence.kind)) {
        if (!allowEstimates) errors.push(`${key} 使用了估算或同类参考值；当前设置不允许估算包装参数。`);
        warnings.push(`估算参数 ${key}=${input[key]}（${evidence.confidence || 'low'}${evidence.range ? `，范围 ${evidence.range.min}–${evidence.range.max}` : ''}）：${evidence.basis || '未提供依据'}。这不是实测包装数据。`);
      }
    }
  }
  if (!DIMENSION_UNITS.has(input.dimension_unit)) errors.push('dimension_unit 必须为 mm、cm 或 in。');
  if (!WEIGHT_UNITS.has(input.weight_unit)) errors.push('weight_unit 必须为 g、kg 或 lb。');
  const images = Array.isArray(input.images) ? input.images : [];
  if (!images.length) errors.push('images 至少需要一张 Ozon 可公开访问的 HTTPS 商品图片。');
  for (const [index, url] of images.entries()) if (!isPublicImageUrl(url)) errors.push(`images[${index}] 必须为公开域名的 HTTPS 图片地址，不能是本机地址、IP 或私网域名。`);
  if (new Set(images).size !== images.length) errors.push('images 中存在重复图片地址。');
  if (images.length > 15) warnings.push('本次商品有超过15张发布图片：Ozon商品页与Seller API不同版本可能有不同数量上限，请在当前店铺核实接口上限后提交。');
  if (images.some(url => typeof url === 'string' && /^https:\/\/(?:[^/]+\.)?example\.com\//i.test(url))) warnings.push('图片使用了 example.com 示例地址，请替换为真实可访问图片。');
  const attributes = normalizeAttributes(input.attributes, errors);
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (input.description !== undefined && typeof input.description !== 'string') errors.push('description 必须是文本。');
  if (description) {
    // Annotation IDs are checked against live category metadata. No universal ID
    // is assumed and the draft-only description property is never silently dropped.
    const annotation = metadata.find(attribute => Number(attribute.id) === 4191)
      ?? metadata.find(attribute => /^(?:аннотация|описание товара|product description|description)$/i.test(String(attribute.name ?? '').trim()));
    const matching = attributes.find(attribute => attribute.id === 4191 && attribute.values.some(value => value.value === description));
    if (annotation) {
      const existing = attributes.find(attribute => attribute.id === Number(annotation.id) && attribute.complex_id === 0);
      if (existing && (existing.values.length !== 1 || existing.values[0].value !== description)) errors.push(`description 与属性 ${annotation.id} 中的描述不一致，请统一后提交。`);
      else if (!existing) attributes.push({ id: Number(annotation.id), complex_id: 0, values: [{ value: description }] });
    } else if (metadataProvided || !matching) errors.push('description 尚未映射到该类目的描述属性；先读取 Ozon 类目属性，并将描述填入相应 attributes，不能直接丢弃描述。');
  }
  if (metadataProvided) {
    const byId = new Map(metadata.filter(object).map(attribute => [Number(attribute.id), attribute]));
    for (const attribute of attributes) {
      const rule = byId.get(attribute.id);
      if (!rule) { errors.push(`属性 ${attribute.id} 不在当前 Ozon 类目属性中。`); continue; }
      if (Number(rule.dictionary_id) > 0 && attribute.values.some(value => !positiveId(value.dictionary_value_id))) errors.push(`属性 ${attribute.id}（${rule.name ?? ''}）必须选择 Ozon 字典值，不能仅填写自由文本。`);
      if (rule.is_collection === false && attribute.values.length > 1) errors.push(`属性 ${attribute.id} 不允许多个值。`);
    }
    for (const rule of metadata.filter(object)) {
      if (rule.is_required === true && !attributes.some(attribute => attribute.id === Number(rule.id) && attribute.values.length && attribute.values.every(value => positiveId(value.dictionary_value_id) || hasValue(value.value)))) errors.push(`缺少 Ozon 必填属性 ${rule.id}（${rule.name ?? ''}）。`);
    }
  }
  if (!description && !attributes.some(attribute => attribute.id === 4191)) warnings.push('尚未填写商品描述，请确认该类目的内容要求。');
  const item = {
    offer_id: offerId, name, price, currency_code: currency,
    description_category_id: Number(input.description_category_id), type_id: Number(input.type_id),
    depth: Number(input.depth), width: Number(input.width), height: Number(input.height), dimension_unit: input.dimension_unit,
    weight: Number(input.weight), weight_unit: input.weight_unit,
    images: [...images], attributes,
  };
  // Optional fields are deliberately explicit; deprecated images360/premium_price
  // and app-only metadata never enter the API payload.
  if (input.vat !== undefined) {
    const vat = String(input.vat).trim();
    if (!/^\d+(?:\.\d+)?$/.test(vat) || Number(vat) < 0 || Number(vat) > 1) errors.push('vat 必须为 0 到 1 之间的税率文本。');
    else item.vat = vat;
  }
  if (input.barcode !== undefined && input.barcode !== '') {
    if (typeof input.barcode !== 'string') errors.push('barcode 必须为文本，以保留前导零。');
    else item.barcode = input.barcode.trim();
  }
  return { valid: errors.length === 0, errors: [...new Set(errors)], warnings: [...new Set(warnings)], item };
}

export async function importProducts(credentials, items, options = {}) {
  if (!Array.isArray(items) || !items.length || items.length > 100) throw new OzonApiError('每批必须包含 1–100 个已经校验的商品。', { code: 'INVALID_REQUEST' });
  const offers = items.map(item => item?.offer_id);
  if (new Set(offers).size !== offers.length) throw new OzonApiError('同一批次中存在重复 offer_id。', { code: 'INVALID_REQUEST' });
  // Repeat structural validation without category metadata as a last boundary.
  const checks = items.map(item => validateDraft(item));
  const invalid = checks.find(check => !check.valid);
  if (invalid) throw new OzonApiError(`提交前校验失败：${invalid.errors.join('；')}`, { code: 'INVALID_REQUEST' });
  const response = await requestOzon('/v3/product/import', { items: checks.map(check => check.item) }, credentials, options);
  const taskId = response?.result?.task_id;
  if (!positiveId(taskId)) throw outcomeError('/v3/product/import', 'INVALID_RESPONSE');
  // The returned task ID means acceptance only. It does not imply moderation,
  // sale availability, or stock placement; this adapter has no stock methods.
  return response;
}

export async function getImportInfo(credentials, taskId, options = {}) {
  if (!positiveId(taskId)) throw new OzonApiError('导入任务 ID 必须为正整数。', { code: 'INVALID_REQUEST' });
  const response = await requestOzon('/v1/product/import/info', { task_id: Number(taskId) }, credentials, options);
  if (!object(response?.result) || !Array.isArray(response.result.items)) throw new OzonApiError('Ozon 导入状态返回格式与预期不符。', { code: 'INVALID_RESPONSE' });
  return response;
}
