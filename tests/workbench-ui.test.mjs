import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCaptureStatus, renderWorkbench, renderActivity } from '../public/workbench.js';

const url='https://mobile.yangkeduo.com/goods1.html?ps=EyNivHd4GD';
const capture=(status,message='等待采集')=>({id:'test-job',url,status,message,created_at:'2026-10-21T00:00:00Z',updated_at:'2026-10-21T00:00:00Z'});

test('capture UI: queued without plugin shows pairing instructions and manual open',()=>{
  const wf={captures:[capture('queued')],extension:{connected:false},tasks:[]};
  const html=renderWorkbench({products:[]},wf);
  assert.match(html,/未检测到已配对扩展/);
  assert.match(html,/手动打开商品页/);
  assert.match(html,/重新领取/);
  assert.match(html,/取消任务/);
  assert.match(html,/goods1\.html\?ps=EyNivHd4GD/);
});
test('capture UI: opening and waiting-for-login are visible, not a generic success toast',()=>{
  for (const [status,needle] of [['opening','插件已领取任务'],['waiting_user','采集当前商品页']]){
    const html=renderCaptureStatus({captures:[capture(status)],extension:{connected:true}});
    assert.ok(html.includes(needle),html);
    assert.ok(html.includes('手动打开商品页'),html);
    const activity=renderActivity({captures:[capture(status)],tasks:[]});
    assert.ok(activity.includes('capture-retry'),activity);
  }
});
test('capture UI: completed is not shown as an unverified in-progress collection',()=>{
  const html=renderCaptureStatus({captures:[capture('completed','已采集完成')],extension:{connected:true}});
  assert.match(html,/商品已保存/);
  assert.doesNotMatch(html,/重新领取|取消任务/);
});
test('capture UI: job messages and untrusted urls are escaped',()=>{
  const html=renderCaptureStatus({captures:[{...capture('opening','<script>alert(1)</script>'),url:'https://example.com/?x=" onclick="attack()'}]});
  assert.doesNotMatch(html,/<script>/);
  assert.doesNotMatch(html,/onclick="attack/);
});
