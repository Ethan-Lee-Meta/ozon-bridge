import test from 'node:test';
import assert from 'node:assert/strict';

test('extension: failed tab creation reports an actionable error and releases opening state',async t=>{
  const originalChrome=globalThis.chrome,originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.chrome=originalChrome;globalThis.fetch=originalFetch;});
  const state={pairToken:'local-pair-token'},calls=[];
  let onMessage=null;
  const local={
    async get(keys){
      const result={};
      for(const key of Array.isArray(keys)?keys:[keys])if(Object.hasOwn(state,key))result[key]=state[key];
      return result;
    },
    async set(values){Object.assign(state,values);},
    async remove(key){delete state[key];},
  };
  globalThis.chrome={
    storage:{local,onChanged:{addListener(){}}},
    alarms:{get:async()=>({name:'product-bridge-poll'}),create(){},onAlarm:{addListener(){}}},
    tabs:{create:async()=>{throw new Error('Unable to create tab');},get:async()=>({status:'loading'}),onUpdated:{addListener(){}},onRemoved:{addListener(){}}},
    scripting:{executeScript:async()=>[]},
    runtime:{onInstalled:{addListener(){}},onStartup:{addListener(){}},onMessage:{addListener(fn){onMessage=fn;}}},
  };
  globalThis.fetch=async (url,options)=>{
    const route=new URL(url).pathname;
    calls.push({route,body:JSON.parse(options.body),authorization:options.headers.Authorization});
    if(route==='/api/extension/claim')return {ok:true,json:async()=>({job:{id:'job-123',url:'https://mobile.yangkeduo.com/goods1.html?ps=EyNivHd4GD',lease:'lease-1'}})};
    if(route==='/api/extension/capture/job-123')return {ok:true,json:async()=>({job:{status:'waiting_user'}})};
    throw new Error('Unexpected network call '+route);
  };
  await import('../extension/background.mjs?test=failed-tab');
  assert.equal(typeof onMessage,'function');
  const response=await new Promise(resolve=>{assert.equal(onMessage({type:'check-capture-jobs'},null,resolve),true);});
  assert.equal(response.ok,false);
  assert.equal(response.status,'error');
  assert.match(response.error,/Unable to create tab/);
  assert.match(state.lastCaptureError,/Unable to create tab/);
  assert.deepEqual(calls.map(x=>x.route),['/api/extension/claim','/api/extension/capture/job-123']);
  assert.match(calls[1].body.message,/手动打开商品页/);
  assert.ok(calls.every(x=>x.authorization==='Bearer local-pair-token'));
});

test('in-page SKU button reads verified live page options and syncs to same workbench product #0009',async t=>{
  const oldChrome=globalThis.chrome,oldFetch=globalThis.fetch;
  t.after(()=>{globalThis.chrome=oldChrome;globalThis.fetch=oldFetch;});
  const state={pairToken:'paired-token'},requests=[];
  let onMessage;
  const id='853664129919';
  globalThis.chrome={
    storage:{local:{
      async get(keys){const response={};for(const k of Array.isArray(keys)?keys:[keys])if(Object.hasOwn(state,k))response[k]=state[k];return response;},
      async set(v){Object.assign(state,v);},async remove(k){delete state[k];}
    },onChanged:{addListener(){}}},
    alarms:{get:async()=>({name:'product-bridge-poll'}),create(){},onAlarm:{addListener(){}}},
    tabs:{get:async()=>({url:`https://mobile.yangkeduo.com/goods1.html?goods_id=${id}`}),onUpdated:{addListener(){}},onRemoved:{addListener(){}}},
    scripting:{async executeScript({func,world}){
      if(world==='MAIN')return [{result:{goods_id:id,variant_groups:[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]}],sku_rows:2}}];
      return [{result:{url:`https://mobile.yangkeduo.com/goods1.html?goods_id=${id}`,title:'测试商品',images:['https://img.pddpic.com/hero.jpg'],specs:[],price:'',warnings:['尚未读取到拼多多真实规格选项。']}}];
    }},
    runtime:{onInstalled:{addListener(){}},onStartup:{addListener(){}},onMessage:{addListener(fn){onMessage=fn;}}},
  };
  globalThis.fetch=async (url,options)=>{
    const route=new URL(url).pathname;requests.push({route,body:JSON.parse(options.body),auth:options.headers.Authorization});
    assert.equal(route,'/api/capture');
    return {ok:true,json:async()=>({product:{id:'saved-sku-product',productNo:9,source:{url:`https://mobile.yangkeduo.com/goods1.html?goods_id=${id}`}}})};
  };
  await import('../extension/background.mjs?test=sku-in-page');
  const response=await new Promise(resolve=>assert.equal(onMessage({type:'capture-pdd-sku-from-page'},{tab:{id:88}},resolve),true));
  assert.equal(response.ok,true);
  assert.match(response.message,/商品 #0009/);
  assert.equal(requests.length,1);
  assert.equal(requests[0].body.variant_groups[0].values.length,2);
  assert.equal(requests[0].body.url,`https://mobile.yangkeduo.com/goods1.html?goods_id=${id}`);
  assert.equal(requests[0].auth,'Bearer paired-token');
  assert.ok(!state.draft.warnings.some(w=>w.includes('尚未读取到')));
});
