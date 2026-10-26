import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { InputError } from './formats.mjs';

const SHA=/^[a-f0-9]{64}$/;
const PNG=Buffer.from([137,80,78,71,13,10,26,10]);
const MAX_SIZE=10*1024*1024,MAX_SIDE=4096,MAX_PIXELS=12*1024*1024;
const fail=message=>{throw new InputError(message,400);};
const crcTable=Uint32Array.from({length:256},(_,n)=>{
  let c=n;
  for(let i=0;i<8;i++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);
  return c>>>0;
});
function crc32(bytes,start,end){
  let c=0xffffffff;
  for(let i=start;i<end;i++)c=crcTable[(c^bytes[i])&255]^(c>>>8);
  return (c^0xffffffff)>>>0;
}
const finiteFraction=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1;
export function inspectEditedPng(bytes){
  if(!Buffer.isBuffer(bytes)||bytes.length<68||bytes.length>MAX_SIZE||!bytes.subarray(0,8).equals(PNG))
    fail('编辑结果必须是本地生成的真实 PNG，最大10 MB。');
  let offset=8,hasIHDR=false,hasIDAT=false,hasIEND=false,width=0,height=0,bits=0,channels=0;
  const idat=[];
  while(offset+12<=bytes.length){
    const length=bytes.readUInt32BE(offset),type=bytes.toString('ascii',offset+4,offset+8);
    if(length>bytes.length-offset-12)fail('PNG 数据块不完整。');
    if(!/^[A-Za-z]{4}$/.test(type))fail('PNG 数据块名称无效。');
    if(crc32(bytes,offset+4,offset+8+length)!==bytes.readUInt32BE(offset+8+length))fail('PNG 数据块校验失败。');
    if(!hasIHDR){
      if(type!=='IHDR'||length!==13)fail('PNG 缺少有效图像头。');
      width=bytes.readUInt32BE(offset+8);height=bytes.readUInt32BE(offset+12);
      const depth=bytes[offset+16],color=bytes[offset+17],comp=bytes[offset+18],filter=bytes[offset+19],interlace=bytes[offset+20];
      bits=depth;channels=({0:1,2:3,3:1,4:2,6:4})[color];
      if(!width||!height||width>MAX_SIDE||height>MAX_SIDE||width*height>MAX_PIXELS
         ||![[0,[1,2,4,8,16]],[2,[8,16]],[3,[1,2,4,8]],[4,[8,16]],[6,[8,16]]].some(([c,d])=>c===color&&d.includes(depth))
         ||comp!==0||filter!==0||interlace!==0)fail('PNG 尺寸、像素格式或编码方式无效。');
      hasIHDR=true;
    }else if(type==='IHDR')fail('PNG 包含重复的图像头。');
    if(type==='IDAT'){hasIDAT=true;idat.push(bytes.subarray(offset+8,offset+8+length));}
    if(type==='IEND'){
      if(length!==0||!hasIDAT||offset+12!==bytes.length)fail('PNG 结束块或图像数据不完整。');
      hasIEND=true;break;
    }
    offset+=12+length;
  }
  if(!hasIHDR||!hasIEND)fail('PNG 缺少有效的图像数据或结尾。');
  const expected=height*(1+Math.ceil(width*channels*bits/8));
  try{
    const raw=inflateSync(Buffer.concat(idat),{maxOutputLength:expected+1});
    if(raw.length!==expected)fail('PNG 像素数据大小与图像尺寸不一致。');
  }catch(error){
    if(error instanceof InputError)throw error;
    fail('PNG 压缩像素数据无法完整解码。');
  }
  return {width,height,sha256:createHash('sha256').update(bytes).digest('hex'),media_type:'image/png',extension:'png'};
}
export function parseImageEditRequest(input,product,availableImages){
  if(!input||typeof input!=='object'||Array.isArray(input))fail('编辑请求必须是 JSON 对象。');
  const keys=['source_hash','source_sha256','revision','operations','content_base64'];
  if(Object.keys(input).some(key=>!keys.includes(key)))fail('图片编辑请求包含未知字段。');
  if(!product?.draft||['submitted','submitting','imported','unknown'].includes(product.status))
    throw new InputError('只有未提交的已转换商品可以保存编辑成品。',409);
  if(input.source_hash!==product.sourceHash||input.revision!==product.revision)
    throw new InputError('来源或商品版本已变化，请刷新图片后重新编辑。',409);
  if(!SHA.test(input.source_sha256)||!availableImages.some(image=>image.sha256===input.source_sha256
    &&['source','supplemental','converted_reference'].includes(image.role)))
    throw new InputError('原图摘要不属于当前 SKU 的已核验图片。',409);
  if(!Array.isArray(input.operations)||input.operations.length<1||input.operations.length>30)
    fail('必须有1到30个明确编辑选区。');
  const operations=input.operations.map((item,index)=>{
    if(!item||typeof item!=='object'||Array.isArray(item))fail('图片编辑选区无效。');
    if(Object.keys(item).some(key=>!['kind','x','y','width','height','color','text'].includes(key)))
      fail('选区包含未知参数。');
    if(!['cover','text','repair','repair-text'].includes(item.kind))fail('编辑仅允许选区遮盖、文字替换或局部背景修复。');
    if(![item.x,item.y,item.width,item.height].every(finiteFraction)
      ||item.width<=0||item.height<=0||item.x+item.width>1.000001||item.y+item.height>1.000001)
      fail('选区必须位于原图的0到1归一化范围内。');
    if(typeof item.color!=='string'||!/^#[0-9a-fA-F]{6}$/.test(item.color))
      fail('必须明确指定六位十六进制背景色。');
    if(['repair','repair-text'].includes(item.kind) &&
      (item.width*item.height>0.12||item.width>0.8||item.height>0.6||
       item.x<0.002||item.y<0.002||item.x+item.width>0.998||item.y+item.height>0.998))
      fail('背景修复选区必须较小且四周留有真实图片像素，不能用于大面积伪造产品细节。');
    if(['cover','repair'].includes(item.kind) && item.text!==undefined)
      fail('不带文字的操作不允许携带替换内容。');
    if(['text','repair-text'].includes(item.kind)&&(typeof item.text!=='string'||!item.text.trim()
      ||item.text.length>300||/[\u0000-\u001f\u007f]/.test(item.text)))fail('替换文字不能为空或包含控制字符。');
    return {kind:item.kind,x:item.x,y:item.y,width:item.width,height:item.height,color:item.color,
      ...(['text','repair-text'].includes(item.kind)?{text:item.text.trim()}:{})};
  });
  const encoded=input.content_base64;
  if(typeof encoded!=='string'||!encoded.length||encoded.length>14*1024*1024||encoded.length%4!==0
    ||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))fail('PNG Base64 编码无效。');
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.toString('base64')!==encoded)fail('PNG Base64 编码不规范。');
  const png=inspectEditedPng(bytes);
  if(png.sha256===input.source_sha256)fail('编辑结果和原图完全相同，请先修改图片。');
  return {source_sha256:input.source_sha256,operations,bytes,...png};
}
