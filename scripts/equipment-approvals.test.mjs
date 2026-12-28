import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,rm,readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { inflateRawSync, deflateSync, crc32 } from "node:zlib";
import { unzipSync } from "fflate";
import CFB from "cfb";
import { signatureMiddleware,signatureStore,signaturePng } from "./signatures.mjs";
import { equipmentApprovals } from "./equipment-approvals.mjs";

const sig=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAGQAAAAtCAYAAABYtc7wAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAABYSURBVHic7dExDsAgEAQxwv//nNSUFIiJZNdXrG7GAAAAADqejdv34I7bdv5w1Lw9gJUgMYLECBIjSIwgMYLECBIjSIwgMYLECBIjSIwgAAAAAAAAAMAvfN0LAR57cni8AAAAAElFTkSuQmCC","base64");
const common={project:"시험과제",sponsor:"지원기관",phone:"000",place:"시험실",investigator:"박지혁",
  start:"2026-01-01",end:"2026-12-31",reported:"2026-01-20"};
const item={name:"계측기",model:"TEST",amount:"500",acquired:"2026-01-01",kind:"기계기구"};
const one={common,items:[item]};

function testPhoto() {
  const chunk=(tag,data)=>{
    const bytes=Buffer.alloc(data.length+12);
    bytes.writeUInt32BE(data.length);
    bytes.write(tag,4);
    data.copy(bytes,8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4,-4)),bytes.length-4);
    return bytes;
  };
  const header=Buffer.alloc(13);
  header.writeUInt32BE(1200);header.writeUInt32BE(900,4);
  header[8]=8;header[9]=6;
  return Buffer.concat([sig.subarray(0,8),chunk("IHDR",header),
    chunk("IDAT",deflateSync(Buffer.alloc(4801*900))),chunk("IEND",Buffer.alloc(0))]);
}

async function setup(t) {
  const dir=await mkdtemp(join(tmpdir(),"test-approval-"));
  const crypt=async data=>data;
  const store=signatureStore(dir,crypt);
  const approvals=equipmentApprovals(dir,crypt);
  t.after(async()=>{await approvals.close();await rm(dir,{recursive:true,force:true});});
  const user=(role,name,email)=>({id:randomUUID(),role,name,email,status:"active"});
  const professor=user("admin","박지혁","jihyuk@hanyang.ac.kr");
  const student=user("member","학생","student@example.org");
  const other=user("admin","박지혁","other@example.org");
  const users=[professor,student,other];
  const api=signatureMiddleware({},{auth:async token=>users.find(u=>u.id===token),roster:async()=>users,store,approvals});
  await store.save(professor,sig);
  async function post(actor,action,body={},code=200) {
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{
      url:"/api/signatures/equipment/"+action,method:"POST",socket:{remoteAddress:"127.0.0.1"},
      headers:{authorization:actor.id,origin:"http://127.0.0.1:5180",host:"127.0.0.1:5180","content-type":"application/json"},
    });
    return new Promise((resolve,reject)=>{
      const res={statusCode:200,setHeader(){},end(value){
        try {
          assert.equal(this.statusCode,code,action+" "+this.statusCode);
          resolve(Buffer.isBuffer(value)?value:JSON.parse(value));
        } catch(e){reject(e);}
      }};
      api(req,res).catch(reject);
    });
  }
  return {post,professor,student,other,approvals,store,dir};
}

test("only the assigned professor approves the saved data, with one signed HWP per item",async t=>{
  const {post,professor,student,other,approvals,store,dir}=await setup(t);
  const photo=testPhoto();
  const ref=await post(student,"submit",{common,items:[item,{...item,photo:photo.toString("base64"),name:"카메라",project:"다른과제"}]});
  assert.equal((await post(other,"list")).rows.length,0);
  await post(other,"detail",ref,403);
  await post(student,"download",ref,409);
  const detail=await post(professor,"detail",ref);
  assert.equal(detail.count,2);
  assert.equal(detail.total,1000);
  assert.equal(detail.author,student.name);
  assert.equal(detail.items[1].project,undefined);
  assert.ok(detail.signatureVersion);
  assert.equal((await post(student,"detail",ref)).signatureVersion,undefined);
  const approve={...ref,signatureVersion:detail.signatureVersion,confirmed:true};
  await post(other,"approve",approve,403);
  await post(student,"approve",approve,403);
  await post(professor,"approve",{...approve,confirmed:false},400);
  await post(professor,"approve",{...approve,items:[item]},400);
  await post(professor,"approve",{...approve,signatureVersion:"changed"},409);
  student.status="disabled";
  await post(professor,"approve",approve,409);
  student.status="active";
  await post(professor,"approve",approve);
  await post(professor,"approve",approve,409);
  await post(student,"withdraw",ref,409);
  await post(other,"download",ref,403);
  await store.remove(professor.id);
  await approvals.close();
  const data=await post(student,"download",{...ref,common:{...common,project:"사후수정"}});
  assert.deepEqual(data,await post(professor,"download",ref));
  const docs=Object.values(unzipSync(data));
  assert.equal(docs.length,2);
  for (const [index,bytes] of docs.entries()) {
    const file=CFB.read(Buffer.from(bytes),{type:"buffer"});
    const body=inflateRawSync(CFB.find(file,"Section0").content);
    assert.ok(body.includes(Buffer.from("시험과제","utf16le")));
    for (const text of ["다른과제","사후수정"]) assert.ok(!body.includes(Buffer.from(text,"utf16le")));
    if (index) assert.ok(photo.equals(CFB.find(file,"BIN0001.png").content));
    assert.deepEqual(Buffer.from(CFB.find(file,index?"BIN0002.png":"BIN0001.png").content),signaturePng(sig));
  }
  const db=await readFile(join(dir,"equipment.sqlite"));
  assert.equal(db.includes("시험과제"),false);
  assert.equal(db.includes(signaturePng(sig)),false);
  student.status="disabled";
  await post(student,"download",ref,403);
});

test("rejection, withdrawal and resubmission cannot publish stale requests",async t=>{
  const {post,professor,student,other}=await setup(t);
  await post(student,"submit",{...one,common:{...common,investigator:"타인"}},400);
  await post(student,"submit",{common,items:[{...item,photo:"bad"}]},415);
  await post(student,"submit",{common,items:[]},400);
  await post(student,"submit",{common,items:[{...item,amount:"-1"}]},400);
  const ref=await post(student,"submit",one);
  await post(professor,"reject",ref,400);
  await post(professor,"reject",{...ref,reason:"사진 추가"});
  assert.equal((await post(student,"detail",ref)).reason,"사진 추가");
  await post(student,"download",ref,409);
  await post(professor,"approve",ref,409);
  const next=await post(student,"submit",one);
  assert.notEqual(next.id,ref.id);
  await post(other,"withdraw",next,403);
  await post(student,"withdraw",next);
  await post(professor,"approve",next,409);
  await post(student,"download",next,409);
  const last=await post(student,"submit",one);
  const {signatureVersion}=await post(professor,"detail",last);
  await post(professor,"approve",{...last,signatureVersion,confirmed:true});
  const file=await post(student,"download",last);
  assert.equal(file.subarray(0,4).toString("hex"),"d0cf11e0");
});
