import test from 'node:test';
import assert from 'node:assert/strict';
import { buildImageWorkPlan } from '../lib/image-work-plan.mjs';

const hash='a'.repeat(64);
const image=(sha,role='source',sku_relevance='selected_sku')=>({sha256:sha,role,filename:'images/source/'+sha.slice(0,12)+'.png',sku_relevance});
const ocr=(sha,raw,corrected='',findings=[])=>({image_sha256:sha,raw_text:raw,corrected_text:corrected,method:'local_ocr',findings});
const plan=({images,image_text={records:[]},missing=[],warnings=[]}={})=>buildImageWorkPlan({id:'source-01',source_hash:hash,images,image_text,missing,warnings});

test('image plan turns bound OCR into translation and risky-copy work orders without claiming visual pass',()=>{
 const chosen='b'.repeat(64),shared='c'.repeat(64);
 const value=plan({images:[image(chosen),image(shared,'source','shared_unverified')],
  image_text:{records:[ocr(chosen,'容量500ml\n拼多多旗舰店，包邮七天无理由','', ['二维码待复核'])]}});
 assert.equal(value.kind,'sku-image-work-plan');
 assert.equal(value.publish_ready,false);
 assert.equal(value.complete_for_visual_review,false,'missing shared OCR prevents complete work order');
 assert.equal(value.items[0].text_recorded,true);
 assert.ok(value.items[0].actions.includes('translate_chinese_to_russian'));
 assert.ok(value.items[0].actions.includes('remove_or_verify_platform_or_shop'));
 assert.ok(value.items[0].actions.includes('remove_or_verify_shipping_or_returns'));
 assert.ok(value.items[0].actions.includes('resolve_ocr_findings'));
 assert.ok(value.items[0].actions.includes('check_brand_and_visual_content'));
 assert.ok(value.items[1].actions.includes('verify_sku_fitment'));
 assert.ok(value.items[1].actions.includes('recognize_text'));
 assert.equal(value.items[0].visual_review_passed,false);
 assert.ok(!JSON.stringify(value).includes('旗舰店'),'work order must not leak raw supplier copy');
});

test('zero OCR warnings or clear text never implies image was visually checked',()=>{
 const chosen='d'.repeat(64);
 const value=plan({images:[image(chosen)],image_text:{records:[ocr(chosen,'500 ml')]}});
 assert.equal(value.complete_for_visual_review,true);
 assert.equal(value.publish_ready,false);
 assert.equal(value.items[0].status,'needs_visual_review');
 assert.deepEqual(value.items[0].actions,['check_brand_and_visual_content']);
 const missed=plan({images:[image(chosen)],missing:[{role:'source',source_url:'https://x',reason:'下载失败'}]});
 assert.equal(missed.complete_for_visual_review,false);
 assert.equal(missed.missing[0].source_url,undefined,'plan omits source URLs');
});

test('work order excludes reference outputs and rejects unbound document identities',()=>{
 const base='e'.repeat(64);
 const value=plan({images:[image(base,'converted_reference')]});
 assert.equal(value.items.length,0);
 assert.equal(value.publish_ready,false);
 assert.throws(()=>buildImageWorkPlan({id:'../data',source_hash:hash}),/无效|缺少/);
});
