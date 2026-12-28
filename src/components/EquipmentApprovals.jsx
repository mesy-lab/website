import React, { useEffect, useRef, useState } from "react";
import { CheckCircle2, Download, RefreshCw } from "lucide-react";
import { fileName } from "../equipmentHwp.js";

const states = {pending:"승인 대기",approved:"승인 완료",rejected:"반려",withdrawn:"회수"};
const time = value => new Date(value).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",dateStyle:"medium",timeStyle:"short"});
const won = n => Number(n).toLocaleString("ko-KR")+"원";
const errors = {
  400:"입력한 필수 항목, 날짜, 금액과 연락처를 확인하세요.",
  403:"이 요청을 처리할 권한이 없습니다. 로그인 계정을 확인하세요.",
  409:"요청 상태나 서명이 변경됐거나 작성자가 비활성 상태입니다. 목록을 새로고침하세요.",
  413:"사진 용량이 너무 큽니다. 물품을 나누어 요청하세요.",
  415:"물품 사진을 다시 선택해 주세요.",
};

export async function approvalRequest(client,action,data={}) {
  try {
    const session=(await client.auth.getSession()).data.session;
    if (!session) throw new Error();
    const response=await fetch("/api/signatures/equipment/"+action,{
      method:"POST",body:JSON.stringify(data),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(90000),
      headers:{Authorization:"Bearer "+session.access_token,"Content-Type":"application/json"},
    });
    if (!response.ok) throw new Error(errors[response.status]);
    if (action==="download" && response.headers.get("content-type")==="application/octet-stream") return await response.blob();
    return await response.json();
  } catch (e) {
    if (Object.values(errors).includes(e.message)) throw e;
    throw new Error("승인함에 연결하지 못했습니다. 로컬 포털 로그인 상태와 요청 내역을 확인하세요.");
  }
}

export function encodePhoto(bytes) {
  if (!bytes) return null;
  let text="";
  for (let i=0;i<bytes.length;i+=32768) text+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(text);
}

const commonFields = {
  project:"과제명", code:"과제번호", sponsor:"지원기관", start:"연구 시작일", end:"연구 종료일",
  investigator:"연구책임자", manager:"관리책임자", phone:"연락처", reported:"보고일", place:"설치장소",
  room:"호실명", space:"공간코드", unit:"회계단위", fund:"재원", college:"대학", department:"학부(학과)", team:"사용부서",
};
const itemFields = {
  title:"제목",name:"품목",english:"영문명",kind:"구분",model:"규격",amount:"취득금액",acquired:"취득일",
  country:"제조국가",manufacturer:"제조회사",supplier:"공급업체",businessNo:"사업자번호",asset:"자산구분",
  purpose:"용도",route:"취득경로",years:"의무사용기간(년)",exemption:"관세감면",importNo:"수입신고번호",
};
function Values({labels,record}) {
  return <dl>{Object.entries(labels).map(([key,label])=><div key={key}>
    <dt>{label}</dt><dd>{record[key] || "—"}</dd>
  </div>)}</dl>;
}

function Report({report}) {
  const {common,items}=report;
  return <>
    <Values labels={commonFields} record={{...common,manager:common.manager||common.investigator}}/>
    {items.map((item,i)=><section key={i} className="approval-item">
      <h3><span>{i+1}</span>{item.name} · {won(item.amount)}</h3>
      <Values labels={itemFields} record={{...item,title:item.title||item.name+" 구매",amount:won(item.amount)}}/>
      {item.photo?<img src={"data:image/png;base64,"+item.photo} alt={item.name+" 물품사진"}/>:<b>물품사진 미첨부</b>}
    </section>)}
  </>;
}

export default function EquipmentApprovals({client,onEdit,submitted,onCount}) {
  const [rows,setRows]=useState([]);
  const [review,setReview]=useState(false);
  const [detail,setDetail]=useState(null);
  const [busy,setBusy]=useState(true);
  const [message,setMessage]=useState(submitted?"승인을 요청했습니다. 승인 후 여기에서 서명본을 받을 수 있습니다.":"");
  const [error,setError]=useState("");
  const [reason,setReason]=useState("");
  const top=useRef(null);
  useEffect(()=>{
    let active=true;
    approvalRequest(client,"list").then(data=>{
      if (!active) return;
      setRows(data.rows);setReview(data.review);onCount(data.rows.filter(r=>r.status==="pending").length);
    }).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[client,onCount]);
  async function load() {
    const data=await approvalRequest(client,"list");
    setRows(data.rows);setReview(data.review);onCount(data.rows.filter(r=>r.status==="pending").length);
    setDetail(null);
  }
  async function run(task) {
    if (busy) return;
    setBusy(true);setError("");setMessage("");
    try { await task(); }
    catch(e) { setError(e.message); }
    finally { setBusy(false); top.current?.scrollIntoView({block:"start"}); }
  }
  const pending=detail?.status==="pending";
  function decide(action) {
    const {id,signatureVersion,author,count,total,items}=detail;
    const missing=items.filter(item=>!item.photo).length;
    const ask=action==="approve"?
      author+" 님의 보고서 "+count+"부("+won(total)+")에 내 서명을 넣고 작성자에게 제공할까요?"+
        (missing?" 사진 미첨부 "+missing+"건이 포함됩니다.":"")+" 한글 파일에서 서명 이미지를 추출할 수 있습니다.":
      action==="reject"?"입력한 사유와 함께 반려할까요?":"승인 요청을 회수할까요? 회수 후 수정해서 다시 요청할 수 있습니다.";
    if (!window.confirm(ask)) return;
    run(async()=>{
      await approvalRequest(client,action,action==="approve"?{id,signatureVersion,confirmed:true}:action==="reject"?{id,reason}:{id});
      setMessage(action==="approve"?"승인했습니다. 작성자가 서명본을 내려받을 수 있습니다.":action==="reject"?"반려했습니다.":"요청을 회수했습니다.");
      setDetail(null);await load();
    });
  }
  async function download() {
    const blob=await approvalRequest(client,"download",{id:detail.id});
    const link=document.createElement("a");
    link.href=URL.createObjectURL(blob);
    link.download=detail.count===1?fileName(detail.items[0],0):"연구기자재반입보고서_"+detail.common.reported+"_"+detail.count+"건.zip";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
  }
  return <section className="approval" ref={top}>
    <div className="portal-row">
      <h2>{review?"반입보고서 승인함":"내 반입보고서 요청"}</h2>
      <button disabled={busy} onClick={()=>run(load)}><RefreshCw size={15}/>{detail?"목록으로":"새로고침"}</button>
    </div>
    {message && <p role="status">{message}</p>}
    {error && <div role="alert" className="portal-alert">{error}</div>}
    {busy && <p role="status">처리 중입니다…</p>}
    {!detail ? <>
      <p>{review?"작성자와 각 물품의 내역을 확인하고 승인해 주세요.":"승인 전에는 요청을 회수할 수 있습니다. 반려·회수한 서류는 수정 후 다시 요청하세요."}</p>
      {!rows.length && !busy && !error && <p className="approval-empty">아직 접수된 요청이 없습니다.</p>}
      {rows.map(row=><button key={row.id} className="approval-row" disabled={busy} onClick={()=>run(async()=>{
        setReason("");setDetail(await approvalRequest(client,"detail",{id:row.id}));
      })}>
        <span data-status={row.status}>{states[row.status]}</span>
        <span>{row.first}{row.count>1?" 외 "+(row.count-1)+"건":""} · {won(row.total)}
          <small>{row.author} · {row.project} · {time(row.created)}</small>
          {row.reason && <small>반려 사유 · {row.reason}</small>}
        </span>
        <span>{row.status==="approved"?"서명본 받기":"내역 보기"} ›</span>
      </button>)}
    </>:<>
      <p><strong>{detail.author} · {detail.email}</strong><br/>{time(detail.created)} 요청 · {detail.count}부 · {won(detail.total)}</p>
      <div className="portal-row">
        <strong data-status={detail.status}>{states[detail.status]} {detail.at && time(detail.at)}</strong>
        {detail.status==="approved" && <button className="portal-primary" disabled={busy} onClick={()=>run(download)}>
          <Download size={16}/>서명본 다운로드 · {detail.count===1?"HWP":"ZIP"}</button>}
        {!review && pending && <button disabled={busy} onClick={()=>decide("withdraw")}>요청 회수</button>}
        {!review && ["rejected","withdrawn"].includes(detail.status) &&
          <button disabled={busy} onClick={()=>onEdit(detail)}>수정해서 다시 요청</button>}
      </div>
      {detail.reason && <p>반려 사유 · {detail.reason}</p>}
      <Report report={detail}/>
      {review && pending && <div className="approval-decision">
        {!detail.signatureVersion && <p role="alert">내 정보에서 서명을 등록한 뒤 다시 열어주세요.</p>}
        <label>반려 사유 (반려할 때만 필수)
          <textarea value={reason} maxLength={300} disabled={busy} onChange={e=>setReason(e.target.value)}/>
        </label>
        <div className="portal-controls">
          <button disabled={busy||!reason.trim()} onClick={()=>decide("reject")}>반려</button>
          <button className="portal-primary" disabled={busy||!detail.signatureVersion||!!reason.trim()} onClick={()=>decide("approve")}>
            <CheckCircle2 size={16}/>{detail.count}부 승인 및 서명</button>
        </div>
        <small>승인하면 위 내용으로 물품별 한글 파일을 만들고 작성자에게 제공합니다. 반려 사유가 있으면 승인할 수 없습니다.</small>
      </div>}
    </>}
  </section>;
}
