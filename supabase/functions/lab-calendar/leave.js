// Shared by the Edge Function and the calendar. A single ambiguous name
// (including a collision with another person's given name) is never billed.
export function leaveOwner(title, members) {
  const tokens = title.normalize("NFC")
    .replace(/(?:오전|오후)?\s*(?:반차|휴가|연차)/gu, " ")
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const matches = members.filter(m => {
    const name = m.name.normalize("NFC").trim();
    return tokens.includes(name) || (/^[가-힣]{3,}$/u.test(name) && tokens.includes(name.slice(1)));
  });
  return matches.length === 1 && matches[0].student !== false ? matches[0].id : undefined;
}

export function leaveWindow(from, year) {
  const academic = +from.slice(0, 4) - Number(from.slice(5, 7) < "03");
  const anchor = Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : academic;
  return { a: (anchor - 1) + "-03-01", b: new Date(Date.UTC(anchor + 2, 2, 0)).toISOString().slice(0, 10) };
}

export function leaveSnapshot(events, roster) {
  const entries = [];
  for (const event of events) {
    if (event.source !== "leave" || event.portalId || /^google-leave-ae5[0-9a-f]{32}(?:_|$)/.test(event.id)) continue;
    const owner = leaveOwner(event.title, roster);
    event.owner_id = owner ?? null;
    if (!owner || event.unclearHalf) continue;
    entries.push({ owner_id: owner, first_day: event.first_day, last_day: event.last_day,
      slots: event.kind === "full" ? 3 : event.kind === "am" ? 1 : 2 });
  }
  return entries;
}
