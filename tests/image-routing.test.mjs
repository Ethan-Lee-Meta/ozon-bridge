import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeImageBoundary, recommendImageProcessing } from '../public/image-routing.js';

const box={x:0.2,y:0.25,width:0.35,height:0.18};
function imageFixture({width=100,height=80,pixel=(x,y)=>[180,180,180,255]}={}){
  const data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const value=pixel(x,y),off=(y*width+x)*4;
    data.set(value,off);
  }
  let reads=0,lastCrop=null;
  const ctx={getImageData(x,y,w,h){
    reads++;lastCrop={x,y,w,h};
    if(x<0||y<0||x+w>width||y+h>height)throw new RangeError('outside image');
    const pixels=new Uint8ClampedArray(w*h*4);
    for(let py=0;py<h;py++)for(let px=0;px<w;px++){
      const src=((py+y)*width+px+x)*4,target=(py*w+px)*4;
      pixels.set(data.subarray(src,src+4),target);
    }
    return {width:w,height:h,data:pixels};
  }};
  return {ctx,width,height,get reads(){return reads;},get lastCrop(){return lastCrop;},data};
}

test('clean solid regions favor a local no-fee preview without any model invocation',()=>{
  const picture=imageFixture();
  const result=analyzeImageBoundary(picture.ctx,picture.width,picture.height,box);
  assert.equal(result.route,'try_local');
  assert.equal(result.variation_score,0);
  assert.equal(picture.reads,1);
  assert.ok(picture.lastCrop.w<picture.width,'analysis must not read the entire photo');
  const overall=recommendImageProcessing([result],{apiConfigured:true});
  assert.equal(overall.route,'try_local');
  assert.equal(overall.paid_api_called,false);
});
test('simple linear gradient also favors bounded local interpolation',()=>{
  const picture=imageFixture({pixel:(x,y)=>[50+x+y,60+x,80+y,255]});
  const result=analyzeImageBoundary(picture.ctx,picture.width,picture.height,box);
  assert.equal(result.route,'try_local');
  assert.ok(result.variation_score<1.1);
});
test('high-contrast textured borders stay in manual review and never trigger paid API',()=>{
  const picture=imageFixture({pixel:(x,y)=>{
    const v=((x*17+y*37)%11<5)?30:225;
    return [v,v,v,255];
  }});
  const result=analyzeImageBoundary(picture.ctx,picture.width,picture.height,box);
  assert.equal(result.route,'manual_review');
  assert.ok(result.variation_score>20);
  assert.equal(recommendImageProcessing([result],{apiConfigured:false}).paid_api_called,false);
  assert.match(recommendImageProcessing([result],{apiConfigured:true}).reason,/授权/);
});
test('alpha, near-edge and large areas never receive an optimistic repair verdict',()=>{
  const transparent=imageFixture({pixel:()=>[150,140,130,70]});
  assert.equal(analyzeImageBoundary(transparent.ctx,100,80,box).route,'manual_review');
  const picture=imageFixture();
  for(const selection of [
    {...box,x:0},{...box,y:0.97},
    {...box,width:0.7,height:0.4}, // > 12% of image
    {...box,width:0}, {...box,x:0.85}, {...box,x:NaN}
  ])assert.equal(analyzeImageBoundary(picture.ctx,100,80,selection).route,'manual_review');
  assert.equal(analyzeImageBoundary(null,100,80,box).route,'manual_review');
});
test('mixed uncertain regions never claim guaranteed success or auto-publish',()=>{
  const smooth={route:'try_local'},uncertain={route:'compare_local'},complex={route:'manual_review'};
  assert.equal(recommendImageProcessing([smooth,smooth]).route,'try_local');
  assert.equal(recommendImageProcessing([smooth,uncertain]).route,'compare_local');
  assert.equal(recommendImageProcessing([smooth,complex]).route,'manual_review');
  assert.equal(recommendImageProcessing([]).paid_api_called,false);
});
