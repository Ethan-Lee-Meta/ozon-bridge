import test from 'node:test';
import assert from 'node:assert/strict';
import { runBridgeCli, parseArguments, BRIDGE_ORIGIN } from '../scripts/bridge-cli.mjs';

const state = { csrfToken: 'csrf-private-example', settings: { apiKey: 'api-private-example', pairToken: 'pair-private-example' }, products: [{ id: 'product-01', status: 'converted', source: { title: '七件套' }, sourceHash: 'a'.repeat(64), draft: { offer_id: 'KIT-01' } }], jobs: [] };
function mocked(handler) { const calls = []; return { calls, fetchImpl: async (url, options = {}) => { assert.ok(url.startsWith(BRIDGE_ORIGIN + '/api/')); calls.push({ route: url.slice(BRIDGE_ORIGIN.length), ...options }); const value = await handler(url.slice(BRIDGE_ORIGIN.length), options); return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } }); } }; }

test('CLI 摘要不输出 key、pairToken 或 csrfToken；固定 loopback，不支持远端 origin', async () => {
  const mock = mocked(() => state), lines = [];
  await runBridgeCli(['list'], { ...mock, output: value => lines.push(JSON.stringify(value)) });
  const text = lines.join('\n'); assert.match(text, /KIT-01/); for (const secret of ['csrf-private-example','api-private-example','pair-private-example']) assert.equal(text.includes(secret), false);
  assert.throws(() => parseArguments(['list', '--origin', 'https://evil.example']), /未知/);
});

test('CLI validate 不暴露新鲜 validationToken，publish 无确认时完全不请求', async () => {
  const mock = mocked(route => route === '/api/state' ? state : { results: [{ id: 'product-01', valid: true }], validationToken: 'validation-private-example' }), lines = [];
  await runBridgeCli(['validate','--id','product-01'], { ...mock, output: value => lines.push(JSON.stringify(value)) });
  assert.equal(lines.join('').includes('validation-private-example'), false); assert.match(lines.join(''), /"valid":true/);
  const rejected = mocked(() => { throw new Error('must not fetch'); });
  await assert.rejects(runBridgeCli(['publish','--id','product-01'], { ...rejected }), /confirm PUBLISH/); assert.equal(rejected.calls.length, 0);
});

test('CLI publish 先当前校验再提交一次，同一 token 仅在内存中使用，不自动重试', async () => {
  const lines = [], mock = mocked(route => route === '/api/state' ? state : route === '/api/ozon/validate' ? { results: [{ valid: true }], validationToken: 'fresh-private-validation' } : { job: { id: 'job-01', status: 'submitted' }, taskId: 12345 });
  await runBridgeCli(['publish','--id','product-01','--confirm','PUBLISH'], { ...mock, output: value => lines.push(JSON.stringify(value)) });
  assert.deepEqual(mock.calls.map(call => call.route), ['/api/state','/api/ozon/validate','/api/ozon/submit']);
  assert.equal(mock.calls[2].headers['X-App-Token'], state.csrfToken); assert.equal(JSON.parse(mock.calls[2].body).validationToken, 'fresh-private-validation');
  assert.equal(lines.join('').includes('fresh-private-validation'), false); assert.match(lines.join(''), /12345/);
});

test('CLI 发布预检失败不提交，提交网络结果不确定不重试且提示先核对', async () => {
  const failing = mocked(route => route === '/api/state' ? state : { results: [{ valid: false, errors: ['图片待托管'] }], validationToken: null });
  await assert.rejects(runBridgeCli(['publish','--id','product-01','--confirm','PUBLISH'], { ...failing, output(){} }), /未通过/);
  assert.equal(failing.calls.some(call => call.route === '/api/ozon/submit'), false);
  let submits = 0;
  const mock = mocked(route => { if (route === '/api/state') return state; if (route === '/api/ozon/validate') return { results: [{ valid: true }], validationToken: 'fresh' }; submits++; throw new Error('network'); });
  await assert.rejects(runBridgeCli(['publish','--id','product-01','--confirm','PUBLISH'], { ...mock, output(){} }), /不要重试/); assert.equal(submits, 1);
});


test('CLI run schedules one server pipeline without publishing',async()=>{
  const mock=mocked(route=>route==='/api/state'?state:{task:{id:'pipeline-01',status:'running'}}),out=[];
  await runBridgeCli(['run','--id','product-01'],{...mock,output:value=>out.push(value)});
  assert.deepEqual(mock.calls.map(x=>x.route),['/api/state','/api/products/product-01/pipeline']);
  assert.equal(out[0].task_id,'pipeline-01');
  assert.equal(mock.calls.some(x=>x.route.includes('ozon/submit')),false);
});
