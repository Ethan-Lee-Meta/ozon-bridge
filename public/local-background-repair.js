// Deterministic LOCAL boundary interpolation. Suitable for small text labels on
// smooth backgrounds. This is NOT generative inpainting or proof of visual quality.
export function validateRepairBox(box){
  if(!box||![box.x,box.y,box.width,box.height].every(Number.isFinite)||
      box.width<=0||box.height<=0||box.x<0||box.y<0||box.x+box.width>1||box.y+box.height>1)
    throw new Error('背景修复选区必须位于当前图片内部。');
  // Do not guess substantial product geometry or details from a broad region.
  if(box.width*box.height>0.12||box.width>0.8||box.height>0.6)
    throw new Error('背景修复只允许较小的平滑区域；大面积图片应交给专门修图工具并人工审查。');
  if(box.x<0.002||box.y<0.002||box.x+box.width>0.998||box.y+box.height>0.998)
    throw new Error('背景修复区域需要周围可用的原始边界像素，不能紧贴图片边缘。');
}
export function validateRepairPixelBox(box,canvasWidth,canvasHeight){
  validateRepairBox(box);
  const x0=Math.floor(box.x*canvasWidth),y0=Math.floor(box.y*canvasHeight);
  const x1=Math.ceil((box.x+box.width)*canvasWidth),y1=Math.ceil((box.y+box.height)*canvasHeight);
  if(x0<2||y0<2||x1>canvasWidth-2||y1>canvasHeight-2
    ||x1-x0<2||y1-y0<2||((x1-x0)*(y1-y0)>0.12*canvasWidth*canvasHeight))
    throw new Error('背景修复必须四周至少留出2像素，并保证选区足够小。');
}
export function interpolateRectPixels(image,{x,y,width,height}){
  if(!image||!(image.data instanceof Uint8ClampedArray)||
      !Number.isSafeInteger(image.width)||!Number.isSafeInteger(image.height)
      ||image.width<6||image.height<6||image.data.length!==image.width*image.height*4)
    throw new Error('需要经过浏览器读取的完整 RGBA 像素数据。');
  const x0=Math.floor(x),y0=Math.floor(y),x1=Math.ceil(x+width),y1=Math.ceil(y+height);
  const w=image.width,h=image.height,rw=x1-x0,rh=y1-y0;
  if(x0<2||y0<2||x1>w-2||y1>h-2||rw<2||rh<2||rw*rh>2_000_000)
    throw new Error('修复像素区域过大、过小或过于靠近边缘。');
  const src=new Uint8ClampedArray(image.data);
  const dst=new Uint8ClampedArray(src);
  const pixel=(px,py,channel)=>src[(py*w+px)*4+channel];
  // For a wide, shallow title area, top/bottom colors are more trustworthy.
  // For a narrow, tall region, left/right colors are more trustworthy.
  const horizontalWeight=rh/(rw+rh),verticalWeight=rw/(rw+rh);
  for(let py=y0;py<y1;py++){
    const ty=(py-y0+1)/(rh+1);
    for(let px=x0;px<x1;px++){
      const tx=(px-x0+1)/(rw+1),at=(py*w+px)*4;
      for(let c=0;c<3;c++){
        const across=pixel(x0-1,py,c)*(1-tx)+pixel(x1,py,c)*tx;
        const down=pixel(px,y0-1,c)*(1-ty)+pixel(px,y1,c)*ty;
        dst[at+c]=Math.round(across*horizontalWeight+down*verticalWeight);
      }
      // The repaired area is derived from opaque adjacent image pixels.
      dst[at+3]=255;
    }
  }
  return {data:dst,width:w,height:h};
}
export function repairCanvasRect(ctx,operation,canvasWidth,canvasHeight){
  validateRepairBox(operation);
  if(!ctx||typeof ctx.getImageData!=='function'||typeof ctx.putImageData!=='function')
    throw new Error('当前浏览器不能读取 Canvas 像素进行本地修复。');
  validateRepairPixelBox(operation,canvasWidth,canvasHeight);
  const x0=Math.floor(operation.x*canvasWidth),y0=Math.floor(operation.y*canvasHeight);
  const x1=Math.ceil((operation.x+operation.width)*canvasWidth),y1=Math.ceil((operation.y+operation.height)*canvasHeight);
  // Read only the box plus a 2px sample ring, not the entire 2400px Canvas:
  // this avoids allocating tens of megabytes per OCR region.
  const patch=ctx.getImageData(x0-2,y0-2,x1-x0+4,y1-y0+4);
  const next=interpolateRectPixels(patch,{x:2,y:2,width:x1-x0,height:y1-y0});
  patch.data.set(next.data);
  // Keep undo/reset deterministic: caller redraws from the original every time.
  ctx.putImageData(patch,x0-2,y0-2);
}
