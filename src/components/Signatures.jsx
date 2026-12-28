import React, { useEffect, useState } from "react";
import { PenLine } from "lucide-react";

async function signatureRequest(client,action,body,headers={}) {
  const session=(await client?.auth.getSession())?.data?.session;
  if (!session) throw new Error("auth");
  const response=await fetch("/api/signatures/"+action,{
    method:"POST",body,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(35000),
    headers:{Authorization:"Bearer "+session.access_token,...headers},
  });
  if (!response.ok) throw new Error("signature");
  if (action==="use") {
    if (response.headers.get("content-type")!=="image/png") throw new Error("signature");
    return new Uint8Array(await response.arrayBuffer());
  }
  return response.json();
}

async function prepare(file) {
  if (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size>8*1024*1024) throw new Error();
  const bitmap=await createImageBitmap(file);
  try {
    const canvas=document.createElement("canvas");
    const scale=Math.min(1,680/bitmap.width,270/bitmap.height);
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext("2d");
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
    let ink=0;
    for(let i=0;i<pixels.data.length;i+=4) {
      const p=pixels.data;
      if(Math.min(p[i],p[i+1],p[i+2])>240) p[i+3]=0;
      if(p[i+3]>50) ink++;
    }
    if (ink<15) throw new Error();
    ctx.putImageData(pixels,0,0);
    const png=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    if (!png) throw new Error();
    return png;
  } finally { bitmap.close(); }
}

export function SignatureProfile({client,account}) {
  const [mine,setMine]=useState(null);
  const [file,setFile]=useState(null);
  const [preview,setPreview]=useState("");
  const [consent,setConsent]=useState(false);
  const [busy,setBusy]=useState(true);
  const [message,setMessage]=useState("");
  const [failed,setFailed]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let active=true;
    setBusy(true);
    signatureRequest(client,"mine").then(data=>{
      if(active){setMine(data);setFailed(false);}
    }).catch(()=>{if(active)setFailed(true);}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[client,account.id,retry]);
  useEffect(()=>{
    if (!file) {setPreview("");return;}
    const url=URL.createObjectURL(file);
    setPreview(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  async function choose(source) {
    if(!source) return;
    setBusy(true);setConsent(false);setFile(null);setMessage("");
    try { setFile(await prepare(source)); }
    catch { setMessage("이미지를 읽지 못했습니다. 서명이 잘 보이는 8MB 이하 PNG, JPG, WebP를 선택하세요."); }
    finally {setBusy(false);}
  }
  async function update(remove) {
    if (remove && !window.confirm("등록된 내 서명을 삭제할까요? 이미 생성한 문서에는 서명이 남습니다.")) return;
    if (!remove && (!consent || !file)) return;
    setBusy(true);setMessage("");
    try {
      if(remove) await signatureRequest(client,"remove",undefined,{"X-Signature-Confirm":"remove-mine"});
      else await signatureRequest(client,"save",file,{"X-Signature-Consent":"self-and-admin"});
      setFile(null);setConsent(false);
      setMine(null);setRetry(n=>n+1);
      setMessage(remove?"내 서명을 삭제했습니다.":"내 서명을 저장했습니다.");
    } catch {setMessage("서명을 변경하지 못했습니다. 로그인 상태와 파일을 확인하세요.");}
    finally {setBusy(false);}
  }
  const src=preview || (mine && "data:image/png;base64,"+mine.image);
  return <section className="portal-panel sig-profile">
    <div className="portal-row"><h2>내 서명</h2>
      <strong>{busy?"처리 중…":failed?"조회 실패":file?"미리보기":mine?"등록됨":"미등록"}</strong>
    </div>
    <p>물품인수확인서와 연구기자재반입보고서에서 서명자 이름이 일치하면 자동으로 적용됩니다.
      서명은 이 PC에 암호화해 보관되며 본인과 포털 관리자가 사용할 수 있습니다.</p>
    {failed ? <button onClick={()=>setRetry(n=>n+1)}>다시 확인</button> : <>
      {mine && mine.name!==account.name && <p role="alert">계정 이름이 변경되었습니다. 서명을 다시 등록하세요.</p>}
      <div className="sig-upload">
        <div>{src?<img src={src} alt={file?"등록할 서명 미리보기":"등록된 내 서명"}/>:<PenLine size={28}/>}</div>
        <label>{mine?"서명 교체":"서명 파일 선택"} · PNG, JPG, WebP (8MB 이하)
          <input type="file" disabled={busy} accept="image/png,image/jpeg,image/webp" onChange={e=>{
            choose(e.target.files[0]);e.target.value="";
          }}/>
        </label>
      </div>
      {file && <label className="sig-consent"><input type="checkbox" disabled={busy} checked={consent} onChange={e=>setConsent(e.target.checked)}/>
        본인 서명이며, 관리자가 제 이름으로 구매 서류를 작성할 때 이 서명을 사용하는 데 동의합니다.
      </label>}
      <div className="portal-controls">
        {file && <><button disabled={busy||!consent} className="portal-primary" onClick={()=>update(false)}>서명 저장</button>
          <button disabled={busy} onClick={()=>{setFile(null);setConsent(false);}}>취소</button></>}
        {mine && !file && <button disabled={busy} onClick={()=>update(true)}>내 서명 삭제</button>}
      </div>
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}

export function useSignatures(client,account) {
  const [list,setList]=useState(null);
  const [retry,setRetry]=useState(0);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    let active=true;
    setList(null);setFailed(false);
    if (!client) {setList([]);return;}
    signatureRequest(client,"list").then(data=>{if(active)setList(data);})
      .catch(()=>{if(active){setFailed(true);setList([]);}});
    return ()=>{active=false;};
  },[account.id,account.role,account.name,client,retry]);
  return {account,client,list,failed,reload:()=>setRetry(n=>n+1)};
}

export function useSigner(signatures,name,change,kind) {
  const {client,account,list,failed,reload}=signatures;
  const [choice,setChoice]=useState("auto");
  const admin=account.role==="admin";
  const selected=list?.find(r=>r.id===(choice==="auto"?account.id:choice) &&
    (r.id===account.id || admin) && r.name===name.trim());
  const other=selected && selected.id!==account.id;
  const label=kind==="receipt"?"물품 인수자":"연구책임자";
  async function read(count) {
    if (!selected) return null;
    if (other && !window.confirm(selected.name+" ("+selected.email+") 님의 서명을 "+
      (kind==="receipt"?"물품인수확인서 "+count+"쪽":"연구기자재반입보고서 "+count+"부")+
      "에 넣을까요? 서명 사용 기록이 남습니다.")) return false;
    try {
      return await signatureRequest(client,"use",JSON.stringify({
        id:selected.id,name:name.trim(),version:selected.version,kind,count,confirmed:!!other,
      }),{"Content-Type":"application/json"});
    } catch {
      reload();
      throw new Error("서명을 불러올 수 없습니다. 등록 상태와 서명자 이름을 확인한 뒤 다시 시도하세요.");
    }
  }
  const control=<div className="sig-choice">
    <label><span><PenLine size={16}/> {label} 서명</span>
      <select disabled={!list} value={choice} onChange={e=>{
        const id=e.target.value;
        setChoice(id);
        const target=list.find(r=>r.id===id);
        change(target?.name ?? (id==="auto"?account.name:name));
      }}>
        <option value="auto">내 서명 자동 적용</option>
        <option value="">서명 없이 작성</option>
        {admin && list?.filter(r=>r.id!==account.id).map(r=>
          <option value={r.id} key={r.id}>{r.name} · {r.email}</option>)}
      </select>
    </label>
    <div><small>{!list?"서명 확인 중…":failed?"조회 실패 · 서명 없이 작성됩니다.":selected?
      selected.name+" 님의 서명이 "+(kind==="receipt"?"각 쪽":"각 보고서")+"에 들어갑니다.":
      !choice?"서명란을 비워 둡니다.":choice==="auto"&&!list.some(r=>r.id===account.id)?
      "내 정보에서 서명을 등록하면 자동으로 적용됩니다.":"이름이 일치하지 않아 서명란을 비워 둡니다."}</small>
      {list && <button type="button" onClick={reload}>서명 새로고침</button>}
    </div>
  </div>;
  return {control:client ? control : <div className="approval-notice">
    <strong>{label} 서명</strong>
    <small>온라인에서는 서명란이 빈 한글 파일을 만듭니다. 제출 전 {label}의 서명을 받아 주세요.</small>
  </div>,read,loading:!!client&&!list};
}
