import { readFile, readdir } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { balance, calendarItems, charges, term, add, working, occurrences } from "../src/schedule.js";
import { googleEvent, readEvent } from "../supabase/functions/lab-calendar/calendar.js";
import { leaveBook } from "../src/leaveExport.js";
import { unzipSync, strFromU8 } from "fflate";

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text,owner_id text,metadata jsonb,primary key(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage,auth to authenticated;
    grant select,insert,update,delete on storage.objects to authenticated;
    create table auth.sessions(id uuid primary key,user_id uuid);
    create function auth.jwt() returns jsonb language sql as $$
      select jsonb_build_object('session_id',current_setting('request.jwt.claim.sub',true))
    $$;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_app_meta_data jsonb);
    create table auth.identities (user_id uuid, provider text, identity_data jsonb);
    create function auth.uid() returns uuid language sql as $$
      select current_setting('request.jwt.claim.sub', true)::uuid
    $$;
  `);
  for (const file of (await readdir("supabase/migrations")).filter(f => f.endsWith(".sql")).sort()) {
    await db.exec(await readFile("supabase/migrations/" + file, "utf8"));
  }
  const [admin, student, other, password] = Array.from({ length: 4 }, () => crypto.randomUUID());
  for (const id of [admin, student, other, password]) {
    const provider = id === password ? "email" : "google";
    await db.query("insert into auth.sessions values ($1,$1)",[id]);
    await db.query("insert into auth.users values ($1, $2, now(), $3)", [id, id + "@example.org", { provider }]);
    await db.query("insert into auth.identities values ($1, $2, $3)", [id, provider, { email: id + "@example.org" }]);
  }
  await db.query("insert into mesy_private.members(id,name,status,role) values ($1,'Lab','active','admin')", [admin]);
  const as = async (id) => {
    await db.exec("set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  };
  const call = async (action, payload = {}) =>
    (await db.query("select public.lab_portal($1,$2) as result", [action, payload])).rows[0].result;
  const projects = async (action = "list", payload = {}) =>
    (await db.query("select public.lab_projects($1,$2) as result", [action, payload])).rows[0].result;
  return { db, admin, student, other, password, as, call, projects };
}

test("Calendar access, leave limits, approval, privacy, sync and cancellation",async t=>{
  const {db,admin,student,other,call,as}=await setup(t);
  const rpc=async (action="list",payload={})=>(await db.query("select public.lab_schedule($1,$2) as d",[action,payload])).rows[0].d;
  const queue=async ()=>(await db.query("select public.lab_calendar_flush() as d")).rows[0].d;
  for (const id of [student,other]) {
    await as(id); await call("request",{name:"구성원"});
    await assert.rejects(rpc());
    await as(admin); await call("approve",{id});
  }
  await as(student);
  await assert.rejects(queue());
  await assert.rejects(db.query("select * from mesy_private.calendar_items"));
  const y=Math.max(2030,Number((await rpc()).today.slice(0,4))+1);
  const boundary=y+"-08-31";
  let first=boundary, last=add(boundary,1);
  while(!working(first,[]))first=add(first,-1);
  while(!working(last,[]))last=add(last,1);
  const leave={kind:"full",first_day:first,last_day:last,reason:"개인 사유"};
  await assert.rejects(rpc("mode",{auto:true}));
  await assert.rejects(rpc("event",{...leave,kind:"lab",title:"관리자 일정"}));
  await assert.rejects(rpc("event",{...leave,title:"직접 승인"}));
  const applied=await rpc("apply",leave);
  const [item]=applied.items;
  assert.equal(item.status,"pending");
  assert.equal(balance(applied,student,term(first)).left,6);
  assert.equal(balance(applied,student,term(last)).left,6);
  await assert.rejects(rpc("approve",item));
  await assert.rejects(rpc("apply",leave),/overlap_leave/);
  await assert.rejects(rpc("apply",{...leave,first_day:add(first,-20),last_day:add(first,-1)}),/leave_limit/);
  await as(other);
  assert.equal((await rpc()).items.length,0);
  await assert.rejects(rpc("cancel",item));
  await as(admin);
  await assert.rejects(rpc("allowance",{member_id:student,term:term(last),days:0.5}),/leave_limit/);
  await rpc("allowance",{member_id:student,term:term(last),days:1});
  const [approved]=(await rpc("approve",item)).items;
  assert.equal(approved.reason,leave.reason);
  await assert.rejects(rpc("reject",item),/stale_item/);
  await as(other);
  const publicData=await rpc();
  assert.equal(publicData.items[0].reason,undefined);
  assert.equal(publicData.allowances.length,0);
  await db.exec("set role service_role");
  const [job]=await queue();
  assert.equal(job.reason,undefined);
  assert.equal(googleEvent(job).description,"");
  assert.equal(googleEvent(job).end.date,add(last,1));
  assert.deepEqual(await queue(),[]);
  await db.query("select public.lab_calendar_flush($1,$2)",[job.id,job.revision]);
  await as(student);
  await assert.rejects(rpc("apply",{kind:"am",first_day:add(last,7),last_day:add(last,7)}),/leave_limit/);
  const cancelled=await rpc("cancel",approved);
  assert.equal(balance(cancelled,student,term(first)).left,7);
  await db.exec("set role service_role");
  assert.equal((await queue())[0].status,"cancelled");
  await as(admin); await rpc("mode",{auto:true}); await rpc("holiday",{first_day:first});
  await as(student);
  const half={kind:"am",first_day:first,last_day:first};
  await assert.rejects(rpc("apply",half),/no_workday/);
  const am=await rpc("apply",{...half,first_day:last,last_day:last});
  assert.equal(balance(am,student,term(last)).planned,0.5);
  const pm=await rpc("apply",{kind:"pm",first_day:last,last_day:last});
  assert.equal(balance(pm,student,term(last)).left,0);
  const trip=(await rpc("event",{...leave,kind:"trip",title:"학회"})).items.find(x=>x.kind==="trip");
  await as(other);
  await assert.rejects(rpc("event",{...trip,title:"다른 사람 출장"}));
  await as(admin); await call("disable",{id:student});
  await as(student); await assert.rejects(rpc());
});

test("Academic terms, leap days, Google date conversion, recurrence and private XLSX",()=>{
  assert.equal(term("2028-02-29"),"2027-09-01");
  assert.deepEqual(charges({first_day:"2028-02-28",last_day:"2028-03-02",kind:"full"},["2028-03-01"]),
    {"2027-09-01":2,"2028-03-01":1});
  const x={first_day:"2027-08-31",last_day:"2027-08-31",kind:"lab",weeks:3,status:"approved",begins:"10:00:00",finishes:"11:00:00"};
  const local={...x,id:"entry",title:"원본",weeks:1,dirty:false};
  const remote={connected:true,from:"2027-08-01",to:"2027-09-04",items:[{...local,id:"google",portalId:"entry",title:"변경"}]};
  assert.deepEqual(calendarItems([local],remote).map(e=>e.title),["변경"]);
  assert.deepEqual(calendarItems([{...local,dirty:true}],remote).map(e=>e.title),["원본"]);
  assert.equal(occurrences([x])[2].first_day,"2027-09-14");
  assert.equal(readEvent(googleEvent(x),"lab").begins,"10:00");
  assert.equal(readEvent({...googleEvent(x),visibility:"private"},"lab"),null);
  assert.equal(readEvent(googleEvent({...x,begins:null,finishes:null}),"lab").last_day,x.first_day);
  const book=leaveBook(2027,[],[{...x,name:"=a&b",reason:"sensitive",kind:"am"}],[]);
  const sheet=strFromU8(unzipSync(book)["xl/worksheets/sheet2.xml"]);
  assert.match(sheet,/=a&amp;b/);
  assert.doesNotMatch(sheet,/sensitive|<f>/);
});

test("private signature access, frozen submissions, atomic approval and Storage policies",async t=>{
  const {db,admin,student,other,call,as}=await setup(t);
  const rpc=async(action,p={})=>(await db.query("select public.lab_documents($1,$2) as d",[action,p])).rows[0].d;
  const upload=(path,type="image/png")=>db.query("insert into storage.objects values ('lab-equipment',$1,auth.uid()::text,$2)",[path,{size:40000,mimetype:type}]);
  const read=async path=>(await db.query("select * from storage.objects where name=$1",[path])).rows.length;
  const save={image:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",consent:"self-and-admin"};
  await db.query("update auth.users set email='jihyuk@hanyang.ac.kr' where id=$1",[admin]);
  await db.query(`update auth.identities set identity_data='{"email":"jihyuk@hanyang.ac.kr"}' where user_id=$1`,[admin]);
  await db.query("update mesy_private.members set name='박지혁' where id=$1",[admin]);
  await db.exec("set role anon");
  await assert.rejects(rpc("list"));
  for(const id of [student,other]){
    await as(id);await call("request",{name:"연구원"});
    await assert.rejects(rpc("mine"));
    await as(admin);await call("approve",{id});
  }
  await rpc("save",save);
  const [pi]=await rpc("signatures");
  await as(student);
  assert.deepEqual(await rpc("signatures"),[]);
  assert.equal(await rpc("mine",{id:admin}),null);
  await assert.rejects(db.query("select * from mesy_private.signatures"));
  await assert.rejects(rpc("use",{...pi,kind:"equipment",count:1,confirmed:true}));
  await assert.rejects(rpc("save",{image:save.image}));
  await rpc("save",save);
  const [self]=await rpc("signatures");
  assert.equal(self.id,student);
  await as(admin);
  await assert.rejects(rpc("use",{...self,kind:"receipt",count:1}));
  assert.equal((await rpc("use",{...self,kind:"receipt",count:1,confirmed:true})).image,save.image);
  await as(student);
  await rpc("remove",{confirm:"remove-mine"});
  const common={project:"테스트",sponsor:"기관",place:"연구실",phone:"000",start:"2026-01-01",end:"2026-12-31",reported:"2026-12-10",investigator:"박지혁"};
  const item={name:"물품",model:"TEST",amount:"100",acquired:"2026-11-01",kind:"기계기구",photo:true};
  await assert.rejects(rpc("begin",{common,items:[{...item,project:"교체"}]}));
  const ref=await rpc("begin",{common,items:[item,{...item,photo:false}]});
  const photo=ref.id+"/photo/1";
  await assert.rejects(rpc("submit",ref));
  await assert.rejects(upload(ref.id+"/photo/2"));
  await as(other);await assert.rejects(upload(photo));
  await as(student);await upload(photo);
  await rpc("submit",ref);
  assert.equal((await db.query("delete from storage.objects")).affectedRows,0);
  assert.equal((await db.query("update storage.objects set name='x'")).affectedRows,0);
  assert.equal((await rpc("detail",ref)).total,200);
  await assert.rejects(rpc("prepare",ref));
  await as(other);
  assert.equal((await rpc("list")).rows.length,0);
  assert.equal(await read(photo),0);
  await assert.rejects(rpc("detail",ref));
  await as(admin);
  assert.equal(await read(photo),1);
  const approval={...ref,confirmed:true,signatureVersion:(await rpc("detail",ref)).signatureVersion};
  assert.equal(approval.signatureVersion,pi.version);
  await assert.rejects(rpc("prepare",{...approval,confirmed:false}));
  const {batch}=await rpc("prepare",approval);
  const path=ref.id+"/"+batch+"/";
  await upload(path+1,"application/octet-stream");
  await assert.rejects(rpc("approve",{...approval,batch}));
  await as(student);assert.equal(await read(path+1),0);
  await assert.rejects(upload(path+2,"application/octet-stream"));
  await assert.rejects(rpc("download",ref));
  await as(admin);await upload(path+2,"application/octet-stream");
  await rpc("approve",{...approval,batch});
  await assert.rejects(rpc("approve",{...approval,batch}));
  await as(student);assert.equal((await rpc("download",ref)).batch,batch);
  assert.equal(await read(path+2),1);
  await assert.rejects(rpc("withdraw",ref));
  await as(other);assert.equal(await read(path+2),0);
  await assert.rejects(rpc("download",ref));
  await as(student);
  const retry=async()=>{const req=await rpc("begin",{common,items:[{...item,photo:false}]});await rpc("submit",req);return req;};
  const reject=await retry(),cancel=await retry();
  await rpc("withdraw",cancel);
  await as(admin);
  await assert.rejects(rpc("prepare",{...approval,...cancel}));
  await rpc("reject",{...reject,reason:"수정 요청"});
  await assert.rejects(rpc("prepare",{...approval,...reject}));
  await call("disable",{id:student});
  await as(student);
  await assert.rejects(rpc("list"));
  await assert.rejects(read(photo));
});

test("Portal permissions with simulated Supabase identities", async (t) => {
  const { db, admin, student, other, password, as, call } = await setup(t);
  const profile = { name: "김연구", english_name: "Kim", student_id: "123", affiliation: "ERICA", program: "석사", phone: "" };
  await db.exec("set role anon");
  await assert.rejects(call("state"), /permission denied/);
  await as(password);
  await assert.rejects(call("request", profile), /Google account/);
  await as(student);
  assert.equal((await call("state")).status, "new");
  await assert.rejects(db.query("select * from mesy_private.members"), /permission denied/);
  await assert.rejects(db.query("update mesy_private.members set role='admin'"), /permission denied/);
  await assert.rejects(call("request", { name: "  " }), /check constraint/);
  assert.equal((await call("request", { ...profile, role: "admin", status: "active" })).status, "pending");
  await assert.rejects(call("members"), /Active membership/);
  await assert.rejects(call("approve", { id: student }), /Active membership/);
  await assert.rejects(call("profile", profile), /Active membership/);
  await as(admin);
  assert.equal((await call("members"))[0].id, student);
  await call("approve", { id: student });
  await assert.rejects(call("disable", { id: admin }), /no rows/);
  await assert.rejects(call("set_role", { id: student, role: "admin" }), /Invalid/);
  await as(student);
  const saved = await call("profile", { ...profile, role: "admin", id: admin });
  assert.equal(saved.role, "member");
  assert.equal(saved.id, student);
  assert.equal((await call("state")).student_id, "123");
  await assert.rejects(call("members"), /Administrator/);
  await as(other);
  assert.equal((await call("state", { id: student })).student_id, undefined);
  await as(admin);
  assert.equal((await call("state")).name, "Lab");
  assert.ok((await call("members")).every(row => !("student_id" in row)));
  await call("set_role", { id: student, role: "manager" });
  await as(student);
  await assert.rejects(call("members"), /Administrator/);
  await as(admin);
  await call("disable", { id: student });
  await as(student);
  assert.equal((await call("request", profile)).status, "disabled");
  assert.equal((await call("state")).student_id, undefined);
  await assert.rejects(call("profile", profile), /Active membership/);
  await as(admin);
  await call("approve", { id: student });
  await as(student);
  assert.equal((await call("state")).role, "member");
});

test("Projects enforce membership, role changes, validation, revisions and archive visibility", async t => {
  const { db, admin, student, other, password, as, call, projects } = await setup(t);
  const draft = { title: "연구과제", code: "MESY-01", investigator: "김교수", sponsor: "기관",
    starts_on: "2026-01-01", ends_on: "2027-01-01", notes: "내부용", participants: [student, admin] };
  await db.exec("set role anon");
  await assert.rejects(projects(), /permission denied/);
  await as(password);
  await assert.rejects(projects(), /Google account/);
  for (const id of [student, other]) {
    await as(id);
    await call("request", { name: "연구원" });
    await assert.rejects(projects(), /Active membership/);
    await as(admin);
    await call("approve", { id });
  }
  await assert.rejects(db.query("select * from mesy_private.projects"), /permission denied/);
  await assert.rejects(db.query("delete from mesy_private.project_members"), /permission denied/);
  await assert.rejects(projects("save", { ...draft, ends_on: "2025-12-31" }), /check constraint/);
  await assert.rejects(projects("save", { ...draft, participants: [password] }), /invalid_participants/);
  const created = await projects("save", draft);
  assert.equal(created.roster.length, 3);
  assert.equal(created.projects.length, 1);
  const id = created.changed;
  assert.equal(created.projects[0].id, id);
  await assert.rejects(projects("save", { ...draft, code: " mesy-01 " }), /unique/);
  await as(other);
  assert.deepEqual((await projects("list", { id, role: "admin" })).projects, []);
  await as(student);
  const visible = await projects();
  assert.equal(visible.projects[0].notes, draft.notes);
  assert.deepEqual(visible.roster, []);
  assert.ok(visible.projects[0].participants.every(p => Object.keys(p).join() === "name"));
  for (const action of ["save", "archive", "restore"]) {
    await assert.rejects(projects(action, { ...draft, id, revision: 1 }), /Project manager/);
  }
  await as(admin);
  await call("set_role", { id: other, role: "manager" });
  await as(other);
  const updated = await projects("save", { ...draft, id, revision: 1, title: "수정", participants: [admin] });
  assert.equal(updated.projects[0].revision, 2);
  await assert.rejects(projects("archive", { id, revision: 1 }), /project_conflict/);
  await as(student);
  assert.equal((await projects()).projects.length, 0);
  await as(other);
  await projects("save", { ...draft, id, revision: 2 });
  await projects("archive", { id, revision: 3 });
  assert.equal((await projects()).projects[0].archived, true);
  await as(student);
  assert.equal((await projects()).projects.length, 0);
  await as(admin);
  await projects("restore", { id, revision: 4 });
  await call("set_role", { id: other, role: "member" });
  await as(other);
  await assert.rejects(projects("save", draft), /Project manager/);
  await as(student);
  assert.equal((await projects()).projects[0].revision, 5);
  await as(admin);
  await call("disable", { id: student });
  await assert.rejects(projects("save", { ...draft, id, revision: 5 }), /invalid_participants/);
  await as(student);
  await assert.rejects(projects(), /Active membership/);
});
