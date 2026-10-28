import { requestOzon, OzonApiError } from './ozon.mjs';
export function publicationSummary(item) {
  const status=item.statuses||{}, stocks=item.stocks||{};
  const errors=[...(item.errors||[]),...(status.status_failed?[status.status_failed]:[])];
  const hasStock=typeof stocks.has_stock==='boolean'?stocks.has_stock:null;
  const selling=status.status==='sale'||status.status==='price_sent'&&/^прода[её]тся$/iu.test(String(status.status_name||'').trim())&&status.moderate_status==='approved'&&status.validation_status==='success'&&item.visibility_details?.has_price===true;
  const stage=item.is_archived?'archived':errors.length?'needs_attention':selling&&status.is_created===true&&hasStock===true?'on_sale':status.is_created===true&&hasStock===false?'stock_missing':'pending_verification';
  return {stage,platform_status:status.status||null,moderation_status:status.moderate_status||null,validation_status:status.validation_status||null,has_stock:hasStock,stocks:stocks.stocks||[],errors,product_id:item.id??item.product_id??null,sku:item.sku??null,offer_id:item.offer_id,price:item.price??null,currency_code:item.currency_code??null,checked_at:new Date().toISOString(),note:stage==='on_sale'?'平台明确返回在售、已创建且有库存；请留意后续审核和店铺展示变化。':'尚未取得完整可售证据；导入成功或库存写入成功不等于商品可售。'};
}
export async function getPublication(credentials,offerId,options={}) {
  if(typeof offerId!=='string'||!offerId.trim())throw new OzonApiError('缺少卖家货号。',{code:'INVALID_REQUEST'});
  const response=await requestOzon('/v3/product/info/list',{offer_id:[offerId]},credentials,options);
  const items=response.items??response.result?.items;
  if(!Array.isArray(items))throw new OzonApiError('商品状态响应格式未识别；请在卖家后台核对。',{code:'INVALID_RESPONSE'});
  const item=items.find(i=>i.offer_id===offerId);
  if(!item)throw new OzonApiError('平台没有返回该货号的商品；请先核对导入任务。',{code:'INVALID_RESPONSE'});
  return {summary:publicationSummary(item),raw:item};
}
export async function updateStock(credentials,{offer_id,warehouse_id,stock},options={}) {
  if(typeof offer_id!=='string'||!offer_id||!Number.isSafeInteger(warehouse_id)||warehouse_id<=0||!Number.isSafeInteger(stock)||stock<0)throw new OzonApiError('库存需真实仓库 ID 和非负整数库存。',{code:'INVALID_REQUEST'});
  const response=await requestOzon('/v2/products/stocks',{stocks:[{offer_id,warehouse_id,stock}]},credentials,options);
  const entry=response.result?.find?.(i=>i.offer_id===offer_id && String(i.warehouse_id)===String(warehouse_id));
  if(!entry||typeof entry.updated!=='boolean')throw new OzonApiError('库存请求结果不明确，请核对卖家后台后处理。',{code:'REQUEST_OUTCOME_UNKNOWN',ambiguous:true});
  return {updated:entry.updated,errors:entry.errors||[],warehouse_id,stock,offer_id,checked_at:new Date().toISOString()};
}
