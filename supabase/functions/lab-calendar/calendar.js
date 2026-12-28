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
export function readEvent(event, kind, professorId = null, ordinal = 0) {
  if (!event.start || !event.end || event.status === "cancelled") return null;
  const restricted = event.visibility === "private" || event.visibility === "confidential";
  if (!professorId && (restricted || (!event.summary && !event.iCalUID))) return null;
  const all = !!event.start.date;
  const start = all ? event.start.date : dateAt(event.start.dateTime);
  const end = all ? event.end.date : dateAt(event.end.dateTime);
  const last =
    all || end.slice(11, 19) === "00:00:00"
      ? new Date(Date.parse(end) - 1).toISOString().slice(0, 10)
      : end.slice(0, 10);
  const slot = {
    first_day: start.slice(0, 10),
    last_day: last,
    begins: all ? null : start.slice(11, 16),
    finishes: all ? null : end.slice(11, 16),
    external: true,
    status: "approved",
  };
  if (professorId) {
    // Only project display fields. Google may return anonymous busy blocks.
    const busy = restricted || !event.summary;
    if (busy && event.transparency === "transparent") return null;
    return {
      ...slot,
      id: "professor-" + ordinal,
      owner_id: professorId,
      source: "professor",
      kind: "lab",
      title: "박지혁 교수 · " + (busy ? "바쁨" : event.summary),
      ...(busy ? {} : { place: event.location, details: event.description?.slice(0, 1000) }),
    };
  }
  if (kind === "leave") {
    // This is a calendar entry, not an approval. Never forward notes, links,
    // guest data, or a private event from the leave calendar.
    if (!event.summary?.trim()) return null;
    const title = event.summary.trim();
    const half = title.includes("반차");
    const part = /오전/.test(title) ? "am" : /오후/.test(title) ? "pm" :
      slot.begins ? (slot.begins < "12:00" ? "am" : "pm") : null;
    return {
      ...slot,
      id: "google-leave-" + event.id,
      portalId: event.extendedProperties?.private?.mesyId,
      source: "leave",
      kind: half && part ? part : "full",
      ...(half && !part ? { unclearHalf: true } : {}),
      title,
    };
  }
  return {
    ...slot,
    id: "google-" + event.id,
    portalId: event.extendedProperties?.private?.mesyId,
    kind,
    title: event.summary || "일정",
    place: event.location,
    details: event.description?.slice(0, 1000),
    guests: event.attendees?.map((a) => a.displayName).filter(Boolean),
    link:
      event.htmlLink?.startsWith("https://www.google.com/calendar/") ||
      event.htmlLink?.startsWith("https://calendar.google.com/")
        ? event.htmlLink
        : null,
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
export async function pull(token, calendar, kind, from, to, seen = new Set(), professorId = null) {
  const query = new URLSearchParams({
    singleEvents: "true",
    timeMin: from + "T00:00:00+09:00",
    timeMax: dayAfter(to) + "T00:00:00+09:00",
    maxResults: "1000",
    timeZone: "Asia/Seoul",
  });
  if (professorId) {
    query.set("fields", "nextPageToken,items(status,visibility,transparency,summary,start,end,originalStartTime,iCalUID,location,description)");
  } else if (kind === "leave") {
    query.set("fields", "nextPageToken,items(id,status,visibility,summary,start,end,originalStartTime,iCalUID,extendedProperties/private)");
  }
  const events = [];
  do {
    const r = await fetch(origin + encodeURIComponent(calendar) + "/events?" + query, {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw Error("list");
    const page = await r.json();
    for (const raw of page.items || []) {
      const event = readEvent(raw, kind, professorId, events.length);
      if (!event) continue;
      // Compare occurrences across calendars even when time zone labels differ.
      const start = raw.originalStartTime || raw.start;
      const key = raw.iCalUID && JSON.stringify([raw.iCalUID, start.date || Date.parse(start.dateTime)]);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      events.push(event);
    }
    if (!page.nextPageToken) break;
    query.set("pageToken", page.nextPageToken);
  } while (true);
  return events;
}

// Check the write target without creating test events or fetching leave details.
export async function accessRole(token, calendar) {
  const url = origin + encodeURIComponent(calendar) + "/events?maxResults=1&fields=accessRole";
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("calendar_access");
  return (await response.json()).accessRole;
}
