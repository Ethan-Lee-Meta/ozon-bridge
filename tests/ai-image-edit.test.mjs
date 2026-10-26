import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp,rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { createApp } from '../server.mjs';
import { blankDraft } from '../lib/formats.mjs';
import { sourceImageDimensions } from '../lib/image-dimensions.mjs';
import { requestImageEdit,validateAiEditSelection,buildAiEditPrompt,makeTrustedMaskPng,IMAGE_MODEL } from '../lib/ai-image-edit.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8//8/AwMDEwMDAwMDAwAkBgMB/DXemwAAAABJRU5ErkJggg==','base64');
const sha=createHash('sha256').update(png).digest('hex');
const goodOperations=[{kind:'repair-text',x:0.1,y:0.1,width:0.2,height:0.12,text:'Объём 500 мл'}];
const source={url:'https://mobile.yangkeduo.com/goods.html?goods_id=1777742',title:'商品',description:'',images:['https://img.pddpic.com/ai-src.png'],specs:['500ml'],price:'22'};

async function fixture(t,config={}){
 const directory=await mkdtemp(path.join(os.tmpdir(),'bridge-ai-edit-'));
 let calls=0,seen=null;
 const modelOptions={apiKey:'unit-test-secret',fetchImpl:async(url,opts)=>{
   calls++;seen={url,opts};
   return new Response(JSON.stringify({id:'image-request-1',data:[{b64_json:png.toString('base64')}] }),{status:200,headers:{'content-type':'application/json'}});
 },...config};
 const app=await createApp({directory,port:0,
   imageOptions:{fetchImpl:async()=>new Response(png,{headers:{'content-type':'image/png'}})},
   workflowOptions:{ocrOptions:{capability:{available:true,engine:'mock'},runner:async()=>({text:'容量：500ml'})}},
   imageEditOptions:modelOptions});
 await app.listen();
 t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+app.port,session=await fetch(base+'/api/state').then(r=>r.json());
 async function request(route,body){
   const response=await fetch(base+route,{method:body===undefined?'GET':'POST',
     headers:{'Content-Type':'application/json','X-App-Token':session.csrfToken},
     ...(body===undefined?{}:{body:JSON.stringify(body)})});
   return {status:response.status,data:await response.json()};
 }
 const capture=await request('/api/capture',source),id=capture.data.product.id;
 await request('/api/products/'+id+'/prepare',{});await app.workflow.waitForIdle();
 const draft=blankDraft(id);draft.name='商品';draft.description='RU';
 const updated=await fetch(base+'/api/products/'+id,{method:'PATCH',
   headers:{'Content-Type':'application/json','X-App-Token':session.csrfToken},body:JSON.stringify({draft})});
 assert.equal(updated.status,200,await updated.text());
 const p=app.store.state.products.find(x=>x.id===id);
 const payload={source_hash:p.sourceHash,source_sha256:sha,revision:p.revision,operations:goodOperations,
   mask_base64:png.toString('base64'),confirm:'PAID_IMAGE_EDIT'};
 return {app,base,request,id,payload,get calls(){return calls;},get seen(){return seen;}};
}

test('AI edits require opt-in cost confirmation, SKU-backed source and tightly bounded regions',()=>{
 const product={sourceHash:'a'.repeat(64),revision:3};
 const assets=[{sha256:sha,role:'source'}];
 const base={source_hash:product.sourceHash,source_sha256:sha,revision:3,
  operations:goodOperations,mask_base64:png.toString('base64'),confirm:'PAID_IMAGE_EDIT'};
 assert.equal(validateAiEditSelection(base,product,assets).operations.length,1);
 for(const value of [
   {...base,confirm:'nope'},{...base,source_sha256:'b'.repeat(64)},
   {...base,revision:2},{...base,operations:[]},{...base,operations:[{...goodOperations[0],width:0.95}]},
   {...base,operations:[{...goodOperations[0],text:'容量500ml'}]},
   {...base,operations:[goodOperations[0],goodOperations[0]]},
   {...base,mask_base64:'###'}
 ])assert.throws(()=>validateAiEditSelection(value,product,assets),/确认|原图|变化|区域|重叠|俄语|遮罩/);
 const prompt=buildAiEditPrompt(goodOperations);
 assert.match(prompt,/Russian text/);
 assert.match(prompt,/Объём 500 мл/);
 assert.match(prompt,/brand marks/);
});

test('server regenerates PNG alpha mask so only explicitly approved rectangles can be modified',()=>{
 const width=30,height=20,box={kind:'repair',x:0.2,y:0.3,width:0.2,height:0.2};
 const mask=makeTrustedMaskPng(width,height,[box]);
 assert.equal(mask.readUInt32BE(16),width);
 assert.equal(mask.readUInt32BE(20),height);
 assert.equal(mask[25],6,'PNG mask must be RGBA');
 let offset=8,chunks=[];
 while(offset+12<=mask.length){
   const size=mask.readUInt32BE(offset),type=mask.toString('ascii',offset+4,offset+8);
   if(type==='IDAT')chunks.push(mask.subarray(offset+8,offset+8+size));
   offset+=size+12;
 }
 const raw=inflateSync(Buffer.concat(chunks)),stride=1+width*4;
 const alpha=(x,y)=>raw[y*stride+1+x*4+3];
 assert.equal(alpha(2,2),255,'all pixels outside the requested area must stay opaque');
 assert.equal(alpha(7,8),0,'exactly the selected rectangle is transparent');
 assert.equal(alpha(19,8),255);
 assert.equal(raw[0],0,'PNG scanline filter is deterministic');
 assert.throws(()=>makeTrustedMaskPng(100,100,[{...box,width:2}]),/有效区域|尺寸|遮罩/);
});

test('paid request sends original image + PNG mask once to exact image endpoint and validates output',async()=>{
 let requests=0;
 const mock=async(url,options)=>{
   requests++;
   assert.equal(url,'https://api.openai.com/v1/images/edits');
   assert.equal(options.headers.Authorization,'Bearer unit-secret');
   assert.equal(options.body.get('model'),IMAGE_MODEL);
   assert.equal(options.body.get('n'),'1');
   assert.equal(options.body.get('image').type,'image/png');
   assert.equal(options.body.get('mask').type,'image/png');
   assert.equal(options.body.get('output_format'),'png');
   return new Response(JSON.stringify({data:[{b64_json:png.toString('base64')}]}),{status:200});
 };
 const x=await requestImageEdit({apiKey:'unit-secret',sourceBytes:png,sourceMediaType:'image/png',
   mask:png,operations:goodOperations,fetchImpl:mock});
 assert.equal(requests,1);assert.equal(x.sha256,sha);
 await assert.rejects(()=>requestImageEdit({apiKey:'',sourceBytes:png,sourceMediaType:'image/png',
   mask:png,operations:goodOperations,fetchImpl:mock}),/OPENAI_API_KEY/);
 assert.equal(requests,1);
});
test('AI HTTP lifecycle charges only on explicit preview, reuses identical preview and saves only after approval',async t=>{
 const f=await fixture(t);
 const initial=await f.request('/api/ai-image-status');
 assert.equal(initial.data.configured,true);
 assert.equal(initial.data.external_upload,true);
 const invalid=await f.request('/api/products/'+f.id+'/ai-image-preview',{...f.payload,confirm:'UNCONFIRMED'});
 assert.equal(invalid.status,400);
 assert.equal(f.calls,0);
 const first=await f.request('/api/products/'+f.id+'/ai-image-preview',f.payload);
 assert.equal(first.status,200,JSON.stringify(first.data));
 assert.equal(f.calls,1);
 assert.equal(first.data.image_base64,png.toString('base64'));
 assert.equal(first.data.publish_ready,false);
 assert.equal(f.app.store.state.products.find(x=>x.id===f.id).draft.images.length,0);
 const second=await f.request('/api/products/'+f.id+'/ai-image-preview',f.payload);
 assert.equal(second.status,200);
 assert.equal(second.data.preview_id,first.data.preview_id);
 assert.equal(second.data.reused,true);
 assert.equal(f.calls,1,'identical paid requests never repeat the provider invocation');
 const unconfirmed=await f.request('/api/products/'+f.id+'/ai-image-apply',{preview_id:first.data.preview_id,confirm:'NO'});
 assert.equal(unconfirmed.status,400);
 assert.equal(f.app.store.state.products.find(x=>x.id===f.id).convertedImages?.length||0,0);
 const saved=await f.request('/api/products/'+f.id+'/ai-image-apply',{preview_id:first.data.preview_id,confirm:'SAVE_AI_EDIT'});
 assert.equal(saved.status,200,JSON.stringify(saved.data));
 assert.equal(saved.data.review_required,true);
 assert.equal(saved.data.publish_ready,false);
 const after=f.app.store.state.products.find(x=>x.id===f.id);
 assert.equal(after.convertedImages[0].sha256,sha);
 assert.equal(after.contentReview,null);
 assert.deepEqual(after.draft.images,[]);
 assert.ok(after.draft.missing_fields.includes('converted_images_public_urls'));
 assert.equal(after.imageEditHistory.at(-1).method,'external_ai_image_edit');
 assert.equal(after.imageEditHistory.at(-1).model,IMAGE_MODEL);
 assert.equal(f.app.store.state.jobs.length,0,'not an Ozon publish');
 assert.equal(f.calls,1);
 const repeat=await f.request('/api/products/'+f.id+'/ai-image-apply',{preview_id:first.data.preview_id,confirm:'SAVE_AI_EDIT'});
 assert.equal(repeat.status,409);
});
test('provider failure does not insert a draft image and does not automatically retry uncertain billing',async t=>{
 let requests=0;
 const f=await fixture(t,{fetchImpl:async()=>{requests++;throw new Error('network disconnected after submission');}});
 const first=await f.request('/api/products/'+f.id+'/ai-image-preview',f.payload);
 assert.equal(first.status,502);
 const second=await f.request('/api/products/'+f.id+'/ai-image-preview',f.payload);
 assert.equal(second.status,409);
 assert.equal(requests,1);
 const after=f.app.store.state.products.find(x=>x.id===f.id);
 assert.equal(after.convertedImages?.length||0,0);
});


test('source image dimensions reject mismatched and oversized masks for PNG/JPEG/WebP',()=>{
 assert.deepEqual(sourceImageDimensions(png,'image/png'),{width:2,height:2});
 // Minimal SOF0 JPEG dimension metadata, used only to read bounds (not full image decoding).
 const jpeg=Buffer.from([0xff,0xd8,0xff,0xc0,0,17,8,0,16,0,32,3,1,0x11,0,2,0x11,0,3,0x11,0]);
 assert.deepEqual(sourceImageDimensions(jpeg,'image/jpeg'),{width:32,height:16});
 const webp=Buffer.alloc(30);
 webp.write('RIFF',0);webp.write('WEBP',8);webp.write('VP8X',12);
 webp.writeUIntLE(39,24,3);webp.writeUIntLE(19,27,3);
 assert.deepEqual(sourceImageDimensions(webp,'image/webp'),{width:40,height:20});
 webp.writeUIntLE(999999,24,3);
 assert.throws(()=>sourceImageDimensions(webp,'image/webp'),/尺寸/);
 assert.throws(()=>sourceImageDimensions(Buffer.from('not-an-image'),'image/jpeg'),/原图|字节/);
});


test('cost controls are validated before calling the provider and are sent as real API quality',async()=>{
 const product={sourceHash:'a'.repeat(64),revision:3};
 const input={source_hash:product.sourceHash,source_sha256:sha,revision:3,
   operations:goodOperations,mask_base64:png.toString('base64'),confirm:'PAID_IMAGE_EDIT',
   model:'gpt-image-2.5-sunburst',quality:'low'};
 const assets=[{sha256:sha,role:'source'}];
 const approved=validateAiEditSelection(input,product,assets);
 assert.equal(approved.model,'gpt-image-2.5-sunburst');
 assert.equal(approved.quality,'low');
 assert.throws(()=>validateAiEditSelection({...input,model:'unknown-model'},product,assets),/模型/);
 assert.throws(()=>validateAiEditSelection({...input,quality:'unlimited'},product,assets),/质量/);
 let calls=0;
 const preview=await requestImageEdit({
   apiKey:'test-key',sourceBytes:png,sourceMediaType:'image/png',
   mask:approved.mask,operations:approved.operations,model:approved.model,quality:approved.quality,
   fetchImpl:async(_url,options)=>{
     calls++;
     assert.equal(options.body.get('model'),'gpt-image-2.5-sunburst');
     assert.equal(options.body.get('quality'),'low');
     return new Response(JSON.stringify({data:[{b64_json:png.toString('base64')}]}),{status:200});
   }
 });
 assert.equal(preview.quality,'low');
 assert.equal(calls,1);
});
test('switching model or quality requires a distinct authorized model request, not a stale cached preview',async t=>{
 const f=await fixture(t);
 const run=route=>f.request('/api/products/'+f.id+'/ai-image-preview',route);
 const fast={...f.payload,model:'gpt-image-2.5-flare',quality:'low'};
 const careful={...f.payload,model:'gpt-image-2.5-sunburst',quality:'high'};
 const a=await run(fast);
 assert.equal(a.status,200,JSON.stringify(a.data));
 assert.equal(a.data.quality,'low');
 const b=await run(careful);
 assert.equal(b.status,200,JSON.stringify(b.data));
 assert.equal(b.data.quality,'high');
 assert.equal(f.calls,2,'switching model or output quality is a fresh explicit paid request');
 assert.notEqual(a.data.preview_id,b.data.preview_id);
 const repeated=await run(fast);
 assert.equal(repeated.status,200);
 assert.equal(repeated.data.reused,true);
 assert.equal(repeated.data.preview_id,a.data.preview_id);
 assert.equal(f.calls,2);
});
test('unconfigured paid model is visibly disabled and does not request or store images',async t=>{
 const f=await fixture(t,{apiKey:''});
 const status=await f.request('/api/ai-image-status');
 assert.equal(status.status,200);assert.equal(status.data.configured,false);
 const attempt=await f.request('/api/products/'+f.id+'/ai-image-preview',f.payload);
 assert.equal(attempt.status,409);
 assert.equal(f.calls,0);
 assert.equal(f.app.store.state.products.find(x=>x.id===f.id).convertedImages?.length||0,0);
});
test('provider rejects unsupported status without leaking account key or autoretrying',async()=>{
 let calls=0;
 await assert.rejects(()=>requestImageEdit({
   apiKey:'secret-should-not-appear',sourceBytes:png,sourceMediaType:'image/png',
   mask:makeTrustedMaskPng(2,2,goodOperations),operations:goodOperations,
   fetchImpl:async()=>{calls++;return new Response('401 private error',{status:401});}
 }),error=>{assert.match(error.message,/认证|权限/);assert.ok(!error.message.includes('secret-should-not-appear'));return true;});
 assert.equal(calls,1);
});
