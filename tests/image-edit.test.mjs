import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectEditedPng, parseImageEditRequest } from '../lib/image-edit.mjs';
import { editedCanvasDimensions, normalizeBox, drawImageOperations } from '../public/image-editor.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8//8/AwMDEwMDAwMDAwAkBgMB/DXemwAAAABJRU5ErkJggg==','base64');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const source='a'.repeat(64);
const product={id:'sku-one',sourceHash:source,revision:8,status:'converted',draft:{images:[]}};
const available=[{sha256:'b'.repeat(64),role:'source',sku_relevance:'selected_sku'}];
const request=()=>({source_hash:source,source_sha256:'b'.repeat(64),revision:8,
  operations:[{kind:'text',x:0.1,y:0.2,width:0.6,height:0.2,color:'#ffffff',text:'Размер 50 см'}],content_base64:png.toString('base64')});

test('local canvas output is a bounded real PNG with immutable SHA-256',()=>{
 const result=inspectEditedPng(png);
 assert.equal(result.width,2);assert.equal(result.height,2);
 assert.equal(result.sha256,sha(png));
 assert.equal(result.media_type,'image/png');
 for(const bad of [Buffer.from('not-a-png'),Buffer.alloc(80)]){
   assert.throws(()=>inspectEditedPng(bad),/PNG/);
 }
 const broken=Buffer.from(png);broken.writeUInt32BE(9999,8);
 assert.throws(()=>inspectEditedPng(broken),/PNG/);
 const huge=Buffer.from(png);huge.writeUInt32BE(8000,16);
 assert.throws(()=>inspectEditedPng(huge),/PNG/);
});

test('edited PNG save requires current draft, revision, source bytes and explicit bounded edit operations',()=>{
 const checked=parseImageEditRequest(request(),product,available);
 assert.equal(checked.sha256,sha(png));
 assert.equal(checked.operations.length,1);
 assert.equal(checked.operations[0].text,'Размер 50 см');
 assert.throws(()=>parseImageEditRequest({...request(),revision:7},product,available),/版本|变化/);
 assert.throws(()=>parseImageEditRequest({...request(),source_sha256:'c'.repeat(64)},product,available),/原图/);
 assert.throws(()=>parseImageEditRequest(request(),{...product,status:'submitted'},available),/未提交|转换/);
 assert.throws(()=>parseImageEditRequest(request(),{...product,draft:null},available),/转换|未提交/);
 assert.throws(()=>parseImageEditRequest({...request(),unexpected:true},product,available),/未知/);
 assert.throws(()=>parseImageEditRequest({...request(),operations:[]},product,available),/选区/);
 assert.throws(()=>parseImageEditRequest({...request(),operations:[{kind:'text',x:0.9,y:0.2,width:0.5,height:0.2,color:'#ffffff',text:'RU'}]},product,available),/范围/);
 assert.throws(()=>parseImageEditRequest({...request(),operations:[{kind:'cover',x:0,y:0,width:0.4,height:0.4,color:'#ffffff',text:'hidden'}]},product,available),/不允许/);
 assert.throws(()=>parseImageEditRequest({...request(),operations:[{kind:'cover',x:0,y:0,width:0.4,height:0.4,color:'#zzzzzz'}]},product,available),/背景色/);
 assert.throws(()=>parseImageEditRequest({...request(),content_base64:'NOT-BASE64'},product,available),/Base64/);
});

test('canvas rectangle selection and overlay renderer preserve precise original dimensions',()=>{
 assert.deepEqual(editedCanvasDimensions(4000,2000),{width:2400,height:1200});
 assert.deepEqual(editedCanvasDimensions(1000,500),{width:1000,height:500});
 assert.deepEqual(normalizeBox({x:100,y:50},{x:0,y:0},200,100),{x:0,y:0,width:0.5,height:0.5});
 assert.throws(()=>normalizeBox({x:0,y:0},{x:0,y:0},100,100),/太小/);
 const calls=[],ctx={
   clearRect:(...args)=>calls.push(['clearRect',args]),
   drawImage:(...args)=>calls.push(['drawImage',args]),
   fillRect:(...args)=>calls.push(['fillRect',args]),
   measureText:()=>({width:20}),
   fillText:(...args)=>calls.push(['fillText',args]),
   set fillStyle(value){calls.push(['color',value]);},set font(value){calls.push(['font',value]);},
   set textAlign(value){},set textBaseline(value){}
 };
 drawImageOperations(ctx,{},[{kind:'text',x:0.1,y:0.2,width:0.6,height:0.2,color:'#ffffff',text:'Русский'}],100,50);
 assert.deepEqual(calls.find(x=>x[0]==='fillRect')[1],[10,10,60,10]);
 assert.equal(calls.filter(x=>x[0]==='fillText').length,1);
});


test('repair options are accepted only for small interior regions tied to the selected SKU',()=>{
  const repair={kind:'repair',x:0.15,y:0.22,width:0.25,height:0.08,color:'#ffffff'};
  const withText={...repair,kind:'repair-text',text:'Объём: 500 мл'};
  const first=parseImageEditRequest({...request(),operations:[repair,withText]},product,available);
  assert.deepEqual(first.operations[0],repair);
  assert.deepEqual(first.operations[1],withText);
  for(const box of [
    {...repair,x:0},{...repair,y:0.997},{...repair,width:0.85},
    {...repair,width:0.5,height:0.4},{...repair,x:0.92}
  ])assert.throws(()=>parseImageEditRequest({...request(),operations:[box]},product,available),/修复|范围/);
  assert.throws(()=>parseImageEditRequest({...request(),operations:[{...repair,text:'hidden'}]},product,available),/不允许/);
  assert.throws(()=>parseImageEditRequest({...request(),operations:[{...withText,text:''}]},product,available),/替换文字/);
  assert.throws(()=>parseImageEditRequest({...request(),operations:[{...withText,text:'bad\u0001'}]},product,available),/替换文字/);
  assert.throws(()=>parseImageEditRequest({...request(),operations:[{...repair,kind:'ai-magic'}]},product,available),/仅允许/);
});
