// Image-space OCR regions. All boxes use top-left origin, [0,1] coordinates.
// These are suggestions from an OCR engine, never verified overlays.
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
export function normalizeTextRegions(input,limit=80){
  if(!Array.isArray(input))return [];
  return input.slice(0,500).flatMap(item=>{
    if(!item||typeof item.text!=='string')return [];
    const text=item.text.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,300);
    const x=Number(item.x),y=Number(item.y),w=Number(item.width),h=Number(item.height);
    if(!text||![x,y,w,h].every(Number.isFinite)||w<=0||h<=0||x<0||y<0||x>=1||y>=1)return [];
    if(w>1.0001||h>1.0001||x+w>1.001||y+h>1.001)return [];
    const confidence=Number(item.confidence);
    return [{text,x:clamp(x,0,1),y:clamp(y,0,1),
      width:clamp(w,0,1-x),height:clamp(h,0,1-y),
      ...(Number.isFinite(confidence)?{confidence:clamp(confidence,0,1)}:{})}];
  }).slice(0,limit);
}

// Tesseract TSV emits word-level boxes. Merge words on the same visual line.
// Do not infer boxes from free-form OCR text.
export function parseTesseractTsv(tsv){
  if(typeof tsv!=='string'||!tsv.trim())return {text:'',regions:[]};
  const rows=tsv.split(/\r?\n/),header=rows.shift()?.split('\t')||[];
  const idx=Object.fromEntries(['level','page_num','block_num','par_num','line_num','left','top','width','height','conf','text'].map(k=>[k,header.indexOf(k)]));
  if(Object.values(idx).some(i=>i<0))throw new Error('Tesseract TSV 缺少必需的 OCR 坐标列。');
  const groups=new Map();
  let pageWidth=0,pageHeight=0;
  for(const line of rows.slice(0,10000)){
    const cells=line.split('\t'),level=Number(cells[idx.level]);
    if(level===1&&!pageWidth){pageWidth=Number(cells[idx.width]);pageHeight=Number(cells[idx.height]);}
    if(level!==5)continue;
    const text=cells.slice(idx.text).join('\t').trim();
    const left=Number(cells[idx.left]),top=Number(cells[idx.top]),width=Number(cells[idx.width]),height=Number(cells[idx.height]),conf=Number(cells[idx.conf]);
    if(!text||!Number.isFinite(conf)||conf<0||![left,top,width,height].every(Number.isFinite)||width<=0||height<=0||left<0||top<0)continue;
    const key=[cells[idx.page_num],cells[idx.block_num],cells[idx.par_num],cells[idx.line_num]].join(':');
    const group=groups.get(key)||{parts:[],left,top,right:left+width,bottom:top+height,confidence:[],page:cells[idx.page_num]};
    group.parts.push(text);group.left=Math.min(group.left,left);group.top=Math.min(group.top,top);
    group.right=Math.max(group.right,left+width);group.bottom=Math.max(group.bottom,top+height);group.confidence.push(conf);
    groups.set(key,group);
  }
  if(!pageWidth||!pageHeight||pageWidth>25000||pageHeight>25000)throw new Error('Tesseract 未提供有效的图片像素尺寸，不能生成可信坐标。');
  const raw=[...groups.values()].map(g=>({
    text:g.parts.join(' '),x:g.left/pageWidth,y:g.top/pageHeight,
    width:(g.right-g.left)/pageWidth,height:(g.bottom-g.top)/pageHeight,
    confidence:g.confidence.reduce((a,b)=>a+b,0)/g.confidence.length/100
  }));
  const regions=normalizeTextRegions(raw);
  return {text:raw.map(x=>x.text).join('\n'),regions};
}
