import React, { useState } from "react";
import { Sparkles } from "lucide-react";
import { reviewProblem, reviewRows } from "../receiptReview.js";
import { receiptRequest } from "../readStatement.js";

export default function GeminiReview({client, rows, busy, setBusy, onAccept}) {
  const [open,setOpen]=useState(false);
  const [checked,setChecked]=useState(false);
  const [message,setMessage]=useState("");
  const [suggestions,setSuggestions]=useState(null);
  const items=reviewRows(rows);
  const problem=reviewProblem(items);
  async function requestReview() {
    if (!checked || problem || busy) return;
    setChecked(false);
    setBusy(true);
    setMessage("");
    try {
      const data=await receiptRequest(client,"ai",items);
      if (data.rows?.length!==items.length) throw new Error();
      setSuggestions(data.rows.map((r,i)=>({...r,accept:true,
        changed:r.name!==items[i].name || r.quantity!==items[i].quantity})));
    } catch (error) {
      const reason={
        "422":"품목에 연락처나 식별번호가 있는지 확인하세요.",
        "429":"Gemini 무료 사용 한도에 도달했습니다.",
        "409":"다른 명세서를 처리하고 있습니다.",
      }[error.message] || "Gemini 검토를 완료하지 못했습니다.";
      setMessage(reason+" 이 PC에서 읽은 결과를 그대로 사용할 수 있습니다.");
    } finally { setBusy(false); }
  }
  if (!open) return <div className="portal-row">
    <button type="button" disabled={!items.length} onClick={()=>setOpen(true)}>
      <Sparkles size={16}/>Gemini로 품목 정리
    </button>
    <small>선택 사항 · 전송 전 내용을 확인합니다.</small>
  </div>;

  return <div className="gemini-review">
    <div className="portal-row">
      <strong>{suggestions?"Gemini 제안 비교":"Google Gemini에 보낼 품목"} · {items.length}개</strong>
      <button type="button" disabled={busy} onClick={()=>{
        setOpen(false);setChecked(false);setSuggestions(null);setMessage("");
      }}>닫기</button>
    </div>
    {!suggestions && <small>아래 품명·규격과 수량만 전송합니다. 무료 서비스의 입력과 응답은 Google의 서비스 개선 및 검토에 사용될 수 있습니다.{" "}
      <a href="https://ai.google.dev/gemini-api/terms#unpaid-services" target="_blank" rel="noreferrer">이용약관 ↗</a>
    </small>}
    <ol>{items.map((r,i)=>{
      const suggestion=suggestions?.[i];
      return <li key={i}>
        <span>{r.name} · {r.quantity || "수량 미입력"}</span>
        {suggestion && (suggestion.changed ?
          <label><input type="checkbox" checked={suggestion.accept}
            onChange={e=>setSuggestions(suggestions.map((s,j)=>i===j?{...s,accept:e.target.checked}:s))}/>
            {suggestion.name} · {suggestion.quantity || "수량 확인 필요"}</label> : <small>변경 없음</small>)}
        {suggestion?.note && <small>{suggestion.note}</small>}
      </li>;
    })}</ol>
    {suggestions ? <>
      <small>체크한 변경만 위 검토표에 반영합니다. 규격과 모델 번호를 원본과 대조하세요.</small>
      <button type="button" disabled={!suggestions.some(r=>r.accept && r.changed)}
        onClick={()=>onAccept(suggestions)}>선택한 제안 반영</button>
    </> : <>
      {problem ? <b>{problem}</b> : <label>
        <input type="checkbox" disabled={busy} checked={checked} onChange={e=>setChecked(e.target.checked)}/>
        이름, 연락처, 주소, 금액, 연구 기밀 등 불필요한 정보가 없음을 확인했습니다.
      </label>}
      <button className="portal-primary" type="button" disabled={busy || !checked || !!problem}
        onClick={requestReview}>{busy?"Gemini 검토 중…":"확인한 품목만 Gemini로 전송"}</button>
      {message && <small role="status">{message}</small>}
    </>}
  </div>;
}
