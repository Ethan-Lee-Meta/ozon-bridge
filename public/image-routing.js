// Read-only, local assessment of the *original image's* pixels surrounding
// approved OCR/text rectangles. A smooth border is only a heuristic: it does
// NOT prove that the inside is empty of product, logos or critical detail.
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
function solve3(a,b){
  const m=[
    [a[0][0],a[0][1],a[0][2],b[0]],
    [a[1][0],a[1][1],a[1][2],b[1]],
    [a[2][0],a[2][1],a[2][2],b[2]]
  ];
  for(let i=0;i<3;i++){
    let best=i;
    for(let j=i+1;j<3;j++)if(Math.abs(m[j][i])>Math.abs(m[best][i]))best=j;
    if(Math.abs(m[best][i])<1e-9)return null;
    [m[i],m[best]]=[m[best],m[i]];
    const divisor=m[i][i];
    for(let k=i;k<4;k++)m[i][k]/=divisor;
    for(let j=0;j<3;j++)if(j!==i){
      const f=m[j][i];for(let k=i;k<4;k++)m[j][k]-=f*m[i][k];
    }
  }
  return m.map(row=>row[3]);
}
export function analyzeImageBoundary(ctx,canvasWidth,canvasHeight,box){
  if(!ctx||typeof ctx.getImageData!=='function')return {route:'manual_review',reason:'无法读取原图像素，禁止自动判定。'};
  if(!Number.isInteger(canvasWidth)||!Number.isInteger(canvasHeight)||canvasWidth<8||canvasHeight<8
    ||!box||![box.x,box.y,box.width,box.height].every(Number.isFinite)
    ||box.width<=0||box.height<=0||box.x<0||box.y<0
    ||box.x+box.width>1||box.y+box.height>1)
    return {route:'manual_review',reason:'选区或图片尺寸无效，请重新核实。'};
  const x0=Math.floor(box.x*canvasWidth),y0=Math.floor(box.y*canvasHeight);
  const x1=Math.ceil((box.x+box.width)*canvasWidth),y1=Math.ceil((box.y+box.height)*canvasHeight);
  if(x0<3||y0<3||x1>canvasWidth-3||y1>canvasHeight-3||
    x1-x0<3||y1-y0<3||(x1-x0)*(y1-y0)>0.12*canvasWidth*canvasHeight)
    return {route:'manual_review',reason:'文字区域过大、过窄或靠近边缘，局部修复无法可靠取样。'};
  // The sample ring is kept 2px outside the proposed text area. Reading only
  // the ring's enclosing crop bounds avoids copies of the full-sized canvas.
  const cropX=x0-2,cropY=y0-2,cropW=x1-x0+4,cropH=y1-y0+4;
  let image;
  try{image=ctx.getImageData(cropX,cropY,cropW,cropH);}
  catch{return {route:'manual_review',reason:'浏览器无法读取这张原图的背景像素。'};}
  if(!image||!image.data||image.data.length!==cropW*cropH*4)
    return {route:'manual_review',reason:'像素读取不完整，不能进行自动判断。'};
  const values=[],maxPoints=32;
  const sample=(lx,ly)=>{
    const off=(ly*cropW+lx)*4;
    values.push({x:lx/(cropW-1),y:ly/(cropH-1),rgb:[
      image.data[off],image.data[off+1],image.data[off+2]],a:image.data[off+3]});
  };
  const acrossSteps=Math.min(maxPoints,x1-x0+1),downSteps=Math.min(maxPoints,y1-y0+1);
  for(let i=0;i<acrossSteps;i++){
    const lx=2+Math.round((x1-x0-1)*i/Math.max(1,acrossSteps-1));
    sample(lx,1);sample(lx,cropH-2);
  }
  for(let i=0;i<downSteps;i++){
    const ly=2+Math.round((y1-y0-1)*i/Math.max(1,downSteps-1));
    sample(1,ly);sample(cropW-2,ly);
  }
  if(values.length<12)return {route:'manual_review',reason:'边界像素样本不足。'};
  let minAlpha=255,maxAlpha=0;
  for(const value of values){minAlpha=Math.min(minAlpha,value.a);maxAlpha=Math.max(maxAlpha,value.a);}
  if(minAlpha<235||maxAlpha-minAlpha>10)
    return {route:'manual_review',reason:'周围存在透明或半透明内容，不能简单假定背景一致。'};
  const a=Array.from({length:3},()=>[0,0,0]);
  const rhs=Array.from({length:3},()=>[0,0,0]);
  for(const value of values){
    const v=[1,value.x,value.y];
    for(let i=0;i<3;i++){
      for(let j=0;j<3;j++)a[i][j]+=v[i]*v[j];
      for(let c=0;c<3;c++)rhs[c][i]+=v[i]*value.rgb[c];
    }
  }
  const models=rhs.map(rhsValue=>solve3(a,rhsValue));
  if(models.some(m=>!m))return {route:'manual_review',reason:'边界样本不足以建立简单背景模型。'};
  let error=0,changes=0;
  for(const value of values){
    for(let c=0;c<3;c++){
      const m=models[c],expected=m[0]+m[1]*value.x+m[2]*value.y;
      error+=(expected-value.rgb[c])**2;
    }
  }
  const rmse=Math.sqrt(error/(values.length*3));
  // Low residual at the boundary makes local pixel interpolation a reasonable
  // *trial*. It still cannot see obscured object details inside a text box.
  const nearFlat=rmse<=7,uncertain=rmse<=19;
  const route=nearFlat?'try_local':uncertain?'compare_local':'manual_review';
  return {route,variation_score:Math.round(rmse*10)/10,
    reason:nearFlat?'边界像素接近纯色或平滑渐变：建议先用免费本地修复预览，逐图检查隐藏的产品细节。'
      :uncertain?'边界有一定变化：先比较免费本地修复和原图，修复不自然时再考虑人工授权的付费 AI。'
      :'边界包含明显纹理或结构：不建议纯色遮盖；可检查是否需要付费 AI 或人工专业修图。'};
}
export function recommendImageProcessing(results,{apiConfigured=false}={}){
  if(!Array.isArray(results)||results.length===0)return {route:'manual_review',reason:'没有可审查的已确认编辑区域。',paid_api_called:false};
  if(results.some(x=>x.route==='manual_review'))return {
    route:'manual_review',reason:apiConfigured?'复杂或不确定区域须目视检查；确有需要时可手动授权 AI，可能按 Token 计费。':
      '复杂或不确定区域须目视检查；目前未配置付费 AI，可使用本地预览或人工修图。',
    paid_api_called:false};
  if(results.every(x=>x.route==='try_local'))return {
    route:'try_local',reason:'优先尝试免费的本地背景修复。仍须对照原图核实产品、商标和文字。',
    paid_api_called:false};
  return {route:'compare_local',reason:'建议先比较免费本地修复的预览；效果不理想再考虑付费服务。',
    paid_api_called:false};
}
