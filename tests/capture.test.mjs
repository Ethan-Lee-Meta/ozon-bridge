import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSource, sourceHash, isSupportedProductUrl, SourceValidationError } from '../lib/capture.mjs';
import { collectProductPage } from '../extension/collector.mjs';

const source = () => ({ url: 'https://mobile.yangkeduo.com/goods.html?goods_id=1234567890', title: '不锈钢保温杯', description: '页面原始资料', images: ['https://img.pddpic.com/product/one.jpg'], specs: [], price: '¥ 12.80', capturedAt: '2026-10-15T08:00:00Z' });

test('normalizes duplicate images/object specs, preserves raw price and never fabricates variants', () => {
  const normalized = normalizeSource({ ...source(), title: '<b>保温杯</b><script>danger()</script>', images: [...source().images, ...source().images, { src: 'https://img.pddpic.com/product/two.jpg' }], specs: { '材质': '不锈钢', '容量': '500 ml' } });
  assert.equal(normalized.title, '保温杯');
  assert.deepEqual(normalized.images, ['https://img.pddpic.com/product/one.jpg', 'https://img.pddpic.com/product/two.jpg']);
  assert.deepEqual(normalized.specs, ['材质: 不锈钢', '容量: 500 ml']);
  assert.equal(normalized.price, '¥ 12.80');
  for (const absent of ['variants', 'weight', 'stock', 'dimensions']) assert.equal(Object.hasOwn(normalized, absent), false);
});

test('supports ps-only product share links; canonical goods_id removes tracking', () => {
  assert.equal(isSupportedProductUrl('https://mobile.yangkeduo.com/goods.html?ps=sample-share-token'), true);
  assert.equal(normalizeSource({ ...source(), url: 'https://mobile.yangkeduo.com/goods.html?ps=sample-share-token' }).url, 'https://mobile.yangkeduo.com/goods.html?ps=sample-share-token');
  assert.equal(normalizeSource({ ...source(), url: `${source().url}&share_uid=secret&ps=sample#fragment` }).url, source().url);
});

test('refuses malformed, other-site, credential, homepage, login and excessive URLs', () => {
  const urls = ['not a url', 'javascript:alert(1)', 'file:///goods.html', 'https://mobile.yangkeduo.com.evil.com/goods.html', 'https://evil.com/goods.html', 'https://yangkeduo.com/', 'https://mobile.yangkeduo.com/login.html?goods_id=12345', 'https://u:p@mobile.yangkeduo.com/goods.html', 'http://mobile.yangkeduo.com:8080/goods.html', `https://mobile.yangkeduo.com/goods.html?ps=${'a'.repeat(2100)}`];
  for (const url of urls) assert.throws(() => normalizeSource({ ...source(), url }), SourceValidationError, url);
  for (const title of ['', '登录', '安全验证', '商品不存在']) assert.throws(() => normalizeSource({ ...source(), title }), SourceValidationError, title);
  assert.throws(() => normalizeSource(null), SourceValidationError);
  assert.throws(() => normalizeSource([]), SourceValidationError);
});

test('only retains public remote image DNS URLs and safely clips records', () => {
  const forbidden = ['data:image/png;base64,xx', 'file:///photo.jpg', 'http://localhost/a.jpg', 'http://127.0.0.1/a.jpg', 'http://2130706433/a.jpg', 'http://192.168.1.2/a.jpg', 'http://[::1]/a.jpg', 'http://[::ffff:7f00:1]/a.jpg', 'https://printer.local/a.jpg', 'https://device.internal/a.jpg', 'https://u:p@cdn.pddpic.com/a.jpg', 'https://cdn.pddpic.com:8080/a.jpg', `https://cdn.pddpic.com/${'x'.repeat(2100)}`];
  const normalized = normalizeSource({ ...source(), images: [...forbidden, source().images[0]], description: 'x'.repeat(13000), title: 'y'.repeat(350), specs: Array.from({ length: 100 }, (_, i) => `参数${i}:值`) });
  assert.deepEqual(normalized.images, source().images);
  assert.equal(normalized.description.length, 12000);
  assert.equal(normalized.title.length, 300);
  assert.equal(normalized.specs.length, 80);
  assert.ok(normalized.warnings.some(warning => warning.includes('已忽略')));
});

test('semantic hash ignores observation time and warnings; changes with content', () => {
  assert.equal(sourceHash(source()), sourceHash({ ...source(), capturedAt: '2026-10-16T00:00:00Z', warnings: ['changed'] }));
  assert.equal(sourceHash({ ...source(), specs: ['b', 'a'] }), sourceHash({ ...source(), specs: ['a', 'b'] }));
  assert.notEqual(sourceHash(source()), sourceHash({ ...source(), title: '另一个商品' }));
});

test('normalizer deduplicates pddpic CDN/transform variants and rejects video snapshot URLs', () => {
  const original = 'https://img.pddpic.com/mms-material-img/2023-09-27/example.jpeg.a.jpeg?imageMogr2/quality/80';
  const duplicate = 'https://img-3.pddpic.com/mms-material-img/2023-09-27/example.jpeg.a.jpeg?imageMogr2/format/webp/quality/50';
  const otherVersion = 'https://img-3.pddpic.com/mms-material-img/2023-09-27/example.jpeg.a.jpeg?version=2&imageMogr2/quality/50';
  const normalized = normalizeSource({ ...source(), images: [original, duplicate, otherVersion, 'https://video-snapshot.pddpic.com/clip.mp4.crop.highlights.f20.webp', 'https://img.pddpic.com/video/clip.mp4.preview.jpg'] });
  assert.deepEqual(normalized.images, [original, otherVersion]);
});

function element({ text = '', width = 500, height = 500, naturalWidth = 500, naturalHeight = 500, src = '', dataSrc = '', alt = '', className = '', visible = true, parentElement = null } = {}) {
  return { innerText: text, naturalWidth, naturalHeight, currentSrc: src, alt, className, parentElement, childElementCount: 0, _visible: visible, getBoundingClientRect: () => ({ width, height }), getAttribute: name => ({ src, 'data-src': dataSrc })[name] || null };
}

function withPage({ url = source().url, title = '测试商品 - 拼多多', images = [], body = '', jsonLd = [], metadata = {}, titleElements = [], labels = [], buttons = [], skuRoots = [], skuHeadings = [] }, run) {
  const previous = Object.fromEntries(['location', 'document', 'getComputedStyle'].map(name => [name, globalThis[name]]));
  globalThis.location = { href: url };
  globalThis.getComputedStyle = element => ({ display: element._visible ? 'block' : 'none', visibility: 'visible', opacity: '1' });
  globalThis.document = { title, body: { innerText: body }, querySelector: selector => { const name = selector.match(/meta\[property="([^"]+)"/)?.[1]; return metadata[name] ? { content: metadata[name] } : null; }, querySelectorAll: selector => selector === 'img' ? images : selector === 'script[type="application/ld+json"]' ? jsonLd.map(textContent => ({ textContent })) : selector === '.enable-select' ? titleElements : selector === 'span, div, dt, th' ? labels : selector === 'button, [role="button"]' ? buttons : selector.startsWith('[role="dialog"]') ? skuRoots : selector === 'span,div,h2,h3,h4,dt,strong' ? skuHeadings : [] };
  try { return run(); } finally { for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete globalThis[name]; else globalThis[name] = value; } }
}

test('DOM collector reads lazy-loaded product images while excluding tiny, hidden, QR and local images', () => {
  const images = [element({ src: 'https://cdn.pddpic.com/main.jpg' }), element({ src: 'data:image/gif;base64,placeholder', dataSrc: 'https://cdn.pddpic.com/lazy.jpg', naturalWidth: 0, naturalHeight: 0 }), element({ src: 'https://cdn.pddpic.com/pixel.gif', dataSrc: 'https://cdn.pddpic.com/deferred.jpg', naturalWidth: 1, naturalHeight: 1 }), element({ src: 'https://cdn.pddpic.com/tiny.jpg', width: 30, height: 30, naturalWidth: 30, naturalHeight: 30 }), element({ src: 'https://cdn.pddpic.com/qr.jpg', alt: '扫码二维码' }), element({ src: 'https://cdn.pddpic.com/hidden.jpg', visible: false }), element({ src: 'http://127.0.0.1/local.jpg' })];
  const captured = withPage({ images, body: '材质: 不锈钢\n容量: 500 ml' }, collectProductPage);
  assert.deepEqual(captured.images, ['https://cdn.pddpic.com/main.jpg', 'https://cdn.pddpic.com/lazy.jpg', 'https://cdn.pddpic.com/deferred.jpg']);
  assert.deepEqual(captured.specs, ['材质: 不锈钢', '容量: 500 ml']);
  assert.equal(captured.title, '测试商品');
  assert.equal(Object.hasOwn(captured, 'variants'), false);
  assert.ok(captured.warnings.some(warning => warning.includes('懒加载')));
});

test('DOM collector handles malformed JSON-LD and refuses redirected login pages', () => {
  const captured = withPage({ jsonLd: ['malformed', JSON.stringify({ '@type': 'Product', name: '真实商品', image: 'https://cdn.pddpic.com/main.jpg', offers: { price: '9.90', priceCurrency: 'CNY' } })] }, collectProductPage);
  assert.equal(captured.title, '真实商品');
  assert.equal(captured.price, 'CNY 9.90');
  assert.throws(() => withPage({ url: 'https://mobile.yangkeduo.com/login.html', title: '登录' }, collectProductPage), /商品详情页/);
  assert.throws(() => withPage({ title: '登录' }, collectProductPage), /登录或验证/);
});

test('live PDD DOM regression: visible title beats generic SEO, excludes share logo, extracts brand and shipping origin', () => {
  const actualTitle = '良值PS5/Xbox/NS卡带收纳架手柄支架游戏碟光盘Switch卡盒收纳架';
  const brandParent = element({ text: '品牌\nIINE/良值', className: 'iUUH2sOQ' });
  const shippingParent = element({ text: '发货地\n广东省' });
  const reviewParent = element({ text: '评价\n1000+' });
  const captured = withPage({
    title: '拼多多',
    metadata: { 'og:title': '拼多多商城', 'og:description': '拼多多是一家专注于拼团的第三方社交购物平台。', 'og:image': 'https://funimg.pddpic.com/base/share_logo.jpg' },
    titleElements: [element({ text: actualTitle, className: 'tLYIg_Ju enable-select' })],
    labels: [element({ text: '品牌', className: 'rMnkPxwx', parentElement: brandParent }), element({ text: '发货地', parentElement: shippingParent }), element({ text: '评价', parentElement: reviewParent })],
    images: [element({ src: 'https://img.pddpic.com/product/hero.jpg', naturalWidth: 800, naturalHeight: 800, className: 'txzZKbJX' }), element({ src: 'https://img.pddpic.com/product/detail.jpg', naturalWidth: 0, naturalHeight: 0, className: 'pdd-lazy-image' })],
    buttons: [element({ text: '¥50.02' })],
  }, collectProductPage);
  assert.equal(captured.title, actualTitle);
  assert.equal(captured.description, '');
  assert.deepEqual(captured.images, ['https://img.pddpic.com/product/hero.jpg', 'https://img.pddpic.com/product/detail.jpg']);
  assert.deepEqual(captured.specs, ['品牌: IINE/良值', '发货地: 广东省']);
  assert.equal(captured.price, '¥50.02');
  assert.throws(() => withPage({ title: '拼多多', metadata: { 'og:title': '拼多多商城', 'og:image': 'https://funimg.pddpic.com/base/share_logo.jpg' } }, collectProductPage), /真实商品标题/);
  assert.throws(() => normalizeSource({ ...source(), title: '拼多多商城' }), SourceValidationError);
});

test('DOM collector excludes video covers and deduplicates same still across pddpic CDNs', () => {
  const original = 'https://img.pddpic.com/mms-material-img/2023-09-27/example.jpeg.a.jpeg?imageMogr2/quality/80';
  const duplicate = 'https://img-3.pddpic.com/mms-material-img/2023-09-27/example.jpeg.a.jpeg?imageMogr2/quality/50';
  const other = 'https://img.pddpic.com/product/other.jpg';
  const images = [element({ src: original }), element({ src: duplicate }), element({ src: 'https://video-snapshot.pddpic.com/clip.mp4.crop.highlights.f20.webp' }), element({ src: 'https://img.pddpic.com/product/cover.jpg', className: 'live-video-cover' }), element({ src: other })];
  const captured = withPage({ images }, collectProductPage);
  assert.deepEqual(captured.images, [original, other]);
});


test('captured SKU choices are explicit and change source identity, old records keep the old hash',()=>{
  const groups=[
    {name:'颜色',values:[{label:'灰色',image:'https://img.pddpic.com/gray.jpg'},{label:'黑色'}]},
    {name:'尺寸',values:[{label:'40×40 cm'},{label:'45×45 cm'}]},
  ];
  const input={...source(),variant_groups:groups};
  const normalized=normalizeSource(input);
  assert.deepEqual(normalized.variant_groups,groups);
  assert.equal(Object.hasOwn(normalized,'selected_variant'),false);
  const selected=normalizeSource({...input,selected_variant:[{name:'颜色',value:'灰色'},{name:'尺寸',value:'40×40 cm'}]});
  assert.deepEqual(selected.selected_variant,[{name:'颜色',value:'灰色'},{name:'尺寸',value:'40×40 cm'}]);
  assert.notEqual(sourceHash(input),sourceHash(selected));
  assert.equal(sourceHash(source()),sourceHash({...source(),variant_groups:[],selected_variant:[]}));
  assert.throws(()=>normalizeSource({...input,selected_variant:[{name:'颜色',value:'红色'},{name:'尺寸',value:'40×40 cm'}]}),/不属于/);
  assert.throws(()=>normalizeSource({...input,selected_variant:[{name:'颜色',value:'灰色'}]}),/所有规格/);
  assert.throws(()=>normalizeSource({...input,variant_groups:[{name:'颜色',values:[{label:'灰色'},{label:'灰色'}]}]}),/重复/);
  assert.throws(()=>normalizeSource({...input,selected_variant:[{name:'颜色',value:'灰色'},{name:'颜色',value:'黑色'}]}),/不属于/);
});

test('DOM collector extracts SKU chips only inside a visible SKU selector, not ordinary description text',()=>{
  const parent={parentElement:null,querySelectorAll:()=>[]};
  const heading=element({text:'颜色'});heading.parentElement=parent;
  const gray=element({text:'灰色'}), black=element({text:'黑色'});
  gray.contains=()=>false;black.contains=()=>false;
  parent.querySelectorAll=()=>[gray,black];
  const modal=element();
  parent.parentElement=modal;
  modal.contains=node=>node===parent;
  modal.querySelectorAll=()=>[heading];
  const real=withPage({skuRoots:[modal]},collectProductPage);
  assert.deepEqual(real.variant_groups,[{name:'颜色',values:[{label:'灰色'},{label:'黑色'}]}]);
  const absent=withPage({body:'颜色：灰色／黑色\n尺寸：40×40',skuRoots:[]},collectProductPage);
  assert.equal(Object.hasOwn(absent,'variant_groups'),false);
  assert.ok(absent.warnings.some(w=>w.includes('规格选项')));
});


test('real flask regression: sales count is not a capacity option and quantity-pack labels survive',()=>{
  const parent={parentElement:null,querySelectorAll:()=>[]};
  const heading=element({text:'容量'});heading.parentElement=parent;
  const options=['约5斤酒壶送4杯1斗','3件套','已拼6798件','已售1.2万+','500ml'].map(label=>{
    const node=element({text:label});node.contains=()=>false;return node;
  });
  parent.querySelectorAll=()=>options;
  const modal=element();parent.parentElement=modal;
  modal.contains=node=>node===parent;
  modal.querySelectorAll=()=>[heading];
  const collected=withPage({skuRoots:[modal]},collectProductPage);
  assert.deepEqual(collected.variant_groups,[{name:'容量',values:[
    {label:'约5斤酒壶送4杯1斗'},
    {label:'3件套'},
    {label:'500ml'}
  ]}]);
});


test('hashed-class fallback also ignores sales counters without inventing SKU rows',()=>{
  const heading=element({text:'容量'});
  const chips=['已拼6798件','约5斤酒壶送4杯1斗','500ml','3件套'].map(label=>{
    const node=element({text:label});node.contains=()=>false;return node;
  });
  const container={parentElement:null,querySelectorAll:()=>chips};
  heading.parentElement=container;
  const collected=withPage({skuHeadings:[heading]},collectProductPage);
  assert.deepEqual(collected.variant_groups,[{name:'容量',values:[
    {label:'约5斤酒壶送4杯1斗'},
    {label:'500ml'},
    {label:'3件套'}
  ]}]);
  assert.equal(Object.hasOwn(collected,'sku_combinations'),false);
});

test('real snowblower role=button SKU controls retain two groups and exclude scarcity badges',()=>{
  const roots=[];
  const headings=[];
  for(const [name,labels] of [['型号',['21寸扫雪机','家用便携式']],['款式',['10米电源线','20米电源线','50米电源线']]]){
    const heading=element({text:name});
    const nodes=labels.map(label=>{const node=element({text:label+'\n快要抢光'});node.contains=()=>false;node.getAttribute=key=>key==='aria-label'?label:null;return node;});
    const parent={parentElement:null,children:[],querySelectorAll:selector=>selector.includes('[role="button"]')?nodes:[]};
    heading.parentElement=parent;headings.push(heading);roots.push(parent);
  }
  const modal=element();modal.contains=node=>roots.includes(node);modal.querySelectorAll=()=>headings;
  const captured=withPage({skuRoots:[modal]},collectProductPage);
  assert.deepEqual(captured.variant_groups,[
    {name:'型号',values:[{label:'21寸扫雪机'},{label:'家用便携式'}]},
    {name:'款式',values:[{label:'10米电源线'},{label:'20米电源线'},{label:'50米电源线'}]}
  ]);
  assert.equal(captured.sku_combinations,undefined);
});


test('SKU modal headings do not become static product specifications',()=>{
  const model=element({text:'型号'}),material=element({text:'材质'});
  const chooser=element({text:'型号\n21寸扫雪机\n快要抢光\n家用便携式'});
  chooser.querySelectorAll=()=>[element({text:'21寸扫雪机'})];model.parentElement=chooser;
  material.parentElement=element({text:'材质\n铜'});
  const captured=withPage({labels:[model,material]},collectProductPage);
  assert.deepEqual(captured.specs,['材质: 铜']);
});
