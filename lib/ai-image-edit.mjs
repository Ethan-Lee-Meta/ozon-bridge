import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { InputError } from './formats.mjs';
import { inspectEditedPng } from './image-edit.mjs';

export const IMAGE_MODEL='gpt-image-2.5-flare';
export const IMAGE_MODELS=Object.freeze(['gpt-image-2.5-flare','gpt-image-2.5-sunburst']);
export const IMAGE_QUALITIES=Object.freeze(['low','medium','high','xhigh','max']);
export const EDIT_ENDPOINT='https://api.openai.com/v1/images/edits';
const MAX_SOURCE=18*1024*1024;
const MAX_MASK=4*1024*1024;
const fail=(message,status=400)=>{throw new InputError(message,status);};
const validBox=b=>b&&[b.x,b.y,b.width,b.height].every(n=>typeof n==='number'&&Number.isFinite(n))&&
  b.x>=0&&b.y>=0&&b.width>=0.006&&b.height>=0.006&&b.x+b.width<=1&&b.y+b.height<=1;

// Build a trusted mask from the approved boxes, rather than trusting client
// pixel alpha. Opaque outside masks and fully transparent *only* in selected
// edit boxes; no unrelated product region can be invisibly made editable.
const CRC_TABLE=Uint32Array.from({length:256},(_,i)=>{
 let x=i;
 for(let j=0;j<8;j++)x=(x&1)?(0xedb88320^(x>>>1)):(x>>>1);
 return x>>>0;
});
function chunk(type,data){
 const name=Buffer.from(type,'ascii'),header=Buffer.alloc(8);
 header.writeUInt32BE(data.length,0);name.copy(header,4);
 let crc=0xffffffff;
 for(const v of [name,data])for(const byte of v)
   crc=CRC_TABLE[(crc^byte)&255]^(crc>>>8);
 const sum=Buffer.alloc(4);sum.writeUInt32BE((crc^0xffffffff)>>>0);
 return Buffer.concat([header,data,sum]);
}
export function makeTrustedMaskPng(width,height,operations){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<2||height<2
   ||width>4096||height>4096||width*height>12*1024*1024)fail('遮罩尺寸过大或无效。');
 if(!Array.isArray(operations)||!operations.length||operations.length>12||
   !operations.every(validBox))fail('透明遮罩必须绑定已核对的有效区域。');
 const stride=1+width*4,raw=Buffer.alloc(stride*height,255);
 for(let y=0;y<height;y++)raw[y*stride]=0; // PNG scanline filter None
 for(const op of operations){
   const x0=Math.floor(op.x*width),y0=Math.floor(op.y*height);
   const x1=Math.min(width,Math.ceil((op.x+op.width)*width));
   const y1=Math.min(height,Math.ceil((op.y+op.height)*height));
   if(x1<=x0||y1<=y0)fail('修复矩形无法映射到图片像素。');
   for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)raw[y*stride+1+x*4+3]=0;
 }
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);
 ihdr[8]=8;ihdr[9]=6; // 8-bit RGBA, noninterlaced
 const bytes=Buffer.concat([
   Buffer.from([137,80,78,71,13,10,26,10]),
   chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw,{level:6})),chunk('IEND',Buffer.alloc(0))
 ]);
 if(bytes.length>MAX_MASK)fail('经过安全生成的遮罩仍超过4MB。');
 return bytes;
}
export function validateAiEditSelection(input,{sourceHash,revision},available){
  if(!input||typeof input!=='object'||Array.isArray(input))fail('请先选择真实来源图片及文字区域。');
  if(Object.keys(input).some(k=>!['source_hash','source_sha256','revision','operations','mask_base64','confirm','model','quality'].includes(k)))
    fail('AI 图片请求存在未授权字段。');
  if(input.source_hash!==sourceHash||input.revision!==revision)
    fail('图片来源或草稿版本变化，请刷新后重新选择。',409);
  if(input.confirm!=='PAID_IMAGE_EDIT')fail('调用付费图像模型前必须明确确认。');
  if(input.model!==undefined&&!IMAGE_MODELS.includes(input.model))fail('付费 AI 图片模型不受支持。');
  if(input.quality!==undefined&&!IMAGE_QUALITIES.includes(input.quality))fail('付费 AI 图像质量选项不受支持。');
  if(!/^[a-f0-9]{64}$/.test(input.source_sha256)||!available.some(i=>i.sha256===input.source_sha256
    &&['source','supplemental','converted_reference'].includes(i.role)))
    fail('AI 选区的原图不属于当前 SKU 的核验资料。',409);
  if(!Array.isArray(input.operations)||!input.operations.length||input.operations.length>12)
    fail('每次 AI 修复仅允许1到12处明确选择的区域。');
  const operations=input.operations.map(op=>{
    if(!op||!['cover','text','repair','repair-text'].includes(op.kind)||!validBox(op))
      fail('存在无效的 AI 修图区域。');
    if(['text','repair-text'].includes(op.kind)&&
      (typeof op.text!=='string'||!op.text.trim()||op.text.length>180||/[\u3400-\u9fff\u0000-\u001f]/u.test(op.text)))
      fail('俄语替换文字必须由用户核实且不得直接包含中文。');
    if(['cover','repair'].includes(op.kind)&&op.text!==undefined)
      fail('删除型修图不能同时附带文字。');
    return {kind:op.kind,x:op.x,y:op.y,width:op.width,height:op.height,
      ...(['text','repair-text'].includes(op.kind)?{text:op.text.trim()}:{})};
  });
  const area=operations.reduce((a,b)=>a+b.width*b.height,0);
  if(area>0.18||operations.some(op=>op.width*op.height>0.08))
    fail('AI 编辑遮罩范围过大，请分次处理小块文字，不要重绘商品主体。');
  for(let i=0;i<operations.length;i++)for(let j=i+1;j<operations.length;j++){
    const a=operations[i],b=operations[j];
    const w=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x));
    const h=Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
    if(w*h>0.2*Math.min(a.width*a.height,b.width*b.height))fail('AI 修复选区互相重叠，请先合并或调整。');
  }
  const b64=input.mask_base64;
  if(typeof b64!=='string'||!b64.length||b64.length>Math.ceil(MAX_MASK*4/3)+16||
     b64.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(b64))fail('图片修复遮罩必须是有效 PNG。');
  const mask=Buffer.from(b64,'base64');
  if(mask.toString('base64')!==b64||mask.length>MAX_MASK)fail('图片修复遮罩无效或超过4MB。');
  const parsed=inspectEditedPng(mask);
  if(parsed.width>4096||parsed.height>4096)fail('AI 遮罩像素尺寸过大。');
  const trustedMask=makeTrustedMaskPng(parsed.width,parsed.height,operations);
  return {source_sha256:input.source_sha256,operations,mask:trustedMask,mask_dimensions:{width:parsed.width,height:parsed.height},
    ...(input.model?{model:input.model}:{}),...(input.quality?{quality:input.quality}:{})};
}
export function buildAiEditPrompt(operations){
  const instructions=operations.map((op,i)=>(
    (i+1)+'. '+(['text','repair-text'].includes(op.kind)
      ? 'Remove only the previous text annotation in the masked area; replace it with exactly this Russian text: '+JSON.stringify(op.text)
      : 'Remove only the obsolete seller/platform promotional text in this masked area and reconstruct its underlying background.')
  )).join('\n');
  return [
    'Carefully edit the provided real ecommerce product image using the transparent portions of its mask.',
    'Do not change anything outside masked regions. Keep the underlying product, brand marks physically on products or packaging, shape, exact color, fittings, measurements, lighting and real-world scene faithful to the source.',
    'Restore background texture inside selected annotation boxes, preserve continuity, and avoid introducing new text, symbols, shipping promises, labels or logos.',
    'If the selected area overlaps physical product identity or geometry, preserve those product details; do not erase a real brand mark to falsely suggest an unbranded product.',
    'Render sharp legible Cyrillic text where explicitly required. Match original annotation design when possible.',
    instructions
  ].join('\n\n').slice(0,5500);
}
export async function requestImageEdit({apiKey,sourceBytes,sourceMediaType,mask,operations,fetchImpl=fetch,model=IMAGE_MODEL,quality='medium'}){
  if(typeof apiKey!=='string'||!apiKey.trim())fail('尚未设置 OPENAI_API_KEY，本机不会发起付费请求。',409);
  if(!Buffer.isBuffer(sourceBytes)||!sourceBytes.length||sourceBytes.length>MAX_SOURCE)
    fail('来源图过大或尚未正确下载，暂不能发送 AI 修复。');
  const formats={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};
  const extension=formats[sourceMediaType];
  if(!extension)fail('该图片格式尚不支持模型修图；请使用 PNG、JPG 或 WebP。');
  if(!Buffer.isBuffer(mask)||mask.length>MAX_MASK)fail('遮罩图无效。');
  if(!IMAGE_MODELS.includes(model)||!IMAGE_QUALITIES.includes(quality))fail('图片模型或质量设置尚未经过本机兼容性验证。');
  const form=new FormData();
  form.set('model',model);form.set('quality',quality);form.set('n','1');form.set('output_format','png');
  form.set('prompt',buildAiEditPrompt(operations));
  form.set('image',new Blob([sourceBytes],{type:sourceMediaType}),'source.'+extension);
  form.set('mask',new Blob([mask],{type:'image/png'}),'mask.png');
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),120000);
  let response;
  try{
    response=await fetchImpl(EDIT_ENDPOINT,{method:'POST',headers:{Authorization:'Bearer '+apiKey},body:form,signal:controller.signal});
  }catch(error){
    fail(error?.name==='AbortError'
      ? 'AI 修复请求超时，费用与结果可能不确定，不能自动重试；请检查服务商使用记录。'
      : 'AI 图像服务请求失败，可能已经计费；请核实后再决定是否重新调用。',502);
  }finally{clearTimeout(timeout);}
  if(!response.ok){
    if(response.status===401||response.status===403)fail('AI 图片 API 认证失败或当前账户没有图像编辑权限。',502);
    if(response.status===429)fail('AI 图像 API 已限流或余额不足，请检查服务商账户。',502);
    fail('AI 图像 API 返回错误（HTTP '+response.status+'），未自动重试。',502);
  }
  let data;
  try{data=await response.json();}catch{fail('AI 图像服务返回的响应无法解析，未自动重试。',502);}
  const encoded=data?.data?.[0]?.b64_json;
  if(typeof encoded!=='string'||encoded.length>14*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))
    fail('AI 图片没有返回合格的 PNG 图像字节，未保存草稿。',502);
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.toString('base64')!==encoded)fail('AI 图像服务数据编码不完整，未保存。',502);
  let png;
  try{png=inspectEditedPng(bytes);}catch{fail('AI 图像服务返回的 PNG 未通过本机完整性验证。',502);}
  return {bytes,sha256:png.sha256,width:png.width,height:png.height,model,quality,usage:data?.usage||null,
    request_id:typeof data?.id==='string'?data.id.slice(0,80):randomUUID()};
}
