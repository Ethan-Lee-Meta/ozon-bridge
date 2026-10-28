// This function must remain self-contained: Chrome serializes it for executeScript.
export function collectProductPage() {
  const text = (value, limit = 12000) => String(value ?? '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, limit);
  const sourceUrl = new URL(location.href);
  const host = sourceUrl.hostname.toLowerCase().replace(/\.$/, '');
  if (!['yangkeduo.com', 'pinduoduo.com', 'pdd.com'].some(domain => host === domain || host.endsWith(`.${domain}`)) || !['https:', 'http:'].includes(sourceUrl.protocol) || sourceUrl.username || sourceUrl.password || (sourceUrl.port && !['80', '443'].includes(sourceUrl.port)) || !/(?:^|\/)(?:goods\d*|goods[-_]detail|item|product)(?:\.html?|\/|$)/i.test(sourceUrl.pathname) || /login|captcha|verify|challenge|passport/i.test(sourceUrl.pathname)) throw new Error('请在拼多多商品详情页中使用采集助手。');
  sourceUrl.hash = '';
  const goodsId = sourceUrl.searchParams.get('goods_id') || sourceUrl.searchParams.get('goodsId');
  if (goodsId && /^\d{1,30}$/.test(goodsId)) { sourceUrl.search = ''; sourceUrl.searchParams.set('goods_id', goodsId); }
  const meta = name => document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content || '';
  const genericTitle = value => /^(?:拼多多(?:商城|购物|官网|APP)?(?:$|[\s，,。|—-])|登录$|请登录$|用户登录$|安全验证$|验证$|页面不存在$|访问异常$|页面已失效$|商品不存在$|商品已下架$)/i.test(text(value, 400));
  const visible = element => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0;
  };
  const pick = selectors => {
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) if (visible(element) && text(element.innerText, 400).length >= 4) return text(element.innerText, 400);
    }
    return '';
  };
  let product = null;
  const findProduct = (value, depth = 0) => {
    if (!value || depth > 5 || typeof value !== 'object') return null;
    if (Array.isArray(value)) return value.slice(0, 30).map(item => findProduct(item, depth + 1)).find(Boolean) || null;
    if ([value['@type']].flat().includes('Product')) return value;
    return findProduct(value['@graph'], depth + 1) || findProduct(value.mainEntity, depth + 1);
  };
  for (const script of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 12)) {
    if ((script.textContent || '').length > 65536) continue;
    try { product = findProduct(JSON.parse(script.textContent)); } catch { /* An unrelated malformed JSON-LD block must not prevent capture. */ }
    if (product) break;
  }
  const visibleTitle = pick(['.enable-select', 'h1', '[class*="goods-name"]', '[class*="goodsName"]', '[class*="goods-title"]', '[class*="goodsTitle"]', '[class*="product-title"]']);
  const title = text([visibleTitle, product?.name, meta('og:title'), document.title.replace(/\s*[-_|–—]?\s*拼多多.*$/, '')].find(value => text(value, 400) && !genericTitle(value)) || '', 300);
  if (!title) throw new Error('页面尚未显示真实商品标题。请手动完成登录或验证、等待商品详情加载后，再重新采集。');
  // PDD often exposes only platform SEO metadata; do not treat it as product copy.
  const genericMetadata = genericTitle(meta('og:title'));
  const description = text([product?.description, ...(genericMetadata ? [] : [meta('description'), meta('og:description')])].find(value => value && !(/拼多多/.test(value) && /平台|拼团|购物|商城|百亿补贴|多实惠/.test(value))) || '');
  const candidates = [];
  const imageKeys = new Set();
  const imageUrl = value => {
    try {
      if (!value || typeof value !== 'string' || value.length > 2048 || /^(?:data|blob|javascript):/i.test(value)) return '';
      const url = new URL(value, location.href);
      const host = url.hostname.toLowerCase().replace(/\.$/, '');
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || !host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example)$/.test(host) || (url.port && !['80', '443'].includes(url.port))) return '';
      url.hash = '';
      return url.href;
    } catch { return ''; }
  };
  const addImage = value => {
    const url = imageUrl(value);
    if (!url) return;
    const parsed = new URL(url);
    if (/video[-_]?snapshot/i.test(parsed.hostname) || /\.(?:mp4|webm|mov)(?:[./]|$)|video[-_]?(?:cover|snapshot)|share[_-]?logo|qrcode|qr[_-]?code|(?:^|[\/_-])(?:avatar|logo|icon)(?:[._/?-]|$)/i.test(parsed.pathname)) return;
    let key = url;
    if (/(?:^|\.)pddpic\.com$/i.test(parsed.hostname)) {
      const essential = [...parsed.searchParams].filter(([name]) => !/^(?:imageMogr\d*|imageView\d*)(?:\/|$)/i.test(name)).sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
      key = `pddpic:${parsed.pathname}?${new URLSearchParams(essential)}`;
    }
    if (!imageKeys.has(key)) { imageKeys.add(key); candidates.push(url); }
  };
  addImage(meta('og:image'));
  for (const item of [product?.image || []].flat().slice(0, 40)) addImage(typeof item === 'string' ? item : item?.url || item?.contentUrl);
  let lazyImages = 0;
  for (const img of [...document.querySelectorAll('img')].slice(0, 500)) {
    if (!visible(img)) continue;
    const rect = img.getBoundingClientRect();
    const lazySource = [img.getAttribute('data-src'), img.getAttribute('data-original'), img.getAttribute('data-lazy-src')].find(value => imageUrl(value));
    const usingLazy = !!lazySource && (!img.naturalWidth || img.naturalWidth <= 32);
    const width = usingLazy ? rect.width : img.naturalWidth || Number(img.getAttribute('width')) || rect.width;
    const height = usingLazy ? rect.height : img.naturalHeight || Number(img.getAttribute('height')) || rect.height;
    if (Math.min(width, height) < 180 || Math.max(width, height) < 280 || width / height > 4.5 || height / width > 8) continue;
    const label = `${img.alt || ''} ${img.className || ''}`;
    if (/二维码|扫码|头像|店铺头像|qrcode|qr-code|avatar|logo|icon|live[-_]?video[-_]?cover|video[-_]?cover/i.test(label)) continue;
    const sources = [usingLazy ? lazySource : null, img.currentSrc, img.getAttribute('src'), lazySource].filter(Boolean);
    const source = sources.find(value => imageUrl(value));
    if (source) { addImage(source); if (usingLazy || !img.naturalWidth) lazyImages++; }
  }
  const specs = [];
  const isSkuControl = node => Boolean(node.closest?.('[role="dialog"], [aria-modal="true"], [class*="sku"], [class*="Sku"]')
    || node.querySelectorAll?.('button, [role="button"]').length);
  const addSpec = value => { const item = text(value, 500); if (item && !specs.includes(item)) specs.push(item); };
  for (const item of [product?.additionalProperty || []].flat().slice(0, 80)) {
    if (item?.name && item?.value !== undefined) addSpec(`${item.name}: ${item.value}`);
  }
  for (const row of [...document.querySelectorAll('tr, [class*="spec-item"], [class*="specItem"], [class*="attribute-item"], [class*="parameter-item"], [class*="parameterItem"]')].slice(0, 150)) {
    if (visible(row) && !isSkuControl(row)) addSpec(row.innerText);
  }
  // Obfuscated PDD classes change frequently. Short label/value parents provide a
  // semantic fallback without collecting review counts or inventing SKU options.
  const parameterLabel = /^(?:品牌|发货地|产地|材质|商品名称|净含量|净重|重量|容量|尺寸|型号|规格|颜色|成分|包装|适用人群|保质期)\s*[:：]?$/;
  for (const label of [...document.querySelectorAll('span, div, dt, th')].slice(0, 5000)) {
    const name = text(label.innerText, 80).replace(/[:：]\s*$/, '').trim();
    if (!parameterLabel.test(name) || !visible(label) || (label.childElementCount || 0) > 1) continue;
    const parent = label.parentElement;
    if (!parent || !visible(parent) || isSkuControl(parent) || parent.closest?.('[class*="review"], [class*="comment"], [id*="review"], [id*="comment"]')) continue;
    const raw = text(parent.innerText, 600);
    if (!raw.startsWith(name) || raw.length > 180 || /评价|评论|追评|买家|回购/.test(raw)) continue;
    const value = raw.slice(name.length).replace(/^[\s:：]+/, '').trim();
    if (value && value.length <= 120 && !parameterLabel.test(value)) addSpec(`${name}: ${value}`);
  }
  if (!specs.length) {
    const visibleText = text(document.body?.innerText || '', 24000);
    for (const line of visibleText.split('\n')) {
      if (/^(?:品牌|材质|尺寸|颜色|规格|产地|型号|净重|重量|成分|适用|容量|包装|商品名称|商品参数)\s*[:：]\s*\S/.test(line.trim()) && line.length <= 500) addSpec(line);
    }
  }
  const offer = [product?.offers || []].flat()[0];
  const buttonPrice = [...document.querySelectorAll('button, [role="button"]')].slice(0, 150).filter(visible).map(button => text(button.innerText, 100)).find(value => /^[¥￥]\s*\d/.test(value));
  const price = text(offer?.price !== undefined ? `${offer.priceCurrency || ''} ${offer.price}` : pick(['[class*="goods-price"]', '[class*="goodsPrice"]', '[class*="price-current"]', '[class*="priceCurrent"]']) || buttonPrice || '', 100);
  // Collect *visible* purchasable option labels from the page's SKU chooser,
  // never from arbitrary page text, reviews or guessed combinations. PDD changes
  // classes often; unsupported dialogs will safely return no options.
  const variant_groups = [];
  const variantTitle = /^(?:颜色|颜色分类|色号|尺寸|尺码|规格|规格型号|款式|型号|套餐|套餐类型|版本|容量|数量|包装|组合|大小|口味|香型|内存|存储容量|净含量|长度|直径)$/;
  // Real PDD flask evidence contained “已拼6798件” inside the capacity picker.
  // This is a sales counter, not a capacity/colour SKU. Only filter anchored
  // count-like UI text so legitimate labels such as “3件套” remain valid.
  const salesCounter = /^(?:已拼|已售|月销|月售|累计已售|累计销量|已有|仅剩|剩余)\s*[\d.,万千百+]+\s*(?:件|人|单|笔|份|个|套|台|箱|瓶|双|组)?(?:起|\+)?$/;
  const roots = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="sku-modal"], [class*="skuModal"], [class*="sku-panel"], [class*="skuPanel"], [class*="sku-selector"], [class*="skuSelector"], [class*="spec-modal"], [class*="specModal"], [class*="spec-panel"], [class*="specPanel"], [class*="goods-spec"], [class*="goodsSpec"], [class*="sku-dialog"], [class*="skuDialog"]')].slice(0, 75).filter(visible);
  for (const root of roots) {
    const headings = [...root.querySelectorAll('span,div,h2,h3,h4,dt,strong')].slice(0, 300);
    for (const heading of headings) {
      if (variant_groups.length >= 8) break;
      if (heading.childElementCount > 1 || !visible(heading)) continue;
      const name = text(heading.innerText, 40).replace(/[:：]$/, '').trim();
      if (!variantTitle.test(name) || variant_groups.some(group => group.name === name)) continue;
      for (let wrapper = heading.parentElement, depth = 0; wrapper && depth < 3; wrapper = wrapper.parentElement, depth++) {
        if (!root.contains(wrapper)) break;
        const controls = [...wrapper.querySelectorAll('button, [role="button"], [role="radio"], [role="option"], [data-sku-id], li')].slice(0, 100);
        // PDD may have a single 'Confirm' button plus plain div/span option
        // chips, so always examine leaf chips instead of requiring zero buttons.
        for (const row of [...(wrapper.children || [])].slice(0, 12)) {
          if (row === heading || row.contains?.(heading) || !row.querySelectorAll) continue;
          controls.push(...[...row.querySelectorAll('span,div')].filter(node => !node.childElementCount).slice(0, 50));
        }
        const values=[], labels=new Set();
        for (const option of controls) {
          if (!visible(option) || option === heading || option.contains(heading)) continue;
          const label = text(option.getAttribute?.('aria-label') || option.innerText || '', 100);
          if (!label || label === name || label.length > 45 || salesCounter.test(label) || /^(?:快要抢光|确定|关闭弹窗|减少数量|增加数量|购买|立即购买|加入购物车|已选|请选择|数量|¥|￥)/.test(label) || /[¥￥]\s*\d/.test(label) || labels.has(label)) continue;
          labels.add(label);
          const imageNode = option.querySelector?.('img');
          const image = imageUrl(imageNode?.currentSrc || imageNode?.getAttribute?.('src') || '');
          values.push({ label, ...(image ? {image} : {}) });
          if (values.length > 36) break;
        }
        if (values.length >= 2 && values.length <= 36) {
          variant_groups.push({ name, values });
          break;
        }
      }
    }
  }
  // Some mobile layouts use completely hashed CSS class names and provide no
  // dialog marker. Only use this fallback for interactive option controls
  // beside a short SKU heading (never treat static parameter text as options).
  if(!variant_groups.length) {
    const headings=[...document.querySelectorAll('span,div,h2,h3,h4,dt,strong')].slice(0,4500);
    for(const heading of headings) {
      if(variant_groups.length>=8)break;
      if((heading.childElementCount||0)>1||!visible(heading))continue;
      const name=text(heading.innerText,40).replace(/[：:]$/, '').trim();
      if(!variantTitle.test(name)||variant_groups.some(g=>g.name===name))continue;
      for(let container=heading.parentElement,depth=0;container&&depth<4;container=container.parentElement,depth++){
        const nodes=[...container.querySelectorAll('button,[role="button"],[role="radio"],[role="option"],[aria-checked],[data-sku-id],[data-spec-id]')].slice(0,75);
        const options=[],seen=new Set();
        for(const node of nodes){
          if(!visible(node)||node===heading||node.contains?.(heading))continue;
          const label=text(node.getAttribute?.('aria-label')||node.innerText||'',100);
          if(!label||label===name||label.length>60||salesCounter.test(label)||/^(?:快要抢光|确定|关闭弹窗|减少数量|增加数量|购买|立即购买|加入购物车|已选|请选择|数量|客服)/.test(label)||/[¥￥]\s*\d/.test(label)||seen.has(label))continue;
          seen.add(label);options.push({label});
        }
        if(options.length>=2&&options.length<=36){variant_groups.push({name,values:options});break;}
      }
    }
  }
  const warnings = ['仅采集已加载的页面内容。建议先手动展开参数并滚动商品详情，再重新采集。', '页面标价不等于最终 SKU 成交价；软件不得凭空推断采购价、库存和包装规格。'];
  if (!variant_groups.length) warnings.push('尚未读取到拼多多真实规格选项。请先在商品页打开“选择规格/立即购买”的规格弹层，再用插件重新采集；不生成虚构的颜色、尺寸或套餐。');
  if (lazyImages) warnings.push('包含页面声明的懒加载图片地址，请在预览中检查能否打开。');
  if (!candidates.length) warnings.push('没有获取到商品图片；页面可能尚未加载或需要登录。');
  if (!title) warnings.push('没有获取到标题，请手动填写。');
  const gateText = text(document.body?.innerText || '', 5000);
  if (/请完成验证|安全验证|滑块验证|请先登录|登录后查看/.test(gateText)) warnings.push('页面可能要求登录或验证，请手动完成后重新采集。');
  return { url: sourceUrl.href, title, description, images: candidates.slice(0, 40), specs: specs.slice(0, 80), ...(variant_groups.length ? {variant_groups} : {}), price, capturedAt: new Date().toISOString(), warnings };
}
