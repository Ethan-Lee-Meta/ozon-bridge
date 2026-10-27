import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {createApp} from '../server.mjs';
import {cleanDownloadFilename,filenameFromContentDisposition,localDownloadPath,saveBrowserBlob,saveBrowserFile,beginNativeSave,resolveNativeSave,isSaveCancelled,downloadLocalFile,beginBrowserSave,getDownloadMode,setDownloadMode,waitForPreparationTask} from '../public/browser-download.js';

function nativeSaveFixture() {
  const clicks=[], revocations=[], created=[];
  const documentRef={body:{append(anchor){anchor.attached=true;}},createElement(tag){
    assert.equal(tag,'a');
    return {href:'',download:'',style:{},click(){assert.equal(this.attached,true);clicks.push({href:this.href,download:this.download});},remove(){this.attached=false;}};
  }};
  const urlApi={createObjectURL(blob){created.push(blob);return 'blob:http://127.0.0.1:47831/native-test';},
    revokeObjectURL(url){revocations.push(url);}};
  const schedules=[];
  const schedule=(fn,ms)=>schedules.push({fn,ms});
  return {clicks,revocations,created,documentRef,urlApi,schedule,schedules};
}

test('ZIP is saved only from a browser blob URL, never an interceptable HTTP file link',async()=>{
  const browser=nativeSaveFixture();
  const data=new Uint8Array([80,75,3,4,0,0,255,128]);
  const calls=[];
  const fetchImpl=async(url,options)=>{
    calls.push({url,options});
    return new Response(data,{status:200,headers:{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="actual-source.zip"'}});
  };
  const result=await downloadLocalFile('/api/products/abc/source-package',{fetchImpl,filename:'item.source-package.zip',...browser});
  assert.deepEqual(calls,[{url:'/api/products/abc/source-package',options:{credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Bridge-Download':'browser'}}}]);
  assert.equal(result.filename,'item.source-package.zip');
  assert.deepEqual(browser.clicks,[{href:'blob:http://127.0.0.1:47831/native-test',download:'item.source-package.zip'}]);
  assert.equal(browser.created.length,1);
  assert.deepEqual(new Uint8Array(await browser.created[0].arrayBuffer()),data);
  assert.equal(browser.schedules[0].ms,30000);
  assert.equal(browser.revocations.length,0);
  browser.schedules[0].fn();
  assert.deepEqual(browser.revocations,['blob:http://127.0.0.1:47831/native-test']);
});

test('all same-origin JSON, image and backup URLs preserve local API query strings and server filenames',async()=>{
  const browser=nativeSaveFixture();
  const files=['/api/backup','/api/templates/source','/api/products/test/source-package.json','/api/products/a/materials-image/abcdef?download=1'];
  const calls=[];
  const fetchImpl=async(url,options)=>{
    calls.push(url);
    return new Response(new Blob([url],{type:'application/octet-stream'}),{status:200,headers:{'Content-Disposition':"attachment; filename*=UTF-8''%E5%95%86%E5%93%81.zip"}});
  };
  for(const file of files) {
    const r=await downloadLocalFile(file,{fetchImpl,...browser});
    assert.equal(r.filename,'商品.zip');
  }
  assert.deepEqual(calls,files);
  assert.ok(browser.clicks.every(x=>x.href.startsWith('blob:')));
  assert.equal(browser.clicks.length,files.length);
});

test('unsafe, cross-origin and malformed links are refused before any browser navigation or fetch',async()=>{
  const browser=nativeSaveFixture();
  let calls=0;
  const fetchImpl=async()=>{calls++;return new Response('bad');};
  for(const bad of ['https://other.example/download','//other.example/file','/api/../../danger','/api/%2e%2e/%2e%2e/danger','javascript:alert(1)','/api/\\evil','/api/\nfile','/other/file']) {
    await assert.rejects(downloadLocalFile(bad,{fetchImpl,...browser}),/只允许|不是本机/);
  }
  assert.equal(calls,0);
  assert.equal(browser.clicks.length,0);
});

test('failed HTTP JSON response and empty bytes do not falsely claim a completed download',async()=>{
  const browser=nativeSaveFixture();
  await assert.rejects(downloadLocalFile('/api/backup',{fetchImpl:async()=>new Response(JSON.stringify({error:'资料不存在'}),{status:404,headers:{'Content-Type':'application/json'}}),...browser}),/资料不存在/);
  await assert.rejects(downloadLocalFile('/api/backup',{fetchImpl:async()=>new Response(null,{status:200}),...browser}),/文件内容为空/);
  await assert.rejects(downloadLocalFile('/api/backup',{fetchImpl:async()=>{throw new Error('request failed');},...browser}),/request failed/);
  assert.equal(browser.clicks.length,0);
});

test('filename parsing sanitizes Content-Disposition filenames and supports UTF-8',()=>{
  assert.equal(filenameFromContentDisposition('attachment; filename="report.xlsx"'),'report.xlsx');
  assert.equal(filenameFromContentDisposition("attachment; filename*=UTF-8''%E4%BF%84%E8%AF%AD.zip"),'俄语.zip');
  assert.equal(cleanDownloadFilename('C:\\temp\\bad?.zip'),'C__temp_bad_.zip');
  assert.equal(cleanDownloadFilename('   ..   '),'download');
  assert.equal(filenameFromContentDisposition(null),'');
  assert.equal(localDownloadPath('/api/backup?x=1'),'/api/backup?x=1');
});

test('in-memory browser JSON export uses the same browser-owned save mechanism',()=>{
  const browser=nativeSaveFixture();
  const result=saveBrowserBlob(new Blob(['{"items":[]}'],{type:'application/json'}),'products.json',browser);
  assert.equal(result.filename,'products.json');
  assert.deepEqual(browser.clicks.map(x=>x.download),['products.json']);
});

test('actual local source-package GET can be delivered to a native blob URL without invoking external tools',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'ozon-native-download-test-'));
  t.after(async()=>rm(directory,{recursive:true,force:true}));
  const app=await createApp({directory,port:0});
  await app.listen();
  t.after(()=>app.close());
  const base=`http://127.0.0.1:${app.port}`;
  const token=(await(await fetch(base+'/api/state')).json()).csrfToken;
  const captured=await fetch(base+'/api/capture',{method:'POST',headers:{'Content-Type':'application/json','X-App-Token':token},body:JSON.stringify({
    url:'https://mobile.yangkeduo.com/goods.html?goods_id=922222',title:'资料下载验收商品',images:[],specs:['容量:500ml'],price:'12.8'
  })});
  assert.equal(captured.status,200);
  const item=(await captured.json()).product;
  const browser=nativeSaveFixture();
  const fetchImpl=(url,options)=>fetch(base+url,options);
  const result=await downloadLocalFile(`/api/products/${item.id}/source-package`,{filename:`${item.id}.source-package.zip`,fetchImpl,...browser});
  assert.equal(result.filename,`${item.id}.source-package.zip`);
  const bytes=new Uint8Array(await browser.created[0].arrayBuffer());
  assert.deepEqual([...bytes.slice(0,4)],[80,75,3,4]); // actual ZIP signature
  assert.ok(bytes.length>100);
  assert.equal(browser.clicks[0].href.startsWith('blob:'),true);
  assert.equal(browser.clicks[0].download.includes('source-package.zip'),true);
  const source=await downloadLocalFile(`/api/products/${item.id}/source-package.json`,{fetchImpl,...browser});
  assert.equal(source.filename,`${item.id}.source-package.json`);
  const json=JSON.parse(await browser.created[1].text());
  assert.equal(json.source.title,'资料下载验收商品');
  for(const route of [`/api/products/${item.id}/source-package`,'/api/backup','/api/templates/source']){
    const response=await fetch(base+route,{headers:{'X-Bridge-Download':'browser'}});
    assert.equal(response.headers.get('content-type'),'application/x-product-bridge-file');
    assert.match(response.headers.get('content-disposition'),/^inline; filename=/);
    const data=new Uint8Array(await response.arrayBuffer());
    assert.equal(Number(response.headers.get('content-length')),data.length);
    if(route.endsWith('/source-package'))assert.deepEqual([...data.slice(0,4)],[80,75,3,4]);
    else assert.ok(JSON.parse(new TextDecoder().decode(data)));
  }
});


test('server HTML or JSON with status 200 must never be saved as a source ZIP',async()=>{
  const browser=nativeSaveFixture();
  const fetchImpl=async()=>new Response('<html>not a real package</html>',{
    status:200,headers:{'content-type':'application/zip'}
  });
  await assert.rejects(downloadLocalFile('/api/products/sample/source-package',{
    fetchImpl,...browser
  }),/有效的 ZIP/);
  assert.equal(browser.clicks.length,0);
  assert.equal(browser.created.length,0);
});


test('Chrome Save As starts synchronously on user click, writes real ZIP without download events or IDM',async()=>{
  const events=[],browser=nativeSaveFixture(),data=new Uint8Array([80,75,3,4,0,0,1,2]);
  let written=null,closed=false;
  const picker=options=>{
    events.push('save-picker');
    assert.deepEqual(options,{suggestedName:'sku-source.zip'});
    return Promise.resolve({name:'sku-source.zip',async createWritable(){
      events.push('open-file-writer');
      return {async write(blob){events.push('write');written=new Uint8Array(await blob.arrayBuffer());},
        async close(){events.push('close');closed=true;}};
    }});
  };
  // The browser requires this call in the original event handler, before fetch.
  const nativeSave=beginNativeSave('sku-source.zip',{picker});
  assert.deepEqual(events,['save-picker']);
  const result=await downloadLocalFile('/api/products/sku/source-package',{
    filename:'sku-source.zip',nativeSave,fetchImpl:async()=>{
      events.push('fetch');
      return new Response(data,{status:200,headers:{'Content-Type':'application/zip'}});
    },...browser
  });
  assert.deepEqual(events,['save-picker','fetch','open-file-writer','write','close']);
  assert.deepEqual(written,data);assert.equal(closed,true);
  assert.equal(result.method,'file-system-access');
  assert.equal(result.filename,'sku-source.zip');
  assert.equal(result.bytes,data.length);
  assert.equal(browser.clicks.length,0,'no <a download>: IDM cannot intercept download event');
  assert.equal(browser.created.length,0,'no blob: navigation is triggered');
});
test('canceling native Save As makes no network requests and never invokes legacy IDM-interceptable download',async()=>{
  const browser=nativeSaveFixture();
  const canceled=new Error('User canceled dialog');canceled.name='AbortError';
  const nativeSave=beginNativeSave('cancel.zip',{picker:()=>Promise.reject(canceled)});
  assert.equal(isSaveCancelled(canceled),true);
  let calls=0;
  await assert.rejects(downloadLocalFile('/api/products/a/source-package',{
    nativeSave,fetchImpl:async()=>{calls++;return new Response('unused');},...browser
  }),error=>error===canceled);
  assert.equal(calls,0);assert.equal(browser.clicks.length,0);
});
test('direct browser file writer saves JSON and aborts an interrupted write without a fallback IDM download',async()=>{
  const browser=nativeSaveFixture();
  let aborted=0,closed=0,writeCount=0;
  const handle={name:'items.json',async createWritable(){return{
    async write(blob){writeCount++;assert.equal(await blob.text(),'{"ok":true}');},
    async close(){closed++;}
  }}};
  const result=await saveBrowserFile(new Blob(['{"ok":true}']),'items.json',{
    nativeSave:Promise.resolve({handle}),...browser
  });
  assert.equal(result.method,'file-system-access');
  assert.equal(writeCount,1);assert.equal(closed,1);
  const broken={name:'items.json',async createWritable(){return{
    async write(){throw new Error('access denied');},
    async abort(){aborted++;}
  }}};
  await assert.rejects(saveBrowserFile(new Blob(['bad']),'items.json',{
    nativeSave:Promise.resolve({handle:broken}),...browser
  }),/直接保存文件失败/);
  assert.equal(aborted,1);assert.equal(browser.clicks.length,0);
});
test('unsupported browsers preserve explicit legacy Blob fallback without external download manager invocation',async()=>{
  const browser=nativeSaveFixture();
  assert.equal(beginNativeSave('fallback.zip',{picker:undefined,allowLegacy:true}),null);
  await assert.rejects(resolveNativeSave(beginNativeSave('fallback.zip',{picker:undefined})),/已阻止.*IDM/);
  const nativeSave=null;
  const result=await saveBrowserFile(new Blob(['hello']),'fallback.txt',{nativeSave,...browser});
  assert.equal(result.filename,'fallback.txt');
  assert.equal(browser.clicks.length,1);
  assert.ok(browser.clicks[0].href.startsWith('blob:'));
});
test('native direct save is blocked when user-selected file handle is not writable',async()=>{
  const browser=nativeSaveFixture();
  await assert.rejects(resolveNativeSave(Promise.resolve({handle:{name:'not-writable.zip'}})),/文件句柄/);
  assert.equal(browser.clicks.length,0);
});

test('default browser downloads work without a picker; direct save is explicitly selected',async()=>{
  let value=null,picks=0;
  const storage={getItem:()=>value,setItem:(key,item)=>{value=item;}};
  assert.equal(getDownloadMode(storage),'browser');
  const picker=()=>{picks++;throw Error('must not open in browser mode');};
  const nativeSave=beginBrowserSave('backup.json',{mode:getDownloadMode(storage),picker});
  const browser=nativeSaveFixture();
  const saved=await downloadLocalFile('/api/backup',{nativeSave,fetchImpl:async()=>new Response('{"products":[]}',{
    headers:{'content-disposition':'attachment; filename="bridge-backup.json"'}
  }),...browser});
  assert.equal(picks,0);
  assert.equal(saved.method,'browser-download');
  assert.equal(browser.clicks[0].download,'bridge-backup.json');
  setDownloadMode('direct',storage);
  assert.equal(getDownloadMode(storage),'direct');
  await assert.rejects(resolveNativeSave(beginBrowserSave('backup.json',{mode:getDownloadMode(storage),picker:undefined})),/不支持直接保存/);
  setDownloadMode('browser',storage);
  assert.equal(getDownloadMode(storage),'browser');
  assert.equal(getDownloadMode({getItem(){throw Error('storage denied');}}),'browser');
});

test('preparation waits for its own task and allows partial OCR packages to download',async()=>{
  let reads=0,delays=0;
  const partial={id:'requested',status:'needs_attention',output:{complete:false,path:'package.zip',ocr:{error:'missing engine'}}};
  const result=await waitForPreparationTask('requested',{
    readWorkflow:async()=>({tasks:[{id:'other',status:'completed'},++reads<3?{id:'requested',status:'running'}:partial]}),
    delay:async()=>{delays++;}
  });
  assert.equal(result,partial);
  assert.equal(reads,3);assert.equal(delays,2);
  await assert.rejects(waitForPreparationTask('requested',{
    readWorkflow:async()=>({tasks:[{id:'requested',status:'failed',error:'disk full'}]})
  }),/disk full/);
  await assert.rejects(waitForPreparationTask('requested',{
    readWorkflow:async()=>({tasks:[]}),delay:async()=>{},maxPolls:2
  }),/仍在整理/);
});
