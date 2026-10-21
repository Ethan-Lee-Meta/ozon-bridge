import { InputError, validateSchema } from './formats.mjs';

export const FIXED_COST_IDS = ['purchase', 'domestic_shipping', 'packaging_handling', 'cross_border_shipping', 'warehouse_fulfillment', 'other_fixed'];
export const SALE_RATE_IDS = ['platform_commission', 'payment_fx', 'tax', 'promotion', 'after_sales_reserve', 'logistics_surcharge', 'other_rate'];
const CURRENCIES = new Set(['CNY', 'RUB', 'USD', 'EUR', 'BYN', 'KZT']);
const evidence = {
  basis: { type: 'string', maxLength: 1200 }, source_urls: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 2048 } }, estimated: { type: 'boolean' },
};
const numberOrNull = { type: ['number', 'null'], minimum: 0 };
const currency = { type: ['string', 'null'], description: '明确的货币代码；未知用 null。不是网页上的货币符号。' };
export const pricingInputSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema', title: '商品桥单件净利率定价输入 v1.0',
  type: 'object', additionalProperties: false,
  required: ['schema_version', 'kind', 'currency_code', 'fixed_costs', 'sale_rates', 'exchange_rates'],
  properties: {
    schema_version: { const: '1.0' }, kind: { const: 'ozon-pricing' }, currency_code: currency,
    product_id: { type: 'string', maxLength: 200 }, source_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    target_net_margin: { type: 'number', minimum: 0, default: 0.25, description: '净利润/实际售价；0.25 表示25%，不是成本加价率。必须小于1。' },
    price_step: { type: 'number', minimum: 0, default: 0.01, description: '向上舍入步长，必须是正的整分金额，例如0.01、0.1、1。' },
    note: { type: 'string', maxLength: 2000 },
    fixed_costs: { type: 'object', additionalProperties: false, required: FIXED_COST_IDS, properties: Object.fromEntries(FIXED_COST_IDS.map(key => [key, { $ref: '#/$defs/fixed' }])) },
    sale_rates: { type: 'object', additionalProperties: false, required: SALE_RATE_IDS, properties: Object.fromEntries(SALE_RATE_IDS.map(key => [key, { $ref: '#/$defs/rate' }])) },
    exchange_rates: { type: 'array', maxItems: 30, items: { type: 'object', additionalProperties: false, required: ['from', 'to', 'rate', 'basis', 'source_urls', 'estimated'], properties: { from: { type: 'string' }, to: { type: 'string' }, rate: numberOrNull, ...evidence } } },
  },
  $defs: {
    fixed: { type: 'object', additionalProperties: false, required: ['amount', 'currency_code', 'basis', 'source_urls', 'estimated'], properties: { amount: numberOrNull, currency_code: currency, ...evidence } },
    rate: { type: 'object', additionalProperties: false, required: ['model', 'rate', 'basis', 'source_urls', 'estimated'], properties: {
      model: { enum: ['flat', 'tiered', 'nonlinear'], description: 'flat/tiered 均严格按最终实际售价计费。非此基数或存在最低/最高费额等用nonlinear，当前拒绝自动定价。' },
      rate: numberOrNull, ...evidence,
      tier_currency_code: currency,
      tiers: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'object', additionalProperties: false, required: ['min_exclusive', 'max_inclusive', 'rate'], properties: {
        min_exclusive: numberOrNull, max_inclusive: numberOrNull, rate: numberOrNull,
      } } },
    } },
  },
};

export function pricingTemplate() {
  const fixed = () => ({ amount: null, currency_code: null, basis: '待填写实际每件成本；明确无此项时写0并说明。', source_urls: [], estimated: false });
  const rate = () => ({ model: 'flat', rate: null, basis: '待核对实际按售价扣费比例；明确无此项时写0并说明。', source_urls: [], estimated: false });
  return {
    schema_version: '1.0', kind: 'ozon-pricing', currency_code: null, target_net_margin: 0.25, price_step: 0.01,
    note: '仅格式模板，不含本商品真实费率。先确认店铺合同币种、类目/履约模式与物流报价。比例用小数，例如25%写0.25；金额为每件分摊。分档区间为(min_exclusive,max_inclusive]，首档下界和末档上界为null，须完整连续。',
    fixed_costs: Object.fromEntries(FIXED_COST_IDS.map(key => [key, fixed()])),
    sale_rates: Object.fromEntries(SALE_RATE_IDS.map(key => [key, rate()])), exchange_rates: [],
  };
}

// Exact rational arithmetic prevents binary floating point from rounding a boundary price into the wrong tier.
const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a; };
const rational = (n, d = 1n) => {
  if (!d) throw new InputError('定价计算出现零分母。');
  if (d < 0n) { n = -n; d = -d; }
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
};
function decimal(value) {
  if (!Number.isFinite(value)) throw new InputError('金额与费率必须是有限数字。');
  const [mantissa, exponentText = '0'] = String(value).toLowerCase().split('e');
  const exponent = Number(exponentText);
  const [whole, fraction = ''] = mantissa.split('.');
  const scale = fraction.length - exponent;
  if (Math.abs(scale) > 18) throw new InputError('金额或费率的小数精度超过18位。');
  const numerator = BigInt(whole + fraction);
  return scale >= 0 ? rational(numerator, 10n ** BigInt(scale)) : rational(numerator * 10n ** BigInt(-scale));
}
const ZERO = rational(0n), ONE = rational(1n);
const add = (a, b) => rational(a.n * b.d + b.n * a.d, a.d * b.d);
const subtract = (a, b) => rational(a.n * b.d - b.n * a.d, a.d * b.d);
const multiply = (a, b) => rational(a.n * b.n, a.d * b.d);
const divide = (a, b) => rational(a.n * b.d, a.d * b.n);
const compare = (a, b) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
const sum = list => list.reduce(add, ZERO);
const ceil = value => value.n / value.d + (value.n % value.d > 0n ? 1n : 0n);
const upward = (value, step) => multiply(rational(ceil(divide(value, step))), step);
const nextAbove = (value, step) => multiply(rational(divide(value, step).n / divide(value, step).d + 1n), step);
const numeric = value => Number(value.n) / Number(value.d);
function money(value, digits = 6) {
  const factor = 10n ** BigInt(digits);
  const absolute = value.n < 0n ? -value.n : value.n;
  const rounded = (absolute * factor * 2n + value.d) / (2n * value.d);
  const raw = rounded.toString().padStart(digits + 1, '0');
  const unsigned = digits ? `${raw.slice(0, -digits)}.${raw.slice(-digits)}` : raw;
  return value.n < 0n ? `-${unsigned}` : unsigned;
}

export function parsePricingInput(raw) {
  let input = raw;
  if (typeof raw === 'string') {
    try { input = JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { throw new InputError('定价输入必须是 UTF-8 JSON，不要包含 Markdown 代码块。'); }
  }
  validateSchema(input, pricingInputSchema);
  return input;
}

export function calculatePrice(raw) {
  const input = parsePricingInput(raw);
  const margin = input.target_net_margin ?? 0.25;
  const stepNumber = input.price_step ?? 0.01;
  const report = {
    schema_version: '1.0', kind: 'ozon-pricing-report', ...(input.product_id ? { product_id: input.product_id } : {}), ...(input.source_hash ? { source_hash: input.source_hash } : {}),
    currency_code: input.currency_code, target_net_margin: margin, margin_basis: 'net_profit_over_actual_sale_price', price_step: stepNumber,
    ready: false, price: null, estimated: false,
    formula: {
      general: '净利润(P)=P−每件固定成本−各项按实际售价扣费(P)；净利润(P)/P≥目标净利率',
      linear: 'P=每件固定成本/(1−目标净利率−各项按售价费率合计)，在最终售价所在档位成立后向上舍入并复算',
      rounding: '按price_step向上舍入；分档区间为(min_exclusive,max_inclusive]；选择满足目标的最低有效售价。',
    },
    fixed_costs: [], sale_rates: [], exchange_rates_used: [],
    totals: { fixed_costs: null, sale_rate_sum: null, total_cost: null, net_profit: null, net_margin: null, markup_over_cost: null },
    missing_fields: [], issues: [], warnings: [],
  };
  const problem = (field, message) => { if (!report.missing_fields.includes(field)) report.missing_fields.push(field); report.issues.push({ field, message }); };
  if (!CURRENCIES.has(input.currency_code)) problem('currency_code', '需要确认店铺合同币种，不能从货币符号或模板猜测。');
  if (!(margin >= 0 && margin < 1)) problem('target_net_margin', '净利率必须在0（含）与1（不含）之间；0.25表示售价的25%。');
  let step;
  if (!(stepNumber > 0 && stepNumber <= 10000)) problem('price_step', '舍入步长必须为正数且不超过10000。');
  else {
    step = decimal(stepNumber);
    const cents = multiply(step, rational(100n));
    if (cents.d !== 1n) problem('price_step', 'Ozon售价最多保留两位小数；步长必须是整分金额。');
  }
  const fxCache = new Map();
  function conversion(from, to, at) {
    if (!CURRENCIES.has(from) || !CURRENCIES.has(to)) { problem(at, '成本或分档币种未知；须明确币种与换算。'); return null; }
    if (from === to) return ONE;
    const key = `${from}:${to}`;
    if (fxCache.has(key)) return fxCache.get(key);
    const matches = input.exchange_rates.map((rate, index) => ({ rate, index })).filter(({ rate }) => rate.from === from && rate.to === to || rate.from === to && rate.to === from);
    if (matches.length !== 1) { problem(at, matches.length ? '同一币种对有重复汇率，请保留一份明确汇率依据。' : `缺少${from}与${to}之间的明确换算汇率。`); return null; }
    const { rate, index } = matches[0];
    if (!(rate.rate > 0) || !rate.basis.trim()) { problem(`exchange_rates[${index}]`, '汇率须大于零且有商家结算/换算依据。'); return null; }
    const inverse = rate.from !== from;
    const factor = inverse ? divide(ONE, decimal(rate.rate)) : decimal(rate.rate);
    report.exchange_rates_used.push({ from, to, input_rate: rate.rate, input_from: rate.from, input_to: rate.to, inverse, effective_rate: numeric(factor), basis: rate.basis, source_urls: rate.source_urls, estimated: rate.estimated });
    report.estimated ||= rate.estimated;
    fxCache.set(key, factor);
    return factor;
  }
  const fixedValues = [];
  for (const id of FIXED_COST_IDS) {
    const item = input.fixed_costs[id];
    const line = { id, amount_original: item.amount, currency_code: item.currency_code, amount_in_pricing_currency: null, basis: item.basis, source_urls: item.source_urls, estimated: item.estimated };
    report.fixed_costs.push(line);
    report.estimated ||= item.estimated;
    if (item.amount === null) { problem(`fixed_costs.${id}.amount`, '成本未知；明确没有此项才能填写0。'); continue; }
    if (!item.basis.trim()) problem(`fixed_costs.${id}.basis`, '已填写的成本（包括0）需要依据；0应说明无此费用的原因。');
    const factor = conversion(item.currency_code, input.currency_code, `fixed_costs.${id}.currency_code`);
    if (factor) {
      const value = multiply(decimal(item.amount), factor);
      fixedValues.push(value);
      line.amount_in_pricing_currency = money(value);
    }
  }
  const rateModels = [];
  for (const id of SALE_RATE_IDS) {
    const item = input.sale_rates[id];
    report.sale_rates.push({ id, model: item.model, rate: item.rate, amount: null, selected_tier: null, basis: item.basis, source_urls: item.source_urls, estimated: item.estimated });
    if (!item.basis.trim()) problem(`sale_rates.${id}.basis`, '费率（包括0）须说明适用类目/履约模式/报价或无需此项的依据。');
    report.estimated ||= item.estimated;
    if (item.model === 'nonlinear') { problem(`sale_rates.${id}.model`, '当前只支持按最终售价线性扣费或完整分档费率；最低/最高收费、按利润征税等非线性规则不能假装按售价计费。'); continue; }
    if (item.model === 'flat') {
      if (item.tiers?.length) problem(`sale_rates.${id}.tiers`, 'flat模型不能同时附带分档；请明确选择tiered。');
      if (item.rate === null) { problem(`sale_rates.${id}.rate`, '实际费率未知；明确无此项才填写0。'); continue; }
      rateModels.push({ id, tiers: [{ min: null, max: null, rate: decimal(item.rate), original: null }] });
      continue;
    }
    if (item.rate !== null) problem(`sale_rates.${id}.rate`, 'tiered模型的rate应为null，各档分别填写费率。');
    if (!item.tiers?.length) { problem(`sale_rates.${id}.tiers`, '分档费率缺少完整档位。'); continue; }
    const factor = conversion(input.currency_code, item.tier_currency_code, `sale_rates.${id}.tier_currency_code`);
    const tiers = [];
    let previousMax = null;
    for (const [index, tier] of item.tiers.entries()) {
      const at = `sale_rates.${id}.tiers[${index}]`;
      if (index === 0 && tier.min_exclusive !== null || index > 0 && tier.min_exclusive !== previousMax || index < item.tiers.length - 1 && tier.max_inclusive === null || index === item.tiers.length - 1 && tier.max_inclusive !== null) problem(at, '分档必须从首档null下界连续覆盖到末档null上界，不能有缺口或重叠。');
      if (tier.max_inclusive !== null && (tier.max_inclusive <= (tier.min_exclusive ?? 0))) problem(at, '分档上界必须大于下界且为正数。');
      if (tier.rate === null) problem(`${at}.rate`, '该档费率未知。');
      previousMax = tier.max_inclusive;
      if (factor && tier.rate !== null) tiers.push({ min: tier.min_exclusive === null ? null : divide(decimal(tier.min_exclusive), factor), max: tier.max_inclusive === null ? null : divide(decimal(tier.max_inclusive), factor), rate: decimal(tier.rate), original: { index, min_exclusive: tier.min_exclusive, max_inclusive: tier.max_inclusive, currency_code: item.tier_currency_code, rate: tier.rate } });
    }
    if (tiers.length === item.tiers.length) rateModels.push({ id, tiers });
  }
  if (fixedValues.length === FIXED_COST_IDS.length) report.totals.fixed_costs = money(sum(fixedValues));
  if (report.missing_fields.length) return report;
  const fixed = sum(fixedValues);
  const bounds = rateModels.flatMap(model => model.tiers.flatMap(tier => tier.max ? [tier.max] : []));
  const uniqueBounds = [...new Map(bounds.map(bound => [`${bound.n}/${bound.d}`, bound])).values()].sort(compare);
  const intervals = [ZERO, ...uniqueBounds].map((min, index, array) => ({ min, max: array[index + 1] ?? null }));
  const candidates = [];
  let blockedDenominator = false;
  for (const interval of intervals) {
    const representative = interval.max ? divide(add(interval.min, interval.max), rational(2n)) : add(interval.min, ONE);
    const selections = rateModels.map(model => ({ id: model.id, tier: model.tiers.find(tier => (!tier.min || compare(representative, tier.min) > 0) && (!tier.max || compare(representative, tier.max) <= 0)) }));
    if (selections.some(selection => !selection.tier)) continue;
    const rateSum = sum(selections.map(selection => selection.tier.rate));
    const denominator = subtract(subtract(ONE, decimal(margin)), rateSum);
    if (compare(denominator, ZERO) <= 0) { blockedDenominator = true; continue; }
    let price = upward(divide(fixed, denominator), step);
    const minimumInInterval = nextAbove(interval.min, step);
    if (compare(price, minimumInInterval) < 0) price = minimumInInterval;
    if (interval.max && compare(price, interval.max) > 0) continue;
    // Repeat the final-price tier test after upward rounding, including converted tier boundaries.
    if (selections.some(({ tier }) => tier.min && compare(price, tier.min) <= 0 || tier.max && compare(price, tier.max) > 0)) continue;
    const fees = selections.map(selection => multiply(price, selection.tier.rate));
    const total = add(fixed, sum(fees));
    const profit = subtract(price, total);
    if (compare(divide(profit, price), decimal(margin)) < 0) continue;
    candidates.push({ price, selections, fees, rateSum, total, profit, denominator });
  }
  if (!candidates.length) {
    problem('pricing_solution', blockedDenominator ? '适用档位的1−目标净利率−费率合计不大于0，或舍入后无满足档位的价格；拒绝输出售价。' : '没有同时满足目标、舍入步长及最终售价档位的解；请核对分档规则。');
    return report;
  }
  const chosen = candidates.sort((a, b) => compare(a.price, b.price))[0];
  report.ready = true;
  report.price = money(chosen.price, 2);
  report.formula.applied = `${money(fixed)} / (1 - ${margin} - ${numeric(chosen.rateSum)})，按${stepNumber}向上舍入并核对最终档位`;
  for (const [index, selection] of chosen.selections.entries()) {
    const line = report.sale_rates.find(item => item.id === selection.id);
    line.rate = numeric(selection.tier.rate);
    line.amount = money(chosen.fees[index]);
    line.selected_tier = selection.tier.original;
  }
  Object.assign(report.totals, { sale_rate_sum: numeric(chosen.rateSum), total_cost: money(chosen.total), net_profit: money(chosen.profit), net_margin: numeric(divide(chosen.profit, chosen.price)), markup_over_cost: chosen.total.n === 0n ? null : numeric(divide(chosen.profit, chosen.total)) });
  if (report.estimated) report.warnings.push('含商家标记的估算费用或汇率，结果是测算利润，不是已发生结算利润。');
  return report;
}
