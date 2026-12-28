export const kinds = {
  lab: "연구실",
  trip: "학회·출장",
  project: "연구과제",
  deadline: "마감",
  leave: "휴가",
  other: "기타",
};
export const types = { full: "종일 휴가", am: "오전 반차", pm: "오후 반차" };
export const statuses = { pending: "승인 대기", approved: "승인", rejected: "반려", cancelled: "취소" };
export const isLeave = (item) => Object.hasOwn(types, item.kind);
export const category = (item) => (isLeave(item) ? "leave" : item.kind);
export const seoul = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date());
export const iso = (time) => new Date(time).toISOString().slice(0, 10);
export const add = (date, n) => iso(Date.parse(date) + n * 86400000);
export const weekday = (day) => new Date(day).getUTCDay();
export const weekStart = (day) => add(day, -weekday(day));
export function month(day, offset = 0) {
  return iso(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + offset, 1));
}
export function range(from, to) {
  if (!from || !to || from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000) return [];
  return Array.from({ length: 1 + (Date.parse(to) - Date.parse(from)) / 86400000 }, (_, i) => add(from, i));
}
export function term(day) {
  const m = Number(day.slice(5, 7));
  return Number(day.slice(0, 4)) - (m < 3) + (m >= 3 && m <= 8 ? "-03-01" : "-09-01");
}
export const termName = (t) => t.slice(0, 4) + "학년도 " + (t.endsWith("03-01") ? "1" : "2") + "학기";
export const working = (d, holidays) => weekday(d) % 6 !== 0 && !holidays.includes(d);
export const charged = (x, holidays) => range(x.first_day, x.last_day).filter((d) => working(d, holidays));
export function charges(x, holidays) {
  const byTerm = {};
  for (const day of charged(x, holidays)) {
    const key = term(day);
    byTerm[key] = (byTerm[key] || 0) + (x.kind === "full" ? 1 : 0.5);
  }
  return byTerm;
}
export function balance(data, id, key, exclude) {
  const allowance = data.allowances.find((t) => t.member_id === id && t.term === key)?.days ?? 7;
  let used = 0,
    planned = 0,
    pending = 0;
  for (const item of data.items) {
    if (
      !isLeave(item) ||
      item.owner_id !== id ||
      item.id === exclude ||
      !["approved", "pending"].includes(item.status)
    )
      continue;
    const cost = item.kind === "full" ? 1 : 0.5;
    for (const d of charged(item, data.holidays)) {
      if (term(d) !== key) continue;
      if (item.status === "pending") pending += cost;
      else if (d <= data.today) used += cost;
      else planned += cost;
    }
  }
  return { allowance, used, planned, pending, left: allowance - used - planned - pending };
}
export function occurrences(items) {
  return items
    .filter((x) => x.status === "approved")
    .flatMap((x) =>
      Array.from({ length: x.weeks || 1 }, (_, i) => ({
        ...x,
        original: x,
        first_day: add(x.first_day, i * 7),
        last_day: add(x.last_day, i * 7),
      })),
    );
}
export const overlaps = (x, start, end = start) => x.first_day <= end && x.last_day >= start;
export function absent(items, day, holidays) {
  return items.filter(
    (x) => overlaps(x, day) && (x.kind === "trip" || (isLeave(x) && working(day, holidays))),
  );
}
export const label = (x) =>
  (isLeave(x) || x.kind === "trip") && x.name ? x.name + " · " + x.title : x.title;
export const period = (x) =>
  x.first_day +
  (x.last_day !== x.first_day ? " ~ " + x.last_day : "") +
  (x.begins ? " · " + x.begins.slice(0, 5) + "–" + x.finishes.slice(0, 5) : "");

// Google expands recurring events and can move individual instances. Prefer
// those occurrences inside the fetched window once a common event is synced.
export function calendarItems(items, google) {
  const local = occurrences(items);
  if (!google?.connected) return local;
  const shared = new Map(
    items
      .filter((x) => x.status === "approved" && !isLeave(x) && x.kind !== "trip" && !x.dirty)
      .map((x) => [x.id, x]),
  );
  const visible = local.filter((x) => !shared.has(x.id) || !overlaps(x, google.from, google.to));
  for (const x of google.items) {
    if (!x.portalId) visible.push(x);
    else if (shared.has(x.portalId)) {
      const base = shared.get(x.portalId);
      visible.push({
        ...x,
        kind: base.kind,
        owner_id: base.owner_id,
        original: base,
        external: false,
        weeks: base.weeks,
      });
    }
  }
  return visible;
}
