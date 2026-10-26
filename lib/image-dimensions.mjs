import { InputError } from './formats.mjs';
import { inspectEditedPng } from './image-edit.mjs';

// Dimensions are parsed from verified source bytes, not client claims. JPG/WebP
// headers are parsed only for dimensions; provider still decodes the full image.
export function sourceImageDimensions(bytes,mime){
  if(!Buffer.isBuffer(bytes)||bytes.length<12)throw new InputError('本机原图字节不足，无法核实 AI 遮罩尺寸。');
  let width=0,height=0;
  if(mime==='image/png'){
    const png=inspectEditedPng(bytes);width=png.width;height=png.height;
  }else if(mime==='image/jpeg'){
    if(bytes[0]!==0xff||bytes[1]!==0xd8)throw new InputError('原图不是真实 JPEG。');
    for(let i=2;i+4<bytes.length;){
      if(bytes[i++]!==0xff)break;
      while(bytes[i]===0xff)i++;
      const marker=bytes[i++];
      if(marker===0xd9||marker===0xda)break;
      if(marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;
      if(i+2>bytes.length)break;
      const segmentLength=bytes.readUInt16BE(i);
      if(segmentLength<2||i+segmentLength>bytes.length)break;
      if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){
        if(segmentLength<7)break;
        height=bytes.readUInt16BE(i+3);width=bytes.readUInt16BE(i+5);break;
      }
      i+=segmentLength;
    }
  }else if(mime==='image/webp'){
    if(bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WEBP')
      throw new InputError('原图不是真实 WebP。');
    const type=bytes.toString('ascii',12,16);
    if(type==='VP8X'&&bytes.length>=30){
      width=1+bytes.readUIntLE(24,3);height=1+bytes.readUIntLE(27,3);
    }else if(type==='VP8L'&&bytes.length>=25&&bytes[20]===0x2f){
      width=1+(((bytes[22]&0x3f)<<8)|bytes[21]);
      height=1+(((bytes[24]&0x0f)<<10)|(bytes[23]<<2)|((bytes[22]&0xc0)>>6));
    }else if(type==='VP8 '&&bytes.length>=30&&bytes[23]===0x9d&&bytes[24]===0x01&&bytes[25]===0x2a){
      width=bytes.readUInt16LE(26)&0x3fff;height=bytes.readUInt16LE(28)&0x3fff;
    }
  }
  if(!width||!height||width>4096||height>4096||width*height>12*1024*1024)
    throw new InputError('无法确认原图像素尺寸或尺寸过大，已阻止付费 AI 请求。');
  return {width,height};
}
