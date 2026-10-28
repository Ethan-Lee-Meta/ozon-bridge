#!/usr/bin/env node
import path from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { publicationSummary } from '../lib/publication.mjs';
import { auditLiveTargets } from '../lib/live-acceptance.mjs';

export const BRIDGE_ORIGIN = 'http://127.0.0.1:47831';
const MAX_RESPONSE = 128 * 1024 * 1024;
const HELP = `商品桥本机调用（Node.js 20+；先启动本机网页）

node scripts/bridge-cli.mjs list
node scripts/bridge-cli.mjs task --id PRODUCT_ID_OR_NUMBER
node scripts/bridge-cli.mjs feedback --id PRODUCT_ID --file feedback.json
node scripts/bridge-cli.mjs workflow --compact
node scripts/bridge-cli.mjs workflow
node scripts/bridge-cli.mjs capture-link --url PDD_PRODUCT_URL
node scripts/bridge-cli.mjs prepare --id PRODUCT_ID
node scripts/bridge-cli.mjs ocr --id PRODUCT_ID
node scripts/bridge-cli.mjs handoff --id PRODUCT_ID
node scripts/bridge-cli.mjs convert --id PRODUCT_ID
node scripts/bridge-cli.mjs run --id PRODUCT_ID [--force] [--auto-host]
node scripts/bridge-cli.mjs sku-options --id PDD_PARENT_ID
node scripts/bridge-cli.mjs variants --id PDD_PARENT_ID --file selections.json
node scripts/bridge-cli.mjs prompt --file prompt-improvement.json
node scripts/bridge-cli.mjs acceptance --output two-products-acceptance.json
node scripts/bridge-cli.mjs image-plan --id PRODUCT_ID
node scripts/bridge-cli.mjs image-edit --id PRODUCT_ID --file image-edit.json
node scripts/bridge-cli.mjs host-images --id PRODUCT_ID
node scripts/bridge-cli.mjs media-config --file media-config.json
node scripts/bridge-cli.mjs stock-reconcile --id PRODUCT_ID --file stock-verification.json --confirm VERIFIED
node scripts/bridge-cli.mjs warehouses
node scripts/bridge-cli.mjs publication-status --id PRODUCT_ID
node scripts/bridge-cli.mjs stock --id PRODUCT_ID --warehouse WAREHOUSE_ID --stock QUANTITY --confirm STOCK
node scripts/bridge-cli.mjs capture --file pdd-source.json
node scripts/bridge-cli.mjs materials --id PRODUCT_ID
node scripts/bridge-cli.mjs export-source --id PRODUCT_ID --format zip --output product-source.zip
node scripts/bridge-cli.mjs export-source --id PRODUCT_ID --format json --output product-source.json
node scripts/bridge-cli.mjs image-text --id PRODUCT_ID --file image-text.json
node scripts/bridge-cli.mjs import-result --file ozon-conversion-bundle.json [--dry-run]
node scripts/bridge-cli.mjs schema --output conversion-bundle.schema.json
node scripts/bridge-cli.mjs validate --id PRODUCT_ID
node scripts/bridge-cli.mjs publish --id PRODUCT_ID --confirm PUBLISH
node scripts/bridge-cli.mjs status --id PRODUCT_ID
node scripts/bridge-cli.mjs next --id PRODUCT_ID
node scripts/bridge-cli.mjs refresh-job --job JOB_ID

export-source 会准备当前来源批次，ZIP 包含原图、补充图、文字/OCR、采购追溯、可见提示词和固定 Schema。
先查看 materials/manifest；complete=false 表示有缺图或超限，不能宣称采集完整。
来源图片文字必须实际识别和复核；无记录不代表图中没有文字。
Codex 按包内 CODEX-TASK.md 转换，输出完整 JSON 包及修改后的图片 Base64。
未托管图片可作为本机素材导入；Seller API 仍需要可公开访问的最终 HTTPS 图片。
import-result 的 --dry-run 只校验；实际导入校验全部通过后一次保存，不修改已发布商品。
publish 每次先新鲜预检，再提交一次；--confirm PUBLISH 是明确的真实发布确认。
此命令不自动重试任何提交；超时或 unknown 时先查 status 和卖家后台，避免重复建卡。
成功收到 task_id 仅代表 Ozon 接收，仍需确认处理、审核、库存和可售状态。
仅调用固定本机地址，不接受远端 origin，不输出 API Key、配对码或 CSRF token。
`;

export function parseArguments(argv) {
  const command = argv[0] || 'help', options = {};
  for (let index = 1; index < argv.length; index++) {
    const option = argv[index];
    if (option === '--dry-run') { options.dryRun = true; continue; }
    if (option === '--compact') { options.compact = true; continue; }
    if (option === '--force') { options.force = true; continue; }
    if (option === '--auto-host') { options.autoHost = true; continue; }
    if (!['--id', '--file', '--output', '--format', '--confirm', '--job', '--url', '--warehouse', '--stock'].includes(option) || !argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error(`未知或缺少值的参数：${option}`);
    const key = option.slice(2);
    if (Object.hasOwn(options, key)) throw new Error(`参数重复：${option}`);
    options[key] = argv[++index];
  }
  return { command, options };
}

export async function runBridgeCli(argv, { fetchImpl = globalThis.fetch, output = value => process.stdout.write(typeof value === 'string' ? value + '\n' : JSON.stringify(value, null, 2) + '\n') } = {}) {
  const { command, options } = parseArguments(argv);
  if (['help', '--help', '-h'].includes(command)) { output(HELP); return; }
  let session;
  async function request(route, { method = 'GET', body, binary = false } = {}) {
    if (!route.startsWith('/api/') || route.includes('://')) throw new Error('CLI 只允许本机固定 API 路径。');
    const headers = { Accept: binary ? 'application/zip' : 'application/json' };
    if (method !== 'GET') {
      session ||= await request('/api/state');
      if (typeof session.csrfToken !== 'string' || !session.csrfToken) throw new Error('本机服务没有可用的请求令牌。');
      headers['X-App-Token'] = session.csrfToken;
      headers['Content-Type'] = 'application/json';
      headers.Origin = BRIDGE_ORIGIN;
    }
    let response;
    try { response = await fetchImpl(BRIDGE_ORIGIN + route, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'error', signal: AbortSignal.timeout(180000) }); }
    catch { throw new Error(method === 'POST' && route === '/api/ozon/submit' ? '发布请求未收到确定结果。不要重试；先查 status、上传任务和 Ozon 后台。' : '无法完成本机请求。请确认服务已启动；本命令不会自动重试。'); }
    const buffers = []; let length = 0;
    for await (const chunk of response.body) { length += chunk.length; if (length > MAX_RESPONSE) throw new Error('本机响应超过 128 MB。'); buffers.push(Buffer.from(chunk)); }
    const bytes = Buffer.concat(buffers);
    if (binary && response.ok) return bytes;
    let result; try { result = JSON.parse(bytes.toString('utf8')); } catch { throw new Error(`本机响应不是 JSON（HTTP ${response.status}）。`); }
    if (!response.ok) throw new Error(`本机 API HTTP ${response.status}：${String(result.error || result.message || '请求未完成').slice(0, 3000)}`);
    return result;
  }
  async function fromFile() {
    if (!options.file) throw new Error('必须提供 --file。');
    const buffer = await readFile(path.resolve(options.file));
    if (buffer.length > MAX_RESPONSE) throw new Error('输入文件超过 128 MB。');
    try { return JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, '')); } catch { throw new Error('输入文件必须是 UTF-8 JSON，不含 Markdown 代码围栏。'); }
  }
  const id = () => { if (!options.id || !/^[a-zA-Z0-9-]{1,100}$/.test(options.id)) throw new Error('请提供有效的 --id PRODUCT_ID。'); return encodeURIComponent(options.id); };
  async function scopeForProduct({ wholeFamily = false, parentRun = false } = {}) {
    const requested=decodeURIComponent(id()),state=session ||= await request('/api/state');
    const item=state.products.find(p=>p.id===requested);
    if(!item)throw new Error('商品不存在，请先使用 list 检查 ID。');
    const hasChildren=state.products.some(p=>p.variantParentId===item.id);
    const parentId=item.variantParentId || (item.variantSourceOnly||hasChildren?item.id:null);
    if(!parentId)return {requested,ids:[requested],item,state};
    if(parentRun && item.variantParentId)return {requested,ids:[requested],item,state};
    if(!wholeFamily && !parentRun)return {requested,ids:[requested],item,state};
    const ids=state.products.filter(p=>p.variantParentId===parentId).map(p=>p.id);
    if(!ids.length)throw new Error('当前货源尚未创建销售 SKU；请先选择真实规格。');
    return {requested,ids,item,state,parent_id:parentId};
  }
  function nextAction(product){
    const status=product.status;
    if(['submitting','submitted','imported','unknown','error'].includes(status))return {action:'publication-status',reason:'已存在真实提交或结果不明确的任务；先核对回执，绝不能自动重传。'};
    if(!product.draft)return {action:'run',reason:'还没有当前来源的转换草稿。'};
    const missing=product.draft.missing_fields||[];
    if(missing.length)return {action:'resolve-missing',missing_count:missing.length,examples:missing.slice(0,3).map(x=>String(x).slice(0,120)),reason:'草稿有未核实字段，不可仅删除提示来跳过检查。'};
    if((product.convertedImages||[]).some(i=>!i.url))return {action:'host-images',reason:'成品图片仍未拥有核验过的公开地址；托管后需重新审图。'};
    if(product.contentReview?.publish_ready!==true)return {action:'review',reason:'还未取得绑定当前草稿和最终图片的完整无品牌/视觉审核证据。'};
    return {action:'validate',reason:'仅表示本机信息可进入实时 Ozon 预检，不代表已经通过或可售。'};
  }
  const summary = product => ({ id: product.id, title: product.source?.title, status: product.status, source_hash: product.sourceHash, offer_id: product.draft?.offer_id || product.sellerOfferId || null, ozon_product_id: product.ozonProductId ?? null, ozon_sku: product.ozonSku ?? null, task_id: product.taskId, errors: product.errors || [] });
  async function save(bytes) { if (!options.output) throw new Error('必须指定 --output 保存路径。'); const target = path.resolve(options.output); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, bytes, { mode: 0o600 }); return target; }
  switch (command) {
    case 'task': output(await request(`/api/products/${id()}/agent-task`)); break;
    case 'feedback': output(await request(`/api/products/${id()}/agent-feedback`,{method:'POST',body:await fromFile()})); break;
    case 'workflow': {
      const wf=await request('/api/workflow');
      if(!options.compact){output(wf);break;}
      output({
        captures:(wf.captures||[]).slice(0,30).map(x=>({id:x.id,status:x.status,product_id:x.product_id||null,message:String(x.message||'').slice(0,180)})),
        tasks:(wf.tasks||[]).slice(0,60).map(x=>({id:x.id,product_id:x.product_id,type:x.type,status:x.status,phase:x.output?.phase||x.phase||null,message:String(x.message||x.error||'').slice(0,240),missing_count:x.output?.prepared?.missing?.length||0,usage:x.output?.usage?{input_tokens:x.output.usage.input_tokens,output_tokens:x.output.usage.output_tokens}:undefined})),
        extension_connected:Boolean(wf.extension?.connected),
        codex_available:Boolean(wf.capabilities?.codex?.available)
      });break;
    }
    case 'capture-link': if (!options.url) throw new Error('需要 --url 拼多多商品详情链接。'); else output(await request('/api/capture-jobs', {method:'POST',body:{url:options.url}})); break;
    case 'prepare': case 'ocr': case 'host-images': output(await request(`/api/products/${id()}/${command}`,{method:'POST',body:{}})); break;
    case 'handoff': case 'convert': output(await request(`/api/products/${id()}/codex`,{method:'POST',body:{mode:command==='convert'?'automatic':'manual',ui_check:true}})); break;
    case 'run': {
      const {ids}=await scopeForProduct({parentRun:true});
      const tasks=[];
      for(const productId of ids){
        try{
          const result=await request(`/api/products/${encodeURIComponent(productId)}/pipeline`,{method:'POST',body:{ui_check:true,...(options.force?{force:true}:{}),...(options.autoHost?{auto_host:true}:{})}});
          tasks.push({product_id:productId,task_id:result.task?.id||null,status:result.skipped?'skipped':result.task?.status||'unknown',...(result.skipped?{reason:result.note}:{})});
        }catch(error){tasks.push({product_id:productId,error:String(error.message).slice(0,600)});}
      }
      output({tasks,...(tasks.length===1?{task_id:tasks[0].task_id,status:tasks[0].status}:{}),note:'已有转换稿默认复用。--auto-host 需要先配置 S3，图片上传后仍需视觉审核。--force 才重新消耗模型额度；不会自动发布或更新库存。查询 workflow --compact。'});
      if(tasks.some(t=>t.error))throw new Error('部分商品未能启动；请先检查已返回的任务，不要盲目重复运行。');
      break;
    }
    case 'sku-options': {
      const {item,state}=await scopeForProduct();
      const parent=item.variantParentId?state.products.find(p=>p.id===item.variantParentId):item;
      const source=parent?.source||{},rows=source.sku_combinations||[];
      output({id:parent?.id,groups:(source.variant_groups||[]).map(g=>({name:g.name,options:g.values.map(v=>v.label)})),verified_combinations:rows.length,combinations:rows.slice(0,30).map(row=>({selection:row.selection,source_sku_id:row.source_sku_id||null,image_available:Boolean(row.image),price_evidence:row.price_evidence||null})),truncated:rows.length>30,note:rows.length?'展示真实 SKU 行；报价原值没有确认单位或可售库存。':'未采集到真实组合行，不能把规格笛卡尔积认定为可售 SKU。'});break;
    }
    case 'variants': {
      const {item}=await scopeForProduct();
      if(item.variantParentId)throw new Error('请使用采集母商品 ID 设置规格。');
      const result=await request(`/api/products/${id()}/variants`,{method:'POST',body:await fromFile()});
      output({parent_id:result.parent_id,created:result.created||[],reused:result.reused||[],note:'仅创建本机子 SKU，尚未开始转换或 Ozon 发布。'});break;
    }
    case 'prompt': output(await request('/api/prompts',{method:'POST',body:await fromFile()})); break;
    case 'publication-status': { const result=await request(`/api/products/${id()}/publication-status`,{method:'POST',body:{}}); output(result.raw?{summary:publicationSummary(result.raw),images:result.raw.images||[],primary_image:result.raw.primary_image||[]}:result); break; }
    case 'media-config': output(await request('/api/media-config',{method:'POST',body:await fromFile()})); break;
    case 'stock-reconcile': if(options.confirm!=='VERIFIED')throw new Error('后台核对后使用 --confirm VERIFIED。'); else output(await request(`/api/products/${id()}/stock-reconcile`,{method:'POST',body:{...await fromFile(),confirm:'VERIFIED'}})); break;
    case 'warehouses': {
      const data=await request('/api/ozon/warehouses',{method:'POST',body:{}});
      const rows=Array.isArray(data.warehouses)?data.warehouses:Array.isArray(data.result)?data.result:[];
      output({warehouses:rows.map(w=>({warehouse_id:w.warehouse_id,name:w.name,status:w.status,warehouse_type:w.warehouse_type||null})),has_next:Boolean(data.has_next),...(data.has_next?{cursor:data.cursor||null}: {})});break;
    }
    case 'stock': if(options.confirm!=='STOCK')throw new Error('实际修改库存需要 --confirm STOCK。'); else output(await request(`/api/products/${id()}/stock`,{method:'POST',body:{warehouse_id:Number(options.warehouse),stock:Number(options.stock)}})); break;
    case 'list': { const state = await request('/api/state'); output({ products: state.products.map(summary) }); break; }
    case 'acceptance': {
      const state=await request('/api/state'),materials={};
      const roots=state.products.filter(product=>!product.variantParentId&&
        (Number(product.productNo)===9||/(?:酒壶|随身壶|便携酒瓶|hip\s*flask|фляг)/iu.test(product.source?.title||'')));
      const checked=new Set();
      for(const root of roots){
        const children=state.products.filter(product=>product.variantParentId===root.id);
        for(const product of children.length?children:[root]){
          if(checked.has(product.id))continue;checked.add(product.id);
          try{materials[product.id]=await request('/api/products/'+encodeURIComponent(product.id)+'/materials');}
          catch(error){materials[product.id]={images:[],audit_error:String(error.message).slice(0,260)};}
        }
      }
      const report=auditLiveTargets(state,materials);
      if(options.output){
        const target=await save(Buffer.from(JSON.stringify(report,null,2)+'\n','utf8'));
        output({saved:target,overall:report.overall,
          targets:report.targets.map(p=>({target:p.target,found:p.found,product_no:p.product_no,
            selected_child_skus:p.selected_child_skus??0,blocked:p.checks.filter(x=>x.status==='blocked'||x.status==='failed').length})),
          note:'仅本机真实记录的只读验收，不调用拼多多私有接口或 Ozon 发布；文件不含密钥。'});
      }else output(report);
      break;
    }
    case 'capture': { const result = await request('/api/import-source', { method: 'POST', body: await fromFile() }); output({ imported: result.imported, duplicates: result.duplicates, products: (result.results || []).map(record => summary(record.product)) }); break; }
    case 'materials': output(await request(`/api/products/${id()}/materials`)); break;
    case 'image-plan': output(await request(`/api/products/${id()}/image-work-plan`)); break;
    case 'image-edit': {
      const result=await request(`/api/products/${id()}/image-edit`,{method:'POST',body:await fromFile()});
      output({product_id:result.product_id,sha256:result.sha256,source_sha256:result.source_sha256,local_url:result.local_url,revision:result.revision,review_required:result.review_required,publish_ready:false,note:result.note});break;
    }
    case 'export-source': {
      if (!options.output) throw new Error('必须指定 --output 保存路径。');
      const format = options.format || 'zip'; if (!['zip', 'json'].includes(format)) throw new Error('--format 只能是 zip 或 json。');
      const route = `/api/products/${id()}/source-package`;
      const prepared = await request(route, { method: 'POST', body: {} });
      const value = await request(route + (format === 'json' ? '.json' : ''), { binary: format === 'zip' });
      const filename = await save(format === 'zip' ? value : Buffer.from(JSON.stringify(value, null, 2) + '\n'));
      output({ saved: filename, format, manifest: prepared.manifest || prepared.package?.manifest || prepared }); break;
    }
    case 'image-text': { const result = await request(`/api/products/${id()}/image-text`, { method: 'POST', body: await fromFile() }); output({ saved: result.saved ?? true, id: options.id, note: result.note }); break; }
    case 'import-result': { const result = await request('/api/conversion-bundles' + (options.dryRun ? '?dry_run=1' : ''), { method: 'POST', body: await fromFile() }); output(result); break; }
    case 'schema': { const value = await request('/api/templates/conversion-bundle-schema'); output({ saved: await save(Buffer.from(JSON.stringify(value, null, 2) + '\n')) }); break; }
    case 'validate': {
      const {ids}=await scopeForProduct({wholeFamily:true});
      const result = await request('/api/ozon/validate', { method: 'POST', body: { ids } });
      output({ results: result.results, valid: Boolean(result.validationToken), note: result.note }); break;
    }
    case 'publish': {
      if (options.confirm !== 'PUBLISH') throw new Error('真实发布必须明确提供 --confirm PUBLISH。请先导入并检查完整结果包。');
      const {ids}=await scopeForProduct({wholeFamily:true});
      const result = await request('/api/ozon/validate', { method: 'POST', body: { ids } });
      if (!result.validationToken || !result.results?.length || !result.results.every(item => item.valid)) { output({ published: false, results: result.results, note: result.note }); throw new Error('发布前预检未通过，未提交到 Ozon。'); }
      const submitted = await request('/api/ozon/submit', { method: 'POST', body: { ids, validationToken: result.validationToken, confirmation: 'UPLOAD' } });
      output({ submitted: true, job_id: submitted.job?.id, status: submitted.job?.status, task_id: submitted.taskId, note: submitted.note }); break;
    }
    case 'next': {
      const {ids,item,state}=await scopeForProduct({wholeFamily:true});
      output({requested_id:item.id,products:state.products.filter(p=>ids.includes(p.id)).map(p=>({id:p.id,status:p.status,...nextAction(p)})),
        note:'本报告只读取本机现有记录，不能替代实时 Ozon 类目、字典、最终图片字节和发布预检。'});break;
    }
    case 'status': {
      const {ids,item,state}=await scopeForProduct({wholeFamily:true});
      const jobs=state.jobs.filter(job=>ids.some(id=>job.productIds?.includes(id))).map(job=>({id:job.id,status:job.status,task_id:job.taskId,product_ids:job.productIds||[],errors:job.errors||[],updated_at:job.updatedAt}));
      output(ids.length===1&&!item.variantSourceOnly?{product:summary(item),jobs}:{parent_id:item.variantParentId||item.id,products:state.products.filter(p=>ids.includes(p.id)).map(summary),jobs,note:'仅为本机和平台回执状态，Ozon 接收不等于已审核或可售。'});break;
    }
    case 'refresh-job': {
      if (!options.job || !/^[a-zA-Z0-9-]{1,100}$/.test(options.job)) throw new Error('必须提供有效 --job JOB_ID。');
      const result = await request(`/api/ozon/jobs/${encodeURIComponent(options.job)}/refresh`, { method: 'POST', body: {} });
      output({ job_id: result.job?.id, status: result.job?.status, task_id: result.job?.taskId, errors: result.job?.errors, note: result.note }); break;
    }
    default: throw new Error(`未知命令：${command}。使用 help 查看软件支持的完整手动与自动流程。`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) runBridgeCli(process.argv.slice(2)).catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
