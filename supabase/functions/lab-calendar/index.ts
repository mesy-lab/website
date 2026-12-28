import { createClient } from "npm:@supabase/supabase-js@2.121.0";
import { JWT } from "npm:google-auth-library@11.0.2";
import { calendarKey, pull, push } from "./calendar.js";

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
  const { from, to } = (await req.json().catch(() => ({}))) || {};
  const date = (s: unknown) =>
    typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s));
  if (!date(from) || !date(to) || to < from || Date.parse(to) - Date.parse(from) > 93 * 86400000)
    return json({}, 400);
  const lab = env("CALENDAR_LAB"),
    leave = env("CALENDAR_LEAVE");
  if (!lab || !leave || !env("CALENDAR_SERVICE_ACCOUNT")) return json({ connected: false });
  const calendars: Record<string, string> = {
    lab,
    trip: env("CALENDAR_TRIP") || lab,
    project: env("CALENDAR_PROJECT") || lab,
    leave,
  };
  if ([lab, calendars.trip, calendars.project].includes(leave)) return json({ connected: false });
  try {
    const credentials = JSON.parse(env("CALENDAR_SERVICE_ACCOUNT"));
    const jwt = new JWT({
      email: credentials.client_email,
      key: credentials.private_key,
      scopes: ["https://www.googleapis.com/auth/calendar.events"],
    });
    const { token } = await jwt.getAccessToken();
    if (!token) throw Error("auth");
    const server = createClient(url, env("SUPABASE_SERVICE_ROLE_KEY"));
    const { data: jobs, error: failure } = await server.rpc("lab_calendar_flush");
    if (failure) throw failure;
    const results = await Promise.allSettled(
      jobs.map(async (item: { kind: string; id: string; revision: number }) => {
        await push(token, calendars[calendarKey(item.kind)], item);
        const { error } = await server.rpc("lab_calendar_flush", { ack: item.id, version: item.revision });
        if (error) throw error;
      }),
    );
    // The leave calendar is a projection only. Never import reasons or edits from it.
    const sources = Object.entries(calendars).filter(
      ([key, id], index) => key !== "leave" && Object.values(calendars).indexOf(id) === index,
    );
    const items = (await Promise.all(sources.map(([kind, id]) => pull(token, id, kind, from, to)))).flat();
    return json({
      connected: true,
      items,
      retry: results.some((x) => x.status === "rejected") || jobs.length === 10,
    });
  } catch {
    return json({ connected: false, retry: true });
  }
});
