import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { zipSync } from "fflate";
import { protect } from "./windows-protection.mjs";
import { fileName, makeHwp } from "../src/equipmentHwp.js";

const professor = "박지혁";
const reviewer = me => me.role === "admin" && me.name === professor && me.email === "jihyuk@hanyang.ac.kr";
const fail = status => { throw Object.assign(new Error("approval"), { status }); };
const commonKeys = "project code start end investigator sponsor manager phone college department team reported place room space unit fund";
const itemKeys = "kind name english title model amount acquired manufacturer country supplier businessNo asset purpose route years exemption importNo";

function fields(input, keys, required) {
  const record = {};
  for (const k of keys.split(" ")) {
    const value = input?.[k] ?? "";
    const max = ({project:240, sponsor:160, place:120, phone:30})[k] || 80;
    if (typeof value !== "string" || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) fail(400);
    record[k] = value.trim();
  }
  if (required.split(" ").some(k => !record[k])) fail(400);
  return record;
}

function date(value) {
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0,10) === value;
}

// Rebuild from allowed fields only. No client-supplied HWP, signature, or arbitrary item overrides.
function snapshot(input, validatePng) {
  const common = fields(input.common, commonKeys, "project sponsor phone place");
  if (common.investigator !== professor || !/\d/.test(common.phone) ||
      ![common.start,common.end,common.reported].every(date) || common.end < common.start ||
      !["","정부연구비","산업체연구비"].includes(common.fund)) fail(400);
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 20) fail(400);
  const items = input.items.map(raw => {
    const item = fields(raw, itemKeys, "name model kind");
    if (!["기계기구","집기·비품","소프트웨어"].includes(item.kind) ||
        !["","예","아니오","해당 없음"].includes(item.exemption) || !date(item.acquired) ||
        !/^[1-9]\d{0,11}$/.test(item.amount) || !/^\d{0,3}$/.test(item.years)) fail(400);
    item.photo = null;
    if (raw.photo != null) {
      if (typeof raw.photo !== "string" || raw.photo.length > 6000000) fail(413);
      const png = validatePng(Buffer.from(raw.photo,"base64"), 4500000);
      if (png.readUInt32BE(16) !== 1200 || png.readUInt32BE(20) !== 900) fail(415);
      item.photo = png.toString("base64");
    }
    return item;
  });
  return {common, items};
}

function generate({common,items}, signature) {
  const files = items.map((item,index) => [
    fileName(item,index),
    makeHwp(common,{...item,photo:item.photo && Buffer.from(item.photo,"base64")},signature),
  ]);
  return files.length === 1 ? files[0][1] : zipSync(Object.fromEntries(files),{level:0});
}

// DPAPI protects a random local key. Large pictures and completed files stay in
// authenticated encrypted blobs, with a separate nonce and context per field.
async function openStore(directory, crypt) {
  const { DatabaseSync } = await import("node:sqlite");
  await mkdir(directory,{recursive:true,mode:0o700});
  const db = new DatabaseSync(join(directory,"equipment.sqlite"));
  try {
    db.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY, data BLOB NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, owner TEXT NOT NULL, status TEXT NOT NULL, summary BLOB NOT NULL, draft BLOB NOT NULL, decision BLOB, result BLOB)");
    const keyRow = () => db.prepare("SELECT data FROM vault WHERE id=1").get();
    if (!keyRow()) db.prepare("INSERT OR IGNORE INTO vault VALUES (1,?)").run(await crypt(randomBytes(32),true));
    const key = await crypt(Buffer.from(keyRow().data),false);
    function seal(label,data) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm",key,nonce);
      cipher.setAAD(Buffer.from(label));
      return Buffer.concat([nonce,cipher.update(data),cipher.final(),cipher.getAuthTag()]);
    }
    function open(label,bytes) {
      const cipher = createDecipheriv("aes-256-gcm",key,bytes.subarray(0,12));
      cipher.setAAD(Buffer.from(label));
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]);
    }
    return {db,seal,open};
  } catch (error) { db.close(); throw error; }
}

export function equipmentApprovals(directory=join(homedir(),".mesy-lab-portal","approvals"),crypt=protect) {
  let connection;
  async function handle(action, input, me, signatures, validatePng, roster) {
    const review = reviewer(me);
    if (!input || typeof input !== "object" || me.status !== "active" || !me.id) fail(403);
    connection ??= openStore(directory,crypt).catch(error=>{ connection=null; throw error; });
    const {db,seal,open} = await connection;
    if (action === "submit") {
      if (review) fail(403);
      const draft = snapshot(input,validatePng);
      const id = randomUUID();
      const summary = {
        author:me.name,email:me.email,created:new Date().toISOString(),project:draft.common.project,
        count:draft.items.length,first:draft.items[0].name,total:draft.items.reduce((sum,i)=>sum+Number(i.amount),0),
      };
      db.prepare("INSERT INTO requests (id,owner,status,summary,draft) VALUES (?,?,'pending',?,?)")
        .run(id,me.id,seal(id+"summary",JSON.stringify(summary)),seal(id+"draft",JSON.stringify(draft)));
      return {id};
    }
    const describe = r => {
      const decision = r.decision && JSON.parse(open(r.id+"decision",r.decision));
      return {...JSON.parse(open(r.id+"summary",r.summary)),id:r.id,status:r.status,
        at:decision?.at,reason:decision?.reason};
    };
    if (action === "list") {
      const rows = db.prepare("SELECT id,status,summary,decision FROM requests WHERE owner=? OR ?=1 ORDER BY status='pending' DESC, rowid DESC")
        .all(me.id,Number(review));
      return {review,rows:rows.map(describe)};
    }
    if (typeof input.id !== "string") fail(400);
    const id = input.id;
    const row = db.prepare("SELECT id,owner,status,summary,decision FROM requests WHERE id=? AND (owner=? OR ?=1)")
      .get(id,me.id,Number(review));
    if (!row) fail(403);
    if (action === "download") {
      if (row.status !== "approved") fail(409);
      return open(id+"result",db.prepare("SELECT result FROM requests WHERE id=?").get(id).result);
    }
    const draft = () => JSON.parse(open(id+"draft",db.prepare("SELECT draft FROM requests WHERE id=?").get(id).draft));
    if (action === "detail") {
      const signer = review && row.status==="pending" ? await signatures.status(me) : null;
      return {...describe(row),...draft(),signatureVersion:signer?.version};
    }
    if (row.status !== "pending") fail(409);
    const decision = {by:me.id,at:new Date().toISOString()};
    let result = null;
    let status;
    if (action === "withdraw" && me.id === row.owner) {
      status = "withdrawn";
    } else if (review && me.id !== row.owner && action === "reject") {
      if (typeof input.reason !== "string" || !input.reason.trim() || input.reason.length>300) fail(400);
      decision.reason = input.reason.trim();
      status = "rejected";
    } else if (review && me.id !== row.owner && action === "approve") {
      if (input.confirmed !== true || !input.signatureVersion || Object.keys(input).some(k=>!["id","confirmed","signatureVersion"].includes(k))) fail(400);
      if (!(await roster()).some(u=>u.id===row.owner && u.status==="active")) fail(409);
      const entry = await signatures.read(me,input.signatureVersion);
      const data = draft();
      if (entry.name !== professor || data.common.investigator !== professor) fail(409);
      result = seal(id+"result",generate(data,Buffer.from(entry.image,"base64")));
      decision.version = input.signatureVersion;
      status = "approved";
    } else fail(403);
    // Atomic decision, signature audit and file publish. Only one pending transition can win.
    const change = db.prepare("UPDATE requests SET status=?,decision=?,result=? WHERE id=? AND status='pending'")
      .run(status,seal(id+"decision",JSON.stringify(decision)),result,id);
    if (change.changes!==1) fail(409);
    return {status};
  }
  handle.close = async () => { (await connection)?.db.close(); connection=null; };
  return handle;
}
