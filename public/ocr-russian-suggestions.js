// Deterministic, offline and deliberately narrow RU suggestions for verified OCR
// boxes. A suggestion is not a translation certificate nor SKU/brand evidence.
// No image is changed until the user explicitly stages a preview and saves it.
const labels = [
  {cn:/^(?:容量|容积|净含量)$/u, ru:'Объём', axis:/^(?:容量|容积|净含量)$/u, type:'quantity'},
  {cn:/^(?:长度|长)$/u, ru:'Длина', axis:/^(?:长度|长)$/u, type:'quantity'},
  {cn:/^(?:宽度|宽)$/u, ru:'Ширина', axis:/^(?:宽度|宽)$/u, type:'quantity'},
  {cn:/^(?:高度|高)$/u, ru:'Высота', axis:/^(?:高度|高)$/u, type:'quantity'},
  {cn:/^(?:重量|净重)$/u, ru:'Вес', axis:/^(?:重量|净重)$/u, type:'quantity'},
  {cn:/^(?:尺寸|尺码)$/u, ru:'Размер', axis:/^(?:尺寸|尺码)$/u, type:'quantity'},
  {cn:/^(?:颜色|颜色分类)$/u, ru:'Цвет', axis:/^(?:颜色|颜色分类)$/u, type:'color'},
  {cn:/^(?:材质|材料)$/u, ru:'Материал', axis:/^(?:材质|材料)$/u, type:'material'}
];
const colors = new Map([
  ['黑色','чёрный'],['白色','белый'],['银色','серебристый'],['灰色','серый'],
  ['红色','красный'],['蓝色','синий'],['绿色','зелёный'],['金色','золотистый']
]);
const materials=new Map([
  ['不锈钢','нержавеющая сталь'],['铝合金','алюминиевый сплав'],['塑料','пластик'],
  ['纯棉','хлопок'],['棉','хлопок']
]);
const units=new Map([['mm','мм'],['cm','см'],['m','м'],['ml','мл'],['l','л'],['kg','кг'],['g','г'],
  ['毫米','мм'],['厘米','см'],['米','м'],['毫升','мл'],['升','л'],['千克','кг'],['克','г']]);
const promotional=/(?:拼多多|淘宝|天猫|京东|旗舰店|官方店|客服|微信|二维码|包邮|免运费|退货|退款|无理由|保修|质保|发货|到货|售后|加微信|私信|领取|赠品|送礼|扫码|联系电话|shop|ozon|wechat|whatsapp|free\s+shipping|free\s+return)/iu;
const formatForMatch=text=>String(text||'').normalize('NFKC').toLowerCase().replace(/[\s:：,，()（）+＋\-_/\\]/g,'').replace(/[×*]/g,'x');
function translateValue(value,type){
  const raw=value.trim().replace(/\s+/g,' ');
  if(type==='color')return colors.get(raw)||null;
  if(type==='material')return materials.get(raw)||null;
  // Strictly only a number/size sequence with explicit metric units.
  if(!/^\d{1,5}(?:[.,]\d{1,3})?(?:\s*[x×*]\s*\d{1,5}(?:[.,]\d{1,3})?){0,2}\s*(?:mm|cm|ml|kg|g|m|l|毫米|厘米|毫升|千克|克|米|升)$/iu.test(raw))return null;
  const m=raw.match(/^(.*?)(mm|cm|ml|kg|g|m|l|毫米|厘米|毫升|千克|克|米|升)$/iu);
  if(!m)return null;
  const u=units.get(m[2].toLowerCase());
  if(!u)return null;
  const number=m[1].trim().replace(/\s*[x×*]\s*/gu,' × ').replace(/(?<=\d),(?=\d)/g,',');
  return number+' '+u;
}
function skuConfirmed(axis,value,selected){
  if(!Array.isArray(selected))return false;
  return selected.some(item=>
    typeof item?.name==='string'&&typeof item?.value==='string'&&axis.test(item.name.trim())&&
    formatForMatch(item.value)===formatForMatch(value)
  );
}
function validBox(region){
  return region&&typeof region.text==='string'&&region.text.trim()&&region.text.length<=300
   &&['x','y','width','height'].every(k=>typeof region[k]==='number'&&Number.isFinite(region[k]))
   &&region.x>=0&&region.y>=0&&region.width>0&&region.height>0
   &&region.x+region.width<=1.000001&&region.y+region.height<=1.000001;
}
export function proposeRussianOverlays(regions,{selectedVariant=[]}={}){
  if(!Array.isArray(regions))return [];
  return regions.slice(0,30).flatMap((region,index)=>{
    if(!validBox(region))return [];
    const sourceText=region.text.trim(),base={index,sourceText,box:{x:region.x,y:region.y,width:region.width,height:region.height},candidate:'',mode:'manual',
      status:'needs_review',reason:'不在受限词表内，需要核对产品和俄语后手动输入。'};
    if(promotional.test(sourceText))return [{...base,mode:'cover',reason:'可能涉及店铺、平台、承诺或广告文字；仅建议核查是否需要遮盖，不能遮盖实物商标。'}];
    const match=sourceText.match(/^(颜色分类|净含量|容量|容积|长度|宽度|高度|重量|净重|尺寸|尺码|颜色|材质|材料|长|宽|高)\s*[:：]?\s*(.+)$/u);
    if(!match)return [base];
    const rule=labels.find(item=>item.cn.test(match[1]));
    if(!rule)return [base];
    const value=match[2].trim();
    const translated=translateValue(value,rule.type);
    if(!translated)return [{...base,reason:'存在不明单位、组合或词表未覆盖的值；不得猜测翻译。'}];
    const corroborated=rule.axis&&skuConfirmed(rule.axis,value,selectedVariant);
    return [{...base,candidate:rule.ru+': '+translated,mode:'text',
      status:corroborated?'source_matched':'needs_review',
      reason:corroborated?'该数值与当前已选 SKU 的同名规格一致；仍需复核原图与俄语。':
      '仅从 OCR 识别到该参数；尚未匹配当前 SKU 的选中规格，需要人工验证。'}];
  });
}


// Compile an explicit, reviewed selection into the exact 0..1 edit operations
// accepted by the existing local PNG editor; this function never edits pixels.
export function compileApprovedOverlays(proposals,approved,{color='#ffffff',existing=[]}={}){
  if(!Array.isArray(proposals)||!Array.isArray(approved)||!Array.isArray(existing))
    throw new Error('编辑建议或确认结果格式无效。');
  if(!/^#[a-f0-9]{6}$/i.test(color))throw new Error('必须选择有效的背景色。');
  const byIndex=new Map(proposals.map(proposal=>[proposal.index,proposal]));
  const ops=[...existing],compiled=[],seen=new Set();
  for(const choice of approved){
    if(!choice?.selected)continue;
    if(seen.has(choice.index))throw new Error('同一文字框不能被重复选择。');
    seen.add(choice.index);
    const proposal=byIndex.get(choice.index);
    if(!proposal||!['text','cover','repair','repair-text'].includes(choice.mode))throw new Error('无法找到原图对应的 OCR 文字框。');
    const box=proposal.box;
    if(!box||![box.x,box.y,box.width,box.height].every(Number.isFinite)
      ||box.x<0||box.y<0||box.width<=0||box.height<=0
      ||box.x+box.width>1.000001||box.y+box.height>1.000001)
      throw new Error('OCR 文字框坐标无效，不能执行批量处理。');
    if(['repair','repair-text'].includes(choice.mode)&&
      (box.width*box.height>0.12||box.width>0.8||box.height>0.6||
       box.x<0.002||box.y<0.002||box.x+box.width>0.998||box.y+box.height>0.998))
      throw new Error('背景修复区域过大或紧贴图片边缘；请使用小范围文字框。');
    const operation={kind:choice.mode,x:box.x,y:box.y,width:box.width,height:box.height,color};
    if(['text','repair-text'].includes(choice.mode)){
      const text=typeof choice.text==='string'?choice.text.trim():'';
      if(!text||text.length>300||/[\u0000-\u001f\u007f]/u.test(text)||/[\u3400-\u9fff]/u.test(text)||!/[\u0400-\u04ff]/u.test(text))
        throw new Error('替换文字必须是已核对的俄语，不能直接使用中文或空值。');
      operation.text=text;
    }
    // Do not double-paint the same or substantially overlapping region.
    for(const other of ops){
      const x=Math.max(0,Math.min(other.x+other.width,operation.x+operation.width)-Math.max(other.x,operation.x));
      const y=Math.max(0,Math.min(other.y+other.height,operation.y+operation.height)-Math.max(other.y,operation.y));
      const overlap=x*y;
      if(overlap>0.2*Math.min(operation.width*operation.height,other.width*other.height))
        throw new Error('选中的文字区域互相重叠，请分开核对。');
    }
    ops.push(operation);compiled.push(operation);
    if(ops.length>30)throw new Error('一张图最多允许30个编辑区域。');
  }
  if(!compiled.length)throw new Error('请先选择并核对至少一个文字区域。');
  return compiled;
}
