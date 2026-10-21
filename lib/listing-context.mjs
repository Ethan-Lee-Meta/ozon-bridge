import { createHash } from 'node:crypto';
import { InputError, validateSchema } from './formats.mjs';

const string = { type: 'string', maxLength: 500 };
const strings = { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 2048 } };
const timestamp = { type: ['string', 'null'] };
const evidence = { type: 'object', additionalProperties: false, required: ['status', 'evidence', 'checked_at'], properties: {
  status: { enum: ['pending', 'verified', 'blocked'] }, evidence: strings, checked_at: timestamp,
} };
const vehicle = { type: 'object', additionalProperties: false,
  required: ['brand', 'model', 'generation', 'year_from', 'year_to', 'body', 'facelift'], properties: {
    brand: string, model: string, generation: string, year_from: { type: ['integer', 'null'], minimum: 1886 }, year_to: { type: ['integer', 'null'], minimum: 1886 }, body: string, facelift: string,
  },
};
export const listingContextSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', title: '商品桥俄罗斯发布上下文 v1.0',
  type: 'object', additionalProperties: false,
  required: ['schema_version', 'kind', 'id', 'source_hash', 'product_type', 'procurement', 'market', 'fitment'],
  properties: {
    schema_version: { const: '1.0' }, kind: { const: 'product-listing-context' }, id: { type: 'string', maxLength: 100 }, source_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    product_type: { enum: ['generic', 'automotive'] },
    procurement: { type: 'object', additionalProperties: false, required: ['search_terms', 'source_urls'], properties: { search_terms: strings, source_urls: strings } },
    market: evidence,
    fitment: { type: ['object', 'null'], additionalProperties: false, required: ['status', 'checked_at', 'evidence', 'cn', 'ru'], properties: { ...evidence.properties, cn: vehicle, ru: vehicle } },
    ozon_reference: { type: 'object', additionalProperties: false, required: ['sku', 'product_id', 'product_url', 'verified_at', 'source'], properties: { sku: { type: ['string', 'null'], pattern: '^\\d+$', maxLength: 200 }, product_id: { type: ['integer', 'null'], minimum: 1 }, product_url: { type: ['string', 'null'], maxLength: 2048 }, verified_at: timestamp, source: { type: 'string', maxLength: 2048 } } },
  },
};
export const checkedContextTime = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now() + 300000;
const canonical = value => value && typeof value === 'object' ? Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
export function listingContextPayload(context) {
  const { product_type, procurement, market, fitment } = context;
  return { product_type, procurement, market, fitment };
}
export const listingContextSha256 = context => createHash('sha256').update(canonical(listingContextPayload(context)), 'utf8').digest('hex');
export function listingContextExport(product, { forEditing = false } = {}) {
  const stored = (forEditing ? product.localListingContext : null) ?? product.listingContext ?? { product_type: 'generic', procurement: { search_terms: [], source_urls: [] }, market: { status: 'pending', evidence: [], checked_at: null }, fitment: null };
  const context = structuredClone(stored);
  context.procurement.source_urls = [...new Set([product.source.url, ...context.procurement.source_urls])];
  return { schema_version: '1.0', kind: 'product-listing-context', id: product.id, source_hash: product.sourceHash, ...listingContextPayload(context), ...(product.ozonReference ? { ozon_reference: structuredClone(product.ozonReference) } : {}) };
}
export function parseListingContext(input, product) {
  validateSchema(input, listingContextSchema);
  if (input.id !== product.id || input.source_hash !== product.sourceHash) throw new InputError('发布上下文的商品 ID 或 source_hash 已过期，请刷新后保存。', 409);
  const context = listingContextPayload(structuredClone(input));
  for (const key of ['search_terms', 'source_urls']) context.procurement[key] = [...new Set(context.procurement[key].map(text => text.trim()).filter(Boolean))];
  for (const value of context.procurement.source_urls) {
    let url; try { url = new URL(value); } catch { throw new InputError('采购来源必须是完整的 HTTP/HTTPS 链接。'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new InputError('采购来源必须是无账户密码的 HTTP/HTTPS 链接。');
  }
  context.procurement.source_urls = [...new Set([product.source.url, ...context.procurement.source_urls])];
  for (const record of [context.market, context.fitment].filter(Boolean)) {
    record.evidence = [...new Set(record.evidence.map(text => text.trim()).filter(Boolean))];
    if (record.status === 'verified' && !hasEvidence(record)) throw new InputError('已核实的市场或车型记录需要有效核验时间及真实 HTTP/HTTPS 来源链接；未核实时请保存为 pending。');
  }
  if (input.ozon_reference) {
    const reference = input.ozon_reference;
    if (reference.product_id !== null && !Number.isSafeInteger(reference.product_id)) throw new InputError('Ozon 内部商品 ID 必须是可精确表示的正整数。');
    if (reference.product_url) {
      let url; try { url = new URL(reference.product_url); } catch { throw new InputError('Ozon 商品链接无效。'); }
      const sku = url.pathname.match(/^\/product\/(?:[^/]*-)?(\d+)\/?$/)?.[1];
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !/^(?:www\.)?ozon\.ru$/i.test(url.hostname) || !sku) throw new InputError('Ozon 商品链接必须使用 ozon.ru 的 HTTPS 商品页链接。');
      if (reference.sku && reference.sku !== sku) throw new InputError('Ozon 商品链接与手工记录的买家 SKU 不一致；不能把内部商品 ID 当作 SKU。');
    }
    if ((reference.sku || reference.product_id || reference.product_url) && (!checkedContextTime(reference.verified_at) || !reference.source.trim())) throw new InputError('Ozon SKU/商品映射需要真实核对时间和来源；不能用 product_id 推算 SKU。');
    if (reference.product_id && product.ozonProductId != null && reference.product_id !== product.ozonProductId || reference.sku && product.ozonSku != null && reference.sku !== String(product.ozonSku)) throw new InputError('手工 Ozon 身份记录与已保存的实际导入回执不一致，请先核对后台。', 409);
  }
  return context;
}
const hasSourceUrl = text => (text.match(/https?:\/\/[^\s<>"']+/giu) || []).some(value => {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password; } catch { return false; }
});
const hasEvidence = value => value?.status === 'verified' && checkedContextTime(value.checked_at) && value.evidence.some(hasSourceUrl);
export function validateListingContext(product) {
  const errors = [], context = listingContextExport(product);
  try { validateSchema(context, listingContextSchema); } catch (error) { return { valid: false, errors: [error.message], context }; }
  if (!hasEvidence(context.market)) errors.push('俄罗斯市场在售和适用性尚未核实；需要 verified、有效核验时间及来源证据。');
  if (context.product_type === 'automotive') {
    if (!hasEvidence(context.fitment)) errors.push('汽车适配尚未核实；需要中俄车型实际存在及适配证明、有效核验时间。');
    for (const region of ['cn', 'ru']) {
      const car = context.fitment?.[region];
      if (!car || ['brand', 'model', 'generation', 'body', 'facelift'].some(key => !car[key]?.trim()) || !Number.isSafeInteger(car.year_from) || car.year_from > new Date().getUTCFullYear() + 2 || car.year_to !== null && (!Number.isSafeInteger(car.year_to) || car.year_from > car.year_to || car.year_to > new Date().getUTCFullYear() + 2)) errors.push(`${region === 'cn' ? '中国' : '俄罗斯'}车型需要明确品牌、车型、代际、起止年款（在售结束年可为 null）、车身和改款状态；不能凭中文商品名推定适配。`);
    }
  } else if (context.fitment !== null) errors.push('普通商品 fitment 应为 null；汽车配件请明确选择 automotive 并核对车型。');
  return { valid: errors.length === 0, errors, context };
}
