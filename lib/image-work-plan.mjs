import { InputError } from './formats.mjs';

// A deterministic work order based on the exact downloaded image bytes and
// existing OCR evidence. It is NOT a visual inspection or an editing engine.
// All unverified product branding and SKU fitment remain publish blockers.
const mentions = {
  platform_or_shop: /(?:拼多多|多多|淘宝|天猫|京东|抖音|小红书|pinduoduo|yangkeduo|taobao|tmall|jd\.com|ozon|店铺|旗舰店|官方店|客服|二维码|微信|wechat|whatsapp)/iu,
  shipping_or_returns: /(?:包邮|免运费|发货|到货|送达|七天无理由|无理由退|退货|退款|售后|бесплатн\S*\s+доставк|доставк\S*\s+\d+|free\s+shipping|free\s+return)/iu,
};
const shaPattern=/^[a-f0-9]{64}$/;
export function buildImageWorkPlan({id,source_hash,images=[],image_text={records:[]},missing=[],warnings=[]}){
  if(!/^[a-zA-Z0-9-]{1,100}$/.test(id)||!shaPattern.test(source_hash))throw new InputError('图片工作单缺少有效的商品与来源摘要。');
  const ocr=new Map((image_text.records||[]).filter(r=>shaPattern.test(r.image_sha256)).map(r=>[r.image_sha256,r]));
  const items=[];
  for(const image of images.filter(item=>item.role==='source'||item.role==='supplemental')){
    if(!shaPattern.test(image.sha256))throw new InputError('图片工作单中的字节摘要无效。');
    const record=ocr.get(image.sha256),text=[record?.corrected_text,record?.raw_text].filter(Boolean).join('\n');
    const actions=[];
    if(!record)actions.push('recognize_text');
    if(/[\u3400-\u9fff]/u.test(text))actions.push('translate_chinese_to_russian');
    for(const [flag,expression]of Object.entries(mentions))if(expression.test(text))actions.push('remove_or_verify_'+flag);
    if((record?.findings||[]).length)actions.push('resolve_ocr_findings');
    if(image.sku_relevance!=='selected_sku')actions.push('verify_sku_fitment');
    actions.push('check_brand_and_visual_content');
    items.push({
      filename:image.filename,sha256:image.sha256,role:image.role,sku_relevance:image.sku_relevance||'shared_unverified',
      text_recorded:Boolean(record),ocr_method:record?.method||null,ocr_region_count:record?.text_regions?.length||0,
      actions:[...new Set(actions)],status:'needs_visual_review',visual_review_passed:false
    });
  }
  return {
    schema_version:'1.0',kind:'sku-image-work-plan',id,source_hash,
    items,missing:(missing||[]).map(item=>({role:item.role,reason:String(item.reason||'').slice(0,400)})),
    warnings:(warnings||[]).map(item=>String(item).slice(0,400)),
    complete_for_visual_review:items.length>0 && !missing.length && items.every(x=>x.text_recorded),
    publish_ready:false,note:'这是依据原图 SHA-256 与 OCR 生成的待处理工作单，不是图片编辑结果或人工视觉审核。禁止直接作为发布合格证据。'
  };
}
