import React, { useEffect, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { ArrowRight, BriefcaseBusiness, CalendarDays, CircleUserRound, Clock3, FolderKanban, LockKeyhole, LogOut, RefreshCw, ShoppingBag, Users } from "lucide-react";
import ResearchProjects from "./ResearchProjects.jsx";
import { SignatureProfile } from "./Signatures.jsx";
import { portalConfigured, portalKey, portalUrl } from "../portalConfig.js";
import "./lab-portal.css";

const TravelDocuments = React.lazy(() => import("./TravelDocuments.jsx"));
const LabSchedule = React.lazy(() => import("./LabSchedule.jsx"));
const PurchaseDocuments = React.lazy(() => import("./PurchaseDocuments.jsx"));
function portalPage() {
  return { "#schedule":"schedule", "#travel": "travel", "#purchase": "purchase", "#receipt": "purchase", "#approvals":"purchase" }[location.hash] || "profile";
}

const needsHttps = location.protocol === "http:" && location.hostname === "mesy.hanyang.ac.kr";
if (needsHttps) location.replace("https://mesy.hanyang.ac.kr" + location.pathname + location.search + location.hash);
const client = !needsHttps && portalConfigured && location.pathname.replace(/\/+$/, "").endsWith("/portal") ? createClient(portalUrl, portalKey, {
  auth: { flowType: "pkce", detectSessionInUrl: true, storage: window.sessionStorage },
}) : null;
// GitHub Pages has no local middleware. Never forward tokens or uploads to its /api paths.
const localClient = import.meta.env.DEV && location.origin === "http://127.0.0.1:5180" ? client : null;

const roleNames = { admin: "관리자", member: "구성원", manager: "총무" };
const statusNames = { pending: "승인 대기", active: "활동 중", disabled: "접근 중지" };
const fields = [
  ["name", "이름", 60], ["english_name", "영문 이름", 100], ["student_id", "학번", 30],
  ["program", "과정 / 직위", 50], ["affiliation", "소속", 100], ["phone", "연락처", 30],
];

async function rpc(action, payload = {}, endpoint = "lab_portal") {
  const { data, error } = await client.rpc(endpoint, { action, payload });
  if (error) throw error;
  return data;
}

function PortalFrame({ children, compact = false }) {
  return (
    <section className={compact ? "portal portal-compact" : "portal"}>
      <div className="portal-banner">
        <div className="portal-width">
          <div className="portal-kicker"><LockKeyhole size={15} /> MESY LAB WORKSPACE</div>
          <h1>Lab Portal</h1>
        </div>
        <svg className="portal-drawing" aria-hidden="true" viewBox="-200 -200 400 400" fill="none" stroke="currentColor">
          {[55, 63, 112, 128, 163, 170].map(r => <circle key={r} r={r} />)}
          {Array.from({ length: 72 }, (_, i) => (
            <path key={i} d={i % 3 ? "M0 163v-6" : "M0 163v-16"} transform={`rotate(${5 * i})`} />
          ))}
          {Array.from({ length: 8 }, (_, i) => (
            <g key={i} transform={`rotate(${45 * i})`}>
              <circle cy="87" r="11" /><circle cy="87" r="6" /><path d="M0 0V200" strokeDasharray="9 5 2 5" />
            </g>
          ))}
          <path stroke="#ffbe59" strokeWidth="2" d="M0 -170A170 170 0 0 0 -170 0M-10 0H10M0 -10V10" />
        </svg>
      </div>
      <div className="portal-width portal-content">{children}</div>
    </section>
  );
}

function SignIn({ failed }) {
  const [error, setError] = useState(failed);
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState(client ? "checking" : "pending");
  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let mounted = true;
    async function checkProvider() {
      try {
        const response = await fetch(new URL("/auth/v1/settings", portalUrl), {
          headers: { apikey: portalKey },
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Auth unavailable");
        const settings = await response.json();
        if (mounted) setProvider(settings.external?.google ? "ready" : "pending");
      } catch {
        if (mounted) setProvider("offline");
      } finally {
        clearTimeout(timeout);
      }
    }
    checkProvider();
    return () => {
      mounted = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, []);
  async function login() {
    setBusy(true);
    try {
      sessionStorage.setItem("mesy-return", ["#receipt","#approvals"].includes(location.hash) ? location.hash.slice(1) : portalPage());
      const { error } = await client.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: new URL(import.meta.env.BASE_URL + "portal/", location.origin).href,
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) throw error;
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  return (
    <div className="portal-panel portal-entry">
      <h2>구성원 로그인</h2>
      <p>MESY Lab 구성원 전용 공간입니다.<br />처음 방문하셨다면 로그인 후 승인을 신청해 주세요.</p>
      <button className="portal-primary" disabled={provider !== "ready" || busy} onClick={login}>
        {provider === "checking" ? "로그인 서비스 확인 중…" : busy ? "Google로 이동 중…" : "Google 계정으로 로그인"} <ArrowRight size={18} />
      </button>
      {provider === "pending" && <p className="portal-note">로그인 서비스 연결을 준비 중입니다.</p>}
      {provider === "offline" && <div role="alert">로그인 서비스에 연결할 수 없습니다.
        <button onClick={() => location.reload()}>다시 시도</button>
      </div>}
      {error && <p role="alert">로그인을 완료하지 못했습니다. 다시 시도해 주세요.</p>}
    </div>
  );
}

function Access({ account, run, busy }) {
  const pending = account.status === "pending";
  return (
    <div className="portal-panel portal-entry">
      {account.status === "new" ? (
        <form onSubmit={event => {
          event.preventDefault();
          run("request", { name: event.currentTarget.elements.namedItem("name").value.trim() });
        }}>
          <h2>구성원 승인 신청</h2>
          <p>관리자가 이름과 로그인 이메일을 확인한 뒤 접근을 승인합니다.</p>
          <label>이름<input name="name" required pattern=".*\S.*" maxLength={60} autoComplete="name" /></label>
          <button className="portal-primary" disabled={busy}>승인 신청하기</button>
        </form>
      ) : (
        <>
          {pending ? <Clock3 size={30} /> : <LockKeyhole size={30} />}
          <h2>{pending ? "승인 대기 중입니다" : "접근이 제한되었습니다"}</h2>
          <p>{pending ? "관리자가 신청을 확인하면 포털이 열립니다." : "연구실 관리자에게 문의해 주세요."}</p>
          <button disabled={busy} onClick={() => run("state")}><RefreshCw size={16} /> 승인 상태 확인</button>
        </>
      )}
    </div>
  );
}

function Profile({ account, run, busy }) {
  return (
    <form className="portal-panel" onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      run("profile", Object.fromEntries(fields.map(([key]) => [key, values.get(key).trim()])));
    }}>
      <h2>내 정보</h2>
      <p>이름 외의 항목은 선택 사항입니다. 입력한 정보는 공개 홈페이지에 표시되지 않습니다.</p>
      <div className="portal-fields">
        {fields.map(([key, label, limit]) => (
          <label key={key}>{label}{key === "name" && " (필수)"}
            <input name={key} defaultValue={account[key]} maxLength={limit} type={key === "phone" ? "tel" : "text"}
              required={key === "name"} pattern={key === "name" ? ".*\\S.*" : undefined} />
          </label>
        ))}
      </div>
      <div className="portal-actions"><button className="portal-primary" disabled={busy}>변경사항 저장</button></div>
    </form>
  );
}

function Members({ rows, run, busy }) {
  function change(member, action, title, role) {
    if (window.confirm(`${member.name} (${member.email})\n‘${title}’ 작업을 진행할까요?`)) {
      run(action, { id: member.id, role });
    }
  }
  return (
    <section className="portal-panel">
      <div className="portal-row">
        <h2>구성원 관리</h2>
        <button disabled={busy} onClick={() => run("members")}><RefreshCw size={16} /> 새로고침</button>
      </div>
      <p>이름과 이메일을 연구실 명단과 대조한 뒤 승인해 주세요. 재승인 시 일반 구성원으로 복귀합니다.</p>
      {rows.map(m => (
        <div className="portal-row portal-member" key={m.id}>
          <div><strong>{m.name}</strong> · {m.status === "active" ? roleNames[m.role] : statusNames[m.status]}
            <small>{m.email}</small>
          </div>
          {m.role !== "admin" && (
            <div className="portal-controls">
              {m.status === "active" ? (
                <button disabled={busy} onClick={() => change(m, "set_role", "역할 변경", m.role === "member" ? "manager" : "member")}>
                  {m.role === "manager" ? "총무 해제" : "총무 지정"}
                </button>
              ) : (
                <button className="portal-primary" disabled={busy} onClick={() => change(m, "approve", "구성원 승인")}>
                  {m.status === "pending" ? "승인" : "재승인"}
                </button>
              )}
              {m.status !== "disabled" && (
                <button disabled={busy} onClick={() => change(m, "disable", m.status === "active" ? "접근 중지" : "신청 거절")}>
                  {m.status === "active" ? "접근 중지" : "거절"}
                </button>
              )}
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

export function Workspace({ email, logout, request = rpc }) {
  const [account, setAccount] = useState(null);
  const [rows, setRows] = useState(null);
  const [page, setPage] = useState(portalPage);
  const [trip, setTrip] = useState(null);
  const purchaseDirty = React.useRef(false);
  const [editingProject, setEditingProject] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const sequence = React.useRef(0);

  const run = React.useCallback(async (action, payload, quiet = false) => {
    const ticket = ++sequence.current;
    if (!quiet) {
      setBusy(true);
      setMessage("");
      setError("");
    }
    try {
      const result = await request(action, payload);
      if (ticket !== sequence.current) return;
      if (["state", "request", "profile"].includes(action)) {
        setAccount(result);
        if (result.role !== "admin") setRows(null);
        if (action === "profile") setMessage("내 정보를 저장했습니다.");
      } else {
        const list = action === "members" ? result : await request("members");
        if (ticket !== sequence.current) return;
        setRows(list);
        setPage("members");
        if (action !== "members") setMessage("구성원 정보를 변경했습니다.");
      }
    } catch (e) {
      if (ticket !== sequence.current) return;
      if (action === "state" || e.code === "42501") {
        setAccount(null);
        setRows(null);
      }
      setError("요청을 처리하지 못했습니다. 연결과 접근 권한을 확인한 뒤 다시 시도해 주세요.");
    } finally {
      if (ticket === sequence.current) setBusy(false);
    }
  }, [request]);

  useEffect(() => {
    run("state");
    return () => { sequence.current++; };
  }, [run]);
  useEffect(() => {
    if (!account || busy) return;
    const check = () => {
      if (!document.hidden) run("state", {}, true);
    };
    const timer = setInterval(check, 60000);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [account, busy, run]);

  const active = account?.status === "active";
  function switchPage(page, preset = null) {
    if (page === "purchase" && ["#receipt","#approvals"].includes(location.hash)) return;
    if (page !== "purchase" && purchaseDirty.current && !window.confirm("작성 중인 구매 서류가 사라집니다. 이동할까요?")) return;
    setTrip(preset);
    history.replaceState(null, "", location.pathname + (["travel", "purchase","schedule"].includes(page) ? "#" + page : ""));
    setMessage("");
    setError("");
    if (page === "members") return run("members");
    setRows(null);
    setPage(page);
  }
  return (
    <PortalFrame compact={!active}>
      <div className="portal-row portal-account">
        <div>{active && <strong>{account.name} · {roleNames[account.role]}</strong>}<small>{account?.email ?? email}</small></div>
        <button disabled={busy} onClick={async () => {
          const { error } = await logout();
          if (error) setError("로그아웃하지 못했습니다. 다시 시도해 주세요.");
        }}><LogOut size={16} /> 로그아웃</button>
      </div>
      {error && <div className="portal-alert" role="alert">{error} <button onClick={() => run("state")} disabled={busy}>다시 확인</button></div>}
      {!account && !error && <p role="status">구성원 정보를 확인하고 있습니다…</p>}
      {account && !active && <Access {...{ account, run, busy }} />}
      {active && (
        <>
          <nav className="portal-controls portal-tabs" aria-label="포털 메뉴">
            <button aria-pressed={page === "profile"} disabled={busy || editingProject} onClick={() => switchPage("profile")}>
              <CircleUserRound size={17} /> 내 정보
            </button>
            <button aria-pressed={page === "projects"} disabled={busy || editingProject} onClick={() => switchPage("projects")}>
              <FolderKanban size={17} /> 연구과제
            </button>
            <button aria-pressed={page === "schedule"} disabled={busy || editingProject} onClick={() => switchPage("schedule")}>
              <CalendarDays size={17} /> 연구실 일정
            </button>
            <button aria-pressed={page === "travel"} disabled={busy || editingProject} onClick={() => switchPage("travel")}>
              <BriefcaseBusiness size={17} /> 출장 서류
            </button>
            <button aria-pressed={page === "purchase"} disabled={busy || editingProject} onClick={() => switchPage("purchase")}>
              <ShoppingBag size={17} /> 구매 서류
            </button>
            {account.role === "admin" && (
              <button aria-pressed={!!rows} disabled={busy || editingProject} onClick={() => switchPage("members")}>
                <Users size={17} /> 구성원 관리
              </button>
            )}
          </nav>
          {message && <p role="status">{message}</p>}
          {page === "purchase" ? (
            <React.Suspense fallback={<p role="status">구매 서류를 여는 중입니다…</p>}>
              <PurchaseDocuments account={account} request={request} dirty={purchaseDirty} client={client} localClient={localClient} />
            </React.Suspense>
          ) : page === "schedule" ? (
            <React.Suspense fallback={<p role="status">일정을 여는 중입니다…</p>}>
              <LabSchedule key={account.id+account.role} account={account} request={request} client={client}
                travel={item=>switchPage("travel",item)} />
            </React.Suspense>
          ) : page === "travel" ? (
            <React.Suspense fallback={<p role="status">출장 서류를 여는 중입니다…</p>}>
              <TravelDocuments account={account} client={localClient} trip={trip} />
            </React.Suspense>
          ) : page === "projects" ? (
            <ResearchProjects key={account.role} account={account} request={request} onEditing={setEditingProject} />
          ) : rows && account.role === "admin" ? (
            <Members {...{ rows, run, busy }} />
          ) : <><Profile {...{ account, run, busy }} />{client && <SignatureProfile client={client} account={account}/>}</>}
        </>
      )}
    </PortalFrame>
  );
}

const callback = new URLSearchParams(window.location.search);
const returned = callback.has("code") || callback.has("error") || location.hash.includes("error=");

export default function LabPortal() {
  const [user, setUser] = useState(client ? undefined : null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    document.title = "Lab Portal | MESY Lab";
    if (!client) return;
    const { data } = client.auth.onAuthStateChange((event, session) => {
      setUser(session?.user ?? null);
      if (event === "INITIAL_SESSION" && returned) {
        setFailed(!session);
        const page = sessionStorage.getItem("mesy-return");
        sessionStorage.removeItem("mesy-return");
        history.replaceState(null, "", location.pathname + (["purchase", "receipt", "travel","approvals"].includes(page) ? "#" + page : ""));
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);
  if (user) return (
    <Workspace key={user.id} email={user.email} logout={() => client.auth.signOut({ scope: "local" })} />
  );
  return (
    <PortalFrame compact>
      {user === undefined ? <p role="status">로그인 상태를 확인하고 있습니다…</p> : <SignIn failed={failed} />}
    </PortalFrame>
  );
}
