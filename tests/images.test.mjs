import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { downloadImages } from '../lib/images.mjs';

async function temp(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ozon-bridge-image-test-'));
  t.after(async () => { assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); assert.ok(path.basename(directory).startsWith('ozon-bridge-image-test-')); await rm(directory, { recursive: true, force: true }); });
  return directory;
}
const product = images => ({ id: 'test-product', source: { images } });

test('MOCK images: successful CDN download records original URL, local file and independent manifest', async t => {
  const directory = await temp(t);
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const url = 'https://img.pddpic.com/actual-product.jpg';
  const result = await downloadImages(directory, product([url]), { fetchImpl: async () => new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } }) });
  assert.equal(result.downloaded, 1); assert.equal(result.failed, 0);
  assert.deepEqual(await readFile(result.files[0].path), bytes);
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8'));
  assert.equal(manifest.files[0].source, url); assert.equal(manifest.kind, 'image-backup');
});

test('MOCK images: arbitrary URLs and redirects outside PDD CDN are blocked without following them', async t => {
  const directory = await temp(t); let calls = 0;
  const urls = ['http://127.0.0.1/private', 'https://127.0.0.1.nip.io/private', 'https://img.pddpic.com.safe-other.com/x', 'https://img.pddpic.com/redirect'];
  const result = await downloadImages(directory, product(urls), { fetchImpl: async () => { calls++; return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }); } });
  assert.equal(result.downloaded, 0); assert.equal(result.failed, 4); assert.equal(calls, 1);
});

test('MOCK images: login HTML, HTTP rejection, empty image and oversized image each produce actionable partial failures', async t => {
  const directory = await temp(t); let index = 0;
  const responses = [new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }), new Response('forbidden', { status: 403 }), new Response('', { headers: { 'content-type': 'image/png' } }), new Response('huge', { headers: { 'content-type': 'image/png', 'content-length': String(30 * 1024 * 1024) } })];
  const result = await downloadImages(directory, product(responses.map((_, i) => `https://img.pddpic.com/${i}.png`)), { fetchImpl: async () => responses[index++] });
  assert.equal(result.downloaded, 0); assert.equal(result.failed, 4);
  assert.match(result.errors[0].message, /登录|拦截/); assert.match(result.errors[1].message, /403/); assert.match(result.errors[2].message, /为空/); assert.match(result.errors[3].message, /20 MB/);
});


test('verified SKU images skip only other-row thumbnails, without network requests',async t=>{
  const directory=await temp(t);
  const own='https://img.pddpic.com/sku-250.png',other='https://img.pddpic.com/sku-500.png',common='https://img.pddpic.com/shared.png';
  const p=product([own,other,common]);
  p.source.variant_groups=[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]}];
  p.source.sku_combinations=[
    {selection:[{name:'容量',value:'250ml'}],image:own},
    {selection:[{name:'容量',value:'500ml'}],image:other}
  ];
  p.source.selected_variant=[{name:'容量',value:'250ml'}];
  const called=[];
  const bytes=Buffer.from([0xff,0xd8,0xff,0xd9]);
  const result=await downloadImages(directory,p,{fetchImpl:async url=>{called.push(url.href);return new Response(bytes,{headers:{'content-type':'image/jpeg'}});}});
  assert.deepEqual(called,[own,common]);
  assert.deepEqual(result.files.map(x=>x.source),[own,common]);
  assert.equal(result.failed,0);
  assert.equal(result.skipped.length,1);
  assert.equal(result.skipped[0].index,2);
});
test('shared source image across SKU rows is not excluded as belonging to another SKU',async t=>{
  const directory=await temp(t),shared='https://img.pddpic.com/shared.png';
  const p=product([shared]);
  p.source.sku_combinations=[{selection:[{name:'颜色',value:'白色'}],image:shared},{selection:[{name:'颜色',value:'黑色'}],image:shared}];
  p.source.selected_variant=[{name:'颜色',value:'白色'}];
  const used=[];
  const result=await downloadImages(directory,p,{fetchImpl:async url=>{used.push(url.href);return new Response(Buffer.from([0xff,0xd8,0xff,0xd9]),{headers:{'content-type':'image/jpeg'}});}});
  assert.deepEqual(used,[shared]);assert.equal(result.skipped.length,0);
});
