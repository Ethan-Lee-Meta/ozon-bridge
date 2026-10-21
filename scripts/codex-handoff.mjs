#!/usr/bin/env node
// Offline file preparation/validation only. This module never calls an API or opens the app store.
import path from 'node:path';
import { readFile, writeFile, realpath, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { VERSION, InputError, conversionSchema, checkDraftShape, validateSchema } from '../lib/formats.mjs';
import { validateDraft } from '../lib/ozon.mjs';

const PACKAGE_FIELDS = ['depth', 'width', 'height', 'weight'];
const POLICIES = new Set(['allowed_with_evidence', 'measured_or_supplier_only']);
const CURRENCIES = new Set(['RUB', 'USD', 'EUR', 'CNY', 'BYN', 'KZT']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const parsedJson = (raw, label) => {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw.replace(/^\uFEFF/, '')); }
  catch { throw new InputError(`${label} JSON 无法解析；请提供 UTF-8 JSON，不要包含 Markdown 代码块。`); }
};

export function parseCodexInput(raw) {
  const input = parsedJson(raw, '输入');
  if (!object(input) || input.schema_version !== VERSION || input.kind !== 'codex-input') throw new InputError('输入必须是软件导出的 codex-input v1.0。');
  if (typeof input.batch_id !== 'string' || !input.batch_id.trim()) throw new InputError('输入缺少 batch_id。');
  if (!POLICIES.has(input.package_estimation)) throw new InputError('输入中的 package_estimation 不受支持。请重新导出批次。');
  if (!Array.isArray(input.products) || !input.products.length || input.products.length > 100) throw new InputError('输入 products 必须包含 1–100 条商品。');
  const ids = new Set();
  for (const product of input.products) {
    if (!object(product) || typeof product.id !== 'string' || !product.id || ids.has(product.id)) throw new InputError('输入商品 id 缺失或重复。');
    ids.add(product.id);
    if (!/^[a-f0-9]{64}$/.test(product.source_hash ?? '')) throw new InputError('输入 source_hash 不符合固定格式。');
    if (!object(product.source)) throw new InputError('输入商品缺少 source 对象。');
  }
  return input;
}

export function parseConversionFile(raw) {
  const document = parsedJson(raw, '结果');
  validateSchema(document, conversionSchema);
  for (const product of document.products) checkDraftShape(product.draft);
  return document;
}

function currentMetadata(input, draft) {
  const key = `${draft.description_category_id}:${draft.type_id}`;
  const context = input.category_context?.[key];
  return Array.isArray(context?.attributes) ? context.attributes : undefined;
}

/** Reuse verified previous work, while an empty template is never a sale-price or currency decision. */
export function prepareConversion(rawInput) {
  const input = parseCodexInput(rawInput);
  const template = input.output_template;
  if (!object(template) || template.schema_version !== VERSION || template.kind !== 'ozon-conversion' || template.batch_id !== input.batch_id || !Array.isArray(template.products) || !template.products.length) throw new InputError('输入缺少有效 output_template。');
  const products = input.products.map(product => {
    const sourceTemplate = template.products.find(item => item.id === product.id) ?? template.products[0];
    const empty = structuredClone(sourceTemplate?.draft);
    validateSchema(empty, conversionSchema.$defs.draft, conversionSchema);
    checkDraftShape(empty);
    // blankDraft currently suggests RUB. A suggestion is not a confirmed store contract currency.
    empty.price = null;
    empty.currency_code = '';
    let previous = {};
    if (product.previous_draft !== undefined && product.previous_draft !== null) previous = checkDraftShape(product.previous_draft);
    const draft = { ...empty, ...previous };
    draft.offer_id = previous.offer_id?.trim() || product.suggested_offer_id || '';
    const sourceImages = Array.isArray(product.source.images) ? product.source.images.filter(image => typeof image === 'string') : [];
    draft.images = [...new Set(previous.images?.length ? previous.images : sourceImages)].slice(0, 30);
    const missing = new Set(draft.missing_fields ?? []);
    const complete = {
      offer_id: Boolean(draft.offer_id.trim()),
      name: Boolean(draft.name?.trim()),
      price: typeof draft.price === 'string' && /^\d+(?:\.\d{1,2})?$/.test(draft.price.trim()) && Number(draft.price) > 0,
      currency_code: CURRENCIES.has(draft.currency_code.trim().toUpperCase()),
      description_category_id: Number.isSafeInteger(draft.description_category_id) && draft.description_category_id > 0,
      type_id: Number.isSafeInteger(draft.type_id) && draft.type_id > 0,
      ...Object.fromEntries(PACKAGE_FIELDS.map(key => [key, positive(draft[key])])),
      images: draft.images.length > 0,
    };
    for (const [key, isComplete] of Object.entries(complete)) isComplete ? missing.delete(key) : missing.add(key);
    draft.missing_fields = [...missing];
    validateSchema(draft, conversionSchema.$defs.draft, conversionSchema);
    checkDraftShape(draft);
    return { id: product.id, source_hash: product.source_hash, draft };
  });
  return { schema_version: VERSION, kind: 'ozon-conversion', batch_id: input.batch_id, products };
}

function evidenceProblems(draft, allowEstimates) {
  const problems = [];
  for (const key of PACKAGE_FIELDS) {
    const evidence = draft.parameter_evidence?.[key];
    if (!evidence) continue;
    if (!positive(evidence.value) || evidence.value !== draft[key] || !evidence.basis.trim()) problems.push(`${key} 的 parameter_evidence 必须有依据且 value 与草稿值一致。`);
    if (evidence.range && (!positive(evidence.range.min) || !positive(evidence.range.max) || evidence.range.min > evidence.value || evidence.range.max < evidence.value)) problems.push(`${key} 的 range 必须为正数且包含所选值。`);
    if (!allowEstimates && ['estimated', 'similar_product'].includes(evidence.kind)) problems.push(`${key} 使用了 estimated/similar_product，但当前批次只允许实测或供应商包装数据。`);
  }
  return problems;
}

/** Importability is a file contract; remaining business fields are reported without rejecting the handoff. */
export function validateConversion(rawInput, rawResult) {
  const input = parseCodexInput(rawInput);
  const result = parseConversionFile(rawResult);
  if (result.batch_id !== input.batch_id) throw new InputError('结果 batch_id 与输入批次不一致。');
  if (result.products.length !== input.products.length) throw new InputError('结果必须恰好包含输入的每条商品一次；当前有漏行或多行。');
  const expected = new Map(input.products.map(product => [product.id, product]));
  const seen = new Set();
  const allowEstimates = input.package_estimation === 'allowed_with_evidence';
  for (const product of result.products) {
    if (!expected.has(product.id) || seen.has(product.id)) throw new InputError('结果包含非本批次商品或重复 id。');
    seen.add(product.id);
    if (product.source_hash !== expected.get(product.id).source_hash) throw new InputError('结果 source_hash 与该商品输入不一致；请勿改写或复用旧批次哈希。');
    const problems = evidenceProblems(product.draft, allowEstimates);
    if (problems.length) throw new InputError(problems.join('；'));
  }
  const offerCounts = new Map();
  for (const { draft } of result.products) if (draft.offer_id.trim()) offerCounts.set(draft.offer_id.trim(), (offerCounts.get(draft.offer_id.trim()) ?? 0) + 1);
  const products = result.products.map(product => {
    const metadata = currentMetadata(input, product.draft);
    const check = validateDraft(product.draft, { requiredAttributes: metadata, allowEstimates });
    const remaining = [...check.errors];
    if ((offerCounts.get(product.draft.offer_id.trim()) ?? 0) > 1) remaining.push('本批次存在重复 offer_id；上传前需要唯一稳定货号。');
    return { id: product.id, remaining, warnings: check.warnings, category_context_available: metadata !== undefined };
  });
  const estimatedFields = result.products.reduce((count, product) => count + Object.values(product.draft.parameter_evidence ?? {}).filter(evidence => ['estimated', 'similar_product'].includes(evidence.kind)).length, 0);
  return {
    importable: true,
    // Offline validation cannot establish current API permissions, live metadata, image reachability, or moderation.
    upload_ready: false,
    locally_complete: products.every(product => product.remaining.length === 0),
    batch_id: input.batch_id,
    count: products.length,
    estimated_fields: estimatedFields,
    products,
    note: '可导入只代表本地交接格式通过；上传前仍需在软件读取实时类目并校验。',
  };
}

async function readJsonFile(file) {
  if (!file) throw new InputError('缺少文件路径参数。');
  const resolved = path.resolve(file);
  if ((await stat(resolved)).size > 8 * 1024 * 1024) throw new InputError('交接 JSON 超过 8MB，请分批处理。');
  return readFile(resolved, 'utf8');
}

async function assertDifferentFiles(input, output) {
  if (path.resolve(input) === path.resolve(output)) throw new InputError('输出路径不能覆盖 codex-input 源文件。');
  try {
    const [inputReal, outputReal, inputStat, outputStat] = await Promise.all([realpath(input), realpath(output), stat(input), stat(output)]);
    if (inputReal === outputReal || inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino) throw new InputError('输出路径指向 codex-input 源文件，不能写入。');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function parseArguments(argv) {
  const [command, ...tokens] = argv;
  if (!['prepare', 'validate'].includes(command)) throw new InputError('用法：prepare --input <codex-input.json> --output <working.json> [--force]；validate --input <codex-input.json> --result <ozon-conversion.json>。');
  const options = {};
  for (let index = 0; index < tokens.length; index++) {
    const key = tokens[index];
    if (key === '--force' && command === 'prepare' && !Object.hasOwn(options, key)) options[key] = true;
    else if (['--input', command === 'prepare' ? '--output' : '--result'].includes(key) && !Object.hasOwn(options, key) && tokens[index + 1] && !tokens[index + 1].startsWith('--')) options[key] = tokens[++index];
    else throw new InputError('命令参数无效、重复或缺少路径。');
  }
  if (!options['--input'] || !options[command === 'prepare' ? '--output' : '--result']) throw new InputError('必须指定 --input 和对应的 --output/--result 路径。');
  return { command, options };
}

const short = value => String(value).replace(/https?:\/\/[^\s，。；）)]+/g, '[URL]').slice(0, 240);
export async function runCli(argv, output = line => process.stdout.write(line + '\n')) {
  try {
    const { command, options } = parseArguments(argv);
    const input = await readJsonFile(options['--input']);
    if (command === 'prepare') {
      await assertDifferentFiles(options['--input'], options['--output']);
      const result = prepareConversion(input);
      try { await writeFile(path.resolve(options['--output']), JSON.stringify(result, null, 2) + '\n', { encoding: 'utf8', flag: options['--force'] ? 'w' : 'wx' }); }
      catch (error) { if (error.code === 'EEXIST') throw new InputError('输出文件已存在；请继续编辑该文件，或明确使用 --force 重新初始化。'); throw error; }
      output(JSON.stringify({ ok: true, command, batch_id: result.batch_id, count: result.products.length, initialized: true, note: '已保留 ID/hash/货号/图片；待补业务字段仍需由 Codex 转换。' }));
    } else {
      const result = validateConversion(input, await readJsonFile(options['--result']));
      const remaining = result.products.filter(product => product.remaining.length);
      output(JSON.stringify({ ok: true, command, importable: result.importable, upload_ready: result.upload_ready, locally_complete: result.locally_complete, batch_id: result.batch_id, count: result.count, estimated_fields: result.estimated_fields, remaining_product_count: remaining.length, remaining: remaining.slice(0, 8).map(product => ({ id: short(product.id), issues: product.remaining.slice(0, 4).map(short), issue_count: product.remaining.length })), truncated: remaining.length > 8 || remaining.some(product => product.remaining.length > 4), note: result.note }));
    }
    return 0;
  } catch (error) {
    output(JSON.stringify({ ok: false, importable: false, error: short(error.message ?? '离线交接处理失败。') }));
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) process.exitCode = await runCli(process.argv.slice(2));
