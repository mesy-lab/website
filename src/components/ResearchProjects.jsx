import React, { useCallback, useEffect, useRef, useState } from "react";
import { Archive, ChevronDown, FolderKanban, Pencil, Plus, RefreshCw, RotateCcw, Search } from "lucide-react";
import "./research-projects.css";

const filters = { all: "전체", current: "진행 중", upcoming: "예정", ended: "종료", archived: "보관함" };
const todayInSeoul = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date());
function phase(project, today) {
  if (project.archived) return "archived";
  if (today < project.starts_on) return "upcoming";
  if (today > project.ends_on) return "ended";
  return "current";
}

function ProjectEditor({ project, roster, busy, save, cancel }) {
  const [start, setStart] = useState(project.starts_on || "");
  const [end, setEnd] = useState(project.ends_on || "");
  const [selected, setSelected] = useState(project.participants.map(p => p.id));
  const invalidDates = start && end && end < start;
  function submit(event) {
    event.preventDefault();
    if (invalidDates) return;
    const values = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, value.trim()]));
    save({ ...values, id: project.id, revision: project.revision, participants: selected });
  }
  return (
    <form onSubmit={submit}>
      <h2>{project.id ? "연구과제 수정" : "연구과제 등록"}</h2>
      <p>별표(*)는 필수 항목입니다. 참여연구원으로 선택한 구성원에게 과제 정보와 유의사항이 공개됩니다.</p>
      <fieldset className="project-form" disabled={busy}>
        <div className="portal-fields">
          <label className="project-wide">과제명 *
            <input name="title" defaultValue={project.title} maxLength={240} required pattern={".*\\S.*"} autoFocus />
          </label>
          <label>과제번호 *<input name="code" defaultValue={project.code} maxLength={80} required pattern={".*\\S.*"} /></label>
          <label>연구책임자 *<input name="investigator" defaultValue={project.investigator} maxLength={100} required pattern={".*\\S.*"} /></label>
          <label className="project-wide">지원기관<input name="sponsor" defaultValue={project.sponsor} maxLength={160} /></label>
          <label>연구 시작일 *<input type="date" name="starts_on" required min="1900-01-01" max="9999-12-31" value={start}
            onChange={event => setStart(event.target.value)} /></label>
          <label>연구 종료일 *<input type="date" name="ends_on" required min={start || "1900-01-01"} max="9999-12-31" value={end}
            onChange={event => setEnd(event.target.value)} /></label>
          {invalidDates && <div className="project-wide portal-alert" role="alert">종료일은 시작일과 같거나 이후여야 합니다.</div>}
          <fieldset className="project-wide project-people">
            <legend>참여연구원 · {selected.length}명 선택</legend>
            <div>
              {roster.map(person => (
                <label key={person.id}>
                  <input type="checkbox" checked={selected.includes(person.id)} onChange={event =>
                    setSelected(event.target.checked ? [...selected, person.id] : selected.filter(id => id !== person.id))} />
                  <span>{person.name}<small>{person.email}</small></span>
                </label>
              ))}
            </div>
            {!selected.length && <small>선택하지 않으면 관리자와 총무만 볼 수 있습니다.</small>}
          </fieldset>
          <label className="project-wide">과제별 유의사항
            <textarea name="notes" defaultValue={project.notes} maxLength={4000} rows={4} placeholder="참여연구원이 알아야 할 내용을 입력하세요." />
          </label>
        </div>
        <div className="portal-actions">
          <button type="button" onClick={cancel}>취소</button>
          <button className="portal-primary" disabled={!!invalidDates}>{busy ? "저장 중…" : project.id ? "변경사항 저장" : "과제 등록"}</button>
        </div>
      </fieldset>
    </form>
  );
}

function ProjectItem({ project, status, canManage, busy, edit, archive, open, toggle }) {
  return (
    <article className="project-item">
      <h3>
        <button aria-expanded={open} onClick={toggle}>
          <span>
            <span className="project-meta"><span className={"project-tag " + status}>{filters[status]}</span>{project.code}</span>
            <strong>{project.title}</strong>
            <span className="project-meta">{project.starts_on} ~ {project.ends_on} · 책임자 {project.investigator}</span>
          </span>
          <ChevronDown size={20} aria-hidden="true" />
        </button>
      </h3>
      {open && <div className="project-detail">
        <dl>
          <dt>지원기관</dt><dd>{project.sponsor || "미입력"}</dd>
          <dt>참여연구원</dt><dd>{project.participants.map(m => m.name).join(", ") || "미지정"}</dd>
          <dt>유의사항</dt><dd>{project.notes || "없음"}</dd>
        </dl>
        {canManage && (
          <div className="portal-actions">
            {!project.archived && <button disabled={busy} onClick={edit}><Pencil size={15} /> 수정</button>}
            <button disabled={busy} onClick={archive}>{project.archived
              ? <><RotateCcw size={15} /> 복원</> : <><Archive size={15} /> 보관</>}</button>
          </div>
        )}
      </div>}
    </article>
  );
}

function errorText(error) {
  if (error.code === "23505") return "이미 등록된 과제번호입니다. 보관함도 확인해 주세요.";
  if (error.code === "42501") return "연구과제 접근 권한이 없습니다. 로그인 상태를 확인해 주세요.";
  if (error.message === "project_conflict") return "다른 사용자가 먼저 변경했습니다. 목록을 새로고침한 뒤 다시 수정해 주세요.";
  if (error.message === "invalid_participants") return "참여 가능한 구성원이 변경되었습니다. 목록을 새로고침해 주세요.";
  return "연구과제를 처리하지 못했습니다. 입력 내용과 연결을 확인하고 다시 시도해 주세요.";
}

export default function ResearchProjects({ account, request, onEditing }) {
  const canManage = ["admin", "manager"].includes(account.role);
  const [data, setData] = useState(null);
  const [editor, setEditor] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState(null);
  const sequence = useRef(0);
  const execute = useCallback(async (action = "list", payload = {}, silent = false) => {
    const ticket = ++sequence.current;
    if (!silent) {
      setBusy(true);
      setNotice("");
      setError("");
    }
    try {
      const result = await request(action, payload, "lab_projects");
      if (ticket !== sequence.current) return;
      setData(result);
      if (action !== "list") {
        setEditor(null);
        setFilter("all");
        setQuery("");
        setOpen(result.changed);
        setNotice(action === "save" ? "연구과제를 저장했습니다." :
          action === "archive" ? "보관함으로 옮겼습니다." : "연구과제를 복원했습니다.");
      }
    } catch (err) {
      if (ticket !== sequence.current) return;
      if (action === "list" || err.code === "42501") { setData(null); setEditor(null); }
      setError(errorText(err));
    } finally {
      if (ticket === sequence.current) setBusy(false);
    }
  }, [request]);
  useEffect(() => {
    execute();
    return () => { sequence.current++; };
  }, [execute]);
  useEffect(() => {
    onEditing(Boolean(editor));
    return () => onEditing(false);
  }, [editor, onEditing]);
  useEffect(() => {
    if (busy || editor || !data) return;
    const refresh = () => { if (!document.hidden) execute("list", {}, true); };
    window.addEventListener("focus", refresh);
    const timer = setInterval(refresh, 60000);
    return () => { window.removeEventListener("focus", refresh); clearInterval(timer); };
  }, [busy, editor, data, execute]);

  function edit(project) {
    setError("");
    setNotice("");
    setEditor(project);
  }
  function archive(project) {
    const message = project.archived ? "복원하면 참여연구원이 다시 볼 수 있습니다." : "보관하면 참여연구원의 목록에서 숨겨집니다.";
    if (window.confirm(`${project.title}\n${message} 계속할까요?`)) {
      execute(project.archived ? "restore" : "archive", { id: project.id, revision: project.revision });
    }
  }
  const today = todayInSeoul();
  const onlyArchived = canManage && data?.projects.length > 0 && data.projects.every(p => p.archived);
  const items = (data?.projects || []).filter(p =>
    (filter === "all" ? !p.archived : phase(p, today) === filter) &&
    [p.title, p.code, p.investigator, p.sponsor].some(value => value.toLowerCase().includes(query.trim().toLowerCase()))
  );
  return (
    <section className="portal-panel project-panel">
      {notice && <p role="status">{notice}</p>}
      {error && <div className="portal-alert" role="alert">{error}</div>}
      {editor ? (
        <ProjectEditor project={editor} roster={data.roster} busy={busy}
          save={values => execute("save", values)} cancel={() => edit(null)} />
      ) : (
        <>
          <div className="portal-row">
            <h2>{canManage ? "연구과제 관리" : "참여 연구과제"}</h2>
            <div className="portal-controls">
              <button aria-label="과제 새로고침" disabled={busy} onClick={() => execute()}><RefreshCw size={17} /></button>
              {canManage && <button className="portal-primary" disabled={busy || !data} onClick={() => edit({ participants: [] })}>
                <Plus size={17} /> 새 과제
              </button>}
            </div>
          </div>
          {busy && !data && <p role="status">과제를 불러오고 있습니다…</p>}
          {data && <>
            <div className="project-tools">
              <label><Search size={17} /><input type="search" aria-label="연구과제 검색" placeholder="과제명, 번호, 책임자, 지원기관"
                value={query} onChange={event => setQuery(event.target.value)} /></label>
              <select aria-label="연구과제 상태" value={filter} onChange={event => setFilter(event.target.value)}>
                {Object.entries(filters).filter(([key]) => canManage || key !== "archived")
                  .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </div>
            {!items.length ? (
              <div className="project-empty">
                <FolderKanban size={36} strokeWidth={1.5} />
                <strong>{data.projects.length ? "조건에 맞는 과제가 없습니다." : canManage ? "아직 등록된 과제가 없습니다." : "참여 중인 과제가 없습니다."}</strong>
                {data.projects.length
                  ? <button onClick={() => { setFilter(onlyArchived ? "archived" : "all"); setQuery(""); }}>
                    {onlyArchived ? "보관함 보기" : "목록 다시 보기"}
                  </button>
                  : <span>{canManage ? "새 과제를 등록하고 참여연구원을 지정해 주세요." : "과제 배정은 관리자나 총무에게 문의해 주세요."}</span>}
              </div>
            ) : items.map(p => (
              <ProjectItem key={p.id} project={p} status={phase(p, today)} canManage={canManage} busy={busy}
                open={open === p.id} toggle={() => setOpen(open === p.id ? null : p.id)}
                edit={() => edit(p)} archive={() => archive(p)} />
            ))}
          </>}
        </>
      )}
    </section>
  );
}
