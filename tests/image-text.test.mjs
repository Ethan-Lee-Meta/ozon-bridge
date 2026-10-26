import test from 'node:test';
import assert from 'node:assert/strict';
import {parseImageText,imageTextDigest} from '../lib/image-text.mjs';
const product={id:'sample',sourceHash:'a'.repeat(64),source:{images:['https://img.pddpic.com/a.jpg']}};
const valid=()=>({schema_version:'1.0',kind:'product-image-text',id:product.id,source_hash:product.sourceHash,records:[{image_sha256:'b'.repeat(64),source_url:product.source.images[0],raw_text:'主刷1个',corrected_text:'主刷1个',language:'zh-CN',method:'codex_visual',checked_at:new Date().toISOString(),findings:[]}]});
test('image text preserves source claims independently, binds source and changes evidence digest',()=>{const value=valid(),parsed=parseImageText(value,product);assert.deepEqual(parsed,value);parsed.records[0].corrected_text='主刷2个';assert.notEqual(imageTextDigest(value),imageTextDigest(parsed));assert.equal(value.records[0].corrected_text,'主刷1个');});
test('image text rejects stale source, unrelated images and duplicate source records',()=>{let value=valid();value.source_hash='c'.repeat(64);assert.throws(()=>parseImageText(value,product),/过期/);value=valid();value.records[0].source_url='https://example.com/another.jpg';assert.throws(()=>parseImageText(value,product),/当前商品/);value=valid();value.records.push(value.records[0]);assert.throws(()=>parseImageText(value,product),/同一原图/);});


test('OCR region rectangles bind to the same verified image and do not retroactively change old records',()=>{
 const legacy=valid();
 assert.deepEqual(parseImageText(legacy,product),legacy);
 const fresh=valid();
 fresh.records[0].text_regions=[{text:'主刷1个',x:0.1,y:0.2,width:0.4,height:0.1,confidence:0.91}];
 assert.deepEqual(parseImageText(fresh,product).records[0].text_regions,fresh.records[0].text_regions);
 assert.notEqual(imageTextDigest(legacy),imageTextDigest(fresh));
 fresh.records[0].text_regions[0].width=0.99;
 assert.throws(()=>parseImageText(fresh,product),/范围/);
 fresh.records[0].text_regions=[{text:'',x:0,y:0,width:0.1,height:0.1}];
 assert.throws(()=>parseImageText(fresh,product),/文本|不能为空|格式|类型|验证|Schema|无效|不符合|text/);
});
