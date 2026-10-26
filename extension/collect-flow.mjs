import { collectProductPage } from './collector.mjs';
import { inspectPddPageSkuState } from './sku-state.mjs';

// The isolated DOM collector works on all supported browsers; the optional
// MAIN-world read can see the storefront's own window.rawData without
// evaluating scripts, fetching private APIs or copying any other page data.
export async function collectWithSkuFallback(tabId,scripting=chrome.scripting) {
  const dom=await scripting.executeScript({target:{tabId},func:collectProductPage});
  const result=dom[0]?.result;
  if(!result?.url)throw new Error('没有获取到当前商品详情页的数据，请确认已完成登录并打开正确商品。');
  let snapshot=null;
  try {
    const state=await scripting.executeScript({target:{tabId},world:'MAIN',func:inspectPddPageSkuState});
    snapshot=state[0]?.result;
  } catch { /* Pages/browser versions with no MAIN state still use DOM capture. */ }
  const expected=new URL(result.url).searchParams.get('goods_id');
  if(snapshot?.goods_id===expected&&Array.isArray(snapshot.variant_groups)&&snapshot.variant_groups.length) {
    result.variant_groups=snapshot.variant_groups;
    if(Array.isArray(snapshot.sku_combinations)&&snapshot.sku_combinations.length)result.sku_combinations=snapshot.sku_combinations;
    result.warnings=(result.warnings||[]).filter(w=>!w.includes('尚未读取到拼多多真实规格选项'));
    result.warnings.push(snapshot.sku_rows
      ? `已从当前商品真实 SKU 列表提取 ${snapshot.variant_groups.length} 组规格（${snapshot.sku_rows} 条组合）。每款实时售价及库存仍需核实。`
      : `已从商品页面公开规格选项读取 ${snapshot.variant_groups.length} 组规格；具体组合能否购买仍需核实。`);
  }
  return result;
}
