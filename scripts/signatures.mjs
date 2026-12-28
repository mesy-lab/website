import { randomUUID,createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile, unlink, appendFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { protect } from "./windows-protection.mjs";
import { activeMember } from "./travel-drive.mjs";
import { equipmentApprovals } from "./equipment-approvals.mjs";

const root=join(homedir(),".mesy-lab-portal","signatures");
const prefix="/api/signatures/";
const max=768*1024;
function fail(status) { throw Object.assign(new Error("signature"),{status}); }

// Only embedded, non-animated PNG pixel data. Discard metadata and comments.
export function signaturePng(png,limit=max) {
  if (png.length>limit || png.length<45 || png.subarray(0,8).toString("hex")!=="89504e470d0a1a0a" ||
      png.toString("ascii",12,16)!=="IHDR" || png.readUInt32BE(8)!==13) fail(415);
  const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
  if (!width || !height || width>2048 || height>1536 || png[24]!==8 ||
      ![2,6].includes(png[25]) || png[26] || png[27] || png[28]>1) fail(415);
  const chunks=[png.subarray(0,33)], pixels=[];
  for(let i=33;i+12<=png.length;){
    const end=i+12+png.readUInt32BE(i);
    if (end>png.length) fail(415);
    const tag=png.toString("ascii",i+4,i+8);
    if (tag==="IDAT") {
      chunks.push(png.subarray(i,end));
      pixels.push(png.subarray(i+8,end-4));
    }
    if (tag==="IEND" && end===i+12) {
      // Interlaced PNG uses seven Adam7 passes, each with its own filter bytes.
      const passes=png[28] ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
      const size=passes.reduce((sum,[x,y,dx,dy])=>{
        const cols=Math.ceil((width-x)/dx),lines=Math.ceil((height-y)/dy);
        return sum+(cols>0 && lines>0 ? (cols*(png[25]===6?4:3)+1)*lines : 0);
      },0);
      try {
        if (inflateSync(Buffer.concat(pixels),{maxOutputLength:size}).length!==size) fail(415);
      } catch { fail(415); }
      return Buffer.concat([...chunks,png.subarray(i,end)]);
    }
    i=end;
  }
  fail(415);
}

function fileFor(directory,id) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) fail(403);
  return join(directory,id+".dpapi");
}

export function signatureStore(directory=root,crypt=protect) {
  const version=bytes=>createHash("sha256").update(bytes).digest("hex");
  async function get(id) {
    try { return await readFile(fileFor(directory,id)); }
    catch (err) { if (err.code==="ENOENT") return null; throw err; }
  }
  return {
    async save(account,png,initial=false) {
      const data=signaturePng(png);
      const path=fileFor(directory,account.id);
      const bytes=await crypt(Buffer.from(JSON.stringify({
        id:account.id,name:account.name,registered:new Date().toISOString(),image:data.toString("base64"),
      })),true);
      await mkdir(directory,{recursive:true,mode:0o700});
      const tmp=initial ? path : path+"."+randomUUID();
      await writeFile(tmp,bytes,{flag:"wx",mode:0o600});
      if (!initial) await rename(tmp,path);
    },
    async remove(id) { await unlink(fileFor(directory,id)); },
    async status(account) {
      const bytes=await get(account.id);
      return bytes && {id:account.id,name:account.name,email:account.email,version:version(bytes)};
    },
    async read(account,expectedVersion) {
      const bytes=await get(account.id);
      if (!bytes || (expectedVersion && version(bytes)!==expectedVersion)) fail(409);
      const entry=JSON.parse((await crypt(bytes,false)).toString("utf8"));
      if (entry.id!==account.id) fail(403);
      return entry;
    },
    async record(actor,owner,kind,count) {
      await appendFile(join(directory,"usage.jsonl"),JSON.stringify({
        at:new Date().toISOString(),actor,owner,kind,count,
      })+"\n",{mode:0o600});
    },
  };
}

async function members(authorization,env) {
  const result=await fetch(new URL("/rest/v1/rpc/lab_portal",env.VITE_SUPABASE_URL),{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
    headers:{authorization,apikey:env.VITE_SUPABASE_PUBLISHABLE_KEY,"Content-Type":"application/json"},
    body:JSON.stringify({action:"members"}),
  });
  if (!result.ok) fail(403);
  return (await result.json()).filter(m=>m.status==="active");
}

async function body(req,limit) {
  const chunks=[];
  let size=0;
  for await(const chunk of req) {
    size+=chunk.length;
    if (size>limit) fail(413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function signatureMiddleware(env,{auth=activeMember,roster=members,store=signatureStore(),approvals=equipmentApprovals()}={}) {
  return async (req,res,next)=>{
    if (!req.url.startsWith(prefix)) return next();
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Content-Type","application/json; charset=utf-8");
    const send=value=>res.end(JSON.stringify(value));
    try {
      if (req.method!=="POST" || req.headers.host!=="127.0.0.1:5180" ||
          req.headers.origin!=="http://127.0.0.1:5180" || req.socket.remoteAddress!=="127.0.0.1") fail(403);
      const token=req.headers.authorization;
      const me=await auth(token,env);
      if (me.status!=="active") fail(403);
      const action=req.url.slice(prefix.length);
      if (action.startsWith("equipment/")) {
        if (req.headers["content-type"]!=="application/json") fail(415);
        const op=action.slice("equipment/".length);
        const bytes=await body(req,op==="submit" ? 110*1024*1024 : 4096);
        let input;
        try { input=JSON.parse(bytes.toString()); } catch { fail(400); }
        const value=await approvals(op,input,me,store,signaturePng,()=>roster(token,env));
        if (op!=="download") return send(value);
        res.setHeader("Content-Type","application/octet-stream");
        res.setHeader("X-Content-Type-Options","nosniff");
        return res.end(value);
      }
      if (action==="mine") {
        if (!await store.status(me)) return send(null);
        const {name,image,registered}=await store.read(me);
        return send({name,image,registered});
      }
      if (action==="save") {
        if (req.headers["content-type"]!=="image/png" || req.headers["x-signature-consent"]!=="self-and-admin") fail(403);
        await store.save(me,await body(req,max));
        return send({ok:true});
      }
      if (action==="remove") {
        if (req.headers["x-signature-confirm"]!=="remove-mine") fail(403);
        await store.remove(me.id);
        return send({ok:true});
      }
      if (action==="list") {
        const users=me.role==="admin" ? await roster(token,env) : [me];
        const entries=await Promise.all(users.filter(u=>u.status==="active").map(u=>store.status(u)));
        return send(entries.filter(Boolean));
      }
      if (action!=="use" || req.headers["content-type"]!=="application/json") fail(403);
      const {id,name,version,kind,count,confirmed}=JSON.parse((await body(req,2048)).toString());
      if (!["receipt","equipment"].includes(kind) || !Number.isInteger(count) ||
          count<1 || count>(kind==="receipt"?10:20) || !version) fail(400);
      let owner=me;
      if (id!==me.id) {
        if (me.role!=="admin" || confirmed!==true) fail(403);
        owner=(await roster(token,env)).find(u=>u.id===id && u.status==="active");
        if (!owner) fail(403);
      }
      if (name!==owner.name) fail(409);
      const entry=await store.read(owner,version);
      if (entry.name!==name) fail(409);
      await store.record(me.id,owner.id,kind,count);
      res.setHeader("Content-Type","image/png");
      res.setHeader("X-Content-Type-Options","nosniff");
      res.end(Buffer.from(entry.image,"base64"));
    } catch (error) {
      res.statusCode=[400,401,403,409,413,415].includes(error.status)?error.status:500;
      send({});
    }
  };
}
