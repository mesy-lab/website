import { view } from "./hwpForm.js";

// HWP 5 page-relative picture geometry. Anchors are the equipment table's
// paragraph and the receipt date paragraph, as in the supplied school forms.
export function signatureImage(images,info,png) {
  const id=images.length+1;
  const descriptor=Uint8Array.of(33,0,0,0,3,0,112,0,110,0,103,0);
  view(descriptor).setUint16(2,id,true);
  info.splice(id+1,0,[1042,descriptor]);
  view(info[1][1]).setUint32(0,id,true);
  images.push(["BIN"+id.toString(16).toUpperCase().padStart(4,"0")+".png",png]);
  return id;
}

export function signedParagraph(parts,png,id,page=0) {
  const [[,header],[,text]]=parts;
  const head=view(header);
  head.setUint32(0,head.getUint32(0,true)+8,true);
  head.setUint32(4,head.getUint32(4,true)|0x800,true);
  const anchored=new Uint8Array(text.length+16);
  anchored.set([11,0,32,111,115,103,0,0,0,0,0,0,0,0,11,0]);
  anchored.set(text,16);
  parts[1][1]=anchored;
  const [x,y,maxW,maxH]=page ? [51740,75412,6826,3412] : [49677,13313,6750,3374];
  const width=view(png).getUint32(16),height=view(png).getUint32(20);
  const scale=Math.min(maxW/width,maxH/height);
  const w=Math.round(width*scale),h=Math.round(height*scale);
  const control=new Uint8Array(48), shape=new Uint8Array(196), picture=new Uint8Array(91);
  const c=view(control),s=view(shape),p=view(picture);
  c.setUint32(0,0x67736f20,true);
  c.setUint32(4,0x046a6000,true);
  c.setUint32(8,y+(maxH-h)/2,true);
  c.setUint32(12,x+(maxW-w)/2,true);
  c.setUint32(16,w,true);
  c.setUint32(20,h,true);
  c.setUint32(24,300+page,true);
  c.setUint32(36,0x55000000+page,true);
  for (const offset of [0,4]) s.setUint32(offset,0x24706963,true);
  s.setUint16(18,1,true);
  for (const offset of [20,28]) {
    s.setUint32(offset,w,true);
    s.setUint32(offset+4,h,true);
  }
  s.setUint32(36,0x24080000,true);
  s.setUint32(42,w/2,true);
  s.setUint32(46,h/2,true);
  s.setUint16(50,1,true);
  for (const start of [52,100,148]) {
    s.setFloat64(start,1,true);
    s.setFloat64(start+32,1,true);
  }
  for (const offset of [20,28]) p.setUint32(offset,w,true);
  for (const offset of [32,40]) p.setUint32(offset,h,true);
  for (const offset of [52,82]) {
    p.setUint32(offset,width*75,true);
    p.setUint32(offset+4,height*75,true);
  }
  p.setUint16(71,id,true);
  p.setUint32(74,0x35000000+page,true);
  return [...parts,[1095,control],[2124,shape],[3157,picture]];
}
