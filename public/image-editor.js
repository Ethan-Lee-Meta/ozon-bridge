import { proposeRussianOverlays, compileApprovedOverlays } from './ocr-russian-suggestions.js';
import { validateRepairPixelBox, repairCanvasRect } from './local-background-repair.js';
import { analyzeImageBoundary, recommendImageProcessing } from './image-routing.js';

// Local, deterministic editor: no remote model, no tracking, no package deps.
// A manual selection never constitutes a visual or physical-brand approval.
const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
export const EDIT_MAX_SIDE=2400;
export function suggestedOcrBoxes(regions,max=30){
  if(!Array.isArray(regions))return [];
  return regions.slice(0,80).flatMap(item=>{
    if(!item||typeof item.text!=='string'||!item.text.trim())return [];
    const {x,y,width,height}=item;
    if(![x,y,width,height].every(Number.isFinite)||x<0||y<0||width<=0||height<=0
       ||x+width>1.000001||y+height>1.000001)return [];
    const x1=clamp(x-0.006,0,1),y1=clamp(y-0.006,0,1);
    const x2=clamp(x+width+0.006,0,1),y2=clamp(y+height+0.006,0,1);
    return [{text:item.text.trim().slice(0,300),x:x1,y:y1,width:x2-x1,height:y2-y1,
      confidence:Number.isFinite(item.confidence)?item.confidence:null}];
  }).slice(0,max);
}
export function editedCanvasDimensions(width,height){
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw new Error('图片尺寸无效');
  const ratio=Math.min(1,EDIT_MAX_SIDE/Math.max(width,height),Math.sqrt(12*1024*1024/(width*height)));
  return {width:Math.max(1,Math.round(width*ratio)),height:Math.max(1,Math.round(height*ratio))};
}
export function normalizeBox(a,b,width,height){
  if(!width||!height)throw new Error('图片尺寸无效');
  const x1=clamp(Math.min(a.x,b.x)/width,0,1),y1=clamp(Math.min(a.y,b.y)/height,0,1);
  const x2=clamp(Math.max(a.x,b.x)/width,0,1),y2=clamp(Math.max(a.y,b.y)/height,0,1);
  if(x2-x1<0.004||y2-y1<0.004)throw new Error('选区太小，请拖动较大的文字区域');
  return {x:x1,y:y1,width:x2-x1,height:y2-y1};
}
export function drawImageOperations(ctx,img,operations,width,height){
  ctx.clearRect(0,0,width,height);
  ctx.drawImage(img,0,0,width,height);
  for(const operation of operations){
    const x=operation.x*width,y=operation.y*height,w=operation.width*width,h=operation.height*height;
    if(['repair','repair-text'].includes(operation.kind)){
      repairCanvasRect(ctx,operation,width,height);
    }else{
      ctx.fillStyle=operation.color;
      ctx.fillRect(x,y,w,h);
    }
    if(['text','repair-text'].includes(operation.kind)){
      const text=operation.text.trim();
      const lines=text.split(/\n/).filter(Boolean).slice(0,6);
      if(!lines.length)continue;
      let r=parseInt(operation.color.slice(1,3),16),g=parseInt(operation.color.slice(3,5),16),b=parseInt(operation.color.slice(5,7),16);
      if(operation.kind==='repair-text'){
        const pixel=ctx.getImageData(Math.max(0,Math.floor(x+w/2)),Math.max(0,Math.floor(y+h/2)),1,1).data;
        [r,g,b]=pixel;
      }
      ctx.fillStyle=(r*299+g*587+b*114)/1000>=145?'#111111':'#ffffff';
      ctx.textAlign='center';ctx.textBaseline='middle';
      let size=Math.min(h/(lines.length*1.25),Math.max(10,width*0.08));
      for(;size>7;size-=1){
        ctx.font='600 '+size+'px Arial, sans-serif';
        if(lines.every(line=>ctx.measureText(line).width<=w*0.92))break;
      }
      for(let index=0;index<lines.length;index++){
        ctx.fillText(lines[index],x+w/2,y+h/2+(index-(lines.length-1)/2)*size*1.2,w*0.92);
      }
    }
  }
}
export async function mountImageEditor(element,{src,sourceSha,sourceHash,revision,ocrRegions=[],selectedVariant=[],aiStatus={configured:false},onAiPreview,onAiApply,onSave}){
  if(!element||!/^[a-f0-9]{64}$/.test(sourceSha)||!/^[a-f0-9]{64}$/.test(sourceHash))throw new Error('图片来源摘要无效');
  element.innerHTML='<p class="wb-edit-warning">实际编辑将生成新的 PNG，不会覆盖原图。只能清理广告、平台文字或明确核实的标注；不能把真实有品牌的实物修成“无品牌”或伪造参数。保存后需要重新托管和视觉审核。</p>'+
   '<div class="wb-edit-controls"><label>操作<select data-edit-kind><option value="cover">纯色遮盖</option><option value="text">纯色背景＋俄文</option><option value="repair">修复平滑背景</option><option value="repair-text">修复平滑背景＋俄文</option></select></label>'+
   '<label>背景颜色<input type="color" data-edit-color value="#ffffff"></label>'+
   '<label class="wb-edit-translation">替换内容<input data-edit-text maxlength="300" placeholder="Введите текст по-русски"></label></div>'+
   '<section class="wb-ocr-regions" hidden><p>OCR 定位的文字框（仅建议，须核对区域及俄语内容）：</p><div class="wb-ocr-list"></div><button type="button" class="button secondary" data-edit-apply-region disabled>使用选中的文字框</button></section>'+ 
   '<section class="wb-batch-region-review" hidden><p class="wb-edit-warning">批量建议只使用受限词表和已有 OCR 位置；未核实参数与广告文字不预选。逐项核对俄语，预览不会保存或上架。</p><div class="wb-batch-region-list"></div><div class="wb-edit-actions"><button type="button" class="button secondary" data-batch-preview>生成批量预览（不保存）</button><button type="button" class="button secondary" data-batch-clear>清除批量预览</button></div></section>'+
   '<p class="wb-edit-warning">新功能使用四周原始像素进行局部渐变插值，只适合较小的平滑背景文字；复杂纹理、产品轮廓和实体商标仍需人工审查，不属于 AI 生成式修复。</p>'+ 
   '<section class="wb-routing-guide"><p><strong>先免费还是使用付费 AI？</strong> 基于原图边界像素提供参考，不会调用图像 API，不是修图质量或实物真实性证明。</p>'+
   '<button type="button" class="button secondary" data-route-assess>分析已选区域（免费）</button>'+
   '<div role="note" class="wb-routing-result">确认需要修改的文字区域后，可先免费分析背景复杂程度。</div></section>'+
   '<div class="wb-edit-canvas"><canvas aria-label="商品图片编辑区域：按住鼠标拖选需要处理的矩形"></canvas></div>'+
   '<div class="wb-edit-actions"><button type="button" class="button secondary" data-edit-undo>撤销上一块</button>'+
   '<button type="button" class="button secondary" data-edit-reset>恢复原图</button>'+
   '<button type="button" class="button primary" data-edit-save>保存为待审核成品图</button></div>'+
   '<section class="wb-ai-image-panel"><p class="wb-edit-warning">可选付费 AI 局部修复：整张真实来源图片及透明选区将发送到外部图像服务。可能按次计费，生成的结果必须核对商品外观、品牌、规格及俄语。只有再次确认才保存；不会自动上架。</p>'+
   '<div class="wb-ai-cost-choices"><label>图片模型<select data-ai-model><option value="gpt-image-2.5-flare">Flare（优先速度）</option><option value="gpt-image-2.5-sunburst">Sunburst（优先精细编辑）</option></select></label>'+
   '<label>输出质量<select data-ai-quality><option value="low">低（优先控制费用）</option><option value="medium" selected>中（默认）</option><option value="high">高（可能增加费用）</option><option value="xhigh">极高（高费用风险）</option><option value="max">最高（高费用风险）</option></select></label></div>'+
   '<p class="wb-route-cost-note">API 按输入与输出 Token 等计费，实际金额无法从图片尺寸准确预先计算。建议先本地修复；不同模型及质量要单独授权，费用以服务商账单为准。</p>'+
   '<button class="button secondary" type="button" data-ai-preview '+(aiStatus.configured?'':'disabled')+'>付费生成 AI 修图预览</button>'+
   (aiStatus.configured?'':'<p>尚未配置 OPENAI_API_KEY，按钮保持禁用；不产生费用。</p>')+
   '<div class="wb-ai-output" hidden><p><strong>AI 结果尚未保存：请与上方原图逐项比较。</strong></p><img alt="AI 修图预览，未保存或审核" />'+
   '<div class="wb-ai-checklist"><label><input type="checkbox" data-ai-review>商品外观、颜色、结构与原图一致</label>'+
   '<label><input type="checkbox" data-ai-review>实物品牌、型号、尺寸、包装和配件没有被误改</label>'+
   '<label><input type="checkbox" data-ai-review>俄语文字正确、没有虚假功能或发退货承诺</label></div><div class="wb-edit-actions">'+
   '<button type="button" class="button primary" data-ai-apply disabled>确认保存为待审核成品图</button>'+
   '<button type="button" class="button secondary" data-ai-dismiss>不保存此结果</button></div></div></section>'+
   '<p class="wb-edit-status" role="status">加载已验证的本地图片…</p>';
  const canvas=element.querySelector('canvas'),ctx=canvas.getContext('2d');
  if(!ctx)throw new Error('当前浏览器不支持 Canvas 图片编辑');
  const img=new Image();
  img.src=src;
  await img.decode();
  const dims=editedCanvasDimensions(img.naturalWidth,img.naturalHeight);
  canvas.width=dims.width;canvas.height=dims.height;
  canvas.style.width='100%';
  canvas.style.maxWidth=dims.width+'px';
  const samplingCanvas=document.createElement('canvas');
  samplingCanvas.width=dims.width;samplingCanvas.height=dims.height;
  const originalCtx=samplingCanvas.getContext('2d',{willReadFrequently:true});
  if(originalCtx)originalCtx.drawImage(img,0,0,dims.width,dims.height);
  const status=element.querySelector('[role="status"]'),operations=[],regions=suggestedOcrBoxes(ocrRegions);
  const suggestions=proposeRussianOverlays(regions,{selectedVariant});
  let previewOperations=[];
  let discardAIIfAvailable=()=>{};
  let aiSelectionEpoch=0;
  const routeResult=element.querySelector('.wb-routing-result');
  const invalidateRouting=()=>{routeResult.textContent='选区已有变化；重新点击免费分析才能取得当前建议。';};
  let dragStart=null,dragEnd=null,busy=false,highlighted=null;
  const auto=element.querySelector('.wb-ocr-regions'),regionList=auto.querySelector('.wb-ocr-list'),apply=auto.querySelector('[data-edit-apply-region]');
  const batchSection=element.querySelector('.wb-batch-region-review'),batchList=batchSection.querySelector('.wb-batch-region-list');
  const choices=[];
  // Editing a row after a preview must invalidate that preview. Otherwise a
  // stale image could be saved while the text input shows a different value.
  const invalidateBatchPreview=()=>{
    invalidateRouting();discardAIIfAvailable();
    if(!previewOperations.length)return;
    previewOperations=[];redraw();
    status.textContent='候选文字或选择已改变；旧批量预览已取消，请重新点击“生成批量预览”。';
  };
  element.querySelector('[data-edit-color]').addEventListener('input',invalidateBatchPreview);
  if(suggestions.length){
    batchSection.hidden=false;
    for(const proposal of suggestions){
      const row=document.createElement('div');row.className='wb-batch-region';
      const checkbox=document.createElement('input');checkbox.type='checkbox';
      checkbox.checked=proposal.status==='source_matched'&&typeof regions[proposal.index]?.confidence==='number'&&regions[proposal.index].confidence>=0.75;
      const label=document.createElement('label');label.className='wb-batch-region-source';
      label.append(checkbox,document.createTextNode('OCR：'+proposal.sourceText));
      const hint=document.createElement('p');hint.className='wb-batch-reason';hint.textContent=proposal.reason;
      const mode=document.createElement('select');mode.setAttribute('aria-label','处理方式');
      for(const [value,labelText]of [['text','纯色背景＋俄文'],['cover','纯色遮盖'],['repair-text','局部背景修复＋俄文'],['repair','仅局部背景修复']]){
        const option=document.createElement('option');option.value=value;option.textContent=labelText;mode.append(option);
      }
      mode.value=proposal.mode==='cover'?'cover':'text';
      const translation=document.createElement('input');translation.type='text';
      translation.maxLength=300;translation.value=proposal.candidate;translation.placeholder='输入已核对的俄语文字';
      translation.setAttribute('aria-label','俄语替换文字');
      const toggle=()=>{translation.disabled=['cover','repair'].includes(mode.value);};
      mode.addEventListener('change',()=>{toggle();invalidateBatchPreview();});toggle();
      checkbox.addEventListener('change',invalidateBatchPreview);
      translation.addEventListener('input',invalidateBatchPreview);
      row.append(label,hint,mode,translation);batchList.append(row);
      choices.push({proposal,checkbox,mode,translation});
    }
  }
  element.querySelector('[data-batch-preview]').addEventListener('click',()=>{
    if(busy)return;
    try{
      const color=element.querySelector('[data-edit-color]').value;
      const next=compileApprovedOverlays(suggestions,choices.map(({proposal,checkbox,mode,translation})=>({
        index:proposal.index,selected:checkbox.checked,mode:mode.value,text:translation.value
      })),{color,existing:operations});
      for(const item of next)if(['repair','repair-text'].includes(item.kind))
        validateRepairPixelBox(item,canvas.width,canvas.height);
      invalidateRouting();discardAIIfAvailable();previewOperations=next;
      highlighted=null;apply.disabled=true;redraw();
      status.textContent='批量预览 '+previewOperations.length+' 个区域已生成；请核对遮盖及俄语排版，满意后再点保存。';
    }catch(error){status.textContent='批量预览未更新：'+error.message;}
  });
  element.querySelector('[data-batch-clear]').addEventListener('click',()=>{
    invalidateRouting();discardAIIfAvailable();previewOperations=[];redraw();
    status.textContent='批量预览已清除，未保存任何图片。';
  });
  if(regions.length){
    auto.hidden=false;
    for(const [index,region] of regions.entries()){
      const button=document.createElement('button');
      button.type='button';button.className='wb-ocr-option';
      button.textContent='区域 '+(index+1)+'：'+region.text.slice(0,80);
      button.addEventListener('click',()=>{
        highlighted=region;apply.disabled=false;
        redraw();
        status.textContent='已定位建议框；请看图确认位置，填好俄语后再使用文字框。';
      });
      regionList.append(button);
    }
  }
  function addOperation(box){
    const kind=element.querySelector('[data-edit-kind]').value,color=element.querySelector('[data-edit-color]').value;
    const text=element.querySelector('[data-edit-text]').value.trim();
    if(['text','repair-text'].includes(kind)&&!text)throw new Error('请填写核对过的俄语替换文本，不会自动把中文当俄语。');
    if(['repair','repair-text'].includes(kind))validateRepairPixelBox(box,canvas.width,canvas.height);
    if(operations.length>=30)throw new Error('一张图片最多30个编辑区域');
    if(operations.length+previewOperations.length>=30)throw new Error('一张图片最多30个区域');
    discardAIIfAvailable();
    operations.push({kind,...box,color,...(['text','repair-text'].includes(kind)?{text}:{})});
    invalidateRouting();
    highlighted=null;apply.disabled=true;
  }
  apply.addEventListener('click',()=>{
    if(!highlighted||busy)return;
    try{addOperation({x:highlighted.x,y:highlighted.y,width:highlighted.width,height:highlighted.height});}
    catch(error){status.textContent=error.message;return;}
    redraw();
  });
  const redraw=()=>{
    drawImageOperations(ctx,img,[...operations,...previewOperations],canvas.width,canvas.height);
    if(highlighted){
      ctx.save();ctx.lineWidth=Math.max(2,canvas.width/400);
      ctx.strokeStyle='#f59e0b';ctx.setLineDash([8,5]);
      ctx.strokeRect(highlighted.x*canvas.width,highlighted.y*canvas.height,
        highlighted.width*canvas.width,highlighted.height*canvas.height);ctx.restore();
    }
    if(dragStart&&dragEnd){
      ctx.save();ctx.lineWidth=Math.max(2,canvas.width/500);ctx.strokeStyle='#007a49';ctx.setLineDash([10,6]);
      ctx.strokeRect(Math.min(dragStart.x,dragEnd.x),Math.min(dragStart.y,dragEnd.y),
        Math.abs(dragEnd.x-dragStart.x),Math.abs(dragEnd.y-dragStart.y));
      ctx.restore();
    }
    status.textContent='手工 '+operations.length+' 个、批量预览 '+previewOperations.length+' 个区域 · 输出 '+canvas.width+'×'+canvas.height+' PNG · 未通过视觉审核';
  };
  const coord=event=>{
    const rect=canvas.getBoundingClientRect();
    return {x:clamp((event.clientX-rect.left)*canvas.width/rect.width,0,canvas.width),
      y:clamp((event.clientY-rect.top)*canvas.height/rect.height,0,canvas.height)};
  };
  canvas.addEventListener('pointerdown',event=>{
    if(busy)return;highlighted=null;apply.disabled=true;dragStart=coord(event);dragEnd=dragStart;
    canvas.setPointerCapture(event.pointerId);redraw();
  });
  canvas.addEventListener('pointermove',event=>{
    if(!dragStart)return;dragEnd=coord(event);redraw();
  });
  canvas.addEventListener('pointerup',event=>{
    if(!dragStart)return;
    dragEnd=coord(event);
    try{
      addOperation(normalizeBox(dragStart,dragEnd,canvas.width,canvas.height));
    }catch(error){status.textContent=error.message;}
    dragStart=null;dragEnd=null;redraw();
  });
  canvas.addEventListener('pointercancel',()=>{dragStart=null;dragEnd=null;redraw();});
  element.querySelector('[data-edit-undo]').addEventListener('click',()=>{invalidateRouting();discardAIIfAvailable();if(previewOperations.length)previewOperations.pop();else operations.pop();redraw();});
  element.querySelector('[data-edit-reset]').addEventListener('click',()=>{invalidateRouting();discardAIIfAvailable();operations.length=0;previewOperations=[];highlighted=null;apply.disabled=true;redraw();});
  element.querySelector('[data-route-assess]').addEventListener('click',()=>{
    if(busy)return;
    const selected=[...operations,...previewOperations];
    if(!selected.length){
      routeResult.textContent='尚未选择编辑区域。请先手动拖选、使用 OCR 文字框或生成批量预览。';
      return;
    }
    if(!originalCtx){
      routeResult.textContent='无法读取本机原图像素，不能给出处理建议。';
      return;
    }
    const assessments=selected.slice(0,30).map(box=>analyzeImageBoundary(originalCtx,canvas.width,canvas.height,box));
    const overall=recommendImageProcessing(assessments,{apiConfigured:aiStatus.configured});
    const names={try_local:'优先免费本地修复',compare_local:'先比较免费预览',manual_review:'必须进一步人工检查'};
    const summary=document.createElement('p');
    summary.textContent=(names[overall.route]||'需要检查')+'：'+overall.reason;
    const list=document.createElement('ol');
    for(const [index,item]of assessments.entries()){
      const line=document.createElement('li');
      line.textContent='选区 '+(index+1)+'：'+item.reason+
        (typeof item.variation_score==='number'?'（边界纹理指标 '+item.variation_score+'，不是修复成功率）':'');
      list.append(line);
    }
    routeResult.replaceChildren(summary,list);
    status.textContent='完成本机背景分析，没有发送图片、调用模型或修改编辑选区；如选区中覆盖商品实物仍须人工核对。';
  });
  // Generate an alpha mask from the original pixel geometry; clear alpha only
  // in selected text rectangles. The original verified bytes are sent from the
  // server, never accepted from browser-supplied third-party URLs.
  const makeMask=selected=>{
    const width=img.naturalWidth,height=img.naturalHeight;
    if(width>4096||height>4096||width*height>12*1024*1024)
      throw new Error('原图像素过大，AI 遮罩暂不支持此尺寸；请改用本机修图。');
    const result=document.createElement('canvas');result.width=width;result.height=height;
    const context=result.getContext('2d');
    if(!context)throw new Error('浏览器不能生成带透明通道的 PNG 遮罩。');
    context.fillStyle='#ffffff';context.fillRect(0,0,width,height);
    for(const op of selected){
      const x=Math.floor(op.x*width),y=Math.floor(op.y*height);
      const right=Math.ceil((op.x+op.width)*width),bottom=Math.ceil((op.y+op.height)*height);
      context.clearRect(x,y,right-x,bottom-y);
    }
    const png=result.toDataURL('image/png').split(',')[1];
    if(!png||png.length>5.6*1024*1024)throw new Error('遮罩 PNG 超过4 MB，请减少区域或使用本机模式。');
    return png;
  };
  const modelChoice=element.querySelector('[data-ai-model]'),qualityChoice=element.querySelector('[data-ai-quality]');
  if(['gpt-image-2.5-flare','gpt-image-2.5-sunburst'].includes(aiStatus.model))modelChoice.value=aiStatus.model;
  modelChoice.addEventListener('change',()=>discardAIIfAvailable());
  qualityChoice.addEventListener('change',()=>discardAIIfAvailable());
  const aiPanel=element.querySelector('.wb-ai-output');
  const aiImage=aiPanel.querySelector('img');
  const checks=[...aiPanel.querySelectorAll('[data-ai-review]')],applyAI=aiPanel.querySelector('[data-ai-apply]');
  const toggleSave=()=>{applyAI.disabled=!aiPreviewId||!checks.every(input=>input.checked)||busy;};
  for(const input of checks)input.addEventListener('change',toggleSave);
  let aiPreviewId=null;
  const discardAi=()=>{aiPreviewId=null;aiPanel.hidden=true;aiImage.removeAttribute('src');for(const input of checks)input.checked=false;toggleSave();};
  discardAIIfAvailable=()=>{aiSelectionEpoch++;discardAi();};
  element.querySelector('[data-ai-dismiss]').addEventListener('click',()=>{
    discardAi();status.textContent='已放弃 AI 修图预览；原始图片和草稿没有改变，已发起的 API 调用仍可能计费。';
  });
  element.querySelector('[data-ai-preview]').addEventListener('click',async()=>{
    if(busy||!onAiPreview)return;
    const selected=[...operations,...previewOperations];
    if(!selected.length){status.textContent='请先确认要交给 AI 修复的真实文字选区。';return;}
    if(selected.length>12){status.textContent='每次 AI 修复最多12个选区，请分批处理。';return;}
    // Consent must be a direct click, not a scheduled/background request.
    if(!confirm('将实际商品图片发送到外部 OpenAI 图像 API，模型 '+modelChoice.value+'，质量 '+qualityChoice.value+'。这项 API 可能计费，金额以平台账单为准。结果仅供预览，不自动保存。确认本次付费调用吗？'))return;
    busy=true;const button=element.querySelector('[data-ai-preview]');button.disabled=true;
    discardAi();const requestEpoch=aiSelectionEpoch;status.textContent='正在提交明确授权的 AI 修图请求；结果可能计费，不会自动重试。';
    try{
      const mask_base64=makeMask(selected);
      const result=await onAiPreview({
        source_hash:sourceHash,source_sha256:sourceSha,revision,
        operations:selected.map(({kind,x,y,width,height,text})=>({kind,x,y,width,height,...(text?{text}:{})})),
        model:modelChoice.value,quality:qualityChoice.value,mask_base64,confirm:'PAID_IMAGE_EDIT'
      });
      if(requestEpoch!==aiSelectionEpoch){status.textContent='选区在 AI 请求期间已改变；旧结果不会被误保存。付费请求可能已经计费。';return;}
      aiPreviewId=result.preview_id;
      aiImage.src='data:image/png;base64,'+result.image_base64;
      aiPanel.hidden=false;
      toggleSave();
      status.textContent='AI 修图预览已生成（可能已计费）；尚未保存。'+
        (result.width!==img.naturalWidth||result.height!==img.naturalHeight?' 图像尺寸与原图不同，须重点检查构图和边缘。':'')+
        ' 请比较原图、颜色、尺寸、品牌和文字。';
    }catch(error){status.textContent='AI 修图请求未完成：'+error.message+'；不确定时请先查账单，不要重复提交。';}
    finally{busy=false;button.disabled=false;}
  });
  element.querySelector('[data-ai-apply]').addEventListener('click',async()=>{
    if(busy||!aiPreviewId||!onAiApply||!checks.every(input=>input.checked))return;
    if(!confirm('已检查 AI 结果的实物、品牌、颜色、规格及俄语文字，确认保存为待审核图片？保存后仍需重新托管和正式审核。'))return;
    busy=true;const button=element.querySelector('[data-ai-apply]');button.disabled=true;
    try{
      await onAiApply({preview_id:aiPreviewId,confirm:'SAVE_AI_EDIT'});
      discardAi();status.textContent='已保存 AI 成品，旧视觉审核和托管失效；仍需逐张人工审查。';
    }catch(error){status.textContent='AI 预览保存失败：'+error.message;}
    finally{busy=false;button.disabled=false;}
  });
  element.querySelector('[data-edit-save]').addEventListener('click',async()=>{
    if(busy)return;
    if(!operations.length&&!previewOperations.length){status.textContent='尚未选择编辑区域，请先确认候选区域或在图上拖选。';return;}
    busy=true;const button=element.querySelector('[data-edit-save]');button.disabled=true;
    try{
      // A fresh redraw guarantees the selection rectangle never enters the saved image.
      drawImageOperations(ctx,img,[...operations,...previewOperations],canvas.width,canvas.height);
      const content_base64=canvas.toDataURL('image/png').split(',')[1];
      await onSave({source_hash:sourceHash,source_sha256:sourceSha,revision,
        operations:[...operations,...previewOperations].map(op=>({...op})),content_base64});
      status.textContent='已保存新的本地 PNG；图片仍需重新托管和审核。';
    }catch(error){status.textContent='未保存：'+error.message;}
    finally{busy=false;button.disabled=false;redraw();}
  });
  redraw();
}
