#!/usr/bin/env node
// Read-only checks for EXISTING source-package.zip exports. This never reads
// local workbench databases, credentials or network services and never publishes.
import {readFile,writeFile} from 'node:fs/promises';
import {auditSourceArchive} from '../lib/source-archive-audit.mjs';

async function main(argv){
  const args=[],outputIndex=argv.indexOf('--output');
  let output=null;
  if(outputIndex>=0){
    output=argv[outputIndex+1];
    if(!output)throw Error('--output 后必须提供报告路径');
    argv=[...argv.slice(0,outputIndex),...argv.slice(outputIndex+2)];
  }
  args.push(...argv);
  if(args.length!==2)throw Error('用法：node scripts/audit-source-packages.mjs <0009.source-package.zip> <flask.source-package.zip> [--output report.json]');
  const ids=['853664129919','538578519342'];
  const labels=['0009','flask'];
  const products=[];
  for(const [i,file] of args.entries()){
    const input=await readFile(file);
    products.push({target:labels[i],...auditSourceArchive(input,{expectedGoodsId:ids[i]})});
  }
  const result={schema_version:'1.0',kind:'two-product-source-zip-audit',
    overall:products.every(p=>p.overall==='source_evidence_checked')?'source_evidence_checked':'blocked',
    products,live_pdd_verified:false,live_ozon_verified:false,ozon_published:false,
    note:'不使用现有商品库、不写入 Ozon；旧 ZIP 仅用于证据审计，重新验收仍需真实浏览器 SKU 行。'};
  const json=JSON.stringify(result,null,2)+'\n';
  if(output)await writeFile(output,json,'utf8');
  process.stdout.write(json);
  process.exitCode=result.overall==='blocked'?2:0;
}
main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
