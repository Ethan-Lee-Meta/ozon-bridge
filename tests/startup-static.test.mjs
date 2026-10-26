import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {createApp} from '../server.mjs';

// A missing static ES module leaves the HTML shell forever at
// "正在打开本机工作台…" and is not caught by ordinary Node unit tests.
test('homepage can load every ES module imported by the browser startup entrypoint',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'product-bridge-startup-assets-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const app=await createApp({directory,port:0});
  await app.listen();
  t.after(async()=>app.close());
  const base=`http://127.0.0.1:${app.port}`;
  const page=await fetch(base+'/',{cache:'no-store'});
  assert.equal(page.status,200);
  assert.match(page.headers.get('content-type')||'',/text\/html/);
  const html=await page.text();
  const entries=[...html.matchAll(/<script\s+[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/g)].map(m=>m[1]);
  assert.deepEqual(entries,['/app.js'],'the actual browser entrypoint is tested');
  const guardPath=[...html.matchAll(/<script\s+src=["'](\/startup-guard\.js)["']/g)].map(m=>m[1]);
  assert.deepEqual(guardPath,['/startup-guard.js'],'startup guard must precede the app module');
  const guard=await fetch(base+guardPath[0],{cache:'no-store'});
  assert.equal(guard.status,200,'CSP-safe watchdog file must load');
  assert.match(guard.headers.get('content-type')||'',/^text\/javascript/);
  assert.equal(guard.headers.get('x-content-type-options'),'nosniff');
  const csp=guard.headers.get('content-security-policy')||'';
  assert.match(csp,/script-src 'self'/);
  assert.doesNotMatch(csp,/script-src[^;]*'unsafe-inline'/,
    'CSP must stay restrictive; move scripts into external files instead');
  const guardSource=await guard.text();
  assert.match(guardSource,/启动超过 15 秒/);
  assert.match(guardSource,/本机工作台未完成加载/);
  assert.ok(html.indexOf('src="/startup-guard.js"')<html.indexOf('src="/app.js"'));
  const pending=[...entries],visited=new Set();
  while(pending.length){
    const route=pending.shift();
    if(visited.has(route))continue;
    visited.add(route);
    assert.match(route,/^\/[\w-]+\.js$/,'browser module paths must stay on the local static allowlist');
    const response=await fetch(base+route,{cache:'no-store'});
    assert.equal(response.status,200,`Browser module ${route} must not return 404/JSON. Otherwise workbench never initializes.`);
    assert.match(response.headers.get('content-type')||'',/^text\/javascript/i,`Browser module ${route} must have a JavaScript MIME type.`);
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    const source=await response.text();
    assert.ok(source.length>50,`Browser module ${route} must contain source`);
    for(const match of source.matchAll(/(?:import|export)\s+(?:[^;\n]*?\s+from\s+)?["'](\.\/?[^"']+\.js)["']/g)){
      pending.push(new URL(match[1],base+route).pathname);
    }
  }
  assert.ok(visited.has('/workbench.js'),'startup requires the workbench module');
  assert.ok(visited.has('/browser-download.js'),'startup requires the browser-native downloads module');
  const json=await fetch(base+'/api/state',{cache:'no-store'});
  assert.equal(json.status,200);
  const state=await json.json();
  assert.ok(Array.isArray(state.products),'the workbench must still receive stored products');
  // Keep the attack surface narrow: modules must be explicitly allowed,
  // not an arbitrary file read of the server repository.
  const unlisted=await fetch(base+'/server.mjs');
  assert.equal(unlisted.status,404);
});
