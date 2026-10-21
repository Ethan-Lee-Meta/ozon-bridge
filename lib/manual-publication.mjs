import { InputError, VERSION, validateSchema } from './formats.mjs';
import { draftSha256 } from './content-policy.mjs';
import { checkedContextTime } from './listing-context.mjs';

const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
export const manualPublicationSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', title: '商品桥卖家后台发布核对记录 v1.0',
  type: 'object', additionalProperties: false,
  required: ['schema_version', 'kind', 'id', 'source_hash', 'draft_sha256', 'offer_id', 'price', 'currency_code', 'action', 'confirmation', 'checked_at', 'evidence', 'proof_files', 'ozon_product_id', 'ozon_sku', 'product_url'],
  properties: {
    schema_version: { const: VERSION }, kind: { const: 'ozon-manual-publication' },
    id: { type: 'string', maxLength: 100 }, source_hash: hash, draft_sha256: hash,
    offer_id: { type: 'string', maxLength: 50 }, price: { type: 'string', pattern: '^\\d+(?:\\.\\d+)?$', maxLength: 100 }, currency_code: { type: 'string', pattern: '^[A-Z]{3}$' },
    action: { enum: ['record_unknown', 'record_verified', 'verified_not_created'] },
    confirmation: { enum: ['RECORD_UNCERTAIN_SELLER_UI_ATTEMPT', 'RECORD_VERIFIED_SELLER_UI_PUBLICATION', 'NOT_CREATED_VERIFIED_IN_SELLER_UI'] },
    checked_at: { type: 'string', maxLength: 100 }, evidence: { type: 'string', maxLength: 4000 },
    proof_files: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', maxLength: 200 } },
    ozon_product_id: { type: ['integer', 'null'], minimum: 1 }, ozon_sku: { type: ['string', 'null'], pattern: '^[1-9]\\d*$', maxLength: 30 }, product_url: { type: ['string', 'null'], maxLength: 2048 },
    sale_status: { enum: ['unknown', 'pending', 'on_sale', 'not_on_sale'] },
    stock: { type: ['object', 'null'], additionalProperties: false, required: ['quantity', 'warehouse_id', 'warehouse_name'], properties: {
      quantity: { type: 'integer', minimum: 0 }, warehouse_id: { type: 'string', pattern: '^[1-9]\\d*$', maxLength: 30 }, warehouse_name: { type: 'string', maxLength: 200 },
    } },
  },
};

export function manualPublicationTemplate(product) {
  if (!product?.draft) throw new InputError('生成后台发布记录前需要当前转换草稿。', 409);
  return {
    schema_version: VERSION, kind: 'ozon-manual-publication', id: product.id, source_hash: product.sourceHash, draft_sha256: draftSha256(product.draft),
    offer_id: product.draft.offer_id, price: product.draft.price, currency_code: product.draft.currency_code,
    action: 'record_unknown', confirmation: 'RECORD_UNCERTAIN_SELLER_UI_ATTEMPT', checked_at: null,
    evidence: '', proof_files: [], ozon_product_id: null, ozon_sku: null, product_url: null, sale_status: 'unknown', stock: null,
  };
}

const confirmations = {
  record_unknown: 'RECORD_UNCERTAIN_SELLER_UI_ATTEMPT', record_verified: 'RECORD_VERIFIED_SELLER_UI_PUBLICATION', verified_not_created: 'NOT_CREATED_VERIFIED_IN_SELLER_UI',
};
const unresolved = status => ['submitting', 'submitted', 'unknown'].includes(status);

// This endpoint records observations made in the authenticated Seller UI. It
// does not contact Ozon, authenticate credentials, validate live dictionaries,
// or promote an incomplete API content-review sidecar to passed.
export function applyManualPublication(state, input, routeId, recordedAt = new Date().toISOString()) {
  validateSchema(input, manualPublicationSchema);
  const product = state.products.find(p => p.id === routeId);
  if (!product) throw new InputError('商品不存在。', 404);
  if (!product.draft || input.id !== product.id || input.source_hash !== product.sourceHash || input.draft_sha256 !== draftSha256(product.draft)) throw new InputError('后台发布记录与当前商品 ID、来源哈希或草稿摘要不一致。', 409);
  if (product.sample) throw new InputError('演示商品不能记录真实 Ozon 发布。', 409);
  if (input.offer_id !== product.draft.offer_id || input.price !== product.draft.price || input.currency_code !== product.draft.currency_code || !input.offer_id.trim() || !(Number(input.price) > 0) || !Number.isFinite(Number(input.price))) throw new InputError('后台实际货号、售价和币种必须与当前草稿完全一致。', 409);
  if (input.confirmation !== confirmations[input.action]) throw new InputError('请使用与实际核对动作一致的明确确认值。');
  if (!checkedContextTime(input.checked_at) || input.evidence.trim().length < 20) throw new InputError('需要真实有效的核对时间及至少 20 字符的后台核对依据。');
  if (input.proof_files.some(name => !name.trim() || name !== name.trim() || name === '.' || name === '..' || /[\\/\x00-\x1f<>:"|?*]/u.test(name) || /[. ]$/u.test(name)) || new Set(input.proof_files).size !== input.proof_files.length) throw new InputError('proof_files 只填写不重复的本地证据文件名，不接受路径；软件不会据此读取文件。');
  if (product.status === 'imported') throw new InputError('该商品已有发布记录，不能覆盖或通过此流程重新创建。', 409);
  if (state.jobs.some(job => job.productIds?.includes(product.id) && unresolved(job.status)) || product.taskId != null || ['submitted', 'submitting'].includes(product.status)) throw new InputError('存在 Ozon API 任务，请先使用原任务核对流程，不能用后台记录覆盖。', 409);
  const previous = product.manualPublication;
  if (product.status === 'unknown' && previous?.status !== 'unknown') throw new InputError('该商品结果不确定的原任务尚未核对，不能改用后台记录覆盖。', 409);
  if (input.action === 'record_unknown' && previous?.status === 'unknown') throw new InputError('该后台尝试已记录为结果不确定；请核对成功回执或明确确认未创建，不要重复记录或重传。', 409);
  if (input.action === 'verified_not_created' && (product.status !== 'unknown' || previous?.status !== 'unknown')) throw new InputError('只有已记录为结果不确定的后台尝试才能核对为未创建。', 409);
  if (previous?.status === 'unknown' && Date.parse(input.checked_at) < Date.parse(previous.checked_at)) throw new InputError('后续核对时间不能早于实际发布尝试。', 409);
  if (input.action !== 'record_verified') {
    if (input.ozon_product_id !== null || input.ozon_sku !== null || input.product_url !== null || input.stock != null || input.sale_status && input.sale_status !== 'unknown') throw new InputError('未核实创建成功时不能填写商品身份、可售状态或库存。');
  } else {
    if (!Number.isSafeInteger(input.ozon_product_id) || input.ozon_product_id <= 0 || !input.ozon_sku || !Number.isSafeInteger(Number(input.ozon_sku)) || !input.product_url) throw new InputError('已核实发布需要实际正整数 Ozon 内部商品 ID、买家 SKU 和商品页链接。');
    let url; try { url = new URL(input.product_url); } catch { throw new InputError('Ozon 商品页链接无效。'); }
    const sku = url.pathname.match(/^\/product\/(?:[^/]*-)?([1-9]\d*)\/?$/)?.[1];
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !/^(?:www\.)?ozon\.ru$/iu.test(url.hostname) || url.search || url.hash || sku !== input.ozon_sku) throw new InputError('必须是与买家 SKU 一致、无追踪参数的 ozon.ru HTTPS 商品页，不能把内部 ID 推算为 SKU。');
    if (input.stock && (!Number.isSafeInteger(input.stock.quantity) || !input.stock.warehouse_name.trim())) throw new InputError('库存仅能记录后台已观察到的数量及明确仓库。');
    const conflict = state.products.find(p => p.id !== product.id && (p.draft?.offer_id === input.offer_id || p.sellerOfferId === input.offer_id || p.ozonProductId === input.ozon_product_id || String(p.ozonSku ?? '') === input.ozon_sku || p.ozonReference?.product_id === input.ozon_product_id || p.ozonReference?.sku === input.ozon_sku));
    if (conflict) throw new InputError('货号、Ozon 内部商品 ID 或买家 SKU 已属于另一条本地商品，请核对，不能重复绑定。', 409);
  }
  const status = { record_unknown: 'unknown', record_verified: 'verified', verified_not_created: 'verified_not_created' }[input.action];
  const receipt = { ...structuredClone(input), status, recorded_at: recordedAt };
  product.manualPublication = receipt;
  product.manualPublicationHistory ??= [];
  product.manualPublicationHistory.push(structuredClone(receipt));
  product.publicationMethod = 'seller_ui';
  product.sellerOfferId = product.draft.offer_id;
  if (input.action === 'record_unknown') {
    product.status = 'unknown';
    product.errors = ['卖家后台已尝试创建，但未取得可靠成功回执；请按货号核对，禁止自动重传。'];
  } else if (input.action === 'verified_not_created') {
    product.status = 'converted'; product.errors = [];
  } else {
    product.status = 'imported'; product.errors = []; product.importedAt = recordedAt;
    product.ozonProductId = input.ozon_product_id; product.ozonSku = input.ozon_sku;
    product.ozonReference = { product_id: input.ozon_product_id, sku: input.ozon_sku, product_url: input.product_url, verified_at: input.checked_at, source: `卖家后台人工核验：${input.evidence.trim()}` };
  }
  product.revision++; product.updatedAt = recordedAt;
  return { product, receipt, note: input.action === 'record_verified' ? '仅记录已在卖家后台核验的发布身份；无 API task_id，不代表实时 API 属性审核或自动验真。' : input.action === 'record_unknown' ? '已锁定结果不确定的后台尝试；请在卖家后台按货号核对，软件没有重传。' : '已保存明确未创建的人工核对记录；可以重新校验，软件没有自动重传。' };
}
