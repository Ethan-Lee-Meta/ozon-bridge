import { sendToWorkbench } from './send-flow.mjs';

// Owned by the service worker: closing the toolbar popup must not cancel POST
// or discard its receipt. All three capture entry points use this same path.
export function createDelivery({storage,tabs,send=sendToWorkbench}) {
  const pending=new Map();
  return function deliver({source,token,tabId}) {
    const key=String(tabId);
    if(pending.has(key))return Promise.reject(new Error('该标签页正在发送，请等待保存回执。'));
    const operation=(async()=>{
      const taskKey=`capture-${tabId}`;
      const saved=await storage.get(['pairToken',taskKey]);
      const pairToken=typeof token==='string'?token.trim():saved.pairToken;
      const page=await tabs.get(tabId);
      const task=saved[taskKey];
      let goodsId=null;
      try{goodsId=new URL(source?.url).searchParams.get('goods_id');}catch{}
      await storage.set({draft:source,lastSendStatus:{status:'sending',goodsId,savedAt:new Date().toISOString()}});
      try {
        const receipt=await send({source,token:pairToken,task,pageUrl:page.url});
        const savedAt=new Date().toISOString();
        await storage.set({pairToken,draft:source,
          lastSendReceipt:{...receipt,savedAt},
          lastSendStatus:{...receipt,status:'saved',savedAt}});
        if(task&&(receipt.usedTask||receipt.recovered))await storage.remove(taskKey);
        return receipt;
      } catch(error) {
        await storage.set({lastSendStatus:{status:'failed',goodsId,savedAt:new Date().toISOString(),message:String(error?.message||error).slice(0,360)}});
        throw error;
      }
    })();
    pending.set(key,operation);
    return operation.finally(()=>pending.delete(key));
  };
}
