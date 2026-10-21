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
