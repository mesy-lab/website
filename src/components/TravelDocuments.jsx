import React, { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CheckCircle2, FileText, Image, LockKeyhole, RotateCw, Upload, X } from "lucide-react";
import { fileKind, MAX_BYTES, MAX_FILES, mergeTravelFiles } from "../travelPdf.js";
import "./travel-documents.css";

const messages = {
  auth: "승인된 구성원 계정으로 다시 로그인해 주세요.",
  owner: "연구실 계정 mechatronics.hy@gmail.com으로 연결해 주세요.",
  scope: "연구실 계정으로 앱이 만든 파일을 저장할 권한을 허용해 주세요.",
  state: "연결 요청이 만료되었습니다. 다시 연결해 주세요.",
  cancel: "Drive 연결을 취소했습니다.",
  expired: "연구실 Drive 연결이 만료되었습니다. 관리자가 다시 연결해야 합니다.",
  connect: "관리자가 먼저 연구실 Drive에 연결해야 합니다.",
  folder: "저장 폴더의 소유자, 이름 또는 비공개 설정을 확인해 주세요.",
  config: "출장 서류 전용 OAuth 클라이언트 설정을 확인해 주세요.",
  fields: "출장 시작일과 출장지를 확인해 주세요.",
  pdf: "통합 PDF를 확인할 수 없습니다. 첨부 파일을 다시 확인해 주세요.",
  local: "저장 서버에 연결할 수 없습니다. 이 PC의 5180 포트에서 실행해 주세요.",
  drive: "Google Drive에 저장할 수 없습니다. 연결 상태를 확인한 후 다시 시도해 주세요.",
};

async function driveRequest(client, action, options = {}) {
  if (location.origin !== "http://127.0.0.1:5180") throw new Error("local");
  const { data: { session } } = await client.auth.getSession();
  if (!session) throw new Error("auth");
  const response = await fetch("/api/travel/" + action, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(125000),
    ...options, headers: { ...options.headers, Authorization: "Bearer " + session.access_token },
  });
  if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("local");
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "drive");
  return data;
}

function DriveSetup({ client, status, report }) {
  const [waiting, setWaiting] = useState(false);
  async function connect(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setWaiting(true);
    try {
      const { url } = await driveRequest(client, "connect", {
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(values),
      });
      if (new URL(url).origin !== "https://accounts.google.com") throw new Error("config");
      location.assign(url);
    } catch (err) {
      report(messages[err.message] || "Drive 연결을 시작하지 못했습니다.");
      setWaiting(false);
    }
  }
  return (
    <details className="travel-setup">
      <summary>관리자용 Drive 연결 설정</summary>
      <form onSubmit={connect} autoComplete="off">
        <p>연구실 계정으로 연결하면 내 드라이브에 비공개 폴더를 만듭니다. 연결 시 이 화면을 떠나므로 작성 중인 파일은 먼저 내려받으세요.</p>
        {status.setup && <>
          <label>Drive 클라이언트 ID<input required type="password" name="clientId" autoComplete="off" /></label>
          <label>Drive 클라이언트 보안 비밀번호<input required type="password" name="secret" autoComplete="new-password" /></label>
        </>}
        <div className="portal-controls">
          <button disabled={waiting}>{status.ready ? "Drive 다시 연결" : "연구실 Drive 연결"}</button>
          {status.folder && <a href={"https://drive.google.com/drive/folders/" + status.folder} target="_blank" rel="noreferrer">저장 폴더 열기 ↗</a>}
        </div>
      </form>
    </details>
  );
}

function Attachment({ item, index, total, change, locked }) {
  const [thumbnail, setThumbnail] = useState("");
  useEffect(() => {
    if (item.kind === "PDF") return;
    const src = URL.createObjectURL(item.file);
    setThumbnail(src);
    return () => URL.revokeObjectURL(src);
  }, [item.file, item.kind]);
  const controls = [
    ["위로", ArrowUp, !index], ["아래로", ArrowDown, index === total - 1],
    ...(item.kind === "PDF" ? [] : [["회전", RotateCw]]), ["빼기", X],
  ];
  return (
    <li className="travel-item">
      <span>{index + 1}</span>
      <div className="travel-icon">{thumbnail
        ? <img src={thumbnail} alt="" style={{ transform: "rotate(" + item.degrees + "deg)" }} />
        : item.kind === "PDF" ? <FileText size={22} /> : <Image size={22} />}</div>
      <div><strong>{item.file.name}</strong><small>{item.kind} · {(item.file.size / 1048576).toFixed(2)} MB</small></div>
      <div className="portal-controls">
        {controls.map(([text, Icon, disabled]) => (
          <button key={text} type="button" title={text} aria-label={`${index + 1}번 ${text}`}
            disabled={locked || disabled} onClick={() => change(index, text)}><Icon size={16} /></button>
        ))}
      </div>
    </li>
  );
}

export default function TravelDocuments({ account, client, trip }) {
  const picker = useRef(null);
  const [entries, setEntries] = useState([]);
  const [date, setDate] = useState(trip?.first_day || "");
  const [destination, setDestination] = useState(trip?.place?.slice(0,45) || "");
  const [result, setResult] = useState(null);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState(null);
  const [checking, setChecking] = useState(!!client);
  const [dragging, setDragging] = useState(false);
  const total = entries.reduce((sum, entry) => sum + entry.file.size, 0);
  useEffect(() => {
    if (!client) return;
    let current = true;
    const reason = new URLSearchParams(location.search).get("drive");
    if (reason) {
      if (reason !== "ready") setError(messages[reason] || messages.drive);
      history.replaceState(null, "", location.pathname + "#travel");
    }
    driveRequest(client, "status").then(info => {
      if (current) setStatus(info);
    }).catch(err => {
      if (current) setError(messages[err.message] || messages.local);
    }).finally(() => { if (current) setChecking(false); });
    return () => { current = false; };
  }, [client]);
  useEffect(() => () => { if (result) URL.revokeObjectURL(result.url); }, [result]);

  function resetResult() {
    setResult(null);
    setSaved("");
    setError("");
  }
  async function add(files) {
    if (!files.length || busy) return;
    setBusy("파일을 확인하고 있습니다…");
    try {
      if (entries.length + files.length > MAX_FILES) throw new Error("파일은 최대 24개까지 넣을 수 있습니다.");
      if (total + files.reduce((n,f) => n + f.size, 0) > MAX_BYTES) throw new Error("파일 합계는 30MB 이하여야 합니다.");
      const next = [...entries];
      for (const file of files) {
        const kind = fileKind(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
        next.push({ file, kind, degrees: 0, id: crypto.randomUUID() });
      }
      resetResult();
      setEntries(next);
    } catch (err) { setError(err.message); }
    finally { setBusy(""); }
  }
  function change(index, action) {
    const next = entries.slice();
    const [item] = next.splice(index, 1);
    if (action === "회전") next.splice(index, 0, { ...item, degrees: (item.degrees + 90) % 360 });
    else if (action !== "빼기") next.splice(index + (action === "위로" ? -1 : 1), 0, item);
    setEntries(next);
    resetResult();
  }
  async function make(event) {
    event.preventDefault();
    if (!entries.length || busy || saved) return;
    setError("");
    let output = result;
    try {
      if (!output) {
        const { bytes, pages } = await mergeTravelFiles(entries, i => setBusy(`파일 합치는 중 · ${i}/${entries.length}`));
        const blob = new Blob([bytes], { type: "application/pdf" });
        output = { url: URL.createObjectURL(blob), blob, pages };
        setResult(output);
      }
      if (client && status?.ready) {
        setBusy("연구실 Google Drive에 저장 중…");
        const response = await driveRequest(client, "save", {
          headers: { "Content-Type": "application/pdf", "X-Trip-Date": date, "X-Trip-Destination": encodeURIComponent(destination.trim()) },
          body: output.blob,
        });
        setSaved(response.name);
      }
    } catch (err) {
      setError(output ? messages[err.message] || messages.drive : err.message);
    } finally { setBusy(""); }
  }
  const downloadName = saved || [date.replaceAll("-", ""), account.name, destination.trim(), "출장서류.pdf"].join("_");
  return (
    <section className="portal-panel travel">
      <h2>출장 서류</h2>
      <p>출장 증빙을 한 개의 PDF로 합칩니다. 아래 목록의 순서대로 들어가며 표지는 추가되지 않습니다.</p>
      <div className="travel-drive">
        <LockKeyhole size={17} />
        <span>{!client ? "이 브라우저에서 PDF를 만듭니다. Drive에 자동 저장되지 않으니 파일을 내려받으세요." : checking ? "연구실 Drive 연결 확인 중…" : status?.ready
          ? "자동 저장 · 연구실 내 드라이브 / MESY Lab 출장서류" : "Drive 연결 전 · PDF 다운로드만 가능"}</span>
      </div>
      {status?.problem && <p role="alert">{messages[status.problem] || messages.drive}</p>}
      {client && status && account.role === "admin" && <DriveSetup client={client} status={status} report={setError} />}
      <form onSubmit={make}>
        <fieldset disabled={!!busy}>
          <div className="portal-fields">
            <label>출장 시작일<input type="date" required min="1900-01-01" max="9999-12-31" value={date}
              onChange={e => { setDate(e.target.value); resetResult(); }} /></label>
            <label>출장지<input required maxLength={45} pattern={".*\\S.*"} placeholder="예) 부산 벡스코" value={destination}
              onChange={e => { setDestination(e.target.value); resetResult(); }} /></label>
          </div>
          <small>파일명 · {date.replaceAll("-", "") || "YYYYMMDD"}_{account.name}_{destination.trim() || "출장지"}_출장서류.pdf</small>
          <input type="file" ref={picker} hidden multiple accept=".pdf,.jpg,.jpeg,.png,.webp"
            onChange={event => { add([...event.target.files]); event.target.value = ""; }} />
          <button type="button" className={"travel-drop" + (dragging ? " over" : "")} onClick={() => picker.current.click()}
            onDragOver={event => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => { event.preventDefault(); setDragging(false); add([...event.dataTransfer.files]); }}>
            <Upload size={23} /><strong>파일 선택 또는 여기에 끌어놓기</strong>
            <small>PDF, JPG, PNG, WebP · 최대 24개, 합계 30MB, 120쪽</small>
          </button>
          {entries.length > 0 && <>
            <div className="portal-row"><strong>첨부 순서 · {entries.length}개</strong><small>{(total / 1048576).toFixed(2)} MB</small></div>
            <ol>{entries.map((item, i) => <Attachment key={item.id} item={item} index={i} total={entries.length} change={change} locked={!!busy} />)}</ol>
          </>}
        </fieldset>
        {error && <div className="portal-alert" role="alert">{error}</div>}
        {busy && <p role="status">{busy}</p>}
        {!busy && result && <div className="travel-result">
          <strong><CheckCircle2 size={18} /> {saved ? "Drive 저장 완료" : "PDF 생성 완료 · Drive 미저장"} · {result.pages}쪽</strong>
          <small>{downloadName}</small>
          <div className="portal-controls">
            <a href={result.url} target="_blank" rel="noreferrer">PDF 미리보기 ↗</a>
            <a href={result.url} download={downloadName}>PDF 다운로드</a>
          </div>
        </div>}
        <div className="portal-actions">
          {entries.length > 0 && <button type="button" disabled={!!busy} onClick={() => {
            if (!saved && !window.confirm("작성 중인 첨부 목록을 비울까요?")) return;
            resetResult(); setEntries([]); setDate(""); setDestination("");
          }}>{saved ? "새 출장 서류" : "초기화"}</button>}
          {!saved && <button className="portal-primary" disabled={checking || !entries.length || !!busy || (!!result && !status?.ready)}>
            {status?.ready ? (result ? "Drive 저장 재시도" : "PDF 만들고 Drive에 저장") : "PDF 만들기"}
          </button>}
        </div>
      </form>
    </section>
  );
}
