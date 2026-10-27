// User-initiated send path for the PDD Chrome/Edge popup.
// A successful HTTP response is not proof that a product was saved: require
// an explicit product receipt from the local workbench before showing success.
// No tracking tokens or source URL are included in the returned receipt.
export const LOCAL_WORKBENCH='http://127.0.0.1:47831';

const goodsId=url=>{
  try{return new URL(url).searchParams.get('goods_id')||new URL(url).searchParams.get('goodsId')||null;}
  catch{return null;}
};
const getError=value=>typeof value?.error==='string'?value.error:
  typeof value?.error?.message==='string'?value.error.message:
    typeof value?.message==='string'?value.message:'';

export async function sendToWorkbench({
  source,token,task=null,pageUrl='',fetchImpl=fetch,base=LOCAL_WORKBENCH,timeoutMs=15000
}={}){
  if(!source?.url||!source?.title)throw new Error('缺少本次采集的商品资料；请重新采集当前商品页。');
  if(typeof token!=='string'||!token.trim())throw new Error('请先保存本机工作台配对码。');
  const sourceId=goodsId(source.url);
  if(!/^\d{1,30}$/.test(sourceId||''))throw new Error('当前商品缺少有效 goods_id，不能确认发送对象。');
  const pageId=goodsId(pageUrl);
  if(pageId&&pageId!==sourceId)
    throw new Error('当前标签页商品 ID 与采集预览不一致。请在实际商品页重新采集后再发送，避免把旧商品发到工作台。');
  const expectedTaskId=task?.url?goodsId(task.url):null;
  // A tab can outlive its old capture lease. Never attach a *different*
  // PDD goods_id to that task; send it as an independent capture instead.
  const detached=Boolean(task&&expectedTaskId&&expectedTaskId!==sourceId);
  let useTask=Boolean(task&&!detached);
  let recovered=false;
  async function post(){
    const route=useTask?'/api/extension/capture/'+encodeURIComponent(task.id):'/api/capture';
    const body=useTask?{lease:task.lease,source,
      navigation:{requested_url:task.url,page_url:pageUrl||source.url}}:source;
    let response;
    try {
      response=await fetchImpl(base+route,{
        method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token.trim()},
        body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)
      });
    }catch(error){
      if(error?.name==='AbortError'||error?.name==='TimeoutError')
        throw new Error('本机工作台连接超时。请确认服务运行在 127.0.0.1:47831；采集预览仍保存在插件中。');
      if(error instanceof TypeError)
        throw new Error('无法连接本机工作台。请打开 http://127.0.0.1:47831，并核对插件配对码。');
      throw error;
    }
    let value={};
    try{value=await response.json();}catch{}
    if(!response.ok){
      const error=getError(value)||'本机工作台返回 HTTP '+response.status;
      if(response.status===409&&useTask&&/采集任务已过期或已经完成/.test(error))
        return {stale:true};
      if(response.status===401||response.status===403)
        throw new Error('本机服务拒绝了采集请求（HTTP '+response.status+'）。请重新从工作台复制配对码，并检查本机服务是否已更新。');
      throw new Error('工作台未保存商品（HTTP '+response.status+'）：'+String(error).slice(0,230));
    }
    const savedProduct=value?.product;
    const id=useTask?value?.product_id:savedProduct?.id;
    if(typeof id!=='string'||!id.trim()||
        (!useTask&&goodsId(savedProduct.source?.url)!==sourceId))
      throw new Error('工作台返回成功状态，但缺少可核对的商品保存回执；不能认定已发送成功。');
    return {productId:id,productNo:Number.isSafeInteger(savedProduct?.productNo)?savedProduct.productNo:null,
      archived:Boolean(savedProduct?.archivedFromWorkbench),
      duplicate:Boolean(value?.duplicate),updated:Boolean(value?.updated),restored:Boolean(value?.restored)};
  }
  let receipt=await post();
  if(receipt?.stale){
    useTask=false;recovered=true;receipt=await post();
  }
  return {...receipt,goodsId:sourceId,usedTask:useTask,recovered,detached,
    note:detached?'当前标签页绑定了另一件商品的旧任务；已将本次商品独立保存，请在工作台取消不再需要的旧采集任务。':
      recovered?'原自动任务已失效，本次已改为直接采集并收到保存回执。':null};
}
