import { createClient } from "npm:@supabase/supabase-js@2.121.0";
import { JWT } from "npm:google-auth-library@11.0.2";
import { accessRole, calendarKey, pull, push } from "./calendar.js";
import { leaveSnapshot, leaveWindow } from "./leave.js";

const env = (name: string) => Deno.env.get(name) || "";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};
const json = (result: unknown, status = 200) => Response.json(result, { headers, status });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers });
  const authorization = req.headers.get("Authorization");
  if (req.method !== "POST" || !authorization?.startsWith("Bearer ")) return json({}, 401);
  const url = env("SUPABASE_URL");
  const user = createClient(url, env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: authorization } },
  });
  const { data: account, error } = await user.rpc("lab_schedule", { action: "access", payload: {} });
  if (error || account?.active !== true) return json({}, 403);
  const { from, to, year } = (await req.json().catch(() => ({}))) || {};
  const date = (s: unknown) =>
    typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s));
  if (!date(from) || !date(to) || to < from || Date.parse(to) - Date.parse(from) > 93 * 86400000)
    return json({}, 400);
  try {
    const server = createClient(url, env("SUPABASE_SERVICE_ROLE_KEY"));
    const credentials = env("CALENDAR_SERVICE_ACCOUNT")
      ? { ...JSON.parse(env("CALENDAR_SERVICE_ACCOUNT")), lab: env("CALENDAR_LAB"),
          leave: env("CALENDAR_LEAVE"), extra: env("CALENDAR_EXTRA") }
      : (await server.rpc("lab_calendar_config").throwOnError()).data;
    if (!credentials?.lab || !credentials.leave) return json({ connected: false });
    const { lab, leave, extra, professor } = credentials;
    const calendars: Record<string, string> = {
      lab, trip: env("CALENDAR_TRIP") || lab, project: env("CALENDAR_PROJECT") || lab, leave,
    };
    if ([lab, calendars.trip, calendars.project, extra].includes(leave)) return json({ connected: false });
    const jwt = new JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: ["https://www.googleapis.com/auth/calendar.events"],
    });
    const { token } = await jwt.getAccessToken();
    if (!token) throw Error("auth");
    const targets = [...new Set(Object.values(calendars))];
    if (professor?.calendar && (targets.includes(professor.calendar) || extra === professor.calendar)) {
      throw Error("calendar_source_conflict");
    }
    const roles = await Promise.all(targets.map(id => accessRole(token, id)));
    if (roles.some(role=>!["writerWithoutPrivateAccess","writer","owner"].includes(role)))
      throw Error("calendar_write_access");
    const { data: jobs, error: failure } = await server.rpc("lab_calendar_flush");
    if (failure) throw failure;
    const results = await Promise.allSettled(
      jobs.map(async (item: { kind: string; id: string; revision: number }) => {
        await push(token, calendars[calendarKey(item.kind)], item);
        const { error } = await server.rpc("lab_calendar_flush", { ack: item.id, version: item.revision });
        if (error) throw error;
      }),
    );
    // Read leave first so a duplicate invitation cannot expose its description.
    const sources = Object.entries(calendars).filter(
      ([key, id], index) => key !== "leave" && Object.values(calendars).indexOf(id) === index,
    );
    // Read-only sources are never routed to push().
    if (extra && !targets.includes(extra)) sources.push(["lab", extra]);
    const seen = new Set<string>();
    const items = [];
    let leaveLoaded = false;
    let leaveSynced = false;
    try {
      const leaveSeen = new Set<string>();
      const { a, b } = leaveWindow(from, year);
      const all = await pull(token, leave, "leave", a, b, leaveSeen);
      if (!Array.isArray(account.roster)) throw Error("missing_roster");
      const entries = leaveSnapshot(all, account.roster);
      if (from < a || to > b) {
        const current = await pull(token, leave, "leave", from, to, new Set());
        leaveSnapshot(current, account.roster);
        items.push(...current);
      } else {
        items.push(...all.filter(x => x.first_day <= to && x.last_day >= from));
      }
      for (const key of leaveSeen) seen.add(key);
      leaveLoaded = true;
      const sync = await server.rpc("lab_google_leave", { a, b, observed: account.observed, entries });
      leaveSynced = sync.data === true && !sync.error;
    } catch {
      // Do not suppress locally approved leave when Google cannot be read.
    }
    for (const [kind,id] of sources) items.push(...await pull(token,id,kind,from,to,seen));
    let professorFailed = false;
    if (professor?.calendar && professor?.member) {
      try {
        items.push(...await pull(token, professor.calendar, "lab", from, to, seen, professor.member));
      } catch {
        // Keep the existing calendars available if the owner withdraws access.
        professorFailed = true;
      }
    }
    return json({
      connected: true,
      leaveLoaded,
      leaveSynced,
      items,
      retry: !leaveSynced || professorFailed || results.some((x) => x.status === "rejected") || jobs.length === 10,
    });
  } catch {
    return json({ connected: false, retry: true });
  }
});
