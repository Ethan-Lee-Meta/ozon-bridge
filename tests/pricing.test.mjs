import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { calculatePrice, pricingTemplate, pricingInputSchema, FIXED_COST_IDS, SALE_RATE_IDS } from '../lib/pricing.mjs';
import { runPricingCli } from '../scripts/price-product.mjs';

function complete() {
  const input = pricingTemplate();
  input.currency_code = 'CNY';
  for (const id of FIXED_COST_IDS) Object.assign(input.fixed_costs[id], { amount: 0, currency_code: 'CNY', basis: '测试假设明确没有此项，不是真实费率。' });
  for (const id of SALE_RATE_IDS) Object.assign(input.sale_rates[id], { rate: 0, basis: '测试假设明确无此项，不是真实费率。' });
  input.fixed_costs.purchase.amount = 75;
  return input;
}
const tiered = tiers => ({ model: 'tiered', rate: null, tier_currency_code: 'CNY', tiers, basis: '仅数学测试的虚构分档，不是Ozon费率。', source_urls: [], estimated: false });

test('pricing default 25% is net margin on sale revenue, not 25% markup over cost', () => {
  const input = complete();
  delete input.target_net_margin;
  const report = calculatePrice(input);
  assert.equal(report.ready, true);
  assert.equal(report.price, '100.00');
  assert.equal(report.totals.net_profit, '25.000000');
  assert.equal(report.totals.net_margin, 0.25);
  assert.ok(Math.abs(report.totals.markup_over_cost - 1 / 3) < 1e-12);
  assert.equal(report.target_net_margin, 0.25);
});

test('pricing includes all fixed and sale-based costs, rounds upward and recomputes achieved margin', () => {
  const input = complete();
  input.fixed_costs.purchase.amount = 50.02;
  input.fixed_costs.cross_border_shipping.amount = 20;
  input.fixed_costs.packaging_handling.amount = 2;
  input.sale_rates.platform_commission.rate = 0.1;
  input.sale_rates.payment_fx.rate = 0.02;
  input.price_step = 0.1;
  const report = calculatePrice(input);
  assert.equal(report.price, '114.40');
  assert.equal(report.totals.fixed_costs, '72.020000');
  assert.equal(report.sale_rates.find(line => line.id === 'platform_commission').amount, '11.440000');
  assert.equal(report.sale_rates.find(line => line.id === 'payment_fx').amount, '2.288000');
  assert.ok(report.totals.net_margin >= 0.25);
  assert.equal(report.ready, true);
});

test('pricing unknown costs/rates and unknown contract currency remain null instead of becoming zero', () => {
  const report = calculatePrice(pricingTemplate());
  assert.equal(report.ready, false);
  assert.equal(report.price, null);
  assert.ok(report.missing_fields.includes('currency_code'));
  assert.ok(report.missing_fields.includes('fixed_costs.cross_border_shipping.amount'));
  assert.ok(report.missing_fields.includes('sale_rates.tax.rate'));
  const input = complete();
  input.fixed_costs.domestic_shipping.amount = null;
  assert.equal(calculatePrice(input).price, null);
  input.fixed_costs.domestic_shipping.estimated = true;
  assert.equal(calculatePrice(input).estimated, true, 'an unresolved estimated line remains marked in the report');
});

test('pricing explicit zero needs an explanation and malformed or omitted cost structure is rejected', () => {
  const input = complete();
  input.sale_rates.payment_fx.basis = '';
  assert.equal(calculatePrice(input).ready, false);
  input.sale_rates.payment_fx.basis = '明确无此费用。';
  delete input.fixed_costs.other_fixed;
  assert.throws(() => calculatePrice(input), /other_fixed/);
  const bad = complete();
  bad.sale_rates.tax.rate = -0.1;
  assert.throws(() => calculatePrice(bad));
});

test('pricing rejects invalid margin, sub-cent steps, and nonpositive denominator', () => {
  for (const mutate of [
    input => { input.target_net_margin = 1; },
    input => { input.price_step = 0.001; },
    input => { input.price_step = 0; },
    input => { input.sale_rates.platform_commission.rate = 0.75; },
    input => { input.sale_rates.platform_commission.rate = 0.8; },
  ]) {
    const input = complete(); mutate(input);
    const report = calculatePrice(input);
    assert.equal(report.ready, false);
    assert.equal(report.price, null);
  }
});

test('pricing exact decimal arithmetic does not add a cent at a floating-point boundary', () => {
  const input = complete();
  input.fixed_costs.purchase.amount = 0.63;
  input.sale_rates.platform_commission.rate = 0.12;
  assert.equal(calculatePrice(input).price, '1.00');
});

test('pricing currency mismatch requires an evidenced exchange rate and records inverse conversion', () => {
  const input = complete();
  input.fixed_costs.purchase.currency_code = 'RUB';
  assert.equal(calculatePrice(input).ready, false);
  input.exchange_rates.push({ from: 'CNY', to: 'RUB', rate: 10, basis: '测试汇率，非当前牌价。', source_urls: [], estimated: true });
  const report = calculatePrice(input);
  assert.equal(report.price, '10.00');
  assert.equal(report.exchange_rates_used[0].inverse, true);
  assert.equal(report.estimated, true);
  assert.ok(report.warnings.some(message => message.includes('估算')));
  input.exchange_rates[0].rate = null;
  assert.equal(calculatePrice(input).price, null);
});

test('pricing chooses a self-consistent final tier and rechecks the rounded price against thresholds', () => {
  const input = complete();
  input.fixed_costs.purchase.amount = 70;
  input.sale_rates.platform_commission = tiered([{ min_exclusive: null, max_inclusive: 100, rate: 0.1 }, { min_exclusive: 100, max_inclusive: null, rate: 0.2 }]);
  const report = calculatePrice(input);
  assert.equal(report.price, '127.28');
  assert.equal(report.sale_rates.find(line => line.id === 'platform_commission').selected_tier.index, 1);
  assert.ok(report.totals.net_margin >= 0.25);
  input.fixed_costs.purchase.amount = 65;
  assert.equal(calculatePrice(input).price, '100.00', 'upper boundary belongs to the first tier');
});

test('pricing a downward fee transition may require the next price step above a tier boundary', () => {
  const input = complete();
  input.fixed_costs.purchase.amount = 74;
  input.sale_rates.platform_commission = tiered([{ min_exclusive: null, max_inclusive: 100, rate: 0.3 }, { min_exclusive: 100, max_inclusive: null, rate: 0 }]);
  const report = calculatePrice(input);
  assert.equal(report.price, '100.01');
  assert.ok(report.totals.net_margin >= 0.25);
});

test('pricing can combine tier schedules in different currencies using an explicit rate', () => {
  const input = complete();
  input.fixed_costs.purchase.amount = 70;
  input.sale_rates.platform_commission = { ...tiered([{ min_exclusive: null, max_inclusive: 1000, rate: 0.1 }, { min_exclusive: 1000, max_inclusive: null, rate: 0.2 }]), tier_currency_code: 'RUB' };
  input.sale_rates.logistics_surcharge = tiered([{ min_exclusive: null, max_inclusive: 120, rate: 0.01 }, { min_exclusive: 120, max_inclusive: null, rate: 0.02 }]);
  assert.equal(calculatePrice(input).ready, false);
  input.exchange_rates.push({ from: 'CNY', to: 'RUB', rate: 10, basis: '仅测试的明确换算。', source_urls: [], estimated: false });
  const report = calculatePrice(input);
  assert.equal(report.price, '132.08');
  assert.equal(report.sale_rates.find(line => line.id === 'platform_commission').rate, 0.2);
  assert.equal(report.sale_rates.find(line => line.id === 'logistics_surcharge').rate, 0.02);
});

test('pricing refuses incomplete/overlapping fee tiers and explicitly unsupported nonlinear fees', () => {
  for (const tiers of [
    [{ min_exclusive: 0, max_inclusive: null, rate: 0.1 }],
    [{ min_exclusive: null, max_inclusive: 100, rate: 0.1 }],
    [{ min_exclusive: null, max_inclusive: 100, rate: 0.1 }, { min_exclusive: 90, max_inclusive: null, rate: 0.2 }],
    [{ min_exclusive: null, max_inclusive: 100, rate: null }, { min_exclusive: 100, max_inclusive: null, rate: 0.2 }],
  ]) {
    const input = complete(); input.sale_rates.platform_commission = tiered(tiers);
    assert.equal(calculatePrice(input).ready, false);
  }
  const input = complete(); input.sale_rates.tax.model = 'nonlinear';
  const report = calculatePrice(input);
  assert.equal(report.price, null);
  assert.ok(report.issues.some(issue => issue.message.includes('非线性')));
});

test('pricing exported schema and template match the checked-in fixed format', async () => {
  assert.deepEqual(JSON.parse(await readFile(new URL('../schemas/pricing-input.schema.json', import.meta.url), 'utf8')), pricingInputSchema);
  assert.deepEqual(JSON.parse(await readFile(new URL('../examples/template.pricing-input.json', import.meta.url), 'utf8')), pricingTemplate());
});

test('pricing CLI saves an incomplete evidence report with exit0, supports BOM, and never overwrites its input', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ozon-pricing-test-'));
  t.after(async () => {
    const resolved = path.resolve(directory);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('ozon-pricing-test-'));
    await rm(resolved, { recursive: true, force: true });
  });
  const source = path.join(directory, 'pricing-input.json'), output = path.join(directory, 'pricing-report.json');
  const original = '\uFEFF' + JSON.stringify(pricingTemplate());
  await writeFile(source, original, 'utf8');
  const lines = [];
  const args = ['--input', source, '--output', output];
  assert.equal(await runPricingCli(args, line => lines.push(JSON.parse(line))), 0);
  const report = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(report.ready, false);
  assert.equal(report.price, null);
  assert.ok(report.missing_fields.length > 0);
  assert.equal(lines[0].ok, true);
  assert.equal(await runPricingCli(args, () => {}), 1);
  assert.equal(await runPricingCli([...args, '--force'], () => {}), 0);
  assert.equal(await runPricingCli(['--input', source, '--output', source, '--force'], () => {}), 1);
  assert.equal(await readFile(source, 'utf8'), original);
});
