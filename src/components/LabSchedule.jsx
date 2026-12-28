import React, { useEffect, useRef, useState } from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Plus,
  RefreshCw,
  Users,
  Palmtree,
  X,
} from "lucide-react";
import {
  absent,
  add,
  balance,
  calendarItems,
  category,
  charges,
  googleUsage,
  isLeave,
  kinds,
  label,
  month,
  overlaps,
  period,
  range,
  seoul,
  statuses,
  term,
  termName,
  types,
  weekday,
  weekStart,
} from "../schedule.js";
import "./lab-schedule.css";

const errors = {
  stale_item: "다른 사람이 먼저 변경했습니다. 새로고침 후 확인해 주세요.",
  no_workday: "근무일이 없는 휴가가 생깁니다. 날짜와 공휴일을 확인해 주세요.",
  leave_limit: "대기 중인 신청을 포함해 학기별 휴가 한도를 초과합니다.",
  overlap_leave: "같은 시간에 이미 신청하거나 승인된 휴가가 있습니다.",
  invalid_leave: "오늘 이후 날짜를 선택하고 반차는 하루만 신청해 주세요.",
  inactive_owner: "활동 중인 구성원만 승인할 수 있습니다.",
};
const md = (d) => d.slice(5).replace("-", "/");
const yearOf = (day) => Number(term(day).slice(0, 4));
const bounds = (day) => ({ from: weekStart(month(day)), to: add(weekStart(month(day)), 41) });
const refItem = ({ id, revision }) => ({ id, revision });
const daysOfWeek = [..."일월화수목금토"];
const byTime = (a, b) => (a.first_day + (a.begins || "")).localeCompare(b.first_day + (b.begins || ""));
const rowsInYear = (x, y) => overlaps(x, y + "-03-01", add(y + 1 + "-03-01", -1));
function Dialog({ title, close, children, busy, error }) {
  const ref = useRef();
  useEffect(() => {
    const el = ref.current;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="sc-dialog"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="portal-row">
        <h2>{title}</h2>
        <button aria-label="닫기" disabled={busy} onClick={close}>
          <X size={18} />
        </button>
      </div>
      <fieldset disabled={busy}>{children}</fieldset>
      {error && (
        <div className="portal-alert" role="alert">
          {error}
        </div>
      )}
    </dialog>
  );
}

function Editor({ item, leave, account, data, events, save }) {
  const [v, set] = useState(item);
  const field = (key) => ({
    value: v[key] ?? "",
    onChange: (e) => {
      const value = e.target.value;
      const next = { ...v, [key]: value };
      if (key === "first_day" && (value > v.last_day || v.first_day === v.last_day)) next.last_day = value;
      if (leave && next.kind !== "full") next.last_day = next.first_day;
      if (next.last_day !== next.first_day) next.weeks = 1;
      set(next);
    },
  });
  const parts = leave
    ? Object.keys(charges(v, data.holidays)).map(t => {
        const before = balance(data, account.id, t, v.id).left;
        const proposed = { ...v, id: "preview", status: "pending", owner_id: account.id };
        const items = [...data.items.filter(x => x.id !== v.id), proposed];
        const left = balance({ ...data, items }, account.id, t).left;
        return { t, cost: before - left, left };
      })
    : [];
  const conflicts = events.filter((x) => overlaps(x, v.first_day, v.last_day));
  const timed = !!v.begins || !!v.finishes;
  const invalid = leave
    ? !parts.length || parts.some((x) => x.left < 0)
    : timed && (!v.begins || !v.finishes || (v.first_day === v.last_day && v.begins >= v.finishes));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid)
          save(leave ? "apply" : "event", { ...v, begins: v.begins || null, finishes: v.finishes || null });
      }}
    >
      <div className="sc-fields">
        <label>
          {leave ? "휴가 유형" : "분류"}
          <select {...field("kind")} disabled={!leave && !!v.id}>
            {Object.entries(leave ? types : kinds)
              .filter(([k]) => leave || (k !== "leave" && (account.role !== "member" || k === "trip")))
              .map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
          </select>
        </label>
        {leave ? (
          <label>
            신청자
            <input readOnly value={account.name} />
          </label>
        ) : (
          <label>
            제목
            <input required maxLength={140} pattern=".*\S.*" {...field("title")} />
          </label>
        )}
        <label>
          시작일
          <input
            required
            type="date"
            min={leave ? data.today : "2000-01-01"}
            max="2100-12-31"
            {...field("first_day")}
          />
        </label>
        <label>
          종료일
          <input
            required
            type="date"
            min={v.first_day}
            max={v.first_day ? add(v.first_day, leave ? 90 : 365) : undefined}
            disabled={leave && v.kind !== "full"}
            {...field("last_day")}
          />
        </label>
        {!leave && (
          <>
            <label>
              시작 시간
              <input type="time" {...field("begins")} />
            </label>
            <label>
              종료 시간
              <input type="time" {...field("finishes")} />
            </label>
            <label>
              장소
              <input maxLength={120} {...field("place")} />
            </label>
            <label>
              매주 반복 횟수
              <input
                type="number"
                min="1"
                max="52"
                required
                disabled={v.first_day !== v.last_day}
                {...field("weeks")}
              />
            </label>
            <label className="sc-wide">
              상세 내용 · 구성원과 캘린더에 공유
              <textarea maxLength={1000} {...field("details")} />
            </label>
            <small className="sc-wide">
              시간을 비우면 종일 일정입니다. 하루짜리 일정은 매주 반복할 수 있습니다.
            </small>
          </>
        )}
        {leave && (
          <>
            <div className="sc-info sc-wide">
              {parts.map((x) => (
                <div key={x.t}>
                  {termName(x.t)} · {x.cost}일 차감 · 신청 후 잔여 <b>{x.left}일</b>
                </div>
              ))}
              {invalid && (
                <b>
                  {parts.length
                    ? "학기별 잔여 일수를 초과합니다."
                    : "주말·공휴일을 제외한 근무일을 선택하세요."}
                </b>
              )}
              <small>
                주말·등록된 공휴일 제외 · 반차 0.5일 ·{" "}
                {data.auto ? "신청 즉시 승인" : "관리자 또는 총무 승인 후 확정"}
              </small>
              {v.last_day >= "2028-03-01" && (
                <small>2028학년도부터 공휴일은 관리자 등록 내역을 확인하세요.</small>
              )}
            </div>
            <label className="sc-wide">
              사유 (선택) · 본인 및 승인 담당자만 열람
              <textarea maxLength={400} {...field("reason")} />
            </label>
            {!!conflicts.length && (
              <div className="sc-info sc-wide">
                <b>같은 기간의 일정 {conflicts.length}건</b>
                {conflicts.slice(0, 6).map((x, i) => (
                  <small key={i}>
                    {md(x.first_day)} · {label(x)}
                  </small>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <div className="portal-actions">
        <button className="portal-primary" disabled={invalid}>
          {v.id ? "변경 저장" : leave ? "휴가 신청" : "일정 등록"}
        </button>
      </div>
    </form>
  );
}

function Calendar({ cursor, setCursor, events, open, create, data }) {
  const [view, viewAs] = useState(() => (window.matchMedia("(max-width: 660px)").matches ? "list" : "month"));
  const [owner, choose] = useState("");
  const [hidden, hide] = useState([]);
  const [drag, setDrag] = useState(null);
  const week = view === "week";
  const first = week ? weekStart(cursor) : bounds(cursor).from;
  const last = week ? add(first, 6) : weekStart(add(month(cursor, 1), -1));
  const dates = range(first, week ? last : add(last, 6));
  const filtered = events.filter((x) => !hidden.includes(category(x)) && (!owner || x.owner_id === owner));
  const list = filtered.filter((x) => overlaps(x, month(cursor), add(month(cursor, 1), -1)));
  const shift = (n) => setCursor(week ? add(cursor, n * 7) : month(cursor, n));
  const chip = (x) => (
    <button
      type="button"
      key={x.id + x.first_day}
      className={"sc-chip " + category(x)}
      title={label(x)}
      onClick={() => open(x)}
    >
      {x.begins && x.begins.slice(0, 5) + " "}
      {label(x)}
    </button>
  );
  return (
    <>
      <div className="portal-row sc-toolbar">
        <div className="portal-controls">
          <button aria-label="이전" onClick={() => shift(-1)}>
            <ChevronLeft size={16} />
          </button>
          <strong>
            {week
              ? first.slice(0, 4) + "년 " + md(first) + " – " + md(last)
              : cursor.slice(0, 4) + "년 " + Number(cursor.slice(5, 7)) + "월"}
          </strong>
          <button aria-label="다음" onClick={() => shift(1)}>
            <ChevronRight size={16} />
          </button>
          <button onClick={() => setCursor(data.today)}>오늘</button>
        </div>
        <div className="portal-controls">
          <select aria-label="구성원 필터" value={owner} onChange={(e) => choose(e.target.value)}>
            <option value="">전체 구성원</option>
            {data.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          {Object.entries({ month: "월간", week: "주간", list: "목록" }).map(([k, t]) => (
            <button key={k} aria-pressed={view === k} onClick={() => viewAs(k)}>
              {t}
            </button>
          ))}
        </div>
      </div>
      <div className="sc-filters">
        {Object.entries({ ...kinds, professor: "교수님 일정" }).map(([k, t]) => (
          <label key={k} className={k}>
            <input
              type="checkbox"
              checked={!hidden.includes(k)}
              onChange={() => hide(hidden.includes(k) ? hidden.filter((h) => h !== k) : [...hidden, k])}
            />
            {t}
          </label>
        ))}
      </div>
      {view === "list" ? (
        <div className="sc-list">
          {list.map((x) => (
            <div className="sc-row" key={x.id + x.first_day}>
              <strong>
                {md(x.first_day)}
                {x.first_day !== x.last_day ? " – " + md(x.last_day) : ""}
              </strong>
              {chip(x)}
            </div>
          ))}
          {!list.length && <p>이번 달에 표시할 일정이 없습니다.</p>}
        </div>
      ) : (
        <div className="sc-scroll">
          <div
            className={"sc-grid" + (week ? " weekly" : "")}
            onPointerLeave={() => setDrag(null)}
            onPointerCancel={() => setDrag(null)}
          >
            {daysOfWeek.map((d) => (
              <div className="sc-dow" key={d}>
                {d}
              </div>
            ))}
            {dates.map((d) => {
              const holiday = data.holidays.includes(d);
              const active = drag && d >= [...drag].sort()[0] && d <= [...drag].sort()[1];
              return (
                <div
                  key={d}
                  className={[
                    "sc-day",
                    d === data.today ? "today" : "",
                    !week && month(d) !== month(cursor) ? "muted" : "",
                    active ? "selected" : "",
                    holiday || !weekday(d) ? "red" : "",
                  ].join(" ")}
                  onPointerDown={(e) => {
                    if (e.pointerType === "mouse" && e.button === 0 && !e.target.closest(".sc-chip"))
                      setDrag([d, d]);
                  }}
                  onPointerEnter={() => {
                    if (drag) setDrag([drag[0], d]);
                  }}
                  onPointerUp={() => {
                    if (drag) {
                      setDrag(null);
                      create(...[drag[0], d].sort());
                    }
                  }}
                >
                  <button
                    className="sc-date"
                    aria-label={d + " 일정 등록"}
                    onClick={(e) => {
                      if (!e.detail || !window.matchMedia("(pointer:fine)").matches) create(d, d);
                    }}
                  >
                    {Number(d.slice(-2))}
                  </button>
                  {holiday && <small>공휴일</small>}
                  {filtered.filter((x) => overlaps(x, d)).map(chip)}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

function Absences({ data, cursor, setCursor, events }) {
  const start = weekStart(cursor);
  const dates = range(start, add(start, 6));
  const columns = dates.map((d) => absent(events, d, data.holidays));
  return (
    <>
      <div className="portal-row sc-toolbar">
        <h3>주간 부재 일정</h3>
        <div className="portal-controls">
          <button onClick={() => setCursor(add(cursor, -7))}>이전 주</button>
          <button onClick={() => setCursor(data.today)}>이번 주</button>
          <button onClick={() => setCursor(add(cursor, 7))}>다음 주</button>
        </div>
      </div>
      <div className="sc-scroll">
        <table>
          <thead>
            <tr>
              <th>구성원</th>
              {dates.map((d) => (
                <th key={d}>
                  {md(d)} {daysOfWeek[weekday(d)]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.members.map((m) => (
              <tr key={m.id}>
                <th>{m.name}</th>
                {columns.map((c, i) => (
                  <td key={i}>
                    {c
                      .filter((x) => x.owner_id === m.id)
                      .map((x) => (
                        <div className={"sc-tag " + category(x)} key={x.id}>
                          {types[x.kind] || "출장"}
                        </div>
                      ))}
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <th>부재 인원</th>
              {columns.map((c, i) => (
                <td key={i}>{new Set(c.map((x) => x.owner_id).filter(Boolean)).size}명</td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}

function LeavePanel({ data, account, manage, year, changeYear, show, open, save }) {
  const keys = [year + "-03-01", year + "-09-01"];
  const admin = account.role === "admin";
  const [pending, onlyPending] = useState(false);
  const records = [...data.items, ...googleUsage(data)].filter(
    (x) => isLeave(x) && (manage || x.owner_id === account.id) && rowsInYear(x, year),
  ).sort((a,b) => b.first_day.localeCompare(a.first_day));
  const visible = records.filter((x) => !pending || x.status === "pending");
  const summary = data.members.map((m) => ({ ...m, terms: keys.map((k) => balance(data, m.id, k)) }));
  return (
    <>
      <div className="portal-row sc-toolbar">
        <div className="portal-controls">
          <button aria-label="이전 학년도" onClick={() => changeYear(year - 1)}>
            <ChevronLeft size={16} />
          </button>
          <strong>{year}학년도</strong>
          <button aria-label="다음 학년도" onClick={() => changeYear(year + 1)}>
            <ChevronRight size={16} />
          </button>
        </div>
        {manage && (
          <div className="portal-controls">
            {admin && <button onClick={() => show({ type: "settings" })}>휴가 설정</button>}
            <button
              onClick={async () => {
                const { exportLeave } = await import("../leaveExport.js");
                exportLeave(year, summary, records, data.holidays);
              }}
            >
              Excel 다운로드
            </button>
          </div>
        )}
      </div>
      {manage ? (
        <div className="sc-scroll">
          <table>
            <thead>
              <tr>
                <th rowSpan="2">구성원</th>
                {keys.map((t) => (
                  <th key={t} colSpan="5">
                    {termName(t)} · {md(t)} ~ {md(add(month(t, 6), -1))}
                  </th>
                ))}
              </tr>
              <tr>
                {keys.flatMap((t) =>
                  ["부여", "사용", "예정", "대기", "잔여"].map((n) => <th key={t + n}>{n}</th>),
                )}
              </tr>
            </thead>
            <tbody>
              {summary.map((m) => (
                <tr key={m.id}>
                  <th>{m.name}</th>
                  {m.terms.map((b, i) => (
                    <React.Fragment key={i}>
                      <td>
                        {admin ? (
                          <button
                            title="개인별 부여 일수 조정"
                            aria-label={m.name + " " + termName(keys[i]) + " 부여 일수 조정"}
                            onClick={() =>
                              show({ type: "adjust", member: m, term: keys[i], days: b.allowance })
                            }
                          >
                            {b.allowance}일
                          </button>
                        ) : (
                          b.allowance
                        )}
                      </td>
                      <td>{b.used}</td>
                      <td>{b.planned}</td>
                      <td>{b.pending}</td>
                      <td>
                        <b>{b.left}</b>
                      </td>
                    </React.Fragment>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="sc-terms">
          {keys.map((key) => {
            const b = balance(data, account.id, key);
            return (
              <section key={key} className={term(data.today) === key ? "current" : ""}>
                <h3>
                  {termName(key)} {key === term(data.today) && <small>이번 학기</small>}
                </h3>
                <small>
                  {key} ~ {add(month(key, 6), -1)}
                </small>
                <div className="sc-balance">
                  <strong>{b.left}일</strong> 잔여 / {b.allowance}일
                </div>
                <progress max={b.allowance || 1} value={b.allowance - b.left} />
                <div>
                  사용 {b.used}일　예정 {b.planned}일　대기 {b.pending}일
                </div>
              </section>
            );
          })}
        </div>
      )}
      <p>
        학기별 기본 7일 · 이월 및 선사용 불가 · 대기 중인 신청도 잔여 일수에서 제외됩니다.
        {manage && admin ? " 부여 일수를 누르면 조정할 수 있습니다." : ""}
      </p>
      <p>
        Google 휴가는 학생 이름이 한 명에게만 일치할 때 반영됩니다. 포털 신청과 겹치는 시간은 한 번만 차감하며,
        아래에는 추가로 차감된 근무일만 Google 휴가로 표시합니다.
      </p>
      <div className="portal-row">
        <h3>{manage ? "전체" : "내"} 휴가 내역</h3>
        <button aria-pressed={pending} onClick={() => onlyPending(!pending)}>
          승인 대기 {records.filter((x) => x.status === "pending").length}건
        </button>
      </div>
      {!visible.length && <p>표시할 휴가가 없습니다.</p>}
      {visible.map((x) => (
        <div className="sc-row" key={x.id}>
          <div>
            <strong>{label(x)}</strong>
            <small>
              {period(x)} ·{" "}
              {Object.entries(charges(x, data.holidays))
                .map(([t, n]) => termName(t) + " " + n + "일")
                .join(" / ")}
            </small>
            {x.reason && <small>신청 사유 · {x.reason}</small>}
            {x.decision && <small>반려 사유 · {x.decision}</small>}
          </div>
          <div className="portal-controls">
            <b>{statuses[x.status]}</b>
            {x.status !== "google" && <button onClick={() => open(x)}>상세</button>}
            {manage && x.status === "pending" && x.owner_id !== account.id && (
              <>
                <button onClick={() => show({ type: "reject", item: x })}>반려</button>
                <button className="portal-primary" onClick={() => save("approve", refItem(x))}>
                  승인
                </button>
              </>
            )}
          </div>
        </div>
      ))}
    </>
  );
}

function Settings({ data, save }) {
  const [day, setDay] = useState(data.today);
  const remove = data.holidays.includes(day);
  return (
    <>
      <h3>휴가 신청 방식</h3>
      <p>{data.auto ? "신청 즉시 승인" : "관리자·총무 승인제"} · 변경 후 새 신청부터 적용됩니다.</p>
      <button onClick={() => save("mode", { auto: !data.auto })}>
        {data.auto ? "승인제" : "자율 등록제"}로 변경
      </button>
      <h3>공휴일 관리</h3>
      <p>주말과 등록한 공휴일은 자동으로 제외됩니다. 변경하면 기존 휴가도 다시 계산됩니다.</p>
      <label>
        공휴일 날짜
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
      </label>
      <p>
        {day.slice(0, 4)}년 ·{" "}
        {data.holidays
          .filter((d) => d.startsWith(day.slice(0, 4)))
          .map(md)
          .join(", ") || "등록된 공휴일 없음"}
      </p>
      <button disabled={!day} onClick={() => save("holiday", { first_day: day, remove })}>
        {remove ? "공휴일 해제" : "공휴일 추가"}
      </button>
    </>
  );
}

function Detail({ item: x, account, show, travel, save, data }) {
  const original = x.original || x;
  const mine = x.owner_id === account.id;
  const staff = account.role !== "member";
  const leave = isLeave(x);
  const edit = !x.external && (leave ? mine && x.status === "pending" : staff || mine);
  const cancel =
    (!x.external || (x.source === "leave" && isLeave(original) && !original.external)) &&
    ["approved", "pending"].includes(x.status) &&
    (staff || (mine && (!leave || x.status === "pending" || original.first_day >= data.today)));
  return (
    <>
      <h3>{label(x)}</h3>
      <p>
        {period(x)} {x.place && " · " + x.place}
      </p>
      {x.weeks > 1 && <p>매주 {x.weeks}회 · 수정과 삭제는 전체 반복 일정에 적용됩니다.</p>}
      {x.details && <p className="sc-details">{x.details}</p>}
      {x.guests?.length > 0 && <p>참석자 · {x.guests.join(", ")}</p>}
      {x.source === "leave" ? (
        <p>
          {x.original
            ? "Google 캘린더에 표시된 일정입니다. 승인 내역과 차감 일수는 휴가 관리에서 확인하세요."
            : !x.owner_id
              ? "학생을 한 명으로 확인할 수 없어 차감하지 않습니다. Google 일정 제목에 학생의 성명을 입력하세요."
              : x.unclearHalf
                ? "반차 시간대가 없어 차감하지 않습니다. Google 제목에 오전 반차 또는 오후 반차로 표시하세요."
                : (data.members.find(m => m.id === x.owner_id)?.name || "학생") +
                  " · Google 휴가입니다. 주말·공휴일과 포털 신청에 이미 반영된 시간은 제외합니다."}
        </p>
      ) : leave && (
        <p>
          {statuses[x.status]} {x.reason && " · " + x.reason} {x.decision && " · " + x.decision}
        </p>
      )}
      {x.link && (
        <a href={x.link} rel="noopener noreferrer" target="_blank">
          Google Calendar에서 열기 ↗
        </a>
      )}
      <div className="portal-controls">
        {x.kind === "trip" && <button onClick={() => travel(x)}>출장 서류 작성</button>}
        {edit && (
          <button onClick={() => show({ type: leave ? "leave" : "event", item: original })}>수정</button>
        )}
        {cancel && (
          <button
            onClick={() => {
              if (window.confirm(leave ? "휴가 신청을 취소할까요?" : "일정을 삭제할까요?"))
                save("cancel", refItem(original));
            }}
          >
            {leave ? "신청 취소" : "일정 삭제"}
          </button>
        )}
      </div>
    </>
  );
}

export default function LabSchedule({ request, account, client, travel }) {
  const [cursor, setCursor] = useState(seoul);
  const [page, select] = useState("calendar");
  const [year, changeYear] = useState(() => yearOf(seoul()));
  const [data, update] = useState(null);
  const [projects, setProjects] = useState([]);
  const [google, setGoogle] = useState(null);
  const [modal, show] = useState(null);
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [notice, tell] = useState("");
  const [refresh, again] = useState(0);
  const staff = account.role !== "member";
  const { from, to } = bounds(cursor);
  const syncYear = page === "mine" || page === "management" ? year : yearOf(cursor);
  const rpc = (action = "list", payload = {}) => request(action, payload, "lab_schedule");
  useEffect(() => {
    let live = true;
    const tick = setInterval(() => {
      if (!document.hidden && !modal && !busy) again((n) => n + 1);
    }, 120000);
    async function load() {
      try {
        const [next, projectData] = await Promise.all([rpc(), request("list", {}, "lab_projects")]);
        if (!live) return;
        update(next);
        setProjects(
          projectData.projects
            .filter((p) => !p.archived)
            .map((p) => ({
              id: "project-" + p.id,
              title: p.title + " 종료",
              kind: "deadline",
              external: true,
              first_day: p.ends_on,
              last_day: p.ends_on,
              status: "approved",
            })),
        );
      } catch (e) {
        if (live) {
          update(null);
          fail(
            e.code === "42501"
              ? "구성원 권한을 확인해 주세요."
              : "일정을 불러오지 못했습니다. 연결과 일정 데이터베이스 설정을 확인해 주세요.",
          );
        }
        return;
      }
      if (!client || !live) return;
      try {
        const result = await client.functions.invoke("lab-calendar", { body: { from, to, year: syncYear } });
        if (live && result.data?.leaveSynced) {
          const refreshed = await rpc();
          if (live) update(refreshed);
        }
        if (live) setGoogle(result.error ? { connected: false } : { ...result.data, from, to });
      } catch {
        if (live) setGoogle({ connected: false });
      }
    }
    if (!busy && !modal) load();
    return () => {
      live = false;
      clearInterval(tick);
    };
  }, [from, to, syncYear, refresh, busy, !!modal]);
  async function save(action, payload) {
    if (busy) return;
    lock(true);
    fail("");
    tell("");
    try {
      if (client && (action === "apply" || action === "approve")) {
        const targetYear = action === "apply" ? yearOf(payload.first_day) : year;
        const sync = await client.functions.invoke("lab-calendar", { body: { from, to, year: targetYear } });
        if (sync.data?.leaveSynced) update(await rpc());
      }
      const result = await rpc(action, payload);
      update(result);
      show(null);
      if (action === "apply") {
        select("mine");
        changeYear(yearOf(payload.first_day));
      }
      if (action === "event") {
        select("calendar");
        setCursor(payload.first_day);
      }
      tell(
        {
          apply: result.auto ? "휴가가 등록되었습니다." : "휴가 신청을 접수했습니다.",
          approve: "휴가를 승인했습니다.",
          reject: "신청을 반려했습니다.",
          cancel: "취소했습니다.",
        }[action] || "저장했습니다.",
      );
    } catch (e) {
      fail(
        errors[e.message] ||
          (e.code === "42501"
            ? "이 작업을 할 권한이 없습니다."
            : "저장하지 못했습니다. 입력값과 연결을 확인해 주세요."),
      );
    } finally {
      lock(false);
    }
  }
  function reload() {
    fail("");
    tell("");
    again((n) => n + 1);
  }
  const alert = error && !modal && (
    <div role="alert" className="portal-alert">
      {error}
    </div>
  );
  if (!data)
    return (
      <section className="portal-panel">
        {alert}
        {error ? <button onClick={reload}>다시 확인</button> : <p>일정을 불러오는 중입니다…</p>}
      </section>
    );
  const today = data.today;
  const events = [...calendarItems(data.items, google, data.members), ...projects].sort(byTime);
  const todayEvents = events.filter((x) => overlaps(x, today) && !isLeave(x));
  const away = [
    ...new Set(
      absent(events, today, data.holidays)
        .map((x) => x.owner_id)
        .filter(Boolean),
    ),
  ];
  const mine = balance(data, account.id, term(today));
  const open = (item) => show({ type: "detail", item });
  const create = (a = today, b = a) =>
    show({ type: "event", item: { first_day: a, last_day: b, kind: staff ? "lab" : "trip", weeks: 1 } });
  const titles = {
    event: "일정 등록",
    leave: "휴가 신청",
    detail: "일정 상세",
    settings: "휴가 설정",
    adjust: "부여 일수 조정",
    reject: "신청 반려",
  };
  const pending = data.items.filter((x) => x.status === "pending" && x.owner_id !== account.id);
  const nav = {
    calendar: "통합 캘린더",
    mine: "내 휴가 관리",
    absence: "부재 일정",
    ...(staff ? { management: "휴가 관리" + (pending.length ? " (" + pending.length + ")" : "") } : {}),
  };
  const names = away.map((id) => data.members.find((m) => m.id === id)?.name).filter(Boolean);
  return (
    <section className="portal-panel sc">
      <div className="portal-row">
        <h2>연구실 일정</h2>
        <div className="portal-controls">
          <button disabled={busy} onClick={() => create()}>
            <Plus size={16} />
            일정 등록
          </button>
          <button
            className="portal-primary"
            disabled={busy}
            onClick={() => show({ type: "leave", item: { kind: "full", first_day: today, last_day: today } })}
          >
            <Plus size={16} />
            휴가 신청
          </button>
        </div>
      </div>
      <div className="sc-stats">
        <button
          onClick={() => {
            setCursor(today);
            select("calendar");
          }}
        >
          <CalendarDays />
          <span>
            오늘 일정 <b>{todayEvents.length}건</b>
            <small>{todayEvents[0]?.title || md(today) + " · 일정 없음"}</small>
          </span>
        </button>
        <button
          onClick={() => {
            setCursor(today);
            select("absence");
          }}
        >
          <Users />
          <span>
            오늘 부재 <b>{away.length}명</b>
            <small>{names.join(", ") || "등록된 부재 없음"}</small>
          </span>
        </button>
        <button
          onClick={() => {
            changeYear(yearOf(today));
            select("mine");
          }}
        >
          <Palmtree />
          <span>
            내 잔여 휴가 <b>{mine.left}일</b>
            <small>
              {termName(term(today))} · 총 {mine.allowance}일
            </small>
          </span>
        </button>
      </div>
      {alert}
      {client && google && !google.leaveSynced && (
        <p role="status">Google 휴가를 갱신하지 못했습니다. 마지막으로 동기화한 내역을 사용합니다.</p>
      )}
      {notice && !modal && <p role="status">{notice}</p>}
      <div className="sc-nav">
        {Object.entries(nav).map(([k, t]) => (
          <button
            key={k}
            aria-pressed={page === k}
            onClick={() => {
              select(k);
              fail("");
              tell("");
              if (k === "management" && pending.length) changeYear(yearOf(pending[0].first_day));
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <fieldset disabled={busy}>
        {page === "calendar" ? (
          <Calendar {...{ cursor, setCursor, events, data, create, open }} />
        ) : page === "absence" ? (
          <Absences {...{ cursor, setCursor, events, data }} />
        ) : (
          <LeavePanel
            key={page}
            manage={page === "management"}
            {...{ account, data, year, changeYear, show, open, save }}
          />
        )}
      </fieldset>
      <div className="portal-row sc-footer">
        <div className="portal-controls">
          <button aria-label="새로고침" onClick={reload} disabled={busy}>
            <RefreshCw size={14} />
          </button>
          <small>
            {!client
              ? "미리보기 · 가상 일정"
              : !google
                ? "Google 연결 확인 중…"
                : google.retry
                  ? "Google 동기화 대기 · 자동 재시도"
                  : google.connected
                    ? "Google Calendar 연결됨"
                    : "Google 미연결 · 포탈에만 저장"}
          </small>
        </div>
        <a href="https://calendar.google.com/calendar/u/0/r" target="_blank" rel="noopener noreferrer">
          Google Calendar 열기 <ExternalLink size={14} />
        </a>
      </div>
      {modal && (
        <Dialog
          title={modal.item?.id && ["event", "leave"].includes(modal.type) ? "수정" : titles[modal.type]}
          busy={busy}
          error={error}
          close={() => {
            show(null);
            fail("");
          }}
        >
          {["leave", "event"].includes(modal.type) && (
            <Editor leave={modal.type === "leave"} item={modal.item} {...{ account, data, events, save }} />
          )}
          {modal.type === "detail" && <Detail item={modal.item} {...{ account, show, travel, save, data }} />}
          {modal.type === "settings" && <Settings {...{ data, save }} />}
          {modal.type === "adjust" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save("allowance", {
                  member_id: modal.member.id,
                  term: modal.term,
                  days: Number(e.target.elements.days.value),
                });
              }}
            >
              <label>
                {modal.member.name} · {termName(modal.term)}
                <input
                  type="number"
                  required
                  name="days"
                  min="0"
                  max="180"
                  step="0.5"
                  defaultValue={modal.days}
                />
              </label>
              <div className="portal-actions">
                <button className="portal-primary">저장</button>
              </div>
            </form>
          )}
          {modal.type === "reject" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save("reject", { ...refItem(modal.item), decision: e.target.elements.reason.value.trim() });
              }}
            >
              <label>
                {modal.item.name} · 반려 사유
                <textarea name="reason" required maxLength={400} />
              </label>
              <div className="portal-actions">
                <button className="portal-primary">반려</button>
              </div>
            </form>
          )}
        </Dialog>
      )}
    </section>
  );
}
