import {createHash} from 'node:crypto';
import {InputError,validateSchema} from './formats.mjs';
const text={type:'string',maxLength:16000};
export const imageTextSchema={
 $schema:'https://json-schema.org/draft/2020-12/schema',type:'object',additionalProperties:false,
 required:['schema_version','kind','id','source_hash','records'],
 properties:{schema_version:{const:'1.0'},kind:{const:'product-image-text'},id:{type:'string'},source_hash:{type:'string',pattern:'^[a-f0-9]{64}$'},records:{type:'array',maxItems:60,items:{type:'object',additionalProperties:false,required:['image_sha256','source_url','raw_text','corrected_text','language','method','checked_at','findings'],properties:{image_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},source_url:{type:'string',maxLength:4096},raw_text:text,corrected_text:text,language:{type:'string',maxLength:80},method:{enum:['codex_visual','manual','local_ocr']},checked_at:{type:'string'},findings:{type:'array',maxItems:50,items:{type:'string',maxLength:2000}},text_regions:{type:'array',maxItems:80,items:{type:'object',additionalProperties:false,required:['text','x','y','width','height'],properties:{
   text:{type:'string',minLength:1,maxLength:300},x:{type:'number',minimum:0,maximum:1},y:{type:'number',minimum:0,maximum:1},
   width:{type:'number',exclusiveMinimum:0,maximum:1},height:{type:'number',exclusiveMinimum:0,maximum:1},
   confidence:{type:'number',minimum:0,maximum:1}
 }}}}}}}
};
export const imageTextDigest=record=>record?createHash('sha256').update(JSON.stringify(record)).digest('hex'):null;
export function parseImageText(input,product){
 validateSchema(input,imageTextSchema);
 if(input.id!==product.id||input.source_hash!==product.sourceHash)throw new InputError('图片文字记录的商品或来源哈希已过期。',409);
 const seen=new Set();
 for(const record of input.records){
  for(const region of record.text_regions||[]){
   if(typeof region.text!=='string'||!region.text.trim()||region.text.length>300)throw new InputError('OCR 文字框文本不能为空或超过300字符。');
   if(![region.x,region.y,region.width,region.height].every(Number.isFinite)
     ||region.x<0||region.y<0||region.width<=0||region.height<=0
     ||region.x+region.width>1.000001||region.y+region.height>1.000001)
     throw new InputError('OCR 文字框超出了原图范围。');
  }
  const supplemental = product.supplemental?.images?.some(image=>image.sha256===record.image_sha256);
  if(!product.source.images.includes(record.source_url)&&!(supplemental&&(record.source_url===''||record.source_url===`/api/products/${product.id}/supplemental-image/${record.image_sha256}`)))throw new InputError('图片文字必须关联当前商品的原始图片URL或补充图片摘要。');
  if(seen.has(record.image_sha256))throw new InputError('同一原图只能保留一条当前识别记录。');seen.add(record.image_sha256);
  if(!/^\d{4}-\d{2}-\d{2}T/.test(record.checked_at)||!Number.isFinite(Date.parse(record.checked_at))||Date.parse(record.checked_at)>Date.now()+300000)throw new InputError('图片文字核验时间无效。');
 }
 return structuredClone(input);
}
export function emptyImageText(product){return {schema_version:'1.0',kind:'product-image-text',id:product.id,source_hash:product.sourceHash,records:[]};}
