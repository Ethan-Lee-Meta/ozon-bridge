import { createHash } from 'node:crypto';
import { readFile, realpath, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { InputError, VERSION, validateSchema } from './formats.mjs';
import { listingContextExport, listingContextSha256, validateListingContext } from './listing-context.mjs';

const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const timestamp = { type: ['string', 'null'] };
const list = { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 2000 } };
const contextReview = { type: 'object', additionalProperties: false, required: ['status', 'checked_at', 'context_sha256', 'findings'], properties: { status: { enum: ['passed', 'blocked', 'pending', 'not_applicable'] }, checked_at: timestamp, context_sha256: hash, findings: list } };
export const contentReviewSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'Ozon 内容审核侧车 v1.0',
  type: 'object', additionalProperties: false, required: ['schema_version', 'kind', 'products'],
  properties: {
    schema_version: { const: VERSION }, kind: { const: 'ozon-content-review' }, batch_id: { type: 'string' },
    products: { type: 'array', minItems: 1, maxItems: 100, items: { $ref: '#/$defs/review' } },
  },
  $defs: { review: {
    type: 'object', additionalProperties: false,
    required: ['id', 'source_hash', 'draft_sha256', 'brand', 'text', 'images', 'publish_ready', 'blocking_issues'],
    properties: {
      id: { type: 'string' }, source_hash: hash, draft_sha256: hash,
      brand: { type: 'object', additionalProperties: false,
        required: ['mode', 'attribute_id', 'dictionary_value_id', 'value', 'dictionary_checked_at', 'dictionary_source'],
        properties: { mode: { enum: ['omit_brand', 'no_brand'] }, product_unbranded: { type: ['boolean', 'null'] }, evidence: { type: 'string', maxLength: 2000 }, attribute_id: { type: ['integer', 'null'], minimum: 1 }, dictionary_value_id: { type: ['integer', 'null'], minimum: 1 }, value: { type: 'string', maxLength: 200 }, dictionary_checked_at: timestamp, dictionary_source: { type: 'string', maxLength: 2048 } },
      },
      text: { type: 'object', additionalProperties: false, required: ['status', 'checked_at', 'removed_claims', 'findings'],
        properties: { status: { enum: ['passed', 'blocked', 'pending'] }, checked_at: timestamp, removed_claims: list, findings: list },
      },
      market: contextReview, fitment: contextReview,
      images: { type: 'array', maxItems: 30, items: { type: 'object', additionalProperties: false,
        required: ['url', 'sha256', 'visual_status', 'checked_at', 'watermark', 'other_brand', 'shop_platform', 'shipping_promise', 'findings'],
        properties: { url: { type: 'string', maxLength: 4096 }, sha256: { type: ['string', 'null'], pattern: '^(?:[a-f0-9]{64})?$' }, visual_status: { enum: ['passed', 'blocked', 'pending'] }, checked_at: timestamp,
          watermark: { type: ['boolean', 'null'] }, other_brand: { type: ['boolean', 'null'] }, shop_platform: { type: ['boolean', 'null'] }, shipping_promise: { type: ['boolean', 'null'] }, license_plate: { type: ['boolean', 'null'] }, return_promise: { type: ['boolean', 'null'] }, findings: list },
      } },
      publish_ready: { type: 'boolean' }, blocking_issues: list,
    },
  } },
};

// Canonical JSON v1: recursively sort object keys; retain array order; use JSON
// primitive encoding. Hash the UTF-8 bytes. This is intentionally independent of
// whitespace, indentation and object insertion order in the handoff file.
export function canonicalDraftJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalDraftJson).join(',')}]`;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalDraftJson(value[key])}`).join(',')}}`;
  throw new InputError('draft 摘要只能对有效 JSON 数据计算。');
}
export const draftSha256 = draft => createHash('sha256').update(canonicalDraftJson(draft), 'utf8').digest('hex');
const positiveId = value => Number.isSafeInteger(value) && value > 0;
const checkedTime = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now() + 300000;
export const isNoBrand = value => typeof value === 'string' && /^(?:нет бренда|без бренда|no[ -]?brand|unbranded|无品牌|無品牌)$/iu.test(value.normalize('NFKC').trim().replace(/\s+/g, ' '));
export const isBrandAttribute = attribute => /^(?:бренд|brand|品牌)$/iu.test(String(attribute?.name ?? '').trim());

export function pendingContentReview(product) {
  if (!product?.draft || typeof product.id !== 'string') throw new InputError('生成审核模板前需要商品 id 和当前 draft。');
  const context = listingContextExport(product), context_sha256 = listingContextSha256(context);
  return {
    id: product.id, source_hash: product.sourceHash ?? product.source_hash, draft_sha256: draftSha256(product.draft),
    brand: { mode: 'no_brand', product_unbranded: null, evidence: '', attribute_id: null, dictionary_value_id: null, value: '', dictionary_checked_at: null, dictionary_source: '' },
    text: { status: 'pending', checked_at: null, removed_claims: [], findings: [] },
    market: { status: 'pending', checked_at: null, context_sha256, findings: [] },
    fitment: { status: context.product_type === 'generic' ? 'not_applicable' : 'pending', checked_at: null, context_sha256, findings: [] },
    images: (product.draft.images ?? []).map(url => ({ url, sha256: '', visual_status: 'pending', checked_at: null, watermark: null, other_brand: null, shop_platform: null, shipping_promise: null, license_plate: null, return_promise: null, findings: [] })),
    publish_ready: false, blocking_issues: ['尚未完成俄罗斯市场、车型适配（汽车商品）、实物无品牌核实、Ozon品牌字典、文本和逐张图片审核。'],
  };
}

export function validateContentReviewEnvelope(data) {
  validateSchema(data, contentReviewSchema);
  if (new Set(data.products.map(record => record.id)).size !== data.products.length) throw new InputError('内容审核侧车中有重复商品 id。');
  if (data.products.some(record => !record.id.trim())) throw new InputError('内容审核商品 id 不能为空。');
  if (data.batch_id !== undefined && !data.batch_id.trim()) throw new InputError('内容审核 batch_id 不能为空。');
  return data.products;
}

export function checkReviewBinding(review, product) {
  validateSchema(review, contentReviewSchema.$defs.review, contentReviewSchema);
  if (!product?.draft) throw new InputError('商品还没有转换结果，不能导入内容审核。', 409);
  if (review.id !== product.id || review.source_hash !== product.sourceHash || review.draft_sha256 !== draftSha256(product.draft)) throw new InputError('内容审核与当前商品 id、source_hash 或 draft_sha256 不一致，请针对当前版本重新审核。', 409);
  if (!Array.isArray(product.draft.images) || review.images.length !== product.draft.images.length || review.images.some((image, index) => image.url !== product.draft.images[index])) throw new InputError('审核图片必须与当前 draft.images 逐张对应且顺序一致。', 409);
  return review;
}

// These are deterministic text guards only. An explicit human/Codex review is
// still required because regex cannot recognize every brand, shop or watermark.
export function textPolicyFindings(draft, context) {
  const segments = [draft?.name, draft?.description, ...(draft?.attributes ?? []).flatMap(attribute => (attribute.values ?? []).map(value => value.value))].filter(value => typeof value === 'string');
  const text = segments.join('\n').replace(/<[^>]*>/g, ' ').normalize('NFKC').toLowerCase();
  const findings = [];
  if (!/[а-яё]/iu.test(String(draft?.name ?? '')) || !/[а-яё]/iu.test(String(draft?.description ?? '')) || /\p{Script=Han}/u.test(text)) findings.push('发布标题和说明需要俄罗斯本地俄语，不得发布中文采购文字。');
  if (/(?:https?:\/\/|www\.)/iu.test(text)) findings.push('发布文本不能包含采购或站外来源链接；来源只保留在本地追溯中。');
  if (/(?:拼多多|淘宝|天猫|京东|抖音|速卖通|阿里巴巴|вайлдберриз|алиэкспресс|озон)|\b(?:pdd|pinduoduo|yangkeduo|taobao|tmall|aliexpress|amazon|wildberries|ozon|temu|shein|1688)\b/u.test(text)) findings.push('发布文本仍含平台名称。');
  if (/(?:旗舰店|专卖店|专营店|本店|店铺|加微|微信|联系客服)|(?:наш|официальный|интернет)[\s-]+магазин|\b(?:our shop|official store|contact seller|whatsapp|wechat)\b/u.test(text)) findings.push('发布文本仍含店铺、客服或站外联系信息。');
  if (/(?:служб\S*\s+поддержк|свяжит\S*\s+с\s+продавц|напиш\S*\s+(?:нам|продавц)|контакт\S*\s+продавц|наш\S*\s+менеджер|customer\s+(?:service|support)|contact\s+us|telegram|@[a-z0-9_]{3,}|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/iu.test(text)) findings.push('发布内容不得含客服、联系卖家、社交账号或电子邮箱。');
  if (/(?:возврат\p{L}*|возвращени\p{L}*\s+товар|return\s+policy|after[- ]sales|refund\p{L}*|退货|退換|退换|售后)/iu.test(text)) findings.push('按本店要求，发布内容不包含退货、退款或售后相关宣传信息。');
  if (/(?:包邮|免运费|免邮|即日发货|今日发货|当天发货|极速发货|\d+\s*(?:天|小时|日|h)\s*(?:内|之内)?\s*(?:发货|到货|送达))|(?:доставк\S*|отправ\S*|отгруз\S*)[^.!?\n]{0,80}(?:\d+\s*(?:час|дн|день|дня|дней|сут|h)|сегодня|завтра|бесплат|быстр|срок|мгновен)|(?:бесплат\S*|быстр\S*|срок\S*|\d+\s*(?:час\S*|дн\S*|день|дней|сут\S*))[^.!?\n]{0,55}(?:доставк|отправ|отгруз)|(?:\b(?:ships?|shipping|delivery|dispatch)\b)[^.!?\n]{0,55}(?:\d+\s*(?:hours?|days?|h)|today|tomorrow|same[ -]day|free|fast|express)|\b(?:free|fast|express|same[ -]day)\s+(?:shipping|delivery|dispatch)\b/u.test(text)) findings.push('发布文本仍含发货、到货时效或运费承诺。');
  if (/(?:обеща\S*|гарантир\S*)[^.!?\n]{0,80}(?:достав|отправ|отгруз)|(?:доставим|доставляем|отправляем|отправим|отгрузим|отгружаем)|доставк\S*[^.!?\n]{0,60}(?:по\s+(?:всей\s+)?россии|в\s+люб|до\s+двер|курьер)|(?:ship|deliver|dispatch)\s+(?:worldwide|to\s+your|anywhere)|(?:保证|承诺|确保)[^。！\n]{0,30}(?:发货|送达|到货)/iu.test(text)) findings.push('发布文本仍含配送、发货或送达服务承诺。');
  if (/(?:无理由|無理由|七天|7天|免费退|退货包运费)|(?:возврат\S*|верн\S*)[^.!?\n]{0,80}(?:без\s+причин|бесплат|\d+\s*(?:дн|день|дня|дней)|гарант|люб\S*\s+причин)|(?:без\s+причин\S*|бесплат\S*|\d+\s*(?:дн\S*|день|дней))[^.!?\n]{0,55}возврат|\b(?:no[ -]questions?[ -]asked|free\s+returns?|money[ -]back|returns?[^.!?\n]{0,50}\d+\s*days?)\b/u.test(text)) findings.push('发布文本仍含无理由退货、免费退货或退款承诺；仅删除卖家宣传承诺，不影响买家法定权益。');
  if (context?.product_type === 'automotive' && context.fitment) {
    const { cn, ru } = context.fitment;
    const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
    const cnModel = normalize(cn.model), ruModel = normalize(ru.model);
    const contains = value => value && new RegExp(`(?<![\\p{L}\\p{N}])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(text);
    if (cnModel && cnModel !== ruModel && contains(cnModel)) findings.push('发布文本仍使用中国车型名或拼音；请使用已核实的俄罗斯车型名称，中国名仅作本地追溯。');
    if (ruModel && !contains(ruModel)) findings.push('汽车发布内容未写入已核实的俄罗斯适配车型名称。');
  }
  return findings;
}

/** Local semantic checks. Pass live category/brand dictionary for API preflight. */
export function validateContentReview(review, product, { attributes, brandDictionaryValues } = {}) {
  const errors = [];
  if (!review) return { valid: false, errors: ['尚未导入当前商品的内容审核侧车；无品牌、文本和每张发布图片必须明确审核通过。'] };
  try { checkReviewBinding(review, product); } catch (error) { return { valid: false, errors: [error.message] }; }
  const brand = review.brand;
  const listing = validateListingContext(product);
  errors.push(...listing.errors);
  const contextDigest = listingContextSha256(listing.context);
  for (const key of ['market', 'fitment']) {
    const part = review[key], expected = key === 'fitment' && listing.context.product_type === 'generic' ? 'not_applicable' : 'passed';
    if (!part || part.status !== expected || part.context_sha256 !== contextDigest || part.findings.length || expected === 'passed' && !checkedTime(part.checked_at)) errors.push(`${key === 'market' ? '俄罗斯市场' : '车型适配'}审核未通过或未绑定当前发布上下文；旧版审核需补充后重新审核。`);
  }
  if (brand.mode === 'omit_brand') {
    errors.push('当前销售规则要求所有商品实物与包装无品牌；仅省略品牌属性不能通过发布检查，请完成 no_brand 实物及字典核验。');
    // Omission is not an assertion that the physical product is unbranded.
    // Only current category metadata can establish whether omission is allowed.
    if (brand.attribute_id !== null || brand.dictionary_value_id !== null || brand.value !== '') errors.push('不展示品牌模式不得填写品牌属性或伪造“无品牌”字典值。');
    if (typeof brand.evidence !== 'string' || !brand.evidence.trim()) errors.push('请记录品牌不展示的处理依据；来源品牌仅保留本机，不要求更换货源。');
    if (!Array.isArray(attributes)) errors.push('品牌不展示待校验：必须读取实时类目属性，确认平台允许省略品牌。');
    else {
      const brandRules = attributes.filter(isBrandAttribute);
      if (brandRules.some(rule => rule.is_required)) errors.push('当前 Ozon 类目强制填写品牌，不能省略；不能把有品牌实物虚报为无品牌。');
      if ((product.draft.attributes ?? []).some(attribute => brandRules.some(rule => rule.id === attribute.id))) errors.push('不展示品牌模式仍含品牌属性，请移除可选品牌属性。');
    }
  } else {
    if (!isNoBrand(brand.value) || !positiveId(brand.attribute_id) || !positiveId(brand.dictionary_value_id)) errors.push('必须选择经 Ozon 字典核实的无品牌值，不能把适配车型 Geely/Monjaro 等当作商品品牌。');
    if (brand.product_unbranded !== true || typeof brand.evidence !== 'string' || !brand.evidence.trim()) errors.push('实物无品牌尚未核实；需要 product_unbranded=true 和实际供应商规格、实物或包装核查依据。字典选择无品牌不能把真实品牌商品变成无品牌商品。');
    if (!checkedTime(brand.dictionary_checked_at) || !brand.dictionary_source.trim()) errors.push('无品牌需要有效的字典核验时间和真实 Ozon 字典来源记录。');
    const draftBrand = (product.draft.attributes ?? []).filter(attribute => attribute.id === brand.attribute_id);
    if (draftBrand.length !== 1 || (draftBrand[0].complex_id ?? 0) !== 0 || draftBrand[0].values?.length !== 1 || draftBrand[0].values[0].dictionary_value_id !== brand.dictionary_value_id || !isNoBrand(draftBrand[0].values[0].value) || draftBrand[0].values[0].value.trim() !== brand.value.trim()) errors.push('无品牌审核必须精确匹配当前 draft 中的单一品牌属性及字典值。');
    if (attributes !== undefined && (!Array.isArray(attributes) || !attributes.some(attribute => attribute.id === brand.attribute_id && isBrandAttribute(attribute) && Number(attribute.dictionary_id) > 0))) errors.push('审核中的品牌属性不属于当前 Ozon 类目的品牌字典属性。');
    if (Array.isArray(attributes) && (product.draft.attributes ?? []).some(attribute => attribute.id !== brand.attribute_id && attributes.some(rule => rule.id === attribute.id && isBrandAttribute(rule)))) errors.push('当前 draft 含未被无品牌审核覆盖的其他品牌属性。');
    if (brandDictionaryValues !== undefined && (!Array.isArray(brandDictionaryValues) || !brandDictionaryValues.some(value => value.id === brand.dictionary_value_id && isNoBrand(value.value) && value.value.trim() === brand.value.trim()))) errors.push('当前 Ozon 品牌字典未确认该无品牌 ID 和文本。');
  }
  errors.push(...textPolicyFindings(product.draft, listing.context));
  if (review.text.status !== 'passed' || !checkedTime(review.text.checked_at) || review.text.findings.length) errors.push('当前文本尚未明确审核通过，或仍有未解决问题。');
  if (!review.images.length) errors.push('至少需要一张已逐张审核的发布图片。');
  for (const [index, image] of review.images.entries()) {
    if (image.visual_status !== 'passed' || !checkedTime(image.checked_at) || !/^[a-f0-9]{64}$/.test(image.sha256) || image.findings.length || ['watermark', 'other_brand', 'shop_platform', 'shipping_promise', 'license_plate', 'return_promise'].some(key => image[key] !== false)) errors.push(`第 ${index + 1} 张发布图片尚未审核通过；必须排除水印、其他品牌/商标、店铺平台、发货或退货承诺和车牌（包括空白号牌）。`);
  }
  if (!review.publish_ready || review.blocking_issues.length) errors.push('内容审核仍有阻塞项，publish_ready 必须为 true 且 blocking_issues 为空。');
  return { valid: errors.length === 0, errors: [...new Set(errors)] };
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
function allowedReviewUrl(value, allowedHosts = []) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !(['pddpic.com', 'yangkeduo.com', 'pinduoduo.com'].some(domain => host === domain || host.endsWith(`.${domain}`)) || /^(?:ir|ir-[a-z0-9-]+)\.ozone\.ru$/.test(host) || allowedHosts.includes(host))) throw new Error('图片审核仅允许拼多多/Ozon CDN 或软件明确配置的商家图片域名。');
  return url;
}
function imageMagic(bytes) {
  return bytes.length >= 8 && (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 || /^GIF8[79]a/.test(bytes.subarray(0, 6).toString('ascii')) || bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP');
}
async function reviewedImageBytes(value, { fetchImpl = globalThis.fetch, timeoutMs = 20000, allowedHosts = [] } = {}) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([(async () => {
      let url = allowedReviewUrl(value, allowedHosts), response;
      for (let hop = 0; hop < 4; hop++) {
        response = await fetchImpl(url.href, { redirect: 'manual', signal: controller.signal, headers: { Accept: 'image/*' } });
        if (response.status >= 300 && response.status < 400) { url = allowedReviewUrl(new URL(response.headers.get('location'), url).href, allowedHosts); continue; }
        break;
      }
      if (!response?.ok || !/^image\/(?:jpeg|png|webp|gif)(?:;|$)/i.test(response.headers.get('content-type') ?? '') || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new Error('最终图片无法下载、格式不支持或超过 20 MB。');
      const chunks = []; let length = 0;
      for await (const chunk of response.body) { length += chunk.length; if (length > MAX_IMAGE_BYTES) { controller.abort(); throw new Error('最终图片超过 20 MB。'); } chunks.push(Buffer.from(chunk)); }
      const bytes = Buffer.concat(chunks);
      if (!imageMagic(bytes)) throw new Error('最终图片字节不是支持的真实图片。');
      return bytes;
    })(), new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('最终图片下载超时。')); }, timeoutMs); })]);
  } finally { clearTimeout(timer); }
}

/** Validate final CDN bytes (including Ozon's converted JPEG) and bind a local
 * cache to the exact review. Submit rechecks this cache; a subsequent validation
 * downloads again because a remote URL can change without its text changing. */
export async function verifyContentReviewImages(review, product, directory, { refresh = false, ...options } = {}) {
  try { checkReviewBinding(review, product); } catch (error) { return { valid: false, errors: [error.message] }; }
  const errors = [];
  if (!/^[a-z0-9-]+$/i.test(product.id)) return { valid: false, errors: ['商品 id 不能用于审核图片目录。'] };
  const imageRoot = path.resolve(directory, 'images', product.id, 'review');
  const cacheIdentity = { product_id: product.id, source_hash: product.sourceHash, draft_sha256: draftSha256(product.draft) };
  if (refresh) {
    await mkdir(imageRoot, { recursive: true });
    if (await realpath(imageRoot) !== path.resolve(await realpath(directory), 'images', product.id, 'review')) return { valid: false, errors: ['审核图片目录不能通过符号链接指向其他位置。'] };
    const files = [];
    for (const [index, image] of review.images.entries()) {
      try {
        const bytes = await reviewedImageBytes(image.url, options);
        const digest = createHash('sha256').update(bytes).digest('hex');
        if (digest !== image.sha256) throw new Error('最终 CDN 图片与审核字节摘要不同；请审核实际 JPEG/PNG 最终图。');
        const filename = `${String(index + 1).padStart(3, '0')}-${digest}.bin`;
        await writeFile(path.join(imageRoot, filename), bytes, { mode: 0o600 });
        files.push({ source: image.url, path: filename, sha256: digest });
      } catch (error) { errors.push(`第 ${index + 1} 张发布图片核验失败：${error.message}`); }
    }
    // A failed refresh invalidates the previous cache rather than reusing it.
    await writeFile(path.join(imageRoot, 'manifest.json'), JSON.stringify({ ...cacheIdentity, files, checked_at: new Date().toISOString() }, null, 2), { encoding: 'utf8', mode: 0o600 });
    return { valid: errors.length === 0, errors };
  }
  let manifest, realRoot;
  try {
    realRoot = await realpath(imageRoot);
    if (realRoot !== path.resolve(await realpath(directory), 'images', product.id, 'review')) throw new Error('review directory escaped data directory');
    const realManifest = await realpath(path.join(imageRoot, 'manifest.json'));
    if (path.dirname(realManifest) !== realRoot) throw new Error('manifest outside image directory');
    manifest = JSON.parse(await readFile(realManifest, 'utf8'));
    if (manifest.product_id !== cacheIdentity.product_id || manifest.source_hash !== cacheIdentity.source_hash || manifest.draft_sha256 !== cacheIdentity.draft_sha256 || !Array.isArray(manifest.files) || manifest.files.length !== review.images.length) throw new Error('invalid image manifest');
  } catch { return { valid: false, errors: ['没有当前商品可核对的本地图备份清单；请先保存并逐张审核实际发布图片。'] }; }
  for (const [index, image] of review.images.entries()) {
    try {
      const entries = manifest.files.filter(file => file.source === image.url);
      if (entries.length !== 1 || typeof entries[0].path !== 'string') throw new Error('missing or duplicate mapping');
      const file = await realpath(path.resolve(imageRoot, entries[0].path));
      const relative = path.relative(realRoot, file);
      if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative) || !relative || (await stat(file)).size > 20 * 1024 * 1024) throw new Error('unsafe image mapping');
      const bytes = await readFile(file);
      if (!bytes.length || createHash('sha256').update(bytes).digest('hex') !== image.sha256) throw new Error('hash mismatch');
    } catch { errors.push(`第 ${index + 1} 张发布图片的 URL、本地图或 sha256 不匹配，请对当前图片重新审核。`); }
  }
  return { valid: errors.length === 0, errors };
}
