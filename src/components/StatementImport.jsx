import React, { useEffect, useState } from "react";
import { FileUp, ScanLine } from "lucide-react";
import { readStatement, receiptRequest } from "../readStatement.js";
import GeminiReview from "./GeminiReview.jsx";

const won = value => value.toLocaleString("ko-KR")+"원";
const valid = r => r.name.trim() && r.name.length<=100 && r.quantity.length<=15 &&
  /^(?=.*[1-9])[0-9]+(?:[.,][0-9]+)*\s*[^0-9]*$/.test(r.quantity.trim());
const errors = {
  "413":"파일당 12MB, PDF는 15쪽까지 읽을 수 있습니다.",
  "409":"다른 명세서를 처리하고 있습니다. 잠시 후 다시 시도하세요.",
  "415":"PDF, JPG, PNG 파일을 선택하세요.",
  "401":"다시 로그인해 주세요.",
  "403":"로그인 상태와 포털 이용 권한을 확인하세요.",
  login:"스캔 문서와 사진은 연구실 로컬 포털에서 읽을 수 있습니다. 텍스트 PDF를 첨부하거나 아래에 품목을 입력하세요.",
};

function AmountCheck({ result }) {
  const {rows,shipping,total,incomplete} = result;
  if (!rows.length) return null;
  const sum = rows.reduce((s,r)=>s+r.amount,0);
  const known = total!=null && shipping!=null && rows.every(r=>r.amount!=null);
  const message = !known ? "금액을 모두 읽지 못했습니다." :
    "추출액 "+won(sum)+(shipping?" + 배송비 "+won(shipping):"")+" · 원본 합계 "+won(total);
  return <small>{message} {known && total===sum+shipping && !incomplete ? " (일치)" :
    <b>누락된 품목이나 할인·세액이 있는지 확인하세요.</b>}</small>;
}

export default function StatementImport({client,capacity,onPending,onApply}) {
  const [file,setFile] = useState(null);
  const [url,setUrl] = useState("");
  const [result,setResult] = useState(null);
  const [progress,setProgress] = useState("");
  const [error,setError] = useState("");
  const [ai,setAi] = useState(false);
  const [reviewing,setReviewing] = useState(false);
  const [revision,setRevision] = useState(0);
  const [notice,setNotice] = useState("");
  const rows = result?.rows || [];
  const selected = rows.filter(r=>r.include);
  const issue = selected.length>capacity ? "현재 목록에 "+capacity+"개까지 추가할 수 있습니다." :
    selected.some(r=>!valid(r)) ? "선택한 품명(100자 이내)과 수량(15자 이내)을 확인하세요." : "";

  useEffect(()=>{
    if (!file) return;
    const src=URL.createObjectURL(file);
    setUrl(src);
    return ()=>URL.revokeObjectURL(src);
  },[file]);

  function clear() {
    setFile(null);
    setUrl("");
    setResult(null);
    setError("");
    setAi(false);
    onPending(false);
  }
  async function analyze(source,forceScan=false) {
    setProgress("명세서 읽는 중…");
    setError("");
    try {
      const data = await readStatement(source,client,setProgress,forceScan);
      if (!data.rows.length) {
        setError("품목을 찾지 못했습니다. 원본을 확인하거나 아래 붙여넣기 기능을 이용하세요.");
        return;
      }
      setResult({...data,rows:data.rows.map(r=>({include:true,...r}))});
    } catch (err) {
      setError(errors[err.message] || "파일을 읽지 못했습니다. 암호가 없는 파일인지, 로컬 포털에서 문자 인식을 사용할 수 있는지 확인하세요.");
    } finally { setProgress(""); }
  }
  async function choose(source) {
    if (!source) return;
    if (!client && source.type!=="application/pdf") return setError(errors.login);
    setNotice("");
    setError("");
    if (!["application/pdf","image/jpeg","image/png"].includes(source.type)) return setError(errors["415"]);
    if (source.size>12*1024*1024) return setError(errors["413"]);
    setFile(source);
    onPending(true);
    await Promise.all([
      client && receiptRequest(client,"status").then(info=>setAi(info.ai)).catch(()=>setAi(false)),
      analyze(source),
    ]);
  }
  function patch(index,changes) {
    setRevision(v=>v+1);
    setResult({...result,rows:rows.map((r,i)=>index===i?{...r,...changes}:r)});
  }
  function acceptSuggestions(suggestions) {
    let n=0;
    setResult({...result,rows:rows.map(r=>{
      if (!r.include) return r;
      const s=suggestions[n++];
      if (!s.accept || !s.changed) return r;
      return {...r,name:s.name,quantity:s.quantity,prior:r.name+" "+r.quantity};
    })});
    setRevision(v=>v+1);
    setNotice("Gemini 제안을 검토표에 반영했습니다. 확인 후 목록에 추가하세요.");
  }
  function addCandidate() {
    setRevision(v=>v+1);
    setError("");
    setResult({method:"품목 직접 입력",...result,incomplete:true,
      rows:[...rows,{name:"",quantity:"",include:true,amount:null}]});
  }
  return <section className="statement" aria-label="거래명세서 자동 입력">
    <div className="portal-row">
      <div>
        <h3><ScanLine size={19}/>거래명세서에서 품목 읽기</h3>
        <small>{client?"PDF 최대 15쪽 · JPG, PNG · 파일당 12MB":"텍스트를 선택할 수 있는 PDF · 최대 15쪽, 12MB"}</small>
      </div>
      {!file && <label className="statement-upload"><FileUp size={17}/>거래명세서 첨부
        <input type="file" accept={client?"application/pdf,image/jpeg,image/png":"application/pdf"} onChange={e=>{
          choose(e.target.files[0]);
          e.target.value="";
        }}/>
      </label>}
    </div>
    {!file && <small>첨부하면 이 PC에서 품명과 수량을 읽습니다. 검토 후 기존 목록에 추가하세요.</small>}
    {notice && <strong role="status">{notice}</strong>}
    {file && <div className="portal-row">
      <a href={url||undefined} target="_blank" rel="noopener noreferrer">{file.name} ↗</a>
      <div className="portal-controls">
        {client && file.type==="application/pdf" && !result && !progress && error &&
          <button type="button" onClick={()=>analyze(file,true)}>문자 인식으로 다시 읽기</button>}
        <button type="button" disabled={!!progress || reviewing} onClick={()=>{clear();setNotice("");}}>첨부 취소</button>
      </div>
    </div>}
    {progress && <small role="status">{progress}</small>}
    {error && <div role="alert" className="portal-alert">{error}</div>}
    {file && !result && !progress && ai && <button type="button" onClick={addCandidate}>품목 부분만 직접 입력해 Gemini로 정리</button>}
    {result && <>
      <div>
        <strong>{result.method} · {rows.length}개 품목</strong>
        <AmountCheck result={result}/>
        {result.candidates && <small>열 구분이 불확실해 품목 후보를 표시했습니다. 필요한 행을 선택하고 금액 등은 지워 주세요.</small>}
        <small>{result.method!=="PDF 텍스트" && <b>글자와 숫자가 잘못 인식될 수 있습니다. </b>}
          원본과 대조하고 실제 인수한 수량과 단위로 수정하세요. 금액은 검토용입니다.</small>
      </div>
      <fieldset disabled={reviewing} className="statement-list">
        {rows.map((item,i)=><div className="statement-entry" key={i}>
          <input type="checkbox" aria-label={(i+1)+"번 품목 포함"} checked={item.include}
            onChange={e=>patch(i,{include:e.target.checked})}/>
          <input aria-label={(i+1)+"번 추출 품명"} value={item.name} placeholder="품명과 규격" disabled={!item.include}
            onChange={e=>patch(i,{name:e.target.value})}/>
          <input aria-label={(i+1)+"번 추출 수량"} value={item.quantity} placeholder="수량" disabled={!item.include}
            onChange={e=>patch(i,{quantity:e.target.value})}/>
          <small>{item.page?item.page+"쪽 · ":""}{item.amount!=null?won(item.amount):"금액 미확인"}{" "}
            {item.note && <b>{item.note} </b>}
            {item.prior && <span>Gemini 반영 전 · {item.prior}</span>}
            {item.source && item.source!==item.name && <span>원문 판독 · {item.source}</span>}
          </small>
        </div>)}
      </fieldset>
      {ai && rows.length<40 && <button type="button" disabled={reviewing} onClick={addCandidate}>검토표에 누락된 품목 추가</button>}
      {ai && <GeminiReview key={revision} client={client} rows={rows} busy={reviewing}
        setBusy={setReviewing} onAccept={acceptSuggestions}/>}
      {!ai && client && <small>Gemini 연결이 없으면 이 PC에서 읽은 결과로 작성할 수 있습니다.</small>}
      <div className="portal-row">
        <small>{issue || "선택한 품목의 품명과 수량만 추가됩니다."}</small>
        <button type="button" className="portal-primary" disabled={!!progress || reviewing || !selected.length || !!issue}
          onClick={()=>{
            if (onApply(selected)) {
              clear();
              setNotice(selected.length+"개 품목을 추가했습니다. 아래에서 물품사진을 첨부하세요.");
            }
          }}>확인한 {selected.length}개 목록에 추가</button>
      </div>
    </>}
  </section>;
}
