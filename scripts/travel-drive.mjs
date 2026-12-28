import { randomUUID, createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { OAuth2Client } from "google-auth-library";
import { PDFDocument } from "pdf-lib";
import { MAX_BYTES, MAX_PAGES } from "../src/travelPdf.js";

const origin = "http://127.0.0.1:5180";
const prefix = "/api/travel/";
const callback = origin + prefix + "callback";
const owner = "mechatronics.hy@gmail.com";
const folderName = "MESY Lab 출장서류";
const folderType = "application/vnd.google-apps.folder";
const driveScope = "https://www.googleapis.com/auth/drive.file";
const root = "https://www.googleapis.com/drive/v3/files";
const directory = path.join(homedir(), ".mesy-lab-portal");
const settings = path.join(directory, "travel-drive.json");

function fail(code, status = 400) {
  throw Object.assign(new Error(code), { publicCode: code, status });
}

async function readSettings() {
  try { return JSON.parse(await readFile(settings, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function persist(data) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = settings + "." + randomUUID();
  await writeFile(file, JSON.stringify(data), { flag: "wx", mode: 0o600 });
  await rename(file, settings);
}

function google(config) {
  const client = new OAuth2Client(config.clientId, config.secret, callback);
  if (config.refresh) client.setCredentials({ refresh_token: config.refresh });
  return client;
}

async function access(config) {
  if (!config.refresh || !config.folder) fail("connect", 409);
  try { return (await google(config).getAccessToken()).token; }
  catch (error) {
    if (error.response?.data?.error === "invalid_grant") fail("expired", 409);
    fail("drive", 502);
  }
}

async function drive(token, url, options = {}) {
  const response = await fetch(url, {
    ...options, redirect: "error", signal: AbortSignal.timeout(90000),
    headers: { Authorization: "Bearer " + token, ...options.headers },
  });
  if (response.status === 401) fail("expired", 409);
  if (!response.ok) fail("drive", 502);
  return response;
}

export async function checkFolder(token, id) {
  if (!/^[\w-]+$/.test(id)) fail("folder", 409);
  const folder = await (await drive(token, root + "/" + id +
    "?fields=name,mimeType,ownedByMe,owners(emailAddress),shared,trashed")).json();
  if (folder.name !== folderName || folder.mimeType !== folderType ||
      !folder.ownedByMe || folder.owners?.[0]?.emailAddress !== owner ||
      folder.shared !== false || folder.trashed !== false) fail("folder", 409);
}

async function connectFolder(token, existing) {
  let id = existing;
  if (!id) {
    const q = "trashed=false and 'root' in parents and mimeType='" + folderType +
      "' and appProperties has { key='mesyPortal' and value='travel' }";
    const matches = await (await drive(token, root + "?" + new URLSearchParams({ q, fields: "files(id)" }))).json();
    if (matches.files.length > 1) fail("folder", 409);
    id = matches.files[0]?.id;
    if (!id) {
      const created = await drive(token, root + "?fields=id", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: folderName, mimeType: folderType, parents: ["root"], appProperties: { mesyPortal: "travel" } }),
      });
      id = (await created.json()).id;
    }
  }
  await checkFolder(token, id);
  return id;
}

export function travelName(date, name, destination) {
  const clean = value => value.replace(/[^\p{L}\p{N} ._()-]/gu, "").trim().slice(0, 45);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10) !== date || !clean(destination)) fail("fields");
  return [date.replaceAll("-", ""), clean(name) || "구성원", clean(destination), "출장서류.pdf"].join("_");
}

// Drive app properties make a retry after a lost response safe.
export async function upload(token, folder, name, bytes, submission) {
  await checkFolder(token, folder);
  const q = "trashed=false and '" + folder + "' in parents and appProperties has { key='submission' and value='" + submission + "' }";
  const previous = await (await drive(token, root + "?" + new URLSearchParams({ q, fields: "files(name,size)" }))).json();
  if (previous.files.length) {
    if (Number(previous.files[0].size) !== bytes.length) fail("drive", 502);
    return previous.files[0].name;
  }
  const start = await drive(token, "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=name,size", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Upload-Content-Type": "application/pdf", "X-Upload-Content-Length": String(bytes.length) },
    body: JSON.stringify({ name, mimeType: "application/pdf", parents: [folder], appProperties: { submission } }),
  });
  const location = new URL(start.headers.get("location"));
  if (location.origin !== "https://www.googleapis.com" || !location.pathname.startsWith("/upload/drive/")) fail("drive", 502);
  const complete = await drive(token, location, {
    method: "PUT", headers: { "Content-Type": "application/pdf" }, body: bytes,
  });
  const result = await complete.json();
  if (result.name !== name || Number(result.size) !== bytes.length) fail("drive", 502);
  return result.name;
}

async function readBody(req, max) {
  if (Number(req.headers["content-length"]) > max) fail("size", 413);
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > max) fail("size", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function activeMember(authorization, env) {
  if (!/^Bearer [\w.-]+$/.test(authorization || "")) fail("auth", 401);
  const response = await fetch(new URL("/rest/v1/rpc/lab_portal", env.VITE_SUPABASE_URL), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
    headers: { authorization, apikey: env.VITE_SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "state" }),
  });
  if (!response.ok) fail("auth", 403);
  const me = await response.json();
  if (!me.id || me.status !== "active") fail("auth", 403);
  return me;
}

export async function validatePdf(bytes) {
  if (bytes.length > MAX_BYTES || bytes.subarray(0, 5).toString() !== "%PDF-") fail("pdf");
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    if (!pdf.getPageCount() || pdf.getPageCount() > MAX_PAGES) fail("pdf");
  } catch { fail("pdf"); }
}

export function travelMiddleware(env) {
  let pending;
  const uploads = new Map();
  return async (req, res, next) => {
    if (!req.url.startsWith(prefix)) return next();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    const url = new URL(req.url, origin);
    const action = url.pathname.slice(prefix.length);
    const send = (data, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const finish = code => {
      res.writeHead(303, { Location: "/portal/?drive=" + code + "#travel" });
      res.end();
    };
    try {
      if (req.headers.host !== "127.0.0.1:5180" || req.socket.remoteAddress !== "127.0.0.1") fail("local", 403);
      if (action === "callback" && req.method === "GET") {
        const flow = pending;
        if (!flow || flow.until < Date.now() || flow.state !== url.searchParams.get("state")) return finish("state");
        pending = null;
        const code = url.searchParams.get("code");
        if (!code) return finish("cancel");
        const client = google(flow.config);
        const { tokens } = await client.getToken({ code, codeVerifier: flow.verifier });
        const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: flow.config.clientId });
        const user = ticket.getPayload();
        if (!user.email_verified || user.email !== owner) return finish("owner");
        if (!tokens.refresh_token || !tokens.scope?.split(" ").includes(driveScope)) return finish("scope");
        const folder = await connectFolder(tokens.access_token, flow.config.folder);
        await persist({ ...flow.config, folder, refresh: tokens.refresh_token });
        return finish("ready");
      }
      if (req.method !== "POST" || req.headers.origin !== origin) fail("local", 403);
      const me = await activeMember(req.headers.authorization, env);
      const config = await readSettings();
      if (action === "status") {
        const info = { ready: false, setup: !config.clientId, folder: me.role === "admin" ? config.folder : undefined };
        if (config.folder && config.refresh) {
          try {
            await checkFolder(await access(config), config.folder);
            info.ready = true;
          } catch (error) { info.problem = error.publicCode || "drive"; }
        }
        return send(info);
      }
      if (action === "connect") {
        if (me.role !== "admin") fail("auth", 403);
        if (!config.clientId) {
          const data = JSON.parse((await readBody(req, 4096)).toString());
          if (!/^818787020948-[\w-]+\.apps\.googleusercontent\.com$/.test(data.clientId) ||
              !/^GOCSPX-[\w-]+$/.test(data.secret)) fail("config");
          config.clientId = data.clientId;
          config.secret = data.secret;
          await persist(config);
        }
        const client = google(config);
        const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
        pending = { config, state: randomUUID(), verifier: codeVerifier, until: Date.now() + 600000 };
        return send({ url: client.generateAuthUrl({
          scope: ["openid", "email", driveScope], prompt: "consent", access_type: "offline", login_hint: owner,
          state: pending.state, code_challenge_method: "S256", code_challenge: codeChallenge,
        }) });
      }
      if (action !== "save" || req.headers["content-type"] !== "application/pdf") fail("pdf");
      const destination = decodeURIComponent(req.headers["x-trip-destination"] || "");
      const name = travelName(req.headers["x-trip-date"], me.name, destination);
      const bytes = await readBody(req, MAX_BYTES);
      await validatePdf(bytes);
      const submission = createHash("sha256").update(me.id).update(name).update(bytes).digest("hex");
      if (!uploads.has(submission)) {
        uploads.set(submission, access(config).then(token => upload(token, config.folder, name, bytes, submission))
          .finally(() => uploads.delete(submission)));
      }
      return send({ name: await uploads.get(submission) });
    } catch (error) {
      const reason = error.publicCode || "drive";
      if (action === "callback") return finish(reason);
      return send({ error: reason }, error.status || 502);
    }
  };
}
