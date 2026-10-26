// Local, deterministic editor: no remote model, no tracking, no package deps.
// A manual selection never constitutes a visual or physical-brand approval.
const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
export const EDIT_MAX_SIDE=2400;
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
    ctx.fillStyle=operation.color;
    ctx.fillRect(x,y,w,h);
    if(operation.kind==='text'){
      const text=operation.text.trim();
      const lines=text.split(/\n/).filter(Boolean).slice(0,6);
      if(!lines.length)continue;
      const r=parseInt(operation.color.slice(1,3),16),g=parseInt(operation.color.slice(3,5),16),b=parseInt(operation.color.slice(5,7),16);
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
export async function mountImageEditor(element,{src,sourceSha,sourceHash,revision,onSave}){
  if(!element||!/^[a-f0-9]{64}$/.test(sourceSha)||!/^[a-f0-9]{64}$/.test(sourceHash))throw new Error('图片来源摘要无效');
  element.innerHTML='<p class="wb-edit-warning">实际编辑将生成新的 PNG，不会覆盖原图。只能清理广告、平台文字或明确核实的标注；不能把真实有品牌的实物修成“无品牌”或伪造参数。保存后需要重新托管和视觉审核。</p>'+
   '<div class="wb-edit-controls"><label>操作<select data-edit-kind><option value="cover">遮盖选区</option><option value="text">遮盖并替换俄语文字</option></select></label>'+
   '<label>背景颜色<input type="color" data-edit-color value="#ffffff"></label>'+
   '<label class="wb-edit-translation">替换内容<input data-edit-text maxlength="300" placeholder="Введите текст по-русски"></label></div>'+
   '<div class="wb-edit-canvas"><canvas aria-label="商品图片编辑区域：按住鼠标拖选需要处理的矩形"></canvas></div>'+
   '<div class="wb-edit-actions"><button type="button" class="button secondary" data-edit-undo>撤销上一块</button>'+
   '<button type="button" class="button secondary" data-edit-reset>恢复原图</button>'+
   '<button type="button" class="button primary" data-edit-save>保存为待审核成品图</button></div>'+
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
  const status=element.querySelector('[role="status"]'),operations=[];
  let dragStart=null,dragEnd=null,busy=false;
  const redraw=()=>{
    drawImageOperations(ctx,img,operations,canvas.width,canvas.height);
    if(dragStart&&dragEnd){
      ctx.save();ctx.lineWidth=Math.max(2,canvas.width/500);ctx.strokeStyle='#007a49';ctx.setLineDash([10,6]);
      ctx.strokeRect(Math.min(dragStart.x,dragEnd.x),Math.min(dragStart.y,dragEnd.y),
        Math.abs(dragEnd.x-dragStart.x),Math.abs(dragEnd.y-dragStart.y));
      ctx.restore();
    }
    status.textContent='已编辑 '+operations.length+' 个区域 · 输出 '+canvas.width+'×'+canvas.height+' PNG · 未通过视觉审核';
  };
  const coord=event=>{
    const rect=canvas.getBoundingClientRect();
    return {x:clamp((event.clientX-rect.left)*canvas.width/rect.width,0,canvas.width),
      y:clamp((event.clientY-rect.top)*canvas.height/rect.height,0,canvas.height)};
  };
  canvas.addEventListener('pointerdown',event=>{
    if(busy)return;dragStart=coord(event);dragEnd=dragStart;
    canvas.setPointerCapture(event.pointerId);redraw();
  });
  canvas.addEventListener('pointermove',event=>{
    if(!dragStart)return;dragEnd=coord(event);redraw();
  });
  canvas.addEventListener('pointerup',event=>{
    if(!dragStart)return;
    dragEnd=coord(event);
    try{
      const box=normalizeBox(dragStart,dragEnd,canvas.width,canvas.height);
      const kind=element.querySelector('[data-edit-kind]').value,color=element.querySelector('[data-edit-color]').value;
      const text=element.querySelector('[data-edit-text]').value.trim();
      if(kind==='text'&&!text)throw new Error('请先填写实际核对过的俄语替换文字');
      if(operations.length>=30)throw new Error('一张图片最多支持30个选区');
      operations.push({kind,...box,color,...(kind==='text'?{text}:{})});
    }catch(error){status.textContent=error.message;}
    dragStart=null;dragEnd=null;redraw();
  });
  canvas.addEventListener('pointercancel',()=>{dragStart=null;dragEnd=null;redraw();});
  element.querySelector('[data-edit-undo]').addEventListener('click',()=>{operations.pop();redraw();});
  element.querySelector('[data-edit-reset]').addEventListener('click',()=>{operations.length=0;redraw();});
  element.querySelector('[data-edit-save]').addEventListener('click',async()=>{
    if(busy)return;
    if(!operations.length){status.textContent='尚未选择编辑区域，请先在图上拖选。';return;}
    busy=true;const button=element.querySelector('[data-edit-save]');button.disabled=true;
    try{
      // A fresh redraw guarantees the selection rectangle never enters the saved image.
      drawImageOperations(ctx,img,operations,canvas.width,canvas.height);
      const content_base64=canvas.toDataURL('image/png').split(',')[1];
      await onSave({source_hash:sourceHash,source_sha256:sourceSha,revision,
        operations:operations.map(op=>({...op})),content_base64});
      status.textContent='已保存新的本地 PNG；图片仍需重新托管和审核。';
    }catch(error){status.textContent='未保存：'+error.message;}
    finally{busy=false;button.disabled=false;redraw();}
  });
  redraw();
}
