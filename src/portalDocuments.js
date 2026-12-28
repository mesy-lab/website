import { zipSync } from "fflate";
import { makeHwp, fileName } from "./equipmentHwp.js";

const bucket="lab-equipment";
const bytes = text => Uint8Array.from(atob(text),c=>c.charCodeAt(0));
export function encodePhoto(data) {
  if (!data) return null;
  let text="";
  for (let i=0;i<data.length;i+=32768) text+=String.fromCharCode(...data.subarray(i,i+32768));
  return btoa(text);
}

export async function documents(client,action,payload={}) {
  if (!client) throw new Error("로그인 상태를 확인하세요.");
  const {data,error}=await client.rpc("lab_documents",{action,payload});
  if (error) {
    if (error.code==="42501") throw new Error("로그인 상태와 처리 권한을 확인하세요.");
    if (["invalid report","invalid item"].includes(error.message))
      throw new Error("보고서의 필수 항목과 금액, 날짜를 확인하세요.");
    if (error.message==="too many uploads") throw new Error("완료되지 않은 업로드가 많습니다. 잠시 후 다시 시도하세요.");
    if (error.code==="P0001") throw new Error("서명이나 승인 상태가 바뀌었거나 파일이 누락되었습니다. 승인함을 새로고침하세요.");
    throw new Error("포털에 연결하지 못했습니다. 다시 로그인한 후 내역을 확인해 주세요.");
  }
  return data;
}

// Re-encode member-supplied images as PNG before embedding them in HWP.
// This also fixes the reviewed photo to the first frame and strips metadata.
async function normalized(blob,photo) {
  const head=new DataView(await blob.slice(0,32).arrayBuffer());
  const w=head.getUint32(16),h=head.getUint32(20);
  if (head.getUint32(0)!==0x89504e47 || head.getUint32(4)!==0x0d0a1a0a ||
      (photo ? w!==1200||h!==900 : w>2048||h>1536||!w||!h)) throw new Error("사진 또는 서명 형식을 확인하세요.");
  const image=await createImageBitmap(blob);
  try {
    const canvas=document.createElement("canvas");
    canvas.width=w;canvas.height=h;
    canvas.getContext("2d").drawImage(image,0,0);
    const out=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    return new Uint8Array(await out.arrayBuffer());
  } finally { image.close(); }
}

export function signatureBytes(image) {
  return normalized(new Blob([bytes(image)],{type:"image/png"}),false);
}

export async function approvalRequest(client,action,data={}) {
  const rpc=(op,input)=>documents(client,op,input);
  const storage=client.storage.from(bucket);
  async function upload(path,value,type) {
    const {error}=await storage.upload(path,value,{contentType:type,cacheControl:"0",upsert:false});
    if (error) throw new Error("파일을 저장하지 못했습니다. 용량과 연결 상태를 확인하고 승인함을 새로고침하세요.");
  }
  async function download(path) {
    const result=await storage.download(path);
    if (result.error) throw new Error("첨부파일을 열 수 없습니다. 로그인 상태를 확인한 후 다시 시도하세요.");
    return result.data;
  }
  if (action==="submit") {
    const items=data.items.map(({id,photo,...item})=>({...item,photo:!!photo}));
    const {id}=await rpc("begin",{common:data.common,items});
    for (const [i,item] of data.items.entries()) {
      if (item.photo) await upload(id+"/photo/"+(i+1),item.photo,"image/png");
    }
    return rpc("submit",{id});
  }
  if (action==="detail") {
    const report=await rpc("detail",data);
    for (const [i,item] of report.items.entries()) {
      item.photo=item.photo?encodePhoto(await normalized(await download(report.id+"/photo/"+(i+1)),true)):null;
    }
    return report;
  }
  if (action==="approve") {
    // Use precisely the immutable request shown in the review UI. The server
    // reserves a fresh batch and checks ownership and completeness at publish.
    const {id,signatureVersion,common,items}=data;
    const ref={id,signatureVersion,confirmed:true};
    const {batch,image}=await rpc("prepare",ref);
    const signature=await signatureBytes(image);
    for (const [i,item] of items.entries()) {
      const file=makeHwp(common,{...item,photo:item.photo?bytes(item.photo):null},signature);
      await upload(id+"/"+batch+"/"+(i+1),file,"application/octet-stream");
    }
    return rpc("approve",{...ref,batch});
  }
  if (action==="download") {
    const {items,batch}=await rpc("download",data);
    const files={};
    for(const [i,item] of items.entries()) {
      const file=await download(data.id+"/"+batch+"/"+(i+1));
      if (items.length===1) return file;
      files[fileName(item,i)]=new Uint8Array(await file.arrayBuffer());
    }
    return new Blob([zipSync(files,{level:0})],{type:"application/zip"});
  }
  return rpc(action,data);
}
