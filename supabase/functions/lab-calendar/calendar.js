const dayAfter = (d) => new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10);
const dateAt = (value) => new Date(Date.parse(value) + 9 * 3600000).toISOString();
const origin = "https://www.googleapis.com/calendar/v3/calendars/";
export const eventId = (item) => "ae5" + item.id.replaceAll("-", "");
export const calendarKey = (k) =>
  ["full", "am", "pm"].includes(k) ? "leave" : k === "trip" ? "trip" : k === "project" ? "project" : "lab";
export function googleEvent(item) {
  const bucket = calendarKey(item.kind);
  const timed = (day, time) => ({ dateTime: day + "T" + time + "+09:00", timeZone: "Asia/Seoul" });
  return {
    summary: (["leave", "trip"].includes(bucket) ? item.name + " · " : "") + item.title,
    location: bucket === "leave" ? "" : item.place,
    description: bucket === "leave" ? "" : item.details,
    start: item.begins ? timed(item.first_day, item.begins) : { date: item.first_day },
    end: item.finishes ? timed(item.last_day, item.finishes) : { date: dayAfter(item.last_day) },
    recurrence: item.weeks > 1 ? ["RRULE:FREQ=WEEKLY;COUNT=" + item.weeks] : [],
    extendedProperties: { private: { mesyId: item.id } },
  };
}
export function readEvent(event, kind) {
  if (
    !event.start ||
    !event.end ||
    event.status === "cancelled" ||
    event.visibility === "private" ||
    event.visibility === "confidential"
  )
    return null;
  const all = !!event.start.date;
  const start = all ? event.start.date : dateAt(event.start.dateTime);
  const end = all ? event.end.date : dateAt(event.end.dateTime);
  const last =
    all || end.slice(11, 19) === "00:00:00"
      ? new Date(Date.parse(end) - 1).toISOString().slice(0, 10)
      : end.slice(0, 10);
  return {
    id: "google-" + event.id,
    portalId: event.extendedProperties?.private?.mesyId,
    kind,
    title: event.summary || "일정",
    first_day: start.slice(0, 10),
    last_day: last,
    begins: all ? null : start.slice(11, 16),
    finishes: all ? null : end.slice(11, 16),
    place: event.location,
    details: event.description?.slice(0, 1000),
    guests: event.attendees?.map((a) => a.displayName).filter(Boolean),
    link:
      event.htmlLink?.startsWith("https://www.google.com/calendar/") ||
      event.htmlLink?.startsWith("https://calendar.google.com/")
        ? event.htmlLink
        : null,
    external: true,
    status: "approved",
  };
}
export async function push(token, calendar, item) {
  const url = origin + encodeURIComponent(calendar) + "/events";
  const id = eventId(item);
  const send = (path, method, body) =>
    fetch(path, {
      method,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
  if (item.status === "cancelled") {
    const r = await send(url + "/" + id, "DELETE");
    if (!r.ok && ![404, 410].includes(r.status)) throw Error("delete");
    return;
  }
  const body = googleEvent(item);
  let r = await send(url, "POST", { ...body, id });
  if (r.status === 409) r = await send(url + "/" + id, "PATCH", body);
  if (!r.ok) throw Error("save");
}
export async function pull(token, calendar, kind, from, to) {
  const query = new URLSearchParams({
    singleEvents: "true",
    timeMin: from + "T00:00:00+09:00",
    timeMax: dayAfter(to) + "T00:00:00+09:00",
    maxResults: "1000",
    timeZone: "Asia/Seoul",
  });
  const events = [];
  do {
    const r = await fetch(origin + encodeURIComponent(calendar) + "/events?" + query, {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw Error("list");
    const page = await r.json();
    for (const raw of page.items || []) {
      const event = readEvent(raw, kind);
      if (event) events.push(event);
    }
    if (!page.nextPageToken) break;
    query.set("pageToken", page.nextPageToken);
  } while (true);
  return events;
}
