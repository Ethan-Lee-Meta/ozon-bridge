import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {runCodex} from '../lib/codex-runner.mjs';
function runner(chunks,code=1,stderr=''){
  return ()=>{
    const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{};
    setImmediate(()=>{for(const chunk of chunks)child.stdout.write(chunk);child.stderr.write(stderr);child.emit('close',code);});
    return child;
  };
}
const options={executable:'mock-codex',cwd:'/tmp',prompt:'test',summaryPath:'/tmp/not-written',timeoutMs:1000};
test('Codex JSON stdout quota error is recognized across chunks and without final newline',async()=>{
  const events=[];
  const data=JSON.stringify({type:'turn.failed',error:{message:"You've hit your usage limit. secret-do-not-show",codex_error_info:'usage_limit_exceeded'}});
  await assert.rejects(runCodex({...options,onEvent:e=>events.push(e),spawnImpl:runner([data.slice(0,20),data.slice(20)])}),e=>e.message.includes('用量已达到上限')&&!e.message.includes('secret'));
  assert.equal(events[0].error_kind,'usage_limit');assert.equal(JSON.stringify(events).includes('secret'),false);
});
test('Codex distinguishes auth, rate limit, unknown failure and keeps raw diagnostics private',async()=>{
  for(const [message,expected] of [['401 Unauthorized secret-token','认证未通过'],['429 too many requests secret-token','速率受限'],['unexpected secret-token','退出码 1']]){
    await assert.rejects(runCodex({...options,spawnImpl:runner([JSON.stringify({type:'error',message})+'\n'])}),e=>e.message.includes(expected)&&!e.message.includes('secret-token'));
  }
});
test('Codex transient errors do not override successful completion; terminal failure does',async()=>{
  const r=await runCodex({...options,spawnImpl:runner([JSON.stringify({type:'error',message:'connection reset'})+'\n',JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:2}})+'\n'],0)});
  assert.equal(r.usage.output_tokens,2);
  await assert.rejects(runCodex({...options,spawnImpl:runner([JSON.stringify({type:'turn.failed',error:{message:'usage limit'}})],0)}),/用量已达到上限/);
});
