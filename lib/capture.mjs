import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

const SOURCE_DOMAINS = ['yangkeduo.com', 'pinduoduo.com', 'pdd.com'];
const LIMITS = Object.freeze({ title: 300, description: 12000, images: 40, specs: 80, url: 2048 });

export class SourceValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SourceValidationError';
    this.statusCode = 400;
    this.status = 400;
  }
}

function cleanText(value, limit) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value)
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:nbsp|amp|lt|gt|quot|apos);/gi, value => ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" })[value.toLowerCase()])
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, value) => {
      const code = value[0].toLowerCase() === 'x' ? parseInt(value.slice(1), 16) : Number(value);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    })
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, limit);
}

function parseUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > LIMITS.url) return null;
  try {
    const url = new URL(value.trim());
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url;
  } catch { return null; }
}

export function isSupportedProductUrl(value) {
  const url = parseUrl(value);
  if (!url || (url.port && !['80', '443'].includes(url.port))) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!SOURCE_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`))) return false;
  if (/(?:login|captcha|verify|challenge|passport)/i.test(url.pathname)) return false;
  return /(?:^|\/)(?:goods\d*|goods[-_]detail|item|product)(?:\.html?|\/|$)/i.test(url.pathname);
}

function publicImage(value) {
  const url = parseUrl(value);
  if (!url || (url.port && !['80', '443'].includes(url.port))) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // Image hosts must be public DNS names. Literal IPs are deliberately excluded.
  if (!host.includes('.') || isIP(host.replace(/^\[|\]$/g, '')) || /^[\d.]+$/.test(host)) return null;
  if (/(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example)$/.test(host)) return null;
  if (host.endsWith('.localhost') || host.endsWith('.local') || /^(?:metadata|metadata\.google\.internal)$/.test(host)) return null;
  if (!/^[a-z\d.-]+$/i.test(host)) return null;
  if (/video[-_]?snapshot/i.test(host) || /\.(?:mp4|webm|mov)(?:[./]|$)|video[-_]?(?:cover|snapshot)/i.test(url.pathname)) return null;
  url.hash = '';
  return url.href;
}

export function imageKey(value) {
  const url = new URL(value);
  if (!/(?:^|\.)pddpic\.com$/i.test(url.hostname)) return value;
  const essential = [...url.searchParams].filter(([name]) => !/^(?:imageMogr\d*|imageView\d*)(?:\/|$)/i.test(name)).sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
  return `pddpic:${url.pathname}?${new URLSearchParams(essential)}`;
}

function normalizeSpecs(value) {
  let entries = [];
  if (Array.isArray(value)) entries = value;
  else if (value && typeof value === 'object') entries = Object.entries(value).map(([name, val]) => ({ name, value: val }));
  return [...new Set(entries.slice(0, 200).map(entry => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const name = cleanText(entry.name ?? entry.key ?? '', 100);
      const val = cleanText(entry.value ?? '', 400);
      return name && val ? `${name}: ${val}` : val || name;
    }
    return cleanText(entry, 500);
  }).filter(Boolean))].slice(0, LIMITS.specs);
}

function normalizeVariantGroups(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > 8) throw new SourceValidationError('采集的规格分组格式无效或数量过多。');
  const names = new Set();
  return input.map(group => {
    if (!group || typeof group !== 'object' || Array.isArray(group) || !Array.isArray(group.values) || !group.values.length || group.values.length > 36) throw new SourceValidationError('规格组选项格式不正确。');
    const name = cleanText(group.name, 40);
    if (!name || names.has(name)) throw new SourceValidationError('规格分组名称缺失或重复。');
    names.add(name);
    const seen = new Set();
    const values = group.values.map(option => {
      const label = cleanText(option?.label, 100);
      if (!label || seen.has(label)) throw new SourceValidationError('规格选项缺失或重复。');
      seen.add(label);
      const image = option?.image ? publicImage(option.image) : null;
      return { label, ...(image ? { image } : {}) };
    });
    return { name, values };
  });
}
function normalizeSkuCombinations(input,groups){
  if(input==null)return [];
  if(!Array.isArray(input)||input.length>1000||(!groups.length&&input.length))throw new SourceValidationError('真实 SKU 组合记录格式错误或过多。');
  const unique=new Set();
  return input.map(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row)||!Array.isArray(row.selection)||row.selection.length!==groups.length)throw new SourceValidationError('真实 SKU 行必须对应每个规格分组。');
    const selection=groups.map(group=>{
      const matches=row.selection.filter(item=>item?.name===group.name),value=cleanText(matches[0]?.value,100);
      if(matches.length!==1||!group.values.some(option=>option.label===value))throw new SourceValidationError('SKU 组合存在未采集的选项或重复分组。');
      return {name:group.name,value};
    });
    const key=JSON.stringify(selection);
    if(unique.has(key))throw new SourceValidationError('同一个真实 SKU 组合不能重复。');
    unique.add(key);
    const record={selection};
    if(row.source_sku_id!=null){if(!/^\d{1,50}$/.test(String(row.source_sku_id)))throw new SourceValidationError('SKU 来源编号无效。');record.source_sku_id=String(row.source_sku_id);}
    if(row.image!=null){const image=publicImage(row.image);if(!image)throw new SourceValidationError('SKU 专属图片必须是公开图片地址。');record.image=image;}
    if(row.price_evidence!=null){
      const {field,raw}=row.price_evidence;
      if(!['group_price','normal_price','sku_price'].includes(field)||!/^\d+(?:\.\d+)?$/.test(String(raw))||String(raw).length>30)throw new SourceValidationError('SKU 报价证据不合法。');
      record.price_evidence={field,raw:String(raw)};
    }
    if(row.stock_evidence!=null){
      const {field,raw}=row.stock_evidence;
      if(field!=='quantity'||!Number.isSafeInteger(raw)||raw<0)throw new SourceValidationError('SKU 库存原始证据不合法。');
      record.stock_evidence={field,raw};
    }
    return record;
  });
}
function normalizeSelectedVariant(input, groups) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > groups.length) throw new SourceValidationError('销售规格选择格式无效。');
  const selections = [], used = new Set();
  for (const entry of input) {
    const name = cleanText(entry?.name, 40), value = cleanText(entry?.value, 100);
    const group = groups.find(item => item.name === name);
    if (!group || !group.values.some(option => option.label === value) || used.has(name)) throw new SourceValidationError('所选销售规格不属于当前商品已采集的真实选项，请重新采集并选择。');
    selections.push({ name, value }); used.add(name);
  }
  // Partial selection is not a verified SKU; refuse to persist a misleading half-selection.
  if (selections.length && selections.length !== groups.length) throw new SourceValidationError('请选完所有规格分组后保存，不能将部分组合当成销售 SKU。');
  return groups.filter(group => used.has(group.name)).map(group => selections.find(item => item.name === group.name));
}

function normalizeOzonVariant(input) {
  if(input==null)return null;
  if(!input||typeof input!=='object'||Array.isArray(input))throw new SourceValidationError('Ozon 规格映射必须是对象。');
  const axis=cleanText(input.axis,20),label=cleanText(input.axis_label,40),value=cleanText(input.value,100),family=cleanText(input.family_key,80),notes=cleanText(input.notes||'',500);
  if(!['volume','color','size','quantity','model','custom','weight','scent','diameter','memory','cover','pattern'].includes(axis)||!label||!value||!/^PDD-[A-Z0-9-]{1,60}$/.test(family))throw new SourceValidationError('Ozon 规格映射缺少有效的规格类型、展示值或组合标识。');
  const attributeId=input.attribute_id==null?null:Number(input.attribute_id);
  if(attributeId!==null&&(!Number.isSafeInteger(attributeId)||attributeId<=0))throw new SourceValidationError('Ozon 变体属性 ID 无效。');
  return {axis,axis_label:label,value,family_key:family,notes,...(attributeId!==null?{attribute_id:attributeId}:{})};
}
export function normalizeSource(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SourceValidationError('商品记录必须是 JSON 对象。');
  if (!isSupportedProductUrl(input.url)) throw new SourceValidationError('请使用拼多多商品页链接（goods.html 等），不支持首页、登录页或其他网站。');
  const title = cleanText(input.title, LIMITS.title);
  if (!title) throw new SourceValidationError('未获取到商品标题，请在采集预览中填写后重试。');
  if (/^(?:拼多多(?:商城|购物|官网|APP)?|登录|请登录|用户登录|安全验证|验证|页面不存在|访问异常|页面已失效|商品不存在|商品已下架)[\s!！。.]*$/i.test(title)) throw new SourceValidationError('当前页面未显示可用商品资料，请先手动完成登录或验证，再重新采集。');
  const suppliedImages = Array.isArray(input.images) ? input.images : [];
  const validImages = suppliedImages.slice(0, 200).map(item => publicImage(typeof item === 'string' ? item : item?.url ?? item?.src)).filter(Boolean);
  const uniqueImages = new Map();
  for (const url of validImages) if (!uniqueImages.has(imageKey(url))) uniqueImages.set(imageKey(url), url);
  const images = [...uniqueImages.values()].slice(0, LIMITS.images);
  const warnings = Array.isArray(input.warnings) ? input.warnings.slice(0, 16).map(value => cleanText(value, 300)).filter(Boolean) : [];
  if (suppliedImages.length !== validImages.length) warnings.push('已忽略无效、本地地址或非公开域名图片；图片需要可公开访问。');
  if (uniqueImages.size > LIMITS.images) warnings.push(`最多保留 ${LIMITS.images} 张图片，请按需分批处理。`);
  if (!images.length) warnings.push('未采集到可用图片，请手动检查商品页并补充。');
  warnings.push('仅记录页面可读取的信息；SKU、库存、重量、尺寸和材质需要人工核实，不会自动推断。');
  const parsedDate = typeof input.capturedAt === 'string' ? Date.parse(input.capturedAt) : NaN;
  const url = new URL(input.url.trim());
  url.hash = '';
  const goodsId = url.searchParams.get('goods_id') || url.searchParams.get('goodsId');
  if (goodsId && /^\d{1,30}$/.test(goodsId)) { url.search = ''; url.searchParams.set('goods_id', goodsId); }
  const variant_groups = normalizeVariantGroups(input.variant_groups);
  const sku_combinations=normalizeSkuCombinations(input.sku_combinations,variant_groups);
  const selected_variant = normalizeSelectedVariant(input.selected_variant, variant_groups);
  if(sku_combinations.length&&selected_variant.length&&!sku_combinations.some(row=>JSON.stringify(row.selection)===JSON.stringify(selected_variant)))throw new SourceValidationError('所选组合不在真实 SKU 列表中，不能推断可售组合。');
  const ozon_variant = normalizeOzonVariant(input.ozon_variant);
  if(ozon_variant && selected_variant.length!==variant_groups.length)throw new SourceValidationError('Ozon 变体映射必须绑定到真实、完整的拼多多销售规格。');
  return {
    url: url.href,
    title,
    description: cleanText(input.description, LIMITS.description),
    images,
    specs: normalizeSpecs(input.specs),
    ...(variant_groups.length ? { variant_groups } : {}),
    ...(sku_combinations.length ? { sku_combinations } : {}),
    ...(selected_variant.length ? { selected_variant } : {}),
    ...(ozon_variant ? {ozon_variant} : {}),
    price: cleanText(input.price, 100),
    capturedAt: Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : new Date().toISOString(),
    warnings: [...new Set(warnings)].slice(0, 20),
  };
}

export function sourceHash(source) {
  const normalized = normalizeSource(source);
  return createHash('sha256').update(JSON.stringify({
    url: normalized.url,
    title: normalized.title,
    description: normalized.description,
    images: normalized.images,
    specs: [...normalized.specs].sort(),
    ...(normalized.variant_groups?.length ? {variant_groups: normalized.variant_groups} : {}),
    ...(normalized.sku_combinations?.length ? {sku_combinations: normalized.sku_combinations} : {}),
    ...(normalized.selected_variant?.length ? {selected_variant: normalized.selected_variant} : {}),
    ...(normalized.ozon_variant ? {ozon_variant:normalized.ozon_variant} : {}),
    price: normalized.price,
  })).digest('hex');
}

export { LIMITS as SOURCE_LIMITS };
