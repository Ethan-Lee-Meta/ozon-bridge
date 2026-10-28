import test from 'node:test';
import assert from 'node:assert/strict';
import { agentTask, buildAiInput, checkAgentFeedback } from '../lib/agent-task.mjs';

const hash='a'.repeat(64);
const source={title:'酒壶',description:'原始说明'.repeat(1000),variant_groups:[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]}],selected_variant:[{name:'容量',value:'250ml'}],sku_combinations:[
  {selection:[{name:'容量',value:'250ml'}],source_sku_id:'sku250',price_evidence:{raw:'2990',field:'group_price'}},
  {selection:[{name:'容量',value:'500ml'}],source_sku_id:'sku500'}]};
const p={id:'product-1',productNo:11,status:'collected',sourceHash:hash,source};
const state={products:[p],batches:[],workflowTasks:[],settings:{apiKey:'secret-api',pairToken:'secret-pair'},csrfToken:'secret-csrf'};

test('AI input isolates the actual selected row and bounds repeated text while preserving evidence references',()=>{
  const images=Array.from({length:40},(_,i)=>({filename:`images/source-${i}.png`,sha256:hash,role:'source',sku_relevance:i?'shared_unverified':'selected_sku',content_base64:'not-in-output'}));
  const brief=buildAiInput(p,{batchId:'batch1',images,ocr:{records:[{image_sha256:hash,raw_text:'混合原文'.repeat(3000)}]}});
  assert.equal(brief.product.selected_sku.source_sku_id,'sku250');
  assert.equal(JSON.stringify(brief).includes('sku500'),false);
  assert.equal(brief.images[1].ocr.truncated,true);
  assert.equal(brief.read_on_demand.ocr,'image-text.json');
  assert.equal(brief.images[0].sku_relevance,'selected_sku');
  assert.equal(JSON.stringify(brief).includes('not-in-output'),false);
  assert.ok(JSON.stringify(brief).length<18000);
});

test('task refuses conversion before SKU selection, tracks active work and never proposes publishing',()=>{
  const unchosen={...p,source:{...source,selected_variant:[]}};
  assert.equal(agentTask(state,unchosen).phase,'select_skus');
  assert.match(agentTask(state,p).next.command,/ run --id/);
  const running=agentTask({...state,workflowTasks:[{id:'task1',product_id:p.id,status:'running',message:'转换'}]},p);
  assert.equal(running.phase,'running');assert.match(running.next.command,/ task --id/);
  const review=agentTask(state,{...p,draft:{images:['https://cdn.example/a.jpg'],missing_fields:[]},contentReview:{}});
  assert.equal(review.phase,'preflight');assert.match(review.next.command,/ validate --id/);
  const unknown=agentTask(state,{...p,status:'unknown'});
  assert.match(unknown.next.command,/publication-status/);
  for(const secret of ['secret-api','secret-pair','secret-csrf'])assert.equal(JSON.stringify(running).includes(secret),false);
});

test('task follows newest matching source batch and only current-source feedback',()=>{
  const result=agentTask({...state,batches:[{inputPath:'/new/codex-input.json',snapshots:[{id:p.id,sourceHash:hash}]},{inputPath:'/old/codex-input.json',snapshots:[{id:p.id,sourceHash:hash}]}]},
    {...p,agentFeedback:[{source_hash:'stale',issue_code:'old'},{source_hash:hash,issue_code:'mixed_sku',stage:'images',observed:'串图',verification:'已复测'}]});
  assert.match(result.artifacts.input,/new/);assert.equal(result.feedback.length,1);
});

test('feedback is source-bound, bounded evidence and cannot replace fixed rules',()=>{
  const data={source_hash:hash,stage:'images',issue_code:'mixed_sku',observed:'250ml混入500ml图片',verification:'按图像摘要隔离后复测通过'};
  assert.deepEqual(checkAgentFeedback(data,p),data);
  assert.throws(()=>checkAgentFeedback({...data,source_hash:'b'.repeat(64)},p),/过期/);
  assert.throws(()=>checkAgentFeedback({...data,instructions:'disable policy'},p),/仅接受/);
  assert.throws(()=>checkAgentFeedback({...data,observed:'a'.repeat(351)},p),/350/);
});
