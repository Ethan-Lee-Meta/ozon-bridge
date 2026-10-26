import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createApp} from '../server.mjs';

const root=path.dirname(fileURLToPath(new URL('../server.mjs',import.meta.url)));
async function fixture(t,workflowOptions){
  const directory=await mkdtemp(path.join(os.tmpdir(),'bridge-nonblocking-startup-'));
  const app=await createApp({directory,port:0,workflowOptions});
  await app.listen();
  t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});
  return {app,url:'http://127.0.0.1:'+app.port};
}
test('core workspace state is usable immediately while OCR and Codex probes never finish',async t=>{
  const suspended=()=>new Promise(()=>{});
  const f=await fixture(t,{ocrOptions:{detect:suspended},codexOptions:{detect:suspended}});
  const started=Date.now();
  const [stateResponse,workflowResponse]=await Promise.all([
    fetch(f.url+'/api/state',{signal:AbortSignal.timeout(2500)}),
    fetch(f.url+'/api/workflow',{signal:AbortSignal.timeout(2500)})
  ]);
  assert.equal(stateResponse.status,200);
  assert.equal(workflowResponse.status,200);
  assert.ok(Date.now()-started<2300,'optional binary probes must not block first paint');
  const state=await stateResponse.json(),wf=await workflowResponse.json();
  assert.ok(Array.isArray(state.products));
  assert.equal(wf.capabilities.codex.checking,true);
  assert.equal(wf.capabilities.ocr.checking,true);
  assert.equal(wf.capabilities.codex.available,false);
  assert.equal(wf.capabilities.ocr.available,false);
  assert.equal(wf.extension.connected,false);
  const repeated=await fetch(f.url+'/api/workflow',{signal:AbortSignal.timeout(2500)});
  assert.equal(repeated.status,200);
});
test('workflow probe results are applied after first paint and never leak executable paths',async t=>{
  let release;
  const capability=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,{ocrOptions:{capability:{available:true,engine:'mock_ocr',message:'OCR ready'}},
    codexOptions:{detect:()=>capability}});
  const first=await (await fetch(f.url+'/api/workflow')).json();
  assert.equal(first.capabilities.codex.checking,true);
  release({available:true,executable:'C:\\private\\tools\\codex.exe',version:'1.2.3',message:'Codex ready'});
  await new Promise(resolve=>setTimeout(resolve,20));
  const ready=await (await fetch(f.url+'/api/workflow')).json();
  assert.equal(ready.capabilities.codex.available,true);
  assert.equal(ready.capabilities.codex.version,'1.2.3');
  assert.equal(ready.capabilities.ocr.engine,'mock_ocr');
  assert.doesNotMatch(JSON.stringify(ready),/private\\\\tools/);
});
test('external startup watchdog is loaded before app module, with no CSP-blocked inline script',async()=>{
  const html=await readFile(path.join(root,'public/index.html'),'utf8');
  const guard=await readFile(path.join(root,'public/startup-guard.js'),'utf8');
  assert.match(html,/<script src="\/startup-guard\.js"><\/script>/);
  assert.doesNotMatch(html,/<script(?![^>]*src=)[^>]*>[\s\S]*?<\/script>/i);
  assert.ok(html.indexOf('src="/startup-guard.js"')<html.indexOf('type="module" src="/app.js"'));
  assert.match(guard,/本机工作台未完成加载/);
  assert.match(guard,/setTimeout\([\s\S]*15000/);
  assert.match(guard,/addEventListener\('error'/);
  assert.match(guard,/Ctrl\+Shift\+R/);
});
test('first product render is explicitly before noncritical workflow request',async()=>{
  const app=await readFile(path.join(root,'public/app.js'),'utf8');
  const start=app.indexOf('async function refresh(renderNow = true)');
  const render=app.indexOf('if(renderNow)render();',start);
  const workflow=app.indexOf("void fetch('/api/workflow'",start);
  assert.ok(start>=0&&render>start&&workflow>render,'show inventory before optional capabilities');
  assert.match(app.slice(start,workflow+800),/AbortSignal\.timeout\(12000\)/);
});
