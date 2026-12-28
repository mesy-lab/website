import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,rm,readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { signatureMiddleware,signatureStore } from "./signatures.mjs";

test("signature access is bound to active account, document, name, consent and current version",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"portal-test-signatures-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=signatureStore(dir,async data=>data);
  const admin={id:randomUUID(),role:"admin",status:"active",name:"관리자"};
  const student={id:randomUUID(),role:"member",status:"active",name:"학생"};
  const manager={id:randomUUID(),role:"manager",status:"active",name:"총무"};
  const users=[admin,student,manager];
  const api=signatureMiddleware({}, {store,auth:async token=>users.find(u=>u.id===token),
    roster:async token=>{assert.equal(token,admin.id);return users;}});
  async function post(user,action,body={},headers={}) {
    const req=Object.assign(Readable.from([Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body))]),{
      url:"/api/signatures/"+action,method:"POST",socket:{remoteAddress:"127.0.0.1"},
      headers:{authorization:user.id,origin:"http://127.0.0.1:5180",host:"127.0.0.1:5180","content-type":"application/json",...headers},
    });
    const res={statusCode:200,setHeader(){},end(value){this.value=Buffer.isBuffer(value)?value:JSON.parse(value);}};
    await api(req,res);
    return res;
  }
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAGQAAAAtCAYAAABYtc7wAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAABYSURBVHic7dExDsAgEAQxwv//nNSUFIiJZNdXrG7GAAAAADqejdv34I7bdv5w1Lw9gJUgMYLECBIjSIwgMYLECBIjSIwgMYLECBIjSIwgAAAAAAAAAMAvfN0LAR57cni8AAAAAElFTkSuQmCC","base64");
  const consent={"content-type":"image/png","x-signature-consent":"self-and-admin"};
  assert.equal((await post(student,"save",png)).statusCode,403);
  assert.equal((await post(student,"save",Buffer.from("no"),consent)).statusCode,415);
  assert.equal((await post(student,"save",png,consent)).statusCode,200);
  assert.equal((await post(admin,"mine",{id:student.id})).value,null);
  assert.equal((await post(manager,"list")).value.length,0);
  const [row]=(await post(admin,"list")).value;
  assert.equal(row.id,student.id);
  assert.equal(row.image,undefined);
  const use={...row,kind:"receipt",count:2,confirmed:true};
  assert.equal((await post(manager,"use",use)).statusCode,403);
  assert.equal((await post(admin,"use",{...use,confirmed:false})).statusCode,403);
  assert.equal((await post(student,"use",{...use,name:"다른 사람"})).statusCode,409);
  assert.equal((await post(student,"use",{...use,kind:"travel"})).statusCode,400);
  assert.ok(Buffer.isBuffer((await post(student,"use",use)).value));
  assert.ok(Buffer.isBuffer((await post(admin,"use",use)).value));
  const log=(await readFile(join(dir,"usage.jsonl"),"utf8")).trim().split("\n").map(x=>JSON.parse(x));
  assert.deepEqual(log.map(l=>l.actor),[student.id,admin.id]);
  student.status="disabled";
  assert.equal((await post(student,"mine")).statusCode,403);
  assert.equal((await post(admin,"use",use)).statusCode,403);
  student.status="active";
  assert.equal((await post(student,"remove",{id:admin.id},{"x-signature-confirm":"remove-mine"})).statusCode,200);
  assert.equal((await post(admin,"use",use)).statusCode,409);
  assert.equal((await post(admin,"list")).value.length,0);
});
