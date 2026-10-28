import { execFile } from 'node:child_process';
import { parseTesseractTsv, normalizeTextRegions } from './ocr-regions.mjs';
import { promisify } from 'node:util';
import { readFile, mkdir, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/local-ocr.swift', import.meta.url));
const windowsScript = fileURLToPath(new URL('../scripts/local-ocr.ps1', import.meta.url));
let compiled;
async function visionBinary() {
  if (!compiled) compiled = (async () => {
    const digest = createHash('sha256').update(await readFile(script)).digest('hex').slice(0, 16);
    const folder = path.join(os.tmpdir(), 'product-bridge-ocr');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const binary = path.join(folder, `vision-${digest}`);
    try { await access(binary); } catch { await execute('/usr/bin/swiftc', [script, '-o', binary], { timeout: 120000, maxBuffer: 2 * 1024 * 1024 }); }
    return binary;
  })().catch(error => { compiled = null; throw error; });
  return compiled;
}
export async function getOcrCapability() {
  if (process.platform === 'win32') {
    try {
      const {stdout}=await execute('powershell.exe',['-NoProfile','-NonInteractive','-File',windowsScript,'-Probe'],{timeout:10000,windowsHide:true});
      if(JSON.parse(stdout.replace(/^\uFEFF/,'')).available)return {available:true,engine:'windows_ocr',message:'本机 Windows OCR · 简体中文/英文，不消耗模型用量'};
    } catch { /* Tesseract is still supported when Windows OCR is unavailable. */ }
  }
  if (process.platform === 'darwin') {
    try { await access('/usr/bin/swiftc'); return { available: true, engine: 'apple_vision', message: '本机 Apple Vision · 首次识别需编译辅助程序，不消耗 Codex token' }; } catch { /* Fall through. */ }
  }
  try {
    const { stdout } = await execute('tesseract', ['--list-langs'], { timeout: 5000 });
    if (stdout.includes('chi_sim') && stdout.includes('eng')) return { available: true, engine: 'tesseract', message: '本机 Tesseract · 中文/英文' };
    return { available: false, engine: 'tesseract', message: '本机 OCR 缺少 chi_sim / eng 语言包；可使用 Codex 识图。' };
  } catch { return { available: false, engine: null, message: '未检测到本机 OCR；macOS 需 Command Line Tools，其他系统需 Tesseract 中文语言包。也可交给 Codex 识图。' }; }
}
export async function recognizeImages(images, { runner, capability, onProgress = async () => {} } = {}) {
  const engine = capability ?? await getOcrCapability();
  if (!engine.available) throw new Error(engine.message);
  const records = [], errors = [];
  for (const [index, image] of images.entries()) {
    try {
      const bytes = await readFile(image.path);
      if (createHash('sha256').update(bytes).digest('hex') !== image.sha256) throw new Error('图片摘要改变，请重新准备资料。');
      let result;
      if (runner) result = await runner(image);
      else if (engine.engine === 'windows_ocr') {
        const {stdout}=await execute('powershell.exe',['-NoProfile','-NonInteractive','-File',windowsScript,'-ImagePath',image.path],{timeout:60000,maxBuffer:2*1024*1024,windowsHide:true});
        result=JSON.parse(stdout.replace(/^\uFEFF/,''));
      } else if (engine.engine === 'apple_vision') {
        const { stdout } = await execute(await visionBinary(), [image.path], { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
        result = JSON.parse(stdout);
      } else {
        const { stdout } = await execute('tesseract', [image.path, 'stdout', '-l', 'chi_sim+eng', 'tsv'], { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
        const parsed = parseTesseractTsv(stdout);
        result = { text: parsed.text, regions: parsed.regions, languages: ['zh-Hans', 'en'] };
      }
      if (typeof result.text !== 'string') throw new Error('OCR 返回格式无效。');
      records.push({ image_sha256: image.sha256, source_url: image.source_url || '', raw_text: result.text.slice(0, 16000), corrected_text: '', language: (result.languages || ['zh-Hans', 'en']).join(',').slice(0,80), method: 'local_ocr', checked_at: new Date().toISOString(), text_regions:normalizeTextRegions(result.regions), findings: [result.text.trim() ? '本机 OCR 原文，尚未人工或 Codex 校正；品牌、规格、数字需对照原图。' : '引擎未识别出文字，不代表图片没有文字；需看图核对。', ...(result.text.length > 16000 ? ['识别文本超过16000字符，已截断，请分图处理。'] : [])] });
    } catch (error) { errors.push({ sha256: image.sha256, message: error.message.slice(0, 500) }); }
    await onProgress({ done: index + 1, total: images.length });
  }
  return { records, errors, engine: engine.engine };
}
