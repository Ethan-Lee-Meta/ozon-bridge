import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {safeExportName,rawSourceExport,saveExportWithPicker,saveExportInBrowser} from '../extension/native-export.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

test('extension browser download works without a save picker and preserves the source JSON',async()=>{
  const record={url:'https://mobile.yangkeduo.com/goods.html?goods_id=1',title:'test',images:[],specs:[]};
  let blob,clicked=false,removed=false,revoked=false;
  const anchor={style:{},click(){clicked=true;},remove(){removed=true;}};
  const result=saveExportInBrowser(record,{
    documentRef:{body:{append(){}},createElement:()=>anchor},
    urlApi:{createObjectURL(value){blob=value;return 'blob:source-json';},revokeObjectURL(){revoked=true;}},
    schedule(fn,ms){assert.equal(ms,30000);assert.equal(clicked,true);fn();}
  });
  assert.equal(result.method,'browser-download');
  assert.equal(anchor.download,'test.pdd-source.json');
  assert.equal(anchor.href,'blob:source-json');
  assert.equal(removed,true);assert.equal(revoked,true);
  assert.equal(JSON.parse(await blob.text()).products[0].url,record.url);
});
const capture={url:'https://mobile.yangkeduo.com/goods1.html?goods_id=538578519342',
  title:'500ml 酒壶/赠杯子',images:['https://img.pddpic.com/500ml.jpg'],
  specs:['容量:500ml'],variant_groups:[{name:'容量',values:[{label:'500ml'}]}],
  sku_combinations:[{source_sku_id:'13',selection:[{name:'容量',value:'500ml'}]}],
  capturedAt:'2026-10-27T01:00:00Z',warnings:[]};

test('extension source export names are Windows safe, preserve real SKU options and never embed images',()=>{
  assert.equal(safeExportName(capture.title),'500ml 酒壶_赠杯子.pdd-source.json');
  const json=JSON.parse(rawSourceExport(capture));
  assert.equal(json.kind,'pdd-source');
  assert.equal(json.products[0].url,capture.url);
  assert.deepEqual(json.products[0].sku_combinations,capture.sku_combinations);
  assert.equal(json.products[0].images[0],'https://img.pddpic.com/500ml.jpg');
  assert.equal(Object.hasOwn(json.products[0],'content_base64'),false);
});
test('durable extension page invokes browser save picker before async, writes bytes directly without downloads API',async()=>{
  const steps=[];let output=null,closed=0;
  const picker=options=>{
    steps.push('picker');
    assert.equal(options.suggestedName,'500ml 酒壶_赠杯子.pdd-source.json');
    return Promise.resolve({
      name:options.suggestedName,async createWritable(){
        steps.push('open');return{
          async write(blob){steps.push('write');output=await blob.text();},
          async close(){steps.push('close');closed++;}
        };
      }
    });
  };
  const promise=saveExportWithPicker(capture,{picker});
  assert.deepEqual(steps,['picker'],'native dialog opens during actual user gesture');
  const result=await promise;
  assert.deepEqual(steps,['picker','open','write','close']);
  assert.equal(result.bytes,new TextEncoder().encode(output).length);
  assert.equal(closed,1);
  assert.equal(JSON.parse(output).products[0].title,capture.title);
});
test('cancel leaves browser-written file untouched; missing API never tries an interceptable Blob URL',async()=>{
  let called=0;
  const canceled=new Error('User canceled');canceled.name='AbortError';
  await assert.rejects(saveExportWithPicker(capture,{picker:()=>{
    called++;return Promise.reject(canceled);
  }}),error=>error===canceled);
  assert.equal(called,1);
  assert.throws(()=>saveExportWithPicker(capture,{picker:null}),/直接保存 API/);
});
test('extension popup no longer uses anchor.click Blob navigation and durable export tab has its own native click',async()=>{
  const popup=await readFile(path.join(root,'extension/popup.mjs'),'utf8');
  const page=await readFile(path.join(root,'extension/export.mjs'),'utf8');
  const html=await readFile(path.join(root,'extension/export.html'),'utf8');
  assert.doesNotMatch(popup,/createObjectURL|anchor\.click|chrome\.downloads\./);
  assert.match(popup,/chrome\.tabs\.create/);
  assert.match(popup,/nativeExport_/);
  assert.match(page,/saveExportWithPicker\(record\)/);
  assert.match(html,/script type="module" src="export\.mjs"/);
  assert.doesNotMatch(html,/<script>(.|[\s\S])*<\/script>/);
});
