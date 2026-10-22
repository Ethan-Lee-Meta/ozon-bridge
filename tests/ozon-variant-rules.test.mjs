import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {createApp} from '../server.mjs';
import {classifyOzonAttribute,liveVariantAxes,matchLiveAxis,suggestVariantRules,variationValuesEquivalent} from '../lib/ozon-variant-rules.mjs';
import {validateOzonVariantGroup} from '../lib/variant-plan.mjs';
import {blankDraft} from '../lib/formats.mjs';

test('different categories suggest distinct axes, but none of them claim verified Ozon variation',()=>{
 const cases=[
   ['不锈钢户外酒壶 500ml','volume'],
   ['办公室记忆棉坐垫 40x40','size'],
   ['T恤女款夏季','size'],
   ['摩托车外胎 14x2.5','size'],
   ['手机 256GB','memory'],
   ['香薰蜡烛 柑橘味','scent'],
   ['图书装帧精装','cover'],
 ];
 for(const [title,expected] of cases) {
   const rec=suggestVariantRules({title});
   assert.equal(rec.evidence,'heuristic');
   assert.equal(rec.suggested_axis,expected,title);
   assert.equal(rec.candidates[0].is_aspect,false);
 }
 const result=suggestVariantRules({title:'酒壶'});
 assert.deepEqual(result.grouping_modes.map(x=>x.id),['model','set','similar','photo']);
});

test('Ozon live is_aspect distinguishes true variant axes from ordinary attributes and merge-name fields',()=>{
 const metadata=[
   {id:9048,name:'Объединить на одной карточке',is_aspect:false},
   {id:25,name:'Цвет',is_aspect:true,dictionary_id:9999,is_required:true},
   {id:30,name:'Объем',is_aspect:true,dictionary_id:0},
   {id:31,name:'Объем упаковки',is_aspect:false},
   {id:45,name:'Материал',is_aspect:false},
   {id:51,name:'Диаметр',is_aspect:true},
 ];
 assert.equal(classifyOzonAttribute(metadata[0]),null);
 const aspects=liveVariantAxes(metadata);
 assert.deepEqual(aspects.map(a=>a.id),[25,30,51]);
 assert.equal(matchLiveAxis(metadata,'volume').id,30);
 assert.equal(matchLiveAxis(metadata,'color').dictionary_id,9999);
 assert.equal(matchLiveAxis(metadata,'weight'),null);
 assert.equal(classifyOzonAttribute({id:65,name:'Объем встроенной памяти',is_aspect:true}).axis,'memory');
 const rec=suggestVariantRules({title:'酒壶 500ml',attributes:metadata,categoryId:123,typeId:456});
 assert.equal(rec.evidence,'live');
 assert.equal(rec.candidates[0].axis,'volume');
 assert.ok(rec.candidates.every(c=>c.is_aspect===true));
 assert.deepEqual([rec.category_id,rec.type_id],[123,456]);
 assert.equal(matchLiveAxis([...metadata,{id:33,name:'Объем, мл',is_aspect:true}],'volume'),null,'ambiguous attribute must not be guessed');
});

test('group validator refuses category names with is_aspect=false or missing dictionary value IDs',()=>{
 const make=(id,attribute)=>({id,variantParentId:'source',source:{ozon_variant:{axis:'color',axis_label:'颜色',value:'Черный',family_key:'PDD-F',attribute_id:25}},draft:{description_category_id:123,type_id:456,attributes:[{id:9048,values:[{value:'Туристическая фляга F1'}]},{id:25,values:[attribute]}]}});
 const a=make('a',{value:'Черный'}),b=make('b',{value:'Белый'});
 const attrs=[{id:9048,name:'Объединить на одной карточке',is_aspect:false},{id:25,name:'Цвет',is_aspect:true,dictionary_id:1234}];
 assert.ok(validateOzonVariantGroup(a,[a,b],['a','b'],attrs).some(e=>e.includes('字典选项')));
 assert.ok(validateOzonVariantGroup(a,[a,b],['a','b'],attrs.map(x=>({...x,is_aspect:false}))).some(e=>e.includes('is_aspect')));
});

test('real HTTP recommendation endpoint queries only the selected Ozon category and returns provenance',async t=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'ozon-variant-rule-test-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const calls=[];
 const fetchImpl=async(url,opts)=>{
   const route=new URL(url).pathname;
   calls.push({route,body:JSON.parse(opts.body)});
   if(route==='/v1/description-category/attribute')return new Response(JSON.stringify({result:[
     {id:9048,name:'Объединить на одной карточке',is_aspect:false},
     {id:25,name:'Цвет',is_aspect:true,dictionary_id:20},
     {id:30,name:'Объем, мл',is_aspect:true,dictionary_id:0},
     {id:50,name:'Материал',is_aspect:false}
   ]}),{status:200,headers:{'Content-Type':'application/json'}});
   throw new Error('Unexpected Ozon endpoint '+route);
 };
 const app=await createApp({directory,port:0,ozonOptions:{fetchImpl,timeoutMs:1000}});
 await app.listen();t.after(()=>app.close());
 const base=`http://127.0.0.1:${app.port}`,token=(await(await fetch(base+'/api/state')).json()).csrfToken;
 const request=async(route,method='POST',body={})=>{
   const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json','X-App-Token':token},body:JSON.stringify(body)});
   return {status:response.status,data:await response.json()};
 };
 const source={url:'https://mobile.yangkeduo.com/goods.html?goods_id=448877',title:'酒壶 500ml',images:[],specs:[],variant_groups:[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]}]};
 const made=await request('/api/capture','POST',source);
 assert.equal(made.status,200,JSON.stringify(made.data));
 const id=made.data.product.id;
 const initial=await request(`/api/products/${id}/ozon-variant-rules`);
 assert.equal(initial.status,200);
 assert.equal(initial.data.evidence,'heuristic');
 assert.equal(initial.data.issue.includes('尚未'),true);
 assert.equal(calls.length,0);
 const draft={...blankDraft(id),description_category_id:123,type_id:456};
 const patched=await request(`/api/products/${id}`,'PATCH',{draft});
 assert.equal(patched.status,200);
 const noKey=await request(`/api/products/${id}/ozon-variant-rules`);
 assert.equal(noKey.data.evidence,'heuristic');
 assert.equal(calls.length,0);
 const settings=await request('/api/settings','POST',{clientId:'123456',apiKey:'mock-only-seller-api-key'});
 assert.equal(settings.status,200,JSON.stringify(settings.data));
 const live=await request(`/api/products/${id}/ozon-variant-rules`);
 assert.equal(live.status,200,JSON.stringify(live.data));
 assert.equal(live.data.evidence,'live');
 assert.equal(live.data.suggested_axis,'volume');
 assert.deepEqual(live.data.candidates.map(c=>c.id),[30,25]);
 assert.equal(live.data.candidates.some(c=>c.id===50),false);
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0],{route:'/v1/description-category/attribute',body:{description_category_id:123,type_id:456,language:'RU'}});
 assert.ok(app.store.state.categories['123:456'].fetchedAt);
});

test('numeric Ozon unit fields accept genuine equivalent values but not ambiguous numbers',()=>{
 assert.equal(variationValuesEquivalent('500 ml','500','volume','Объем, мл'),true);
 assert.equal(variationValuesEquivalent('0.5 L','500 мл','volume','Объем, мл'),true);
 assert.equal(variationValuesEquivalent('500 ml','750','volume','Объем, мл'),false);
 assert.equal(variationValuesEquivalent('500 ml','500','volume','Объем'),false);
 assert.equal(variationValuesEquivalent('1 kg','1000','weight','Вес, г'),true);
 assert.equal(variationValuesEquivalent('20 mm','2 cm','diameter','Диаметр, мм'),true);
 assert.equal(variationValuesEquivalent('Черный','черный','color','Цвет'),true);
 assert.equal(variationValuesEquivalent('Черный','Белый','color','Цвет'),false);
});

test('dictionary variants are accepted only after current Ozon dictionary maps ID to expected option value',()=>{
 const a={id:'a',source:{ozon_variant:{axis:'color',axis_label:'颜色',attribute_id:25,value:'Черный'}},draft:{description_category_id:12,type_id:34,attributes:[
 {id:9048,values:[{value:'Модель Фляга 01'}]}, {id:25,values:[{dictionary_value_id:101}]}]}};
 const b={id:'b',source:{ozon_variant:{axis:'color',axis_label:'颜色',attribute_id:25,value:'Белый'}},draft:{...a.draft,attributes:[
 {id:9048,values:[{value:'Модель Фляга 01'}]}, {id:25,values:[{dictionary_value_id:102}]}]}};
 const attrs=[{id:9048,name:'Объединить в одной карточке'}, {id:25,name:'Цвет',is_aspect:true,dictionary_id:112}];
 assert.ok(validateOzonVariantGroup(a,[a,b],['a','b'],attrs).some(x=>x.includes('字典选项')));
 assert.deepEqual(validateOzonVariantGroup(a,[a,b],['a','b'],attrs,{25:[{id:101,value:'Черный'},{id:102,value:'Белый'}]}),[]);
 assert.ok(validateOzonVariantGroup(a,[a,b],['a','b'],attrs,{25:[{id:101,value:'Белый'},{id:102,value:'Черный'}]}).some(x=>x.includes('不对应')));
});
