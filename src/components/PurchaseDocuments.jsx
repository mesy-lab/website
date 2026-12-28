import React, { useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Copy, Download, FileText, Plus, Trash2 } from "lucide-react";
import { zipSync } from "fflate";
import { fileName, itemPhoto, makeHwp } from "../equipmentHwp.js";
import ReceiptForm from "./ReceiptForm.jsx";
import EquipmentApprovals, {approvalRequest,encodePhoto} from "./EquipmentApprovals.jsx";
import { useSignatures, useSigner } from "./Signatures.jsx";
import "./purchase-documents.css";

const projectDefaults = {
  project: "", code: "", start: "", end: "", investigator: "박지혁", sponsor: "",
};
function defaults(account) {
  return {
    ...projectDefaults, manager: "", phone: account.phone || "",
    college: "공학대학", department: "기계공학과", team: "기계공학과",
    reported: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date()),
    place: "ERICA 제5공학관 지상 02 층 박지혁 교수연구실", room: "210호",
    space: "", unit: "산학협력단(서울)", fund: "",
  };
}
function blankItem() {
  return {
    id: crypto.randomUUID(), kind: "기계기구", name: "", english: "", title: "",
    model: "", amount: "", acquired: "", manufacturer: "", country: "", supplier: "", businessNo: "",
    asset: "자기자산", purpose: "교육용", route: "", years: "", exemption: "", importNo: "", photo: null,
  };
}
const clean = obj => Object.fromEntries(Object.entries(obj).map(([k,v]) => [k, typeof v === "string" ? v.trim() : v]));
const won = amount => Number(amount).toLocaleString("ko-KR") + "원";

function fields(data, change) {
  return (key, label, { wide, required, choices, type = "text", ...attrs } = {}) => {
    const props = { required, value: data[key], onChange: e => change({ [key]: e.target.value }) };
    return <label className={wide ? "purchase-wide" : ""}>
      <span>{label}{required && <b> *</b>}</span>
      {choices ? <select {...props}>
        {choices.map(option => <option key={option} value={option}>{option || "미표시"}</option>)}
      </select> : <input {...props} type={type} maxLength={80}
        pattern={required && type === "text" ? ".*\\S.*" : undefined} {...attrs} />}
    </label>;
  };
}

function SharedFields({ data, change, request }) {
  const [projects, setProjects] = useState(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState("");
  useEffect(() => {
    let mounted = true;
    request("list", {}, "lab_projects").then(result => {
      if (mounted) setProjects(result.projects.filter(p => !p.archived));
    }).catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, [request]);
  function selectProject(id) {
    const project = projects.find(p => p.id === id);
    setSelected(id);
    change(project ? {
      project: project.title, code: project.code, sponsor: project.sponsor || "",
      investigator: project.investigator || "박지혁", start: project.starts_on, end: project.ends_on,
    } : projectDefaults);
  }
  const input = fields(data, change);
  return <section className="purchase-common">
    <h3>과제와 담당자 <small>모든 보고서에 공통 적용</small></h3>
    <div className="portal-fields">
      <label className="purchase-wide"><span>등록 과제 불러오기</span>
        <select value={selected} onChange={e => selectProject(e.target.value)} disabled={!projects?.length}>
          <option value="">{failed ? "조회 실패 · 아래에 직접 입력하세요" : !projects ? "불러오는 중…" :
            projects.length ? "직접 입력 또는 과제 선택" : "등록된 과제가 없어 직접 입력합니다"}</option>
          {projects?.map(p => <option key={p.id} value={p.id}>{p.code} · {p.title}</option>)}
        </select>
      </label>
      {input("project", "연구(세부)과제명", { wide: true, required: true, maxLength: 240 })}
      {input("code", "과제번호")}
      {input("sponsor", "지원(협약)기관", { required: true, maxLength: 160 })}
      {input("start", "연구 시작일", { type: "date", required: true })}
      {input("end", "연구 종료일", { type: "date", min: data.start, required: true })}
      {input("investigator", "연구책임자", { required: true, maxLength: 100 })}
      {input("manager", "관리책임자", { placeholder: data.investigator + " (연구책임자와 동일)" })}
      {input("phone", "담당자 연락처", { type: "tel", required: true, pattern: ".*[0-9].*", maxLength: 30 })}
      {input("reported", "보고일", { type: "date", required: true })}
      {input("place", "설치장소", { wide: true, required: true, maxLength: 120 })}
      {input("room", "호실명")}
      {input("space", "공간코드")}
      {input("unit", "회계단위")}
      {input("fund", "재원", { choices: ["", "정부연구비", "산업체연구비"] })}
    </div>
    <details>
      <summary>소속 및 사용부서 · {data.college} {data.department}</summary>
      <div className="portal-fields">
        {input("college", "대학")}{input("department", "학부(학과)")}{input("team", "사용부서(담당학과)")}
      </div>
    </details>
  </section>;
}

function Equipment({ item, index, change, copy, remove, loading }) {
  const input = fields(item, change);
  const [image, setImage] = useState("");
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (!item.photo) { setImage(""); return; }
    const url = URL.createObjectURL(new Blob([item.photo], { type: "image/png" }));
    setImage(url);
    return () => URL.revokeObjectURL(url);
  }, [item.photo]);
  async function attach(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    setProblem("");
    loading("물품사진을 준비하고 있습니다…");
    try { change({ photo: await itemPhoto(file) }); }
    catch (e) {
      change({ photo: null });
      setProblem(e.message.includes("사진") ? e.message : "사진을 읽을 수 없습니다. 다른 사진을 선택해 주세요.");
    } finally { loading(""); }
  }
  return <section className="purchase-item">
    <div className="portal-row">
      <h3><span>{String(index + 1).padStart(2, "0")}</span>{item.name || "새 물품"}</h3>
      <div className="portal-controls">
        {copy && <button type="button" onClick={copy} title="사진을 제외한 물품 정보 복사"><Copy size={15}/>같은 물품 추가</button>}
        {remove && <button type="button" onClick={remove} aria-label={(index + 1) + "번 물품 삭제"}><Trash2 size={15}/></button>}
      </div>
    </div>
    <div className="portal-fields">
      {input("name", "품목(한글명)", { required: true, placeholder: "예) 산업용 카메라" })}
      {input("english", "품목(영문명)", { placeholder: "미입력 시 - 표시" })}
      {input("model", "규격(모델명)", { required: true })}
      {input("kind", "구분", { choices: ["기계기구", "집기·비품", "소프트웨어"] })}
      {input("amount", "취득금액(원) · 물품 1개 기준", { type: "number", required: true, min: 1, max: 999999999999, step: 1 })}
      {input("acquired", "취득일자", { type: "date", required: true })}
      {input("country", "제조국가")}{input("manufacturer", "제조회사명")}
      {input("supplier", "공급업체")}{input("businessNo", "사업자번호")}
      {input("asset", "자산구분")}{input("purpose", "용도")}
    </div>
    <details>
      <summary>제목 및 추가 정보 · {item.title || (item.name || "품목명") + " 구매"}</summary>
      <div className="portal-fields">
        {input("title", "제목", { placeholder: (item.name || "품목명") + " 구매" })}
        {input("route", "취득경로")}
        {input("exemption", "관세감면여부", { choices: ["", "예", "아니오", "해당 없음"] })}
        {input("importNo", "수입신고번호")}
        {input("years", "의무사용기간(년)", { type: "number", min: 0, max: 999, step: 1 })}
      </div>
    </details>
    <div className="purchase-photo">
      {image ? <img src={image} alt={item.name + " 물품사진"}/> : <Camera size={28}/>}
      <div><strong>물품사진</strong><small>JPG, PNG, WebP · 최대 15MB<br/>미첨부 시 사진 칸을 비워두며 별도 제출이 필요합니다.</small></div>
      <div className="portal-controls">
        <label>{image ? "사진 변경" : "사진 선택"}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={attach}/></label>
        {image && <button type="button" onClick={() => change({ photo: null })}>제거</button>}
      </div>
    </div>
    {problem && <p role="alert">{problem}</p>}
  </section>;
}

function SaveLink({ name, bytes }) {
  const [href, setHref] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([bytes], { type: name.endsWith(".zip") ? "application/zip" : "application/x-hwp" }));
    setHref(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, name]);
  return <a href={href} download={name}><Download size={17}/>{name}</a>;
}

export default function PurchaseDocuments({ account, request, dirty, client }) {
  const [tab, setTab] = useState(client && location.hash==="#approvals" ? "approvals" : location.hash === "#receipt" ? "receipt" : "purchase");
  const [pending,setPending]=useState(0);
  const [submitted,setSubmitted]=useState(false);
  const [formKey,setFormKey]=useState(0);
  const receiptDirty=useRef(false);
  const equipmentDirty=useRef(false);
  const [lastSubmitted,setLastSubmitted]=useState([]);
  const nav=useRef(null);
  const [common, setCommon] = useState(() => defaults(account));
  const canRequest=client && common.investigator.trim()==="박지혁" &&
    !(account.role==="admin" && account.email==="jihyuk@hanyang.ac.kr");
  const signatures=useSignatures(client,account);
  const signer=useSigner(signatures,common.investigator,investigator=>{
    changed();setCommon({...common,investigator});
  },"equipment");
  const [items, setItems] = useState(() => [blankItem()]);
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const results = useRef(null);
  const total = items.reduce((sum, item) => sum + Number(item.amount), 0);
  useEffect(()=>{
    if (!client || tab!=="purchase") return;
    let live=true;
    approvalRequest(client,"list").then(({rows})=>{
      if(live) setPending(rows.filter(r=>r.status==="pending").length);
    }).catch(()=>{});
    return ()=>{live=false;};
  },[client,tab,account.id]);
  useEffect(() => {
    function warn(event) {
      if (dirty.current) { event.preventDefault(); event.returnValue = ""; }
    }
    window.addEventListener("beforeunload", warn);
    return () => { dirty.current = false; window.removeEventListener("beforeunload", warn); };
  }, [dirty]);
  useEffect(() => { if (files.length) results.current?.scrollIntoView({ block: "nearest" }); }, [files]);
  function changed() {
    equipmentDirty.current = true;
    dirty.current = true;
    setFiles([]);
    setError("");
  }
  function modify(next) { changed(); setItems(next); }
  function add(item = blankItem()) {
    modify([...items, { ...item, id: crypto.randomUUID(), photo: null }]);
  }
  async function generate(event) {
    event.preventDefault();
    if (busy) return;
    if (event.nativeEvent.submitter?.value==="request") {
      if (!canRequest || !window.confirm("박지혁 교수님께 보고서 "+items.length+"부("+won(total)+")의 서명을 요청할까요? 입력 내용과 물품사진은 이 PC의 승인함에 저장됩니다.")) return;
      setBusy("승인을 요청하고 있습니다…");
      setError("");
      try {
        await approvalRequest(client,"submit",{
          common:clean(common),items:items.map(item=>({...clean(item),photo:encodePhoto(item.photo)})),
        });
        setLastSubmitted(items);
        dirty.current=receiptDirty.current;
        equipmentDirty.current=false;
        setFiles([]);setCommon(defaults(account));setItems([blankItem()]);setFormKey(n=>n+1);
        choose("approvals");setSubmitted(true);
        nav.current?.scrollIntoView({block:"start"});
      } catch(e) { setError(e.message); }
      finally { setBusy(""); }
      return;
    }
    if (signer.loading && !canRequest) return;
    setBusy("서명과 보고서를 준비하고 있습니다…");
    setFiles([]);
    setError("");
    try {
      const signature=canRequest ? null : await signer.read(items.length);
      if (signature===false) return;
      const docs = items.map((item, i) => [fileName(clean(item), i), makeHwp(clean(common), clean(item),signature)]);
      if (docs.length > 1) {
        const zip = zipSync(Object.fromEntries(docs), { level: 0 });
        docs.unshift(["연구기자재반입보고서_" + common.reported + "_" + items.length + "건.zip", zip]);
      }
      setFiles(docs);
    } catch (err) {
      setError(/^(한글|서명을)/.test(err.message) ? err.message : "보고서를 만들지 못했습니다. 입력값과 물품사진을 확인해 주세요.");
    } finally {
      setBusy("");
    }
  }
  function choose(next) {
    setSubmitted(false);
    setTab(next);
    history.replaceState(null, "", location.pathname + "#" + next);
  }
  function edit(report) {
    if (equipmentDirty.current && !window.confirm("작성 중인 반입보고서를 이 요청의 내용으로 바꿀까요?")) return;
    changed();
    setCommon(report.common);
    setItems(report.items.map(i=>({...i,id:crypto.randomUUID(),photo:i.photo && Uint8Array.from(atob(i.photo),c=>c.charCodeAt(0))})));
    setFormKey(n=>n+1);
    choose("purchase");
  }
  return <div className="portal-panel purchase">
    <nav ref={nav} className="purchase-types" aria-label="구매 서류 종류">
      <button type="button" disabled={!!busy} aria-pressed={tab==="purchase"} onClick={() => choose("purchase")}>연구기자재 반입보고서</button>
      <button type="button" disabled={!!busy} aria-pressed={tab==="receipt"} onClick={() => choose("receipt")}>물품인수확인서</button>
      {client && <button type="button" disabled={!!busy} aria-pressed={tab==="approvals"} onClick={()=>choose("approvals")}>반입 승인함{pending>0?" · "+pending:""}</button>}
    </nav>
    {tab==="approvals" && <EquipmentApprovals key={account.id+account.role} client={client} onEdit={edit} submitted={submitted} onCount={setPending}/>}
    <div hidden={tab!=="receipt"}>
      <ReceiptForm account={account} equipment={items.some(i=>i.name.trim())?items:lastSubmitted}
        onDirty={()=>{receiptDirty.current=true;dirty.current=true;}} client={client} signatures={signatures} />
    </div>
    <form hidden={tab!=="purchase"} onSubmit={generate}
    onInvalid={event => { const parent = event.target.closest("details"); if (parent) parent.open = true; }}>
    <div className="portal-row"><h2>연구기자재 반입보고서</h2><span className="purchase-tag"><FileText size={16}/>한글 · HWP</span></div>
    <p>물품 한 개마다 보고서 한 부를 만듭니다. 별표(*)는 필수 항목입니다.<br/>
      기존 양식에서 불러온 설치장소, 회계단위, 용도와 연구책임자 서명을 확인해 주세요.</p>
    <fieldset disabled={!!busy}>
      <SharedFields key={formKey} data={common} request={request} change={patch => { changed(); setCommon({ ...common, ...patch }); }}/>
      {canRequest ? <div className="approval-notice"><strong>연구책임자 서명 · 박지혁</strong>
        <small>아래에서 승인을 요청하세요. 교수님이 승인하면 반입 승인함에서 서명된 한글 파일을 받을 수 있습니다.</small>
      </div>:signer.control}
      {items.map((item, index) => <Equipment key={item.id} item={item} index={index} loading={setBusy}
        change={patch => modify(items.map(row => row.id === item.id ? { ...row, ...patch } : row))}
        copy={items.length < 20 && (() => add(item))}
        remove={items.length > 1 && (() => {
          if (window.confirm((index + 1) + "번 물품을 삭제할까요?")) modify(items.filter(row => row.id !== item.id));
        })}/>)}
      {items.length < 20 && <button className="purchase-add" type="button" onClick={() => add()}><Plus size={17}/>다른 물품 추가</button>}
      <div className="portal-row purchase-total">
        <div><strong>보고서 {items.length}부 · 합계 {won(total)}</strong>
          <small>사진 미첨부 {items.filter(i => !i.photo).length}건 · {canRequest?"승인 요청 시 이 PC에 내용과 사진을 저장합니다.":"이 브라우저에서만 작성됩니다."}</small></div>
        {canRequest ? <div className="portal-controls">
          <button type="submit">서명 없는 초안 만들기</button>
          <button type="submit" value="request" className="portal-primary">박지혁 교수님께 승인 요청</button>
        </div>:<button disabled={signer.loading} className="portal-primary"><FileText size={17}/>한글 보고서 {items.length}부 만들기</button>}
      </div>
    </fieldset>
    {busy && <p role="status">{busy}</p>}
    {error && <div role="alert" className="portal-alert">{error}</div>}
    {files.length > 0 && <div className="purchase-done" ref={results} aria-live="polite">
      <strong><CheckCircle2 size={18}/>보고서 {items.length}부를 만들었습니다</strong>
      <small>아래 파일을 다운로드하세요. 한글에서 표의 줄바꿈과 서명란을 확인한 후 제출하세요.</small>
      {files.map(([name, bytes]) => <SaveLink key={name} name={name} bytes={bytes}/>)}
    </div>}
    </form>
  </div>;
}
