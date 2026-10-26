import { collectProductPage } from './collector.mjs';
import { inspectPddPageSkuState, inspectPddSkuDiagnostic } from './sku-state.mjs';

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
  if(!result.variant_groups?.length&&expected){
    try{
      const diagnostics=await scripting.executeScript({target:{tabId},world:'MAIN',func:inspectPddSkuDiagnostic});
      const evidence=diagnostics[0]?.result;
      if(evidence?.goods_id===expected){
        const reasons={
          no_supported_product_state:'页面没有可识别的商品主状态，请确认已登录并展开购买规格弹窗',
          no_supported_sku_data:'商品状态可读取，但没有已识别的 SKU 列表或选项池，需查看真实弹窗',
          present_but_not_parsed:'页面存在 SKU 数据，但当前解析器未识别其格式，请保留采集日志'
        };
        result.warnings=result.warnings||[];
        result.warnings.push('规格结构诊断：'+(reasons[evidence.reason]||'未知状态')+
          '；商品对象 '+evidence.product_candidates+'，SKU 数组 '+evidence.sku_arrays+
          '，SKU 行 '+evidence.sku_rows+'，选项池 '+evidence.option_pools+'。未复制页面私有数据。');
      }
    }catch{/* Diagnostic failure must never block actual DOM capture. */}
  }
  return result;
}
