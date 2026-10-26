import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTextRegions, parseTesseractTsv } from '../lib/ocr-regions.mjs';
import { suggestedOcrBoxes } from '../public/image-editor.js';

const tsv=[
 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
 '1\t1\t0\t0\t0\t0\t0\t0\t1000\t500\t-1\t',
 '5\t1\t1\t1\t1\t1\t100\t40\t130\t40\t95\t容量',
 '5\t1\t1\t1\t1\t2\t245\t40\t90\t40\t90\t500ml',
 '5\t1\t1\t1\t2\t1\t50\t440\t170\t40\t89\t包邮',
 '5\t1\t1\t1\t2\t2\t230\t440\t140\t40\t85\t旗舰店'
].join('\n');
test('Tesseract TSV groups actual words into line boxes with top-left normalized positions',()=>{
 const result=parseTesseractTsv(tsv);
 assert.equal(result.regions.length,2);
 assert.equal(result.regions[0].text,'容量 500ml');
 assert.equal(result.regions[0].x,0.1);
 assert.equal(result.regions[0].y,0.08);
 assert.equal(result.regions[0].width,0.235);
 assert.equal(result.regions[0].height,0.08);
 assert.equal(result.regions[1].text,'包邮 旗舰店');
 assert.equal(result.regions[1].y,0.88);
 assert.ok(result.regions[0].confidence>0.9&&result.regions[0].confidence<=1);
 assert.equal(result.text,'容量 500ml\n包邮 旗舰店');
});
test('invalid OCR coordinates, missing dimensions, nonsensical boxes are discarded, never guessed',()=>{
 assert.deepEqual(normalizeTextRegions([{text:'坏区域',x:0.9,y:0,width:0.5,height:0.1}]),[]);
 assert.deepEqual(normalizeTextRegions([{text:'',x:0,y:0,width:0.3,height:0.2}]),[]);
 assert.deepEqual(normalizeTextRegions([{text:'中文',x:0.1,y:0.2,width:0.3,height:0.4,confidence:0.3}]).map(x=>x.text),['中文']);
 assert.throws(()=>parseTesseractTsv('level\tpage_num\n5\t1'),/缺少/);
 assert.throws(()=>parseTesseractTsv(tsv.split('\n').slice(0,1).concat([tsv.split('\n')[1].replace('\t1000\t500','\t0\t0')]).join('\n')),/尺寸/);
});
test('editor suggestions preserve location without executing any overlay and reject unbounded data',()=>{
 const suggestions=suggestedOcrBoxes([{text:'手机号码',x:0.1,y:0.2,width:0.2,height:0.1,confidence:0.8},
   {text:'越界',x:0.9,y:0.5,width:0.3,height:0.2},
   {text:'另一区域',x:0.95,y:0.9,width:0.05,height:0.1}]);
 assert.equal(suggestions.length,2);
 assert.ok(suggestions[0].x<0.1);
 assert.ok(suggestions[0].width>0.2);
 assert.equal(suggestions[1].x+suggestions[1].width,1);
 assert.equal(suggestions[0].text,'手机号码');
 assert.equal(suggestions[0].confidence,0.8);
});
