#!/usr/bin/env node
// Local pricing files only: no app store, account credentials or network access.
import path from 'node:path';
import { readFile, writeFile, stat, realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { calculatePrice } from '../lib/pricing.mjs';

export async function runPricingCli(argv, emit = line => process.stdout.write(line + '\n')) {
  try {
    const options = {};
    for (let index = 0; index < argv.length; index++) {
      const key = argv[index];
      if (key === '--force' && !options.force) options.force = true;
      else if (['--input', '--output'].includes(key) && !options[key] && argv[index + 1] && !argv[index + 1].startsWith('--')) options[key] = argv[++index];
      else throw new Error('用法：node scripts/price-product.mjs --input <pricing-input.json> --output <pricing-report.json> [--force]');
    }
    if (!options['--input'] || !options['--output']) throw new Error('必须明确指定 --input 和 --output；原输入不会被修改。');
    const inputPath = path.resolve(options['--input']), outputPath = path.resolve(options['--output']);
    if (inputPath === outputPath) throw new Error('输出路径不能覆盖定价输入文件。');
    const inputStat = await stat(inputPath);
    if (inputStat.size > 8 * 1024 * 1024) throw new Error('定价输入超过8MB。');
    try {
      const [inputReal, outputReal, outputStat] = await Promise.all([realpath(inputPath), realpath(outputPath), stat(outputPath)]);
      if (inputReal === outputReal || inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino) throw new Error('输出路径指向定价输入文件，不能写入。');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const report = calculatePrice(await readFile(inputPath, 'utf8'));
    try { await writeFile(outputPath, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', flag: options.force ? 'w' : 'wx' }); }
    catch (error) { if (error.code === 'EEXIST') throw new Error('输出报告已存在；明确使用 --force 才会更新。'); throw error; }
    emit(JSON.stringify({ ok: true, ready: report.ready, price: report.price, currency_code: report.currency_code, target_net_margin: report.target_net_margin, calculated_net_margin: report.totals.net_margin, estimated: report.estimated, missing_count: report.missing_fields.length, issues: report.issues.slice(0, 4), note: report.ready ? '定价侧车已保存；该命令不会修改商品草稿或上传。' : '报告已保存，资料不足或费用模型不支持，未编造售价。' }));
    return 0;
  } catch (error) {
    emit(JSON.stringify({ ok: false, ready: false, price: null, error: String(error.message).replace(/https?:\/\/[^\s]+/g, '[URL]').slice(0, 350) }));
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) process.exitCode = await runPricingCli(process.argv.slice(2));
