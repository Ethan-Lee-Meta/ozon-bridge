#!/usr/bin/env node
/**
 * Provenance-first, zero-publish acceptance of TWO actual user-supplied
 * Pinduoduo captures. No demo sources or synthetic variants are accepted as
 * evidence. This starts an EMPTY isolated product-bridge workspace and runs
 * the same HTTP capture, SKU-plan and optional actual image/OCR flows as UI.
 *
 * No Codex, paid image model, Ozon import or stock call is ever made here.
 */
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {readFile,writeFile,mkdtemp,rm,mkdir} from 'node:fs/promises';
import {createApp} from '../server.mjs';
import {normalizeSource} from '../lib/capture.mjs';
import {normalizeVariantPlan} from '../lib/variant-plan.mjs';

export const GOODS_0009='853664129919';
export const REFERENCE_0009='https://mobile.yangkeduo.com/goods1.html?goods_id='+GOODS_0009;
const now=()=>new Date().toISOString();
const simplified=(value,max=250)=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,max);
export function goodsId(url){
  try{return new URL(url).searchParams.get('goods_id')||new URL(url).searchParams.get('goodsId')||null;}
  catch{return null;}
}
export function unwrapCapture(data){
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('采集文件不是有效 JSON 对象。');
  if(data.kind==='pdd-source'){
    if(!Array.isArray(data.products)||data.products.length!==1)
      throw Error('每个验收输入文件必须只包含一件真实商品，不得使用混合批次。');
    return data.products[0];
  }
  if(data.kind==='product-bridge-backup'||data.kind==='ozon-conversion-bundle')
    throw Error('只接受浏览器扩展刚刚采集的原始 pdd-source 文件，而非旧商品备份/转换包。');
  return data;
}
const extractCapacity=value=>{
  const matches=String(value).match(/(?:^|[^\d])(\d{1,4}(?:\.\d{1,2})?)\s*(毫升|ml|升|l)(?=$|[^\p{L}])/iu)||[];
  if(!matches[1])return null;
  const number=Number(matches[1]);if(!Number.isFinite(number)||number<=0)return null;
  const unit=/^(升|l)$/i.test(matches[2])?'L':'ml';
  return number+' '+unit;
};
export function flaskVariantEvidence(source){
  const groups=source.variant_groups||[],rows=source.sku_combinations||[];
  const values=new Map(),issues=[];
  for(const row of rows){
    const options=row.selection.filter(pair=>/容量|容积|规格|型号|套餐|大小/u.test(pair.name));
    const matching=options.map(pair=>extractCapacity(pair.value)).filter(Boolean);
    if(matching.length!==1){issues.push('实际 SKU 行缺少唯一容量证据；不能猜测容量或把赠品当成选项。');continue;}
    const volume=matching[0],key=JSON.stringify(row.selection);
    if(values.has(volume)){
      issues.push('容量 '+volume+' 对应多个真实销售 SKU，需人工挑选实际包装/颜色，不能自动合并。');continue;
    }
    values.set(volume,{selection:row.selection,ozon_value:volume,source_sku_id:row.source_sku_id||null,key});
  }
  const variants=[...values.values()].map(({selection,ozon_value})=>({selection,ozon_value}));
  let validPlan=null;
  if(variants.length>=2&&!issues.length){
    try{validPlan=normalizeVariantPlan(source,{axis:'volume',axis_label:'容量',
      notes:'容量是唯一 Ozon 展示规格；来源赠品和套餐内容不得混进容量名，须逐 SKU 查实。',
      variants});}
    catch(error){issues.push('真实 SKU 容量规划无法通过后端规则：'+simplified(error.message));}
  }
  return {verified_combinations:rows.length,capacity_values:variants.map(x=>x.ozon_value),
    variants:validPlan?.variants||[],issues,ready:Boolean(validPlan)&&issues.length===0};
}
export function assessCapture(raw,{label,expectedUrl,clock=Date.now(),maxAgeHours=48}){
  const checks=[],add=(stage,passed,details)=>checks.push({
    stage,status:passed?'passed':'blocked',details:simplified(details,500)});
  let source=null;
  try{source=normalizeSource(unwrapCapture(raw));}
  catch(error){add('source_format',false,'无法解析真实采集资料：'+error.message);
    return {label,checks,ready:false,source:null,variantEvidence:null};}
  const expectedId=goodsId(expectedUrl),actualId=goodsId(source.url);
  add('goods_identity',Boolean(expectedId&&expectedId===actualId),
    expectedId&&actualId?('预期 goods_id='+expectedId+'；实际 goods_id='+actualId)
      :'缺少可核实的商品 goods_id；不要从标题或 SKU 文本猜来源身份。');
  const original=unwrapCapture(raw);
  const capturedMs=Date.parse(original.capturedAt||'');
  const ageHours=Number.isFinite(capturedMs)?(clock-capturedMs)/3600000:NaN;
  add('fresh_browser_capture',Number.isFinite(ageHours)&&ageHours>=-0.25&&ageHours<=maxAgeHours,
    Number.isFinite(ageHours)?'浏览器记录时间：'+new Date(capturedMs).toISOString()+'；距今 '+ageHours.toFixed(1)+' 小时'
      :'没有真实浏览器采集时间；不能把旧示例数据作为新验收证据。');
  add('real_title',Boolean(source.title&&source.title.length>=4&&!/【示例】|^(?:登录|拼多多|商品名称)$/u.test(source.title)),
    source.title?'标题长度 '+source.title.length+'；仅用于确认采集到了商品内容':'标题缺失');
  add('source_images',source.images.length>0,
    '识别到 '+source.images.length+' 个来源图片 URL；当前只是清单，尚未下载和核验真实图片字节。');
  add('real_sku_option_groups',Boolean(source.variant_groups?.length),
    '实际采集到 '+(source.variant_groups||[]).length+' 个规格分组；不能用静态描述/商品参数代替 SKU。');
  add('real_sku_combination_rows',Boolean(source.sku_combinations?.length),
    '实际采集到 '+(source.sku_combinations||[]).length+' 条带来源选择的 SKU 行；仅有选项时尚不能证实组合可售。');
  let variantEvidence=null;
  if(label==='flask'){
    variantEvidence=flaskVariantEvidence(source);
    add('flask_capacity_only',variantEvidence.ready,
      variantEvidence.ready?'根据真实 SKU 行得到容量 '+variantEvidence.capacity_values.join(' / ')+'；未混入赠品。'
        :variantEvidence.issues[0]||'少于两个可核实的独立容量行；请重新采集酒壶规格弹窗。');
  }
  const warnings=(source.warnings||[]).filter(x=>/尚未读取|登录|验证|不存在|失效|未采集到/u.test(x));
  add('capture_access',warnings.length===0,warnings.length?warnings.slice(0,3).join('；'):'未发现明确的登录阻断告警；不代表可绕过登录。');
  return {label,expected_url:expectedUrl,actual_url:source.url,goods_id:actualId,
    title:source.title,source_hash:undefined,
    variant_groups:(source.variant_groups||[]).map(g=>({name:g.name,values:g.values.length})),
    image_url_count:source.images.length,checks,ready:checks.every(c=>c.status==='passed'),
    source,variantEvidence};
}
function publicReport(assessment){
  const {source,variantEvidence,...rest}=assessment;
  return {...rest,...(variantEvidence?{flask_variants:{
    ready:variantEvidence.ready,capacity_values:variantEvidence.capacity_values,
    verified_combinations:variantEvidence.verified_combinations,issues:variantEvidence.issues
  }}:{})};
}
function parseArgs(argv){
  const args={prepare:true,maxAgeHours:48};
  for(let i=0;i<argv.length;i++){
    const key=argv[i];
    if(key==='--no-prepare'){args.prepare=false;continue;}
    const allowed={'--source-0009':'source0009','--source-flask':'sourceFlask',
      '--flask-url':'flaskUrl','--output':'output','--max-age-hours':'maxAgeHours'};
    if(!allowed[key]||!argv[i+1]||argv[i+1].startsWith('--'))throw Error('无效参数：'+key);
    args[allowed[key]]=argv[++i];
  }
  args.maxAgeHours=Number(args.maxAgeHours);
  if(!Number.isFinite(args.maxAgeHours)||args.maxAgeHours<=0||args.maxAgeHours>168)
    throw Error('--max-age-hours 范围是 (0,168]。');
  if(!args.source0009||!args.sourceFlask||!args.flaskUrl||!args.output)
    throw Error('参数：--source-0009 <刚采集的JSON> --source-flask <刚采集的JSON> --flask-url <真实酒壶URL> --output <报告JSON> [--no-prepare]');
  const flaskUrl=new URL(args.flaskUrl);
  const host=flaskUrl.hostname.toLowerCase();
  if(!goodsId(args.flaskUrl)||!['yangkeduo.com','pinduoduo.com','pdd.com'].some(domain=>host===domain||host.endsWith('.'+domain)))
    throw Error('酒壶需要包含真实 goods_id 的拼多多原始链接，不能仅用酒壶名称或示例 goods_id。');
  if(goodsId(args.flaskUrl)===GOODS_0009)throw Error('酒壶和商品 #0009 不允许使用相同商品身份。');
  // Never write PDD share-ticket, user-id or temporary authentication
  // query params to acceptance reports; only the stable public goods id.
  args.flaskUrl='https://mobile.yangkeduo.com/goods1.html?goods_id='+goodsId(args.flaskUrl);
  return args;
}
async function fetchApi(base,token,endpoint,body){
  const resp=await fetch(base+endpoint,{
    method:body===undefined?'GET':'POST',
    ...(body===undefined?{}:{headers:{'Content-Type':'application/json','X-App-Token':token},body:JSON.stringify(body)})});
  const data=await resp.json();
  if(!resp.ok)throw Error(endpoint+' HTTP '+resp.status+' '+simplified(data.error||data.message));
  return data;
}
export async function executeScratchAcceptance(assessments,{prepare=true}={}){
  // Only truly current, identity-matched captures proceed. This temporary
  // workspace cannot alter old local product #0009 or the user's seller account.
  const output={workspace:'new_isolated_temporary_directory',posted_to_ozon:false,
    paid_ai_called:false,used_existing_store:false,steps:[]};
  if(assessments.some(x=>!x.ready)){
    output.steps.push({stage:'scratch_http_import',status:'blocked',details:'采集证据不完整；未导入示例商品，也未调用 Ozon。'});
    return output;
  }
  const directory=await mkdtemp(path.join(os.tmpdir(),'ozon-bridge-real-acceptance-'));
  let app;
  try{
    app=await createApp({directory,port:0,imageEditOptions:{apiKey:''}});
    await app.listen();
    const base='http://127.0.0.1:'+app.port;
    const state=await fetchApi(base,'','/api/state'),token=state.csrfToken;
    const identities=new Set(),created=[];
    for(const item of assessments){
      const result=await fetchApi(base,token,'/api/capture',item.source);
      const id=result.product?.id;
      if(!id||identities.has(id))throw Error('两件真实商品写入了相同本机商品身份。');
      identities.add(id);created.push({label:item.label,id,productNo:result.product.productNo});
      output.steps.push({stage:item.label+'_scratch_import',status:'passed',details:'已从真实导出源写入全新空白工作区：临时商品 #'+String(result.product.productNo).padStart(4,'0')});
      const repeated=await fetchApi(base,token,'/api/capture',item.source);
      if(!repeated.duplicate||repeated.product.id!==id)
        throw Error(item.label+' 重复采集未正确复用同一商品身份。');
      output.steps.push({stage:item.label+'_recapture_identity',status:'passed',details:'相同真实 goods_id 的重复采集不会新增商品。'});
    }
    for(const item of assessments){
      if(item.label!=='flask'||!item.variantEvidence?.ready)continue;
      const parent=created.find(x=>x.label==='flask');
      const plan={axis:'volume',axis_label:'容量',
        notes:'按照真实 SKU 容量划分，不将实际赠品作为 Ozon 展示规格。',
        variants:item.variantEvidence.variants.map(x=>({selection:x.selection,ozon_value:x.ozon_value}))};
      const result=await fetchApi(base,token,'/api/products/'+parent.id+'/variants',plan);
      if(result.created?.length!==plan.variants.length)throw Error('真实容量子 SKU 数量与来源证据不符。');
      const saved=await fetchApi(base,token,'/api/state');
      const actual=saved.products.filter(p=>p.variantParentId===parent.id);
      if(actual.some(p=>!p.source?.selected_variant?.length||!p.source.ozon_variant?.value||
          /赠|送|套餐|礼盒/.test(p.source.ozon_variant.value)))
        throw Error('容量 SKU 错误地引入赠品或未绑定实际采购规格。');
      output.steps.push({stage:'flask_true_variants',status:'passed',
        details:'根据已采集的真实 SKU 行独立生成 '+actual.length+' 件容量子商品；原商品只用作货源母记录。'});
      for(const child of actual)created.push({label:'flask_sku',id:child.id,productNo:child.productNo});
    }
    if(prepare){
      for(const item of created.filter(x=>x.label==='0009'||x.label==='flask_sku'||x.label==='flask')){
        // A multi-SKU source parent is not itself sellable.
        if(item.label==='flask'&&created.some(x=>x.label==='flask_sku'))continue;
        const status=await fetchApi(base,token,'/api/products/'+item.id+'/prepare',{});
        await app.workflow.waitForIdle();
        const task=app.store.state.workflowTasks.filter(t=>t.product_id===item.id).at(-1);
        const complete=task?.status==='completed'&&task.output?.complete===true;
        output.steps.push({stage:item.label+'_real_images_and_ocr',status:complete?'passed':'blocked',
          details:complete?'真实源图已在临时目录下载、核验，并完成当前环境 OCR。':
            '来源图或 OCR 未完成：'+simplified(task?.output?.note||task?.error||task?.output?.ocr?.error||'参见本机相关准备任务状态')});
      }
    }else output.steps.push({stage:'real_images_and_ocr',status:'not_run',
      details:'明确使用 --no-prepare：本次未下载真实图片，也未运行 OCR。'});
    const candidateIds=created.filter(x=>x.label==='0009'||x.label==='flask_sku'||(x.label==='flask'&&!created.some(y=>y.label==='flask_sku'))).map(x=>x.id);
    const dry=await fetchApi(base,token,'/api/ozon/validate',{ids:candidateIds});
    if(dry.validationToken)throw Error('隔离且无任何草稿的商品意外通过了 Ozon 预检，禁止继续。');
    output.steps.push({stage:'ozon_dry_preflight_gate',status:'passed',
      details:'实际调用软件只读预检：未产生 validationToken；缺真实草稿、类目/字典及逐图审核时禁止获得上架权限。'});
    output.steps.push({stage:'codex_and_russian_image_conversion',status:'not_run',
      details:'需要先取得上述真实图片资料和本机 Codex 能力；此安全验收命令不会暗中消耗模型额度。'});
    output.steps.push({stage:'ozon_live_categories_and_preflight',status:'not_run',
      details:'隔离验收环境没有用户店铺 API 密钥；未取得真实实时类目字典和商家预检回执。'});
    output.steps.push({stage:'ozon_submit_and_receipt',status:'not_run',
      details:'真实发布需要当前店铺、逐 SKU 审核与单独明确授权；不会自动上传或设置库存。'});
    output.created=created;
    return output;
  }finally{
    if(app)await app.close();
    await rm(directory,{recursive:true,force:true});
  }
}
export async function runAcceptance(argv,{clock=Date.now()}={}){
  const args=parseArgs(argv);
  const file0009=JSON.parse(await readFile(args.source0009,'utf8'));
  const fileFlask=JSON.parse(await readFile(args.sourceFlask,'utf8'));
  const assessments=[
    assessCapture(file0009,{label:'0009',expectedUrl:REFERENCE_0009,clock,maxAgeHours:args.maxAgeHours}),
    assessCapture(fileFlask,{label:'flask',expectedUrl:args.flaskUrl,clock,maxAgeHours:args.maxAgeHours})
  ];
  let scratch;
  try{scratch=await executeScratchAcceptance(assessments,{prepare:args.prepare});}
  catch(error){scratch={workspace:'new_isolated_temporary_directory',posted_to_ozon:false,
    paid_ai_called:false,used_existing_store:false,steps:[{stage:'isolated_http_execution',status:'blocked',
      details:simplified(error.message,500)}]};}
  const report={kind:'ozon-real-two-product-acceptance',schema_version:'1.0',created_at:now(),
    conditions:{reference_0009:REFERENCE_0009,flask_source:args.flaskUrl,
      capture_max_age_hours:args.maxAgeHours,real_merchant_publish:false,paid_ai:false},
    products:assessments.map(publicReport),scratch,
    verdict:assessments.every(x=>x.ready)&&scratch.steps.every(x=>x.status==='passed')?'complete':'incomplete',
    note:'通过来源清单验收≠商品上架。只有实际截图/原图/OCR/无品牌实物证据/实时 Ozon 类目属性/预检与用户确认上传后才可以宣布完整端到端通过。'};
  await mkdir(path.dirname(path.resolve(args.output)),{recursive:true});
  await writeFile(args.output,JSON.stringify(report,null,2)+'\n',{mode:0o600});
  return report;
}
const direct=process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(direct){
  runAcceptance(process.argv.slice(2)).then(report=>{
    process.stdout.write('真实商品验收报告已保存。总状态：'+report.verdict+'；请检查每项 passed / blocked / not_run。\n');
    process.exitCode=report.verdict==='complete'?0:2;
  }).catch(error=>{
    process.stderr.write('验收无法继续：'+simplified(error.message,600)+'\n');
    process.exitCode=1;
  });
}
