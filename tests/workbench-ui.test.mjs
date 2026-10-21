import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCaptureStatus, renderWorkbench, renderActivity, productLabel, classifyMissingField, renderVariantPicker } from '../public/workbench.js';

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

test('stable product number is displayed in every card without depending on its list position',()=>{
  const product=(id,productNo,title)=>({id,productNo,source:{title,images:[]},status:'converted',draft:{missing_fields:[],images:[]},errors:[]});
  const a=product('a-uuid',19,'办公记忆棉坐垫');
  const b=product('b-uuid',3,'车用坐垫');
  assert.equal(productLabel(a),'商品 #0019');
  const html=renderWorkbench({products:[a,b]},{});
  assert.match(html,/商品 #0019/);
  assert.match(html,/商品 #0003/);
  const reverse=renderWorkbench({products:[b,a]},{});
  assert.match(reverse,/商品 #0019/);
  assert.match(reverse,/商品 #0003/);
});

test('ten real draft missing-fields are assigned guidance and recovery actions, without declaring any resolved',()=>{
  const missing=[
    'selected_variant：尚未选择销售SKU；灰色仅为本次图文测试参考',
    'price：12.8元是页面展示价，未确认所选SKU采购价及履约费用',
    'description_category_id：待连接Ozon确认坐垫类目',
    'type_id：待确认平台商品类型',
    'category_required_attributes：待获取实时类目属性，核对品牌是否可省略',
    'depth/width/height/weight：所选SKU及包装方式、毛重未确认；40×40×4cm为图示本体尺寸',
    'images：3张本机成品待公开托管及最终URL字节复核',
    'market：俄罗斯市场依据待保存到发布上下文',
    'brand_omission：用户保留现有货源；发布图文去品牌，需Ozon实时类目确认品牌可省略',
    'converted_images_public_urls',
  ];
  const stages=missing.map(item=>classifyMissingField(item));
  assert.equal(stages.length,10);
  assert.ok(stages.every(x=>x.stage!=='待检查'),JSON.stringify(stages));
  assert.equal(stages[6].action,'host');
  assert.equal(stages[8].action,'edit');
  assert.match(stages[8].hint,/旧稿/);
  const p={id:'seat-uuid',productNo:9,source:{title:'英才星坐垫办公室久坐神器',images:[]},status:'converted',errors:[],draft:{missing_fields:missing,images:[]}};
  const html=renderWorkbench({products:[p]},{});
  assert.match(html,/商品 #0009/);
  assert.match(html,/10 项需要处理/);
  assert.match(html,/brand_omission/);
  assert.match(html,/旧稿仍按/);
  assert.match(html,/data-action="go-settings"/);
  assert.match(html,/data-action="listing-context"/);
  assert.match(html,/data-wf-action="host"/);
  assert.match(html,/data-action="edit"/);
});

test('draft missing-field text is escaped rather than treated as markup',()=>{
  const p={id:'seat-uuid',productNo:10,source:{title:'坐垫',images:[]},status:'converted',errors:[],draft:{images:[],missing_fields:['price: <img src=x onerror=alert(1)>']}};
  const html=renderWorkbench({products:[p]},{});
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  assert.ok(html.includes('&lt;img src=x'));
});

test('clickable SKU selector offers only collected choices with image thumbnails and gated confirmation',()=>{
  const p={id:'sku-test',productNo:7,status:'converted',source:{url:'https://mobile.yangkeduo.com/goods1.html?goods_id=123',title:'坐垫',price:'12.8',variant_groups:[
    {name:'颜色',values:[{label:'灰色',image:'https://img.pddpic.com/gray.jpg'},{label:'黑色'}]},
    {name:'尺寸',values:[{label:'40×40 cm'},{label:'45×45 cm'}]}
  ]},draft:{images:[],missing_fields:['selected_variant：未选择']}};
  const first=renderVariantPicker(p,{});
  assert.match(first,/灰色/);
  assert.match(first,/黑色/);
  assert.match(first,/data-variant-group-index="1"/);
  assert.match(first,/data-wf-action="variant-save"/);
  assert.match(first,/variant-save" data-id="sku-test" disabled/);
  assert.match(first,/gray\.jpg/);
  assert.match(first,/页面展示价：12.8/);
  const complete=renderVariantPicker(p,{颜色:'灰色',尺寸:'40×40 cm'});
  assert.match(complete,/aria-pressed="true"/);
  assert.doesNotMatch(complete,/variant-save" data-id="sku-test" disabled/);
  const card=renderWorkbench({products:[p]},{});
  assert.match(card,/选择销售规格/);
  assert.match(card,/尚未选择销售规格/);
  assert.match(card,/data-wf-action="variant"/);
  assert.equal(classifyMissingField('selected_variant：未选').action,'variant');
});

test('missing variants show recapture instructions without synthetic choice chips',()=>{
  const p={id:'sku-empty',source:{url:'https://mobile.yangkeduo.com/goods.html?goods_id=123',title:'坐垫'}};
  const view=renderVariantPicker(p);
  assert.match(view,/打开规格选择弹层/);
  assert.match(view,/采集当前商品页/);
  assert.doesNotMatch(view,/data-wf-action="variant-choice"/);
});

test('selected variants appear in product card summary',()=>{
  const p={id:'sku-set',productNo:12,status:'converted',source:{title:'坐垫',images:[],variant_groups:[{name:'颜色',values:[{label:'灰色'}]},{name:'套餐',values:[{label:'单个装'}]}],selected_variant:[{name:'颜色',value:'灰色'},{name:'套餐',value:'单个装'}]},draft:{images:[],missing_fields:[]}};
  const html=renderWorkbench({products:[p]},{});
  assert.match(html,/颜色：灰色 \/ 套餐：单个装/);
  assert.match(html,/更改销售规格/);
});
