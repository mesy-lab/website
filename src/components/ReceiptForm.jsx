import React, { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Camera, CheckCircle2, Download, FileText, Plus, Trash2 } from "lucide-react";
import { makeReceipt, MAX_RECEIPT_ITEMS, receiptPages, receiptPhoto } from "../receiptHwp.js";
import StatementImport from "./StatementImport.jsx";
import { useSigner } from "./Signatures.jsx";

function row(name = "", quantity = "1개") {
  return { id: crypto.randomUUID(), name, quantity, files: [], jpeg: null };
}
const empty = item => !item.name.trim() && !item.jpeg && item.quantity === "1개";
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date());

function Picture({ item, index, update }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!item.jpeg) { setUrl(""); return; }
    const src = URL.createObjectURL(new Blob([item.jpeg], { type: "image/jpeg" }));
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [item.jpeg]);
  return <div className="receipt-image">
    {url ? <img src={url} alt={(index+1) + "번 물품사진"}/> : <Camera size={26}/>}
    <div className="portal-controls">
      {item.files.length < 4 && <label>
        {item.jpeg ? "사진 추가" : "사진 선택"}
        <input type="file" accept="image/jpeg,image/png,image/webp" multiple aria-label={(index+1) + "번 사진 선택"}
          onChange={e => {
            const files = Array.from(e.target.files);
            e.target.value = "";
            if (files.length) update([...item.files, ...files]);
          }} />
      </label>}
      {item.jpeg && <button type="button" onClick={() => update([])}>사진 비우기</button>}
    </div>
    {item.files.length > 1 && <small>사진 {item.files.length}장</small>}
  </div>;
}

export default function ReceiptForm({ account, equipment, onDirty, client, signatures }) {
  const [pending, setPending] = useState(false);
  const [receiver, setReceiver] = useState(account.name || "");
  const signer=useSigner(signatures,receiver,name=>{invalidate();setReceiver(name);},"receipt");
  const [date, setDate] = useState(today);
  const [items, setItems] = useState(() => [row()]);
  const [batch, setBatch] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [result, setResult] = useState(null);
  const output = useRef(null);
  const available = equipment.filter(i => i.name.trim());
  const missing = items.filter(i => !i.jpeg).length;
  const count = receiptPages(items.length);
  useEffect(() => {
    if (!result) return;
    output.current?.scrollIntoView({ block: "nearest" });
    return () => URL.revokeObjectURL(result.url);
  }, [result]);

  function invalidate() {
    onDirty();
    setProblem("");
    setResult(null);
  }
  function change(list) {
    invalidate();
    setItems(list);
  }
  function patch(index, fields) {
    change(items.map((item, i) => i === index ? { ...item, ...fields } : item));
  }
  function move(index, step) {
    const list = [...items];
    list.splice(index + step, 0, ...list.splice(index, 1));
    change(list);
  }
  function append(rows) {
    const list = items.length === 1 && empty(items[0]) ? [] : items;
    if (list.length + rows.length > MAX_RECEIPT_ITEMS) {
      setProblem("한 파일에는 최대 " + MAX_RECEIPT_ITEMS + "개 품목을 넣을 수 있습니다.");
      return false;
    }
    change([...list, ...rows]);
    return true;
  }
  function pasteRows() {
    const rows = batch.split(/\r?\n/).filter(line => line.trim()).map(line => line.split("\t").map(s => s.trim()));
    if (!rows.length || rows.some(([name,quantity,...extra]) => !name || name.length > 100 || quantity?.length > 15 || extra.length)) {
      setProblem("첫 열은 품명(100자 이내), 두 번째 열은 수량(15자 이내)만 넣어 주세요.");
      return;
    }
    if (append(rows.map(([name,quantity]) => row(name, quantity || "1개")))) setBatch("");
  }
  async function importEquipment() {
    setBusy(true);
    try {
      const rows = [];
      for (const item of available) {
        const entry = row(item.name.trim());
        if (item.photo) {
          entry.files = [new Blob([item.photo], { type: "image/png" })];
          entry.jpeg = await receiptPhoto(entry.files);
        }
        rows.push(entry);
      }
      append(rows);
    } catch { setProblem("반입보고서의 물품사진을 가져오지 못했습니다. 파일을 확인해 주세요."); }
    finally { setBusy(false); }
  }
  async function updatePhoto(index, files) {
    if (files.length > 4) return setProblem((index + 1) + "번 품목에는 사진을 최대 4장까지 넣을 수 있습니다.");
    if (files.some(f => f.size > 15 * 1024 * 1024 || !["image/jpeg","image/png","image/webp"].includes(f.type))) {
      return setProblem("사진 한 장당 15MB 이하인 JPG, PNG, WebP만 지원합니다.");
    }
    setBusy(true);
    try { patch(index, { files, jpeg: files.length ? await receiptPhoto(files) : null }); }
    catch { setProblem((index + 1) + "번 물품사진을 읽지 못했습니다. 기존 사진은 유지됩니다."); }
    finally { setBusy(false); }
  }
  async function generate(event) {
    event.preventDefault();
    if (busy || signer.loading) return;
    if (pending) return setProblem("거래명세서에서 읽은 항목을 목록에 추가하거나 첨부를 취소하세요.");
    if (batch.trim()) return setProblem("붙여넣은 품목을 목록에 추가하거나 입력란을 비워 주세요.");
    setProblem("");
    try {
      setBusy(true);
      setResult(null);
      const signature=await signer.read(count);
      if (signature===false) return;
      const bytes=makeReceipt({receiver,date},items,signature);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/x-hwp" }));
      const name = receiver.trim().replace(/[\\/:*?"<>|]/g, "_");
      setResult({ url, signed:!!signature, name: "물품인수확인서_" + date.replaceAll("-", "") + "_" + name + (missing ? "_사진미완료" : "") + ".hwp" });
    } catch(err) { setProblem(err.message.startsWith("서명을")?err.message:"확인서를 만들지 못했습니다. 사진 크기와 입력값을 확인해 주세요."); }
    finally {setBusy(false);}
  }
  return <form onSubmit={generate} className="receipt">
    <div className="portal-row">
      <h2>물품인수확인서</h2><span className="purchase-tag"><FileText size={16}/>한글 · HWP</span>
    </div>
    <p>거래명세서를 첨부하거나 품명과 수량을 직접 입력하세요. 한 쪽에 네 품목씩 한 파일로 만듭니다.<br/>
      물품 인수자는 과제 참여연구원이어야 합니다. 제출 전에 각 쪽의 인수자와 서명을 확인하세요.</p>
    <fieldset disabled={busy}>
      <div className="portal-fields">
        <label>물품 인수자<input required maxLength={30} pattern={".*\\S.*"} value={receiver}
          onChange={e => { invalidate(); setReceiver(e.target.value); }}/></label>
        <label>인수일<input required type="date" min="1900-01-01" max="9999-12-31" value={date}
          onChange={e => { invalidate(); setDate(e.target.value); }}/></label>
      </div>
      {signer.control}
      <StatementImport client={client}
        capacity={MAX_RECEIPT_ITEMS - (items.length===1 && empty(items[0]) ? 0 : items.length)}
        onPending={value => { invalidate(); setPending(value); }}
        onApply={rows => append(rows.map(r => row(r.name.trim(),r.quantity.trim())))}/>
      <details className="receipt-paste">
        <summary>거래명세서에서 여러 품목 붙여넣기</summary>
        <label>엑셀에서 품명과 수량 두 열을 복사하세요. 품명만 넣으면 수량은 1개로 채워집니다.
          <textarea value={batch} rows={4} placeholder={"산업용 카메라\t1대\nUSB 케이블\t3개"}
            onChange={e => { invalidate(); setBatch(e.target.value); }}/>
        </label>
        <button type="button" onClick={pasteRows} disabled={!batch.trim()}>목록에 추가</button>
      </details>
      {available.length > 0 && <button className="receipt-import" type="button" onClick={importEquipment}>
        반입보고서에서 품명과 사진 {available.length}건 가져오기
      </button>}
      <div className="receipt-heading">
        <h3>물품 목록 <small>품명과 수량이 보이도록 촬영하세요.</small></h3>
        <small>품목당 사진 최대 4장 · JPG, PNG, WebP · 한 장당 15MB</small>
      </div>
      {items.map((item,i) => <section className="receipt-row" key={item.id}>
        <div className="portal-row">
          <h3><span>{i + 1}번</span><small>{receiptPages(i + 1)}쪽</small></h3>
          <div className="portal-controls">
            <button type="button" disabled={!i} aria-label={(i+1)+"번 위로"} onClick={() => move(i,-1)}><ArrowUp size={16}/></button>
            <button type="button" disabled={i === items.length - 1} aria-label={(i+1)+"번 아래로"} onClick={() => move(i,1)}><ArrowDown size={16}/></button>
            <button type="button" aria-label={(i+1)+"번 삭제"} onClick={() => {
              if (empty(item) || window.confirm((i + 1) + "번 품명과 사진을 지울까요?")) {
                change(items.length === 1 ? [row()] : items.filter(r => r.id !== item.id));
              }
            }}><Trash2 size={16}/></button>
          </div>
        </div>
        <div className="receipt-entry">
          <Picture item={item} index={i} update={files => updatePhoto(i, files)} />
          <label>품명<input required maxLength={100} pattern={".*\\S.*"} placeholder="거래명세서의 품명" value={item.name}
            onChange={e => patch(i, {name:e.target.value})}/></label>
          <label>수량·단위<input required maxLength={15} pattern={"(?=.*[1-9])[0-9]+(?:[.,][0-9]+)*\\s*[^0-9]*"} title="수량을 숫자로 입력하세요. 예) 2개, 1세트" value={item.quantity}
            onChange={e => patch(i, {quantity:e.target.value})}/></label>
        </div>
      </section>)}
      {items.length < MAX_RECEIPT_ITEMS && <button type="button" className="purchase-add" onClick={() => change([...items, row()])}><Plus size={16}/>품목 추가</button>}
      <div className="portal-row purchase-total">
        <div><strong>총 {items.length}품목 · {count}쪽</strong>
          <small>{missing ? "사진 미첨부 " + missing + "건 · 초안으로 생성됩니다." : "모든 품목에 사진이 있습니다."}</small></div>
        {pending && <small>위에서 거래명세서 검토를 완료하거나 첨부를 취소하세요.</small>}
        <button className="portal-primary" disabled={pending || signer.loading}><FileText size={16}/>{missing ? "확인서 초안 만들기" : "물품인수확인서 만들기"}</button>
      </div>
    </fieldset>
    {busy && <p role="status">확인서를 준비하고 있습니다…</p>}
    {problem && <div className="portal-alert" role="alert">{problem}</div>}
    {result && <div className="purchase-done" ref={output} aria-live="polite">
      <strong><CheckCircle2 size={18}/>확인서 {count}쪽을 만들었습니다</strong>
      <small>{missing > 0 && "빠진 사진을 추가하세요. "}{result.signed?receiver+" 님의 서명을 각 쪽에 넣었습니다.":"각 쪽의 서명란을 비워 두었습니다."} 한글에서 품목 순서와 서명을 확인하세요.</small>
      <a href={result.url} download={result.name}><Download size={17}/>{result.name}</a>
    </div>}
  </form>;
}
