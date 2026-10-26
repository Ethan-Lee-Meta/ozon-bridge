import test from 'node:test';
import assert from 'node:assert/strict';
import {proposeRussianOverlays,compileApprovedOverlays} from '../public/ocr-russian-suggestions.js';

const r=(text,x=0.1,y=0.2)=>({text,x,y,width:0.3,height:0.08,confidence:0.95});
const selectedVariant=[{name:'容量',value:'500 ml'},{name:'颜色',value:'黑色'}];

test('only closed-vocabulary specifications get RU candidates and values stay unchanged',()=>{
  const suggestions=proposeRussianOverlays([
    r('容量: 500ml'),r('颜色 黑色',0.1,0.34),
    r('材质: 不锈钢',0.1,0.48),r('尺寸: 40x40 cm',0.1,0.62),
    r('型号: EN-304',0.1,0.75)],{selectedVariant});
  assert.equal(suggestions.length,5);
  assert.equal(suggestions[0].candidate,'Объём: 500 мл');
  assert.equal(suggestions[0].status,'source_matched');
  assert.equal(suggestions[1].candidate,'Цвет: чёрный');
  assert.equal(suggestions[1].status,'source_matched');
  assert.equal(suggestions[2].candidate,'Материал: нержавеющая сталь');
  assert.equal(suggestions[2].status,'needs_review','material is OCR-only, not SKU-matched');
  assert.equal(suggestions[3].candidate,'Размер: 40 × 40 см');
  assert.equal(suggestions[3].status,'needs_review');
  assert.equal(suggestions[4].candidate,'');
  assert.equal(suggestions[4].mode,'manual','unknown model names must never be machine-invented');
});

test('unverified variants and promotional slogans do not get silently translated',()=>{
  const rows=proposeRussianOverlays([
    r('容量 250ml'),r('包邮七天无理由退货',0.1,0.35),
    r('拼多多旗舰店',0.1,0.5),r('材质 SUS304',0.1,0.65),
    r('重量 20斤',0.1,0.8)],{selectedVariant});
  assert.equal(rows[0].status,'needs_review');
  assert.equal(rows[1].mode,'cover');
  assert.equal(rows[1].candidate,'');
  assert.equal(rows[2].mode,'cover');
  assert.equal(rows[3].candidate,'');
  assert.equal(rows[4].candidate,'');
});

test('accepted batch edits preserve evidence boxes and require explicit, sensible Russian',()=>{
  const proposals=proposeRussianOverlays([
    r('容量 500ml',0.02,0.1),r('材质 不锈钢',0.5,0.1),
    r('拼多多旗舰店',0.02,0.4)],{selectedVariant});
  const approved=[
    {index:0,selected:true,mode:'text',text:'Объём: 500 мл'},
    {index:1,selected:false,mode:'text',text:'Материал: сталь'},
    {index:2,selected:true,mode:'cover'}
  ];
  const compiled=compileApprovedOverlays(proposals,approved,{color:'#e8e8e8'});
  assert.equal(compiled.length,2);
  assert.deepEqual(compiled[0],{kind:'text',x:0.02,y:0.1,width:0.3,height:0.08,color:'#e8e8e8',text:'Объём: 500 мл'});
  assert.equal(compiled[1].kind,'cover');
  assert.equal(compiled[1].text,undefined);
  assert.throws(()=>compileApprovedOverlays(proposals,[{index:0,selected:true,mode:'text',text:'500ml 中文'}]),/俄语/);
  assert.throws(()=>compileApprovedOverlays(proposals,[{index:0,selected:true,mode:'text',text:'500 ml'}]),/俄语/);
  assert.throws(()=>compileApprovedOverlays(proposals,[{index:0,selected:true,mode:'text',text:''}]),/俄语/);
  assert.throws(()=>compileApprovedOverlays(proposals,[{index:99,selected:true,mode:'cover'}]),/原图/);
  assert.throws(()=>compileApprovedOverlays(proposals,[approved[0],approved[0]]),/重复/);
  assert.throws(()=>compileApprovedOverlays(proposals,[]),/选择/);
});

test('overlapping proposed or existing areas are rejected before image changes',()=>{
  const proposals=proposeRussianOverlays([
    r('容量 500ml',0.1,0.1),r('颜色 黑色',0.15,0.12)],{selectedVariant});
  assert.throws(()=>compileApprovedOverlays(proposals,[
    {index:0,selected:true,mode:'text',text:'Объём 500 мл'},
    {index:1,selected:true,mode:'text',text:'Цвет чёрный'}
  ]),/重叠/);
  assert.throws(()=>compileApprovedOverlays(proposals,[
    {index:0,selected:true,mode:'cover'}
  ],{existing:[{kind:'cover',x:0.1,y:0.1,width:0.3,height:0.08}]}),/重叠/);
});

test('source text and coordinates are treated as untrusted data and bounded',()=>{
  assert.deepEqual(proposeRussianOverlays([{text:'容量 500ml',x:0.9,y:0.2,width:0.3,height:0.1}]),[]);
  const cases=[r('容量 500ml\n<script>alert(1)</script>'),r('容量 500ml')];
  const proposals=proposeRussianOverlays(cases,{selectedVariant});
  assert.equal(proposals[0].candidate,'');
  assert.equal(proposals[1].candidate,'Объём: 500 мл');
  assert.deepEqual(proposeRussianOverlays('not-array'),[]);
});
