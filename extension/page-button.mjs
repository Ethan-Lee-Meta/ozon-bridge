// This self-contained function is injected in Chrome's isolated world.
// The capture button remains on the PDD tab while a SKU chooser is open:
// no extension-popup focus change is required to capture its options.
export function installInPageSkuButton() {
  const url=new URL(location.href);
  const validHost=['yangkeduo.com','pinduoduo.com','pdd.com'].some(d=>url.hostname===d||url.hostname.endsWith('.'+d));
  if(!validHost||!/(?:^|\/)(?:goods\d*|goods[-_]detail|item|product)(?:\.html?|\/|$)/i.test(url.pathname))throw new Error('请先打开拼多多商品详情页。');
  const key='product-bridge-sku-capture-control';
  const existing=document.getElementById(key);
  if(existing)return {installed:true,already:true};
  const wrapper=document.createElement('div');
  wrapper.id=key;
  wrapper.style.cssText='position:fixed;right:12px;top:90px;z-index:2147483647;display:flex;flex-direction:column;gap:6px;max-width:265px;font:13px/1.5 system-ui,sans-serif;';
  const button=document.createElement('button');
  button.type='button';
  button.textContent='采集当前规格 → 商品桥';
  button.style.cssText='background:#165d3b;color:#fff;border:2px solid #fff;border-radius:9px;padding:10px 14px;box-shadow:0 4px 16px #0006;cursor:pointer;font-weight:700;';
  const message=document.createElement('span');
  message.setAttribute('role','status');
  message.style.cssText='display:none;background:#fff;color:#205034;padding:6px 9px;border-radius:7px;box-shadow:0 3px 12px #0004;overflow-wrap:anywhere;font-size:12px;';
  const close=document.createElement('button');
  close.type='button';close.textContent='×';
  close.title='隐藏商品桥采集按钮';
  close.style.cssText='position:absolute;top:-10px;right:-8px;border:1px solid #999;border-radius:50%;width:21px;height:21px;line-height:17px;background:white;color:#555;cursor:pointer;';
  close.addEventListener('click',()=>wrapper.remove());
  button.addEventListener('click',()=>{
    button.disabled=true;button.textContent='正在读取真实规格…';
    message.style.display='block';message.textContent='读取当前商品与规格选项，不会下单。';
    chrome.runtime.sendMessage({type:'capture-pdd-sku-from-page'},reply=>{
      button.disabled=false;button.textContent='采集当前规格 → 商品桥';
      if(chrome.runtime.lastError){message.textContent='采集失败：浏览器扩展通信异常，请重新加载采集助手。';return;}
      message.textContent=reply?.message||reply?.error||'未收到采集结果，请打开扩展重试。';
      message.style.color=reply?.ok?'#205034':'#a22c2c';
    });
  });
  wrapper.append(button,message,close);
  document.documentElement.append(wrapper);
  return {installed:true,already:false};
}
