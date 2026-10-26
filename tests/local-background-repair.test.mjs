import test from 'node:test';
import assert from 'node:assert/strict';
import {validateRepairBox,validateRepairPixelBox,interpolateRectPixels,repairCanvasRect} from '../public/local-background-repair.js';
import {compileApprovedOverlays,proposeRussianOverlays} from '../public/ocr-russian-suggestions.js';

function fixture(w=80,h=60,gradient=false){
 const data=new Uint8ClampedArray(w*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const i=(y*w+x)*4,val=gradient?Math.round(35+x*2+y):175;
   data[i]=val;data[i+1]=val;data[i+2]=val;data[i+3]=255;
 }
 return {width:w,height:h,data};
}
const fill=(img,x0,y0,x1,y1)=>{
 for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
   const i=(y*img.width+x)*4;img.data[i]=0;img.data[i+1]=0;img.data[i+2]=0;
 }
};
test('local repair removes a fake glyph from a flat background, preserving pixels outside the box',()=>{
 const img=fixture(),original=new Uint8ClampedArray(img.data);
 fill(img,20,20,35,28);
 const copy=new Uint8ClampedArray(img.data);
 const result=interpolateRectPixels(img,{x:19,y:19,width:17,height:10});
 for(let y=19;y<29;y++)for(let x=19;x<36;x++)
   assert.deepEqual([...result.data.subarray((y*80+x)*4,(y*80+x)*4+4)],[175,175,175,255]);
 for(let y=0;y<img.height;y++)for(let x=0;x<img.width;x++){
   if(x>=19&&x<36&&y>=19&&y<29)continue;
   const off=(y*img.width+x)*4;
   assert.deepEqual([...result.data.subarray(off,off+4)],[...original.subarray(off,off+4)]);
 }
 assert.deepEqual(img.data,copy,'pure interpolation must not modify input pixels');
});
test('linear gradient is approximately recovered using actual adjacent boundary pixels',()=>{
 const img=fixture(100,80,true),sample=(x,y)=>img.data[(y*100+x)*4];
 const expected=sample(40,40);
 fill(img,25,35,60,45);
 const value=interpolateRectPixels(img,{x:24,y:34,width:37,height:12});
 const reconstructed=value.data[(40*100+40)*4];
 assert.ok(Math.abs(reconstructed-expected)<=2,JSON.stringify({expected,reconstructed}));
 assert.equal(value.data[(40*100+40)*4+3],255);
});
test('repair refuses large, edge-touching, malformed rectangles and pixel sources',()=>{
 for(const box of [
   {x:0.01,y:0.01,width:0.8,height:0.3},
   {x:0,y:0.2,width:0.2,height:0.1},
   {x:0.2,y:0.2,width:0,height:0.1}
 ])assert.throws(()=>validateRepairBox(box),/范围|周围|较小|像素|区域|修复/);
 const img=fixture();
 assert.throws(()=>interpolateRectPixels(img,{x:0,y:0,width:12,height:10}),/边缘/);
 assert.throws(()=>interpolateRectPixels({width:30,height:20,data:[]},{x:8,y:8,width:6,height:5}),/RGBA/);
});
test('canvas wrapper reads only a bounded sample ring and writes recovered pixels in place',()=>{
 const img=fixture(80,60);fill(img,20,20,34,28);
 let stored=null,read=null;
 const ctx={getImageData:(x,y,width,height)=>{
     read={x,y,width,height};
     const data=new Uint8ClampedArray(width*height*4);
     for(let py=0;py<height;py++)for(let px=0;px<width;px++){
       const source=((y+py)*img.width+x+px)*4,target=(py*width+px)*4;
       data.set(img.data.subarray(source,source+4),target);
     }
     return {width,height,data};
   },
   putImageData:(data,x,y)=>{stored={data,x,y}}};
 repairCanvasRect(ctx,{kind:'repair',x:0.24,y:0.3,width:0.2,height:0.2},80,60);
 assert.ok(read.width<80&&read.height<60,'should not allocate whole-image pixel copy');
 assert.equal(read.x,stored.x);assert.equal(read.y,stored.y);
 const localX=25-stored.x,localY=24-stored.y;
 assert.equal(stored.data.data[(localY*read.width+localX)*4],175);
 assert.equal(img.data[(24*80+25)*4],0,'source bytes remain unchanged');
});
test('batch preview supports explicit bounded repair and repair-with-Russian modes',()=>{
 const proposals=proposeRussianOverlays([
   {text:'容量: 500ml',x:0.1,y:0.1,width:0.3,height:0.06},
   {text:'包邮',x:0.5,y:0.5,width:0.25,height:0.05}
 ],{selectedVariant:[{name:'容量',value:'500ml'}]});
 const ops=compileApprovedOverlays(proposals,[
   {index:0,selected:true,mode:'repair-text',text:'Объём: 500 мл'},
   {index:1,selected:true,mode:'repair'}
 ],{color:'#ffffff'});
 assert.equal(ops.length,2);assert.equal(ops[0].kind,'repair-text');
 assert.equal(ops[0].text,'Объём: 500 мл');assert.equal(ops[1].text,undefined);
 assert.throws(()=>compileApprovedOverlays([{...proposals[0],box:{x:0,y:0,width:0.9,height:0.3}}],[{index:0,selected:true,mode:'repair'}]),/修复区域/);
});


test('fractionally safe but pixel-impossible repair boxes are rejected before Canvas redraw',()=>{
 const small={x:0.02,y:0.02,width:0.2,height:0.1};
 assert.doesNotThrow(()=>validateRepairBox(small));
 assert.throws(()=>validateRepairPixelBox(small,60,30),/像素/);
 assert.doesNotThrow(()=>validateRepairPixelBox({x:0.15,y:0.15,width:0.25,height:0.1},400,300));
});
