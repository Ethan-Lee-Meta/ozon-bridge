import test from 'node:test';
import assert from 'node:assert/strict';

test('popup restores preview and sends through worker while automatic claim is still waiting', {timeout:3000},async t=>{
  const originals={chrome:globalThis.chrome,document:globalThis.document,fetch:globalThis.fetch};
  t.after(()=>Object.assign(globalThis,originals));
  const elements=new Map();
  const element=()=>({value:'',hidden:true,disabled:false,children:[],events:{},
    addEventListener(name,fn){this.events[name]=fn;},setAttribute(){},focus(){},
    append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=[...nodes];},
    querySelectorAll(selector){const inputs=this.children.flatMap(child=>child.children||[]).filter(c=>c.type==='checkbox');return selector.includes(':checked')?inputs.filter(c=>c.checked):inputs;}});
  globalThis.document={getElementById(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);},createElement:element};
  const draft={url:'https://mobile.yangkeduo.com/goods.html?goods_id=123',title:'杯子',price:'20',description:'原资料',images:['https://img.pddpic.com/cup.jpg'],specs:[],warnings:[]};
  let listener,request,resolveClaim;
  const claim=new Promise(resolve=>{resolveClaim=resolve;});
  globalThis.fetch=()=>{throw Error('Popup must not own HTTP requests');};
  globalThis.chrome={
    storage:{local:{get:async()=>({pairToken:'paired',draft})},onChanged:{addListener(fn){listener=fn;}}},
    tabs:{query:async()=>[{id:88,url:draft.url}]},
    runtime:{sendMessage:async message=>{
      if(message.type==='check-capture-jobs')return claim;
      request=message;return {ok:true,receipt:{productId:'saved',productNo:6,goodsId:'123',restored:true,duplicate:true}};
    }}
  };
  await import('../extension/popup.mjs?test=claim-does-not-block');
  assert.equal(elements.get('preview').hidden,false);
  assert.equal(elements.get('title').value,draft.title);
  await elements.get('send').events.click();
  assert.equal(request.type,'send-to-workbench');assert.equal(request.tabId,88);
  assert.equal(request.token,'paired');assert.deepEqual(request.source.images,draft.images);
  assert.match(elements.get('status').textContent,/已确认保存.*#0006/);
  assert.match(elements.get('status').textContent,/恢复/);
  assert.equal(elements.get('open-workbench').hidden,false);
  listener({lastSendStatus:{newValue:{status:'failed',goodsId:'123',message:'连接超时'}}},'local');
  assert.match(elements.get('status').textContent,/连接超时/);
  resolveClaim({ok:false,error:'offline'});
  await Promise.resolve();
  assert.match(elements.get('status').textContent,/连接超时/);
});
