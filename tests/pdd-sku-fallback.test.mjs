import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {inspectPddPageSkuState,inspectPddSkuDiagnostic} from '../extension/sku-state.mjs';
import {installInPageSkuButton} from '../extension/page-button.mjs';
import {collectWithSkuFallback} from '../extension/collect-flow.mjs';
import {collectProductPage} from '../extension/collector.mjs';
import {createApp} from '../server.mjs';

const id='853664129919';
const productUrl=`https://mobile.yangkeduo.com/goods1.html?goods_id=${id}`;
function withMainState(t,rawData,fn,href=productUrl){
  const oldWindow=globalThis.window,oldLocation=globalThis.location;
  globalThis.window={rawData,__INITIAL_STATE__:null,__NEXT_DATA__:null};
  globalThis.location={href};
  t.after(()=>{globalThis.window=oldWindow;globalThis.location=oldLocation;});
  return fn();
}
test('PDD goods1 SKU parser uses true SKU rows, not guessed text or checkout information',t=>{
  const rawData={store:{initDataObj:{goods:{goods_id:id,
    sku:[{sku_id:1,quantity:30,group_price:2990,specs:[{spec_key:'容量',spec_value:'250ml',thumb_url:'https://img.pddpic.com/250.jpg'},{spec_key:'颜色',spec_value:'银色'}]},
         {sku_id:2,quantity:4,group_price:3990,specs:[{spec_key:'容量',spec_value:'500ml'},{spec_key:'颜色',spec_value:'银色'}]}],
    privateToken:'must-never-be-returned',
    userInfo:{address:'secret'},
    payInfo:{card:'secret'}}}}};
  const result=withMainState(t,rawData,inspectPddPageSkuState);
  assert.deepEqual(result.variant_groups,[
    {name:'容量',values:[{label:'250ml',image:'https://img.pddpic.com/250.jpg'},{label:'500ml'}]},
    {name:'颜色',values:[{label:'银色'}]},
  ]);
  assert.equal(result.sku_rows,2);
  assert.equal(result.goods_id,id);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.equal(result.sku_combinations.length,2);
  assert.deepEqual(result.sku_combinations[0],{
    selection:[{name:'容量',value:'250ml'},{name:'颜色',value:'银色'}],
    source_sku_id:'1',image:'https://img.pddpic.com/250.jpg',price_evidence:{field:'group_price',raw:'2990'},stock_evidence:{field:'quantity',raw:30}
  });
  assert.equal(result.sku_combinations[1].source_sku_id,'2');
  assert.ok(!JSON.stringify(result).includes('privateToken'));
});

test('PDD SKU parser picks current matching goodsInfo when stale goods object comes first',t=>{
  const currentSku={sku_id:77,specs:[{spec_key:'颜色',spec_value:'黑色'}]};
  const rawData={store:{initDataObj:{
    goods:{goods_id:'9999999999',sku:[{sku_id:66,specs:[{spec_key:'颜色',spec_value:'错误商品'}]}]},
    goodsInfo:{goods_id:id,sku:[currentSku]}
  }}};
  const found=withMainState(t,rawData,inspectPddPageSkuState);
  assert.equal(found.goods_id,id);
  assert.deepEqual(found.sku_combinations.map(r=>r.source_sku_id),['77']);
  assert.deepEqual(found.variant_groups,[{name:'颜色',values:[{label:'黑色'}]}]);
  assert.equal(JSON.stringify(found).includes('错误商品'),false);
});
test('PDD SKU parser skips same-goods metadata-only state and reads actual initial-state rows',t=>{
  const originalWindow=globalThis.window,originalLocation=globalThis.location;
  t.after(()=>{globalThis.window=originalWindow;globalThis.location=originalLocation;});
  globalThis.location={href:productUrl};
  globalThis.window={
    rawData:{store:{initDataObj:{goods:{goods_id:id,title:'当前商品但未加载 SKU'},goodsInfo:{goods_id:id,description:'静态基本信息'}}}},
    __INITIAL_STATE__:{goods:{goods_id:id,skuList:[{skuId:818,specList:[{name:'容量',value:'500ml'}]}]}},
    __NEXT_DATA__:null
  };
  const found=inspectPddPageSkuState();
  assert.equal(found.sku_combinations[0].source_sku_id,'818');
  assert.equal(found.variant_groups[0].values[0].label,'500ml');
});
test('PDD SKU parser ignores skeleton SKU IDs before a later parseable current goodsInfo',t=>{
  const rawData={store:{initDataObj:{
    goods:{goods_id:id,sku:[{sku_id:111},{sku_id:112}]},
    goodsInfo:{goods_id:id,sku_list:[{sku_id:113,props_names:'容量:250ml'}]}
  }}};
  const result=withMainState(t,rawData,inspectPddPageSkuState);
  assert.equal(result.sku_combinations.length,1);
  assert.equal(result.sku_combinations[0].source_sku_id,'113');
  assert.deepEqual(result.variant_groups[0].values,[{label:'250ml'}]);
});

test('PDD SKU parser will not use mismatched stored SKU even when the page has no matching SKU data',t=>{
  const rawData={store:{initDataObj:{
    goods:{goods_id:'9999999999',sku:[{sku_id:66,specs:[{spec_key:'颜色',spec_value:'其他商品'}]}]},
    goodsInfo:{goods_id:id,description:'当前商品尚未展开 SKU'}
  }}};
  assert.equal(withMainState(t,rawData,inspectPddPageSkuState),null);
});

test('PDD SKU parser can read documented properties_name / props_names combinations',t=>{
  const rawData={store:{initDataObj:{goods:{goodsId:id,sku_list:[
    {sku_id:1,properties_name:'0:0:颜色:黑色;1:1:尺码:M'},
    {sku_id:2,props_names:'颜色:白色;尺码:L'}
  ]}}}};
  const result=withMainState(t,rawData,inspectPddPageSkuState);
  assert.deepEqual(result.variant_groups,[{name:'颜色',values:[{label:'黑色'},{label:'白色'}]},{name:'尺码',values:[{label:'M'},{label:'L'}]}]);
  assert.deepEqual(result.sku_combinations.map(row=>row.selection.map(x=>x.value)),[['黑色','M'],['白色','L']]);
});
test('SKU fallback rejects mismatched product ID and other domains / login pages',t=>{
  const rawData={store:{initDataObj:{goods:{goods_id:'999999',sku:[{specs:[{spec_key:'颜色',spec_value:'黑色'}]}]}}}};
  assert.equal(withMainState(t,rawData,inspectPddPageSkuState),null);
  assert.equal(withMainState(t,rawData,inspectPddPageSkuState,'https://evil.example/goods1.html?goods_id=999999'),null);
  assert.equal(withMainState(t,rawData,inspectPddPageSkuState,'https://mobile.yangkeduo.com/login.html?goods_id=999999'),null);
});
test('SKU parser refuses to hallucinate variants when page only has product attributes',t=>{
  const rawData={store:{initDataObj:{goods:{goods_id:id,description:'颜色:黑色,灰色',specs:[{name:'材质',value:'不锈钢'}],sku:[]}}}};
  assert.equal(withMainState(t,rawData,inspectPddPageSkuState),null);
});

test('dual-world collector accepts verified same-goods SKU snapshot and removes stale missing warning',async()=>{
  const calls=[];
  const scripting={async executeScript({world,func}){
    calls.push({world:world||'ISOLATED',func});
    if(func===collectProductPage)return [{result:{url:productUrl,title:'测试酒壶',images:['https://img.pddpic.com/hero.jpg'],specs:[],warnings:['尚未读取到拼多多真实规格选项。请在商品页打开弹层。']}}];
    if(func===inspectPddPageSkuState)return [{result:{goods_id:id,variant_groups:[{name:'容量',values:[{label:'500ml'}]}],sku_rows:1}}];
    throw Error('Unexpected function');
  }};
  const result=await collectWithSkuFallback(12,scripting);
  assert.equal(result.variant_groups[0].name,'容量');
  assert.equal(result.variant_groups[0].values[0].label,'500ml');
  assert.equal(result.warnings.some(w=>w.includes('尚未读取到拼多多')),false);
  assert.ok(result.warnings.some(w=>w.includes('真实 SKU 列表')));
  assert.deepEqual(calls.map(x=>x.world),['ISOLATED','MAIN']);
});
test('dual-world collector never attaches SKU snapshot from another product and survives inaccessible MAIN world',async()=>{
  const source={url:productUrl,title:'测试酒壶',images:[],warnings:['尚未读取到拼多多真实规格选项。']};
  const script={executeScript:async({world})=>[{result:world==='MAIN'?{goods_id:'888888',variant_groups:[{name:'颜色',values:[{label:'假颜色'}]}]}:structuredClone(source)}]};
  const res=await collectWithSkuFallback(1,script);
  assert.equal(res.variant_groups,undefined);
  const script2={executeScript:async({world})=>{
    if(world==='MAIN')throw new Error('Page state inaccessible');
    return [{result:structuredClone(source)}];
  }};
  assert.equal((await collectWithSkuFallback(1,script2)).variant_groups,undefined);
});

test('recapture of goods1 SKU adds actual groups to the existing product, preserving its number',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'bridge-goods1-sku-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const app=await createApp({directory,port:0});await app.listen();t.after(()=>app.close());
  const base=`http://127.0.0.1:${app.port}`,token=(await(await fetch(base+'/api/state')).json()).csrfToken;
  async function capture(source){
    const r=await fetch(base+'/api/capture',{method:'POST',headers:{'Content-Type':'application/json','X-App-Token':token},body:JSON.stringify(source)});
    const body=await r.json();
    assert.equal(r.status,200,JSON.stringify(body));
    return body;
  }
  const oldSource={url:productUrl,title:'酒壶 来源示例',images:['https://img.pddpic.com/hero.jpg'],price:'12.8',specs:[]};
  const before=(await capture(oldSource)).product;
  const groups=[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]}];
  const after=(await capture({...oldSource,variant_groups:groups})).product;
  assert.equal(after.id,before.id);
  assert.equal(after.productNo,before.productNo);
  assert.equal(after.productNo,1);
  assert.equal(after.source.variant_groups[0].values.length,2);
  assert.notEqual(after.sourceHash,before.sourceHash);
  assert.equal(app.store.state.products.length,1);
  assert.equal((await capture({...oldSource,variant_groups:groups})).duplicate,true);
});

test('page-local SKU button remains on product page and messages background without popup focus',t=>{
  const orig={location:globalThis.location,document:globalThis.document,chrome:globalThis.chrome};
  t.after(()=>Object.assign(globalThis,orig));
  globalThis.location={href:productUrl};
  const nodes=[];
  const createElement=tag=>({
    tag,style:{},children:[],listeners:{},attached:false,
    addEventListener(name,fn){this.listeners[name]=fn;},
    setAttribute(name,value){this[name]=value;},
    append(...children){this.children.push(...children);},
    remove(){this.attached=false;nodes.splice(nodes.indexOf(this),1);}
  });
  globalThis.document={
    createElement,
    getElementById(id){return nodes.find(n=>n.id===id)||null;},
    documentElement:{append(node){node.attached=true;nodes.push(node);}}
  };
  const messages=[];
  globalThis.chrome={runtime:{lastError:null,sendMessage(msg,callback){messages.push(msg);callback({ok:true,message:'已同步到商品 #0009'});}}};
  const result=installInPageSkuButton();
  assert.equal(result.installed,true);
  const wrapper=nodes[0];
  const [button,message,close]=wrapper.children;
  assert.equal(button.textContent,'采集当前规格 → 商品桥');
  button.listeners.click();
  assert.deepEqual(messages,[{type:'capture-pdd-sku-from-page'}]);
  assert.equal(button.disabled,false);
  assert.match(message.textContent,/商品 #0009/);
  assert.equal(installInPageSkuButton().already,true);
  assert.equal(nodes.length,1);
  close.listeners.click();
  assert.equal(nodes.length,0);
});
test('page capture button cannot be installed on other sites',t=>{
  const old=globalThis.location;
  t.after(()=>{globalThis.location=old;});
  globalThis.location={href:'https://example.com/goods1.html?goods_id=123'};
  assert.throws(installInPageSkuButton,/拼多多商品详情页/);
});


test('SKU image falls back to a unique option thumbnail, but never picks an ambiguous thumbnail',t=>{
  const rawData={store:{initDataObj:{goods:{goods_id:id,
    sku:[
      {sku_id:1,specs:[{spec_key:'容量',spec_value:'250ml',thumb_url:'https://img.pddpic.com/250.jpg'},{spec_key:'颜色',spec_value:'黑色',thumb_url:'https://img.pddpic.com/black.jpg'}]},
      {sku_id:2,specs:[{spec_key:'容量',spec_value:'500ml',thumb_url:'https://img.pddpic.com/500.jpg'},{spec_key:'颜色',spec_value:'黑色'}]}
    ]
  }}}};
  const result=withMainState(t,rawData,inspectPddPageSkuState);
  assert.equal(result.sku_combinations.length,2);
  assert.equal(result.sku_combinations[0].image,undefined,'two distinct thumbnails do not prove which one depicts whole SKU');
  assert.equal(result.sku_combinations[1].image,'https://img.pddpic.com/500.jpg');
});


test('real #0009 SKU structural diagnostic exposes only counts, never account or raw PDD state',t=>{
  const rawData={store:{initDataObj:{goods:{goods_id:id,
    sku:[{sku_id:918,props_names:'容量:500ml',price:993,privateSecret:'must-not-return',user:{phone:'13888888888'}}],
    secretAuth:'must-not-return',userInfo:{address:'secret_address'}}}}};
  const report=withMainState(t,rawData,inspectPddSkuDiagnostic);
  assert.deepEqual(report,{goods_id:id,product_candidates:1,sku_arrays:1,sku_rows:1,option_pools:0,
    reason:'present_but_not_parsed'});
  const serialized=JSON.stringify(report);
  assert.doesNotMatch(serialized,/must-not-return|138888|secret_address|918|993/);
});
test('structural diagnostic safely explains missing login product and rejects unrelated domain',t=>{
  const empty=withMainState(t,{},inspectPddSkuDiagnostic);
  assert.equal(empty.reason,'no_supported_product_state');
  assert.equal(empty.product_candidates,0);
  const forged=withMainState(t,{},inspectPddSkuDiagnostic,'https://unrelated.example/goods1.html?goods_id='+id);
  assert.equal(forged,null);
});
test('collector reports safe counts to help diagnose goods #0009 without hallucinating SKU choices',async()=>{
  const productUrl='https://mobile.yangkeduo.com/goods1.html?goods_id='+id;
  const calls=[];
  const scripting={async executeScript({func,world}){
    calls.push({func,world});
    if(func===collectProductPage)return [{result:{url:productUrl,title:'页面商品',images:['https://img.pddpic.com/product.jpg'],specs:[],
      warnings:['尚未读取到拼多多真实规格选项。请展开选择规格。']}}];
    if(func===inspectPddPageSkuState)return [{result:null}];
    if(func===inspectPddSkuDiagnostic)return [{result:{goods_id:id,product_candidates:1,sku_arrays:1,sku_rows:9,option_pools:0,
      reason:'present_but_not_parsed'}}];
    return [{result:null}];
  }};
  const result=await collectWithSkuFallback(1,scripting);
  assert.equal(result.variant_groups,undefined);
  assert.ok(result.warnings.some(v=>v.includes('规格结构诊断')&&v.includes('SKU 行 9')));
  assert.equal(calls.filter(x=>x.world==='MAIN').length,2);
});


test('PDD page-state SKU option pools reject sales counters but retain real flask labels',t=>{
  const rawData={store:{initDataObj:{goods:{goods_id:id,
    sku_spec:[{spec_key:'容量',values:[
      '约5斤酒壶送4杯1斗','已拼6798件','已售1.2万+','3件套','500ml'
    ]}]
  }}}};
  const found=withMainState(t,rawData,inspectPddPageSkuState);
  assert.deepEqual(found.variant_groups,[{name:'容量',values:[
    {label:'约5斤酒壶送4杯1斗'},{label:'3件套'},{label:'500ml'}
  ]}]);
  assert.equal(found.sku_rows,0);
  assert.equal(found.sku_combinations,undefined,'an option pool cannot prove actual SKU combinations');
});

test('matching goods ID option pool outranks anonymous but parseable SKU rows',t=>{
  const originalWindow=globalThis.window,originalLocation=globalThis.location;
  t.after(()=>{globalThis.window=originalWindow;globalThis.location=originalLocation;});
  globalThis.location={href:productUrl};
  globalThis.window={rawData:{store:{initDataObj:{goods:{goods_id:id,sku_spec:[{spec_key:'容量',values:['250ml','500ml']}]}}}},
    __INITIAL_STATE__:{goods:{sku:[{sku_id:888,props_names:'容量:错误旧SKU'}]}},__NEXT_DATA__:null};
  const found=inspectPddPageSkuState();
  assert.equal(found.sku_rows,0,'unidentified old SKU rows must not override explicitly matched current goods options');
  assert.deepEqual(found.variant_groups,[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]}]);
  assert.equal(found.sku_combinations,undefined);
});
