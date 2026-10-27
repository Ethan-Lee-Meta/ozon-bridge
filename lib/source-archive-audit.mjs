import {createHash} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {crc32,safeArchiveName} from './zip.mjs';
import {sourceHash} from './capture.mjs';
import {capacityMappingIssue} from './variant-plan.mjs';

const MiB=1024*1024;
const sha=value=>createHash('sha256').update(value).digest('hex');
const failure=message=>{throw new Error('来源 ZIP 校验失败：'+message);};
const getJson=(entries,name)=>{
  const bytes=entries.get(name);
  if(!bytes)failure('缺少 '+name);
  if(bytes.length>4*MiB)failure(name+' 超过 JSON 安全上限');
  try{return JSON.parse(bytes.toString('utf8'));}
  catch{failure(name+' 不是有效 JSON');}
};

// Safe, read-only parser for ordinary ZIP exports. No paths are extracted to
// disk, no ZIP64/encryption, and all bytes/CRCs/sizes are bounded and checked.
export function readSourceZip(input){
  const data=Buffer.isBuffer(input)?input:Buffer.from(input||[]);
  if(data.length<22||data.length>128*MiB)failure('文件为空、损坏或超过 128 MiB');
  let end=-1;
  for(let p=data.length-22;p>=Math.max(0,data.length-22-65535);p--){
    if(data.readUInt32LE(p)===0x06054b50 && p+22+data.readUInt16LE(p+20)===data.length){end=p;break;}
  }
  if(end<0)failure('找不到 ZIP 目录结束记录');
  if(data.readUInt16LE(end+4)||data.readUInt16LE(end+6))failure('不支持多卷 ZIP');
  const count=data.readUInt16LE(end+10),centralSize=data.readUInt32LE(end+12),centralAt=data.readUInt32LE(end+16);
  if(count>300||centralAt+centralSize>end)failure('ZIP 文件数或目录范围异常');
  if(data.readUInt16LE(end+8)!==count)failure('ZIP 文件数量不一致');
  const entries=new Map();
  let pos=centralAt,total=0;
  for(let i=0;i<count;i++){
    if(pos+46>centralAt+centralSize||data.readUInt32LE(pos)!==0x02014b50)failure('ZIP 中央目录损坏');
    const flags=data.readUInt16LE(pos+8),method=data.readUInt16LE(pos+10);
    const checkCrc=data.readUInt32LE(pos+16),compressed=data.readUInt32LE(pos+20),size=data.readUInt32LE(pos+24);
    const nameLen=data.readUInt16LE(pos+28),extraLen=data.readUInt16LE(pos+30),commentLen=data.readUInt16LE(pos+32);
    const localAt=data.readUInt32LE(pos+42),next=pos+46+nameLen+extraLen+commentLen;
    if(next>centralAt+centralSize||flags&1||![0,8].includes(method))failure('ZIP 文件格式或加密不受支持');
    if(size>16*MiB||(total+=size)>160*MiB)failure('ZIP 解压数据超过安全限制');
    const nameBytes=data.subarray(pos+46,pos+46+nameLen),name=nameBytes.toString('utf8');
    if(!name||!Buffer.from(name,'utf8').equals(nameBytes))failure('ZIP 文件名编码异常');
    safeArchiveName(name);
    const key=name.normalize('NFC').toLowerCase();
    if([...entries.keys()].some(n=>n.normalize('NFC').toLowerCase()===key))failure('重复文件名');
    if(localAt+30>centralAt||data.readUInt32LE(localAt)!==0x04034b50)failure('ZIP 本地文件头损坏');
    const localNameLen=data.readUInt16LE(localAt+26),localExtraLen=data.readUInt16LE(localAt+28);
    const nameAt=localAt+30,bodyAt=nameAt+localNameLen+localExtraLen;
    if(bodyAt+compressed>centralAt||!data.subarray(nameAt,nameAt+localNameLen).equals(nameBytes))failure('ZIP 文件映射异常');
    const payload=data.subarray(bodyAt,bodyAt+compressed);
    let bytes;
    try{bytes=method===8?inflateRawSync(payload,{maxOutputLength:Math.max(1,size)}):payload;}
    catch{failure(name+' 解压失败或超出大小限制');}
    if(bytes.length!==size||crc32(bytes)!==checkCrc)failure(name+' 大小或 CRC32 不一致');
    entries.set(name,bytes);
    pos=next;
  }
  if(pos!==centralAt+centralSize)failure('ZIP 中央目录尾部异常');
  return entries;
}

export function auditSourceArchive(bytes,{expectedGoodsId=null,clock=Date.now(),maxAgeHours=48}={}){
  const entries=readSourceZip(bytes),sourceDoc=getJson(entries,'source.json');
  const manifest=getJson(entries,'manifest.json');
  const packageDoc=getJson(entries,'product-source-bundle.json');
  const imageText=getJson(entries,'image-text.json');
  if(sourceDoc.kind!=='pdd-source'||!Array.isArray(sourceDoc.products)||sourceDoc.products.length!==1)
    failure('source.json 不是单商品拼多多资料');
  const source=sourceDoc.products[0];
  const id=(()=>{try{return new URL(source.url).searchParams.get('goods_id');}catch{return null;}})();
  if(!/^\d{1,30}$/.test(id||''))failure('来源缺少有效 goods_id');
  const check=(code,passed,detail)=>({code,status:passed?'passed':'blocked',detail});
  const checks=[];
  checks.push(check('goods_identity',!expectedGoodsId||id===expectedGoodsId,
    '来源 goods_id='+id+(expectedGoodsId?'，预期 '+expectedGoodsId:'')));
  const capturedMs=typeof source.capturedAt==='string'?Date.parse(source.capturedAt):NaN;
  const ageHours=(clock-capturedMs)/3600000;
  const fresh=Number.isFinite(capturedMs)&&Number.isFinite(ageHours)
    &&ageHours>=-0.25&&ageHours<=maxAgeHours;
  checks.push(check('fresh_browser_capture',fresh,
    '源采集时间 '+(Number.isFinite(capturedMs)?new Date(capturedMs).toISOString():'缺失')
      +'；距离审计 '+(Number.isFinite(ageHours)?ageHours.toFixed(1):'未知')+' 小时，验收限 '+maxAgeHours+' 小时'));
  const hashes=(manifest.files||[]).map(file=>{
    const buffer=entries.get(file.filename);
    return Boolean(buffer&&buffer.length===file.bytes&&sha(buffer)===file.sha256);
  });
  const filesValid=Array.isArray(manifest.files)&&manifest.files.length>0&&hashes.every(Boolean);
  checks.push(check('manifest_file_hashes',filesValid,
    '清单文件 '+(manifest.files||[]).length+' 项，摘要核验失败 '+hashes.filter(x=>!x).length+' 项'));
  const hashesSource=(()=>{try{return sourceHash(source);}catch{return null;}})();
  const bound=Boolean(hashesSource&&hashesSource===manifest.source_hash&&
    packageDoc.source_hash===manifest.source_hash&&packageDoc.id===manifest.id);
  checks.push(check('source_version_binding',bound,'来源版本与 manifest、完整资料包的绑定校验'));
  const imageRows=manifest.images||[];
  const imageVerified=imageRows.filter(img=>{
    const b=entries.get(img.filename);
    return b&&b.length===img.bytes&&sha(b)===img.sha256;
  });
  checks.push(check('original_images',imageRows.length>0&&imageVerified.length===imageRows.length&&manifest.complete===true&&!(manifest.missing||[]).length,
    '图片 '+imageVerified.length+'/'+imageRows.length+' 张经过 SHA-256 核验'));
  const groups=source.variant_groups||[],rows=source.sku_combinations||[];
  checks.push(check('real_sku_rows',groups.length>0&&rows.length>0,
    '规格组 '+groups.length+'，真实 SKU 行 '+rows.length+'；仅有候选选项不等于真实组合'));
  const counterPattern=/^(?:已拼|已售|月销|月售|累计已售|累计销量|已有|仅剩|剩余)\s*[\d.,万千百+]+\s*(?:件|人|单|笔|份|个|套|台|箱|瓶|双|组)?(?:起|\+)?$/;
  const counters=groups.flatMap(group=>(group.values||[]).map(v=>v.label).filter(label=>counterPattern.test(String(label||''))));
  checks.push(check('sku_options_without_sales_counters',counters.length===0,
    '历史采集包含 '+counters.length+' 项销量数字，不得作为真实商品规格'));
  const sel=source.selected_variant||[];
  const skuMatched=rows.some(r=>JSON.stringify(r.selection)===JSON.stringify(sel));
  checks.push(check('selected_sku_binding',sel.length>0&&skuMatched,
    '所选规格 '+sel.length+' 组，是否匹配真实 SKU 行：'+skuMatched));
  const ocrHashes=new Set((imageText.records||[]).map(record=>record.image_sha256));
  const original=imageRows.filter(row=>row.role==='source');
  const ocrMatched=original.filter(row=>ocrHashes.has(row.sha256)).length;
  checks.push(check('ocr_records',original.length>0&&ocrMatched===original.length,
    '原始图片 OCR '+ocrMatched+'/'+original.length+' 张'));
  const selected=source.ozon_variant||null;
  const issue=selected?.axis==='volume'?capacityMappingIssue(sel,selected.value):null;
  checks.push(check('capacity_mapping',!issue,issue||'未发现明确的来源容量冲突；并不自动证明物理容量'));
  const brand=(source.specs||[]).map(s=>String(s).match(/^\s*(?:品牌|商品品牌)\s*[:：]\s*(.*)$/u)?.[1]?.trim()).find(Boolean)||null;
  const groupsByDigest=new Map();
  for(const image of imageRows)groupsByDigest.set(image.sha256,(groupsByDigest.get(image.sha256)||0)+1);
  const duplicates=[...groupsByDigest].filter(([,count])=>count>1).map(([sha256,count])=>({count,sha256}));
  return {schema_version:'1.0',kind:'source-zip-readonly-audit',
    goods_id:id,source_title:String(source.title||'').slice(0,180),
    archive_files:entries.size,manifest_file_count:(manifest.files||[]).length,
    image_count:imageRows.length,duplicate_image_groups:duplicates,
    source_brand_claim:brand,checks,
    overall:checks.every(c=>c.status==='passed')?'source_evidence_checked':'blocked',
    live_pdd_verified:false,live_ozon_verified:false,ozon_published:false,
    publication_ready:false,
    note:'旧 ZIP 只读审计；来源/图片通过不等于当前可下单的 SKU、视觉审核或 Ozon 发布资格。'};
}
