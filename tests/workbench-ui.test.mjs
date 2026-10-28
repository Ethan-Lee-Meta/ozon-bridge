import test from 'node:test';
import assert from 'node:assert/strict';
import { renderCaptureStatus, renderWorkbench, renderActivity, productLabel, classifyMissingField, renderVariantPicker, renderMultiVariantPicker, combinationsOf, renderImageWorkPlan } from '../public/workbench.js';

const url='https://mobile.yangkeduo.com/goods1.html?ps=EyNivHd4GD';
const capture=(status,message='等待采集')=>({id:'test-job',url,status,message,created_at:'2026-10-21T00:00:00Z',updated_at:'2026-10-21T00:00:00Z'});

test('completed and partial preparation packages remain downloadable from activity',()=>{
  for(const status of ['completed','needs_attention']){
    const html=renderActivity({tasks:[{id:'prep',type:'prepare',product_id:'product-1',status,output:{path:'local.zip'}}]});
    assert.match(html,/data-action="download-source-package" data-id="product-1"/);
  }
  assert.doesNotMatch(renderActivity({tasks:[{id:'prep',type:'prepare',status:'running'}]}),/下载整理后的 ZIP/);
});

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
  assert.match(html,/调整销售规格/);
});

test('all product cards have safe local remove actions and published items are recoverably archived',()=>{
  const product=(id,productNo,status)=>({id,productNo,status,source:{title:'商品 '+id,images:[]},errors:[]});
  const html=renderWorkbench({products:[
    product('new-item',1,'collected'),
    product('reviewed-item',2,'converted'),
    product('published-item',3,'imported'),
    product('unknown-item',4,'unknown')
  ]},{tasks:[]});
  assert.match(html,/data-wf-action="product-delete" data-id="new-item"/);
  assert.match(html,/data-wf-action="product-delete" data-id="reviewed-item"/);
  assert.match(html,/data-wf-action="product-archive" data-id="published-item"/);
  assert.match(html,/data-wf-action="product-archive" data-id="unknown-item"/);
  assert.equal((html.match(/data-wf-action="product-delete"/g)||[]).length,2);
  assert.match(html,/商品 #0001/);
  assert.match(html,/商品 #0004/);
});

test('archived products disappear from active cards and can be restored without dropping local product identity',()=>{
  const product=(id,no,archivedFromWorkbench)=>({
    id,productNo:no,archivedFromWorkbench,status:'imported',source:{title:'已发布商品',images:[]},errors:[]
  });
  const html=renderWorkbench({products:[product('archive-uuid',7,true),product('active-uuid',8,false)]},{tasks:[]});
  assert.match(html,/商品工作区 <span>1<\/span>/);
  assert.match(html,/已移出工作区 · 1 件（可恢复）/);
  assert.match(html,/data-wf-action="product-restore" data-id="archive-uuid"/);
  assert.doesNotMatch(html,/data-wf-action="product-archive" data-id="archive-uuid"/);
  assert.match(html,/商品 #0007/);
  assert.match(html,/商品 #0008/);
});

test('missing server-issued numbers are diagnosed instead of looking like correct product identifiers',()=>{
  const product={id:'abcdefa0-1234-5678',source:{title:'历史商品',images:[]},status:'collected',errors:[]};
  assert.match(productLabel(product),/编号待同步/);
  const html=renderWorkbench({products:[product]},{tasks:[]});
  assert.match(html,/检测到旧版商品没有正式编号/);
  assert.match(html,/重新启动最新版程序/);
  assert.doesNotMatch(html,/商品 abcdefa0/);
});

test('a running workflow task disables deletion of its product card',()=>{
  const product={id:'busy-uuid',productNo:21,source:{title:'正在转换',images:[]},status:'collected',errors:[]};
  const html=renderWorkbench({products:[product]},{tasks:[{id:'x',product_id:'busy-uuid',status:'running',message:'测试中'}]});
  assert.match(html,/任务进行中，暂不可删除/);
  assert.doesNotMatch(html,/data-wf-action="product-delete" data-id="busy-uuid"/);
});

test('multi-select SKU UI supports distinct capacities and editable Ozon values without gift tokens',()=>{
 const product={id:'flask',productNo:22,source:{title:'户外酒壶',variant_groups:[{name:'容量/赠品',values:[{label:'250ml+送漏斗',image:'https://img.pddpic.com/250.jpg'},{label:'500ml+送酒杯'},{label:'1000ml+送礼盒'}]}]}};
 const selections={ '容量/赠品':['250ml+送漏斗','500ml+送酒杯','1000ml+送礼盒'] };
 const html=renderMultiVariantPicker(product,{selected:selections,axis:'volume',axisLabel:'容量'});
 assert.match(html,/data-wf-action="variant-multi-choice"/);
 assert.match(html,/500 ml/);
 assert.match(html,/1000 ml/);
 assert.match(html,/250 ml/);
 assert.match(html,/送礼盒/);
 assert.match(html,/data-wf-variant-include="2"/);
 assert.match(html,/data-wf-rule-notes/);
 assert.match(html,/data-wf-action="variant-multi-save"/);
 const combos=combinationsOf(selections,product.source.variant_groups);
 assert.equal(combos.length,3);
 assert.equal(combos[0][0].value,'250ml+送漏斗');
});
test('multi-dimensional PDD combinations are never automatically confirmed without explicit row checks',()=>{
 const product={id:'flask-two',source:{variant_groups:[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]},{name:'颜色',values:[{label:'黑色'},{label:'银色'}]}]}};
 const html=renderMultiVariantPicker(product,{selected:{容量:['250ml','500ml'],颜色:['黑色','银色']}});
 assert.equal((html.match(/data-wf-variant-include=/g)||[]).length,4);
 assert.doesNotMatch(html,/data-wf-variant-include="0" checked/);
 assert.equal(combinationsOf({容量:['250ml','500ml'],颜色:['黑色','银色']},product.source.variant_groups).length,4);
 assert.equal(combinationsOf({容量:['250ml','500ml'],颜色:[]},product.source.variant_groups).length,0);
});
test('variant source card never offers a publish button and children show their Ozon display dimension',()=>{
 const base={id:'parent',productNo:24,variantSourceOnly:true,status:'converted',source:{title:'酒壶',images:[],variant_groups:[{name:'型号',values:[{label:'250ml'},{label:'500ml'}]}]},draft:{missing_fields:[],images:[]}};
 const child={id:'child',productNo:25,variantParentId:'parent',status:'collected',source:{title:'酒壶',images:[],selected_variant:[{name:'型号',value:'500ml'}],ozon_variant:{axis:'volume',axis_label:'容量',value:'500 ml',family_key:'PDD-A',notes:''}},errors:[]};
 const html=renderWorkbench({products:[base,child]},{});
 assert.match(html,/货源母商品（不发布）/);
 assert.match(html,/Ozon 容量：500 ml/);
 assert.match(html,/添加更多销售规格/);
 assert.doesNotMatch(html,/data-wf-action="variant" data-id="child"/);
 assert.equal((html.match(/data-wf-action="publish"/g)||[]).length,0);
});

test('Ozon variation selector clearly distinguishes heuristic names and live is_aspect attributes',()=>{
 const p={id:'seat-rules',source:{title:'坐垫',variant_groups:[{name:'尺寸',values:[{label:'40 x 40 cm'},{label:'45 x 45 cm'}]}]}};
 const heuristic={evidence:'heuristic',candidates:[{axis:'size',label:'尺寸',name:'尺寸',id:null,is_aspect:false}],note:'候选'};
 const inferred=renderMultiVariantPicker(p,{axis:'size',axisLabel:'尺寸',recommendation:heuristic,selected:{尺寸:['40 x 40 cm']}});
 assert.match(inferred,/尚未通过 Ozon 实时类目属性核验/);
 assert.doesNotMatch(inferred,/data-wf-aspect-id/);
 const live={evidence:'live',category_id:123,type_id:456,candidates:[{id:35,axis:'size',name:'Размер, см',is_aspect:true,dictionary_id:0},{id:25,axis:'color',name:'Цвет',is_aspect:true,dictionary_id:50}]};
 const verified=renderMultiVariantPicker(p,{axis:'size',axisLabel:'尺寸',attributeId:35,recommendation:live,selected:{尺寸:['40 x 40 cm']}});
 assert.match(verified,/is_aspect=true/);
 assert.match(verified,/data-wf-aspect-id/);
 assert.match(verified,/Размер, см · ID 35/);
 assert.doesNotMatch(verified,/材料 · ID/);
 assert.match(verified,/data-wf-action="variant-multi-save"/);
 const prohibited=renderMultiVariantPicker(p,{axis:'volume',axisLabel:'容量',recommendation:live,selected:{尺寸:['40 x 40 cm']}});
 assert.match(prohibited,/不属于该 Ozon 类目的变体属性/);
 assert.match(prohibited,/data-wf-action="variant-multi-save" data-id="seat-rules" disabled/);
});


test('verified multidimensional SKU rows are preselected only when a real row exists',()=>{
  const groups=[{name:'容量',values:[{label:'250ml'},{label:'500ml'}]},{name:'颜色',values:[{label:'银色'},{label:'黑色'}]}];
  const combinations=[{selection:[{name:'容量',value:'250ml'},{name:'颜色',value:'银色'}],source_sku_id:'1'},
    {selection:[{name:'容量',value:'500ml'},{name:'颜色',value:'黑色'}],source_sku_id:'2'}];
  const product={id:'verified',source:{variant_groups:groups,sku_combinations:combinations}};
  const selected={容量:['250ml','500ml'],颜色:['银色','黑色']};
  const html=renderMultiVariantPicker(product,{selected,axis:'volume',axisLabel:'容量'});
  assert.equal((html.match(/data-wf-variant-include=/g)||[]).length,2);
  assert.match(html,/data-wf-variant-include="0" checked/);
  assert.match(html,/data-wf-variant-include="1" checked/);
  assert.equal(combinationsOf(selected,groups,20,combinations).length,2);
  assert.equal(combinationsOf({容量:['250ml'],颜色:['黑色']},groups,20,combinations).length,0);
  assert.doesNotMatch(html,/250ml \+ 黑色/);
});
test('simple colors and dimension labels are derived only from explicitly named groups',()=>{
  const colors={id:'colors',source:{variant_groups:[{name:'颜色',values:[{label:'黑色+礼盒'},{label:'银色'}]}],sku_combinations:[{selection:[{name:'颜色',value:'黑色+礼盒'}]},{selection:[{name:'颜色',value:'银色'}]}]}};
  const rendered=renderMultiVariantPicker(colors,{selected:{颜色:['黑色+礼盒','银色']},axis:'color',axisLabel:'颜色'});
  assert.match(rendered,/data-wf-variant-value="0"[^>]*value="黑色"/);
  assert.match(rendered,/data-wf-variant-value="1"[^>]*value="银色"/);
  assert.doesNotMatch(rendered,/value="黑色\+礼盒"/);
  const size={id:'size',source:{variant_groups:[{name:'尺寸',values:[{label:'40x40 cm+防尘袋'}]}],sku_combinations:[{selection:[{name:'尺寸',value:'40x40 cm+防尘袋'}]}]}};
  const sized=renderMultiVariantPicker(size,{selected:{尺寸:['40x40 cm+防尘袋']},axis:'size',axisLabel:'尺寸'});
  assert.match(sized,/data-wf-variant-value="0"[^>]*value="40×40 cm"/);
});


test('image work list shows remediation without inventing visual approval or rendering unsafe OCR',()=>{
  const plan={source_hash:'a'.repeat(64),missing:[{role:'source',reason:'下载失败'}],items:[{
    sha256:'b'.repeat(64),sku_relevance:'selected_sku',text_recorded:true,
    actions:['translate_chinese_to_russian','check_brand_and_visual_content','<img src=x onerror=alert(1)>']
  }]};
  const html=renderImageWorkPlan(plan);
  assert.match(html,/将中文替换为自然俄语/);
  assert.match(html,/尚未通过最终图片视觉审核/);
  assert.match(html,/下载失败/);
  assert.doesNotMatch(html,/<img src=x onerror/);
  assert.match(html,/&lt;img src=x onerror/);
});
test('workbench offers automated hosting only when owner configured storage, never as publish approval',()=>{
  const p={id:'image-test',productNo:33,status:'converted',source:{title:'商品',images:[]},draft:{missing_fields:[],images:[]},errors:[]};
  const enabled=renderWorkbench({products:[p]},{tasks:[],media:{configured:true}});
  const disabled=renderWorkbench({products:[p]},{tasks:[],media:{configured:false}});
  assert.match(enabled,/data-wf-action="image-plan"/);
  assert.match(enabled,/data-wf-action="pipeline-host"/);
  assert.doesNotMatch(disabled,/data-wf-action="pipeline-host"/);
});


test('image edit action is available only for non-published converted SKU drafts',()=>{
 const base={id:'sku-11',source:{title:'商品',images:[]},draft:{missing_fields:[],images:[]},status:'converted'};
 assert.match(renderWorkbench({products:[base]},{tasks:[]}),/data-wf-action="edit-image"/);
 assert.doesNotMatch(renderWorkbench({products:[{...base,draft:null,status:'collected'}]},{tasks:[]}),/data-wf-action="edit-image"/);
 assert.doesNotMatch(renderWorkbench({products:[{...base,status:'imported'}]},{tasks:[]}),/data-wf-action="edit-image"/);
});


test('card exposes a single primary next step and does not offer publishing an incomplete or unselected draft',()=>{
  const p={id:'flow-1',source:{title:'测试',images:[],variant_groups:[{name:'型号',values:[{label:'大号'},{label:'小号'}]}]},status:'converted',draft:{images:[],missing_fields:['images: 未完成']}};
  let html=renderWorkbench({products:[p]},{});
  let actions=html.match(/<div class="wb-product-actions">(.*?)<\/div>/s)[1];
  assert.equal((actions.match(/button primary/g)||[]).length,1);
  assert.match(actions,/选择销售规格（可多选）/);assert.doesNotMatch(actions,/发布前检查|检查并上架|AI 整理并转换/);
  html=renderWorkbench({products:[{...p,source:{...p.source,selected_variant:[{name:'型号',value:'大号'}]}}]},{});
  actions=html.match(/<div class="wb-product-actions">(.*?)<\/div>/s)[1];
  assert.match(actions,/继续完善 AI 资料/);assert.doesNotMatch(actions,/发布前检查/);
});


test('workbench displays the actual current Ozon selling state even with a legacy pending summary',()=>{
  const p={id:'real-api-sku',productNo:11,status:'imported',source:{title:'Фляга',images:[]},publication:{summary:{stage:'pending_verification'},raw:{statuses:{status:'price_sent',status_name:'Продается',moderate_status:'approved',validation_status:'success',is_created:true},stocks:{has_stock:true},visibility_details:{has_price:true},errors:[]}}};
  assert.match(renderWorkbench({products:[p]},{}),/平台已核验可售/);
  p.publication.raw.statuses.is_created=false;assert.doesNotMatch(renderWorkbench({products:[p]},{}),/平台已核验可售/);
});
