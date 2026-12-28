import { readFile, readdir } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { balance, calendarItems, category, charges, term, add, working, occurrences, absent } from "../src/schedule.js";
import { accessRole, calendarKey, googleEvent, pull, push, readEvent } from "../supabase/functions/lab-calendar/calendar.js";
import { leaveBook } from "../src/leaveExport.js";
import { googleUsage } from "../src/schedule.js";
import { leaveOwner, leaveSnapshot, leaveWindow } from "../supabase/functions/lab-calendar/leave.js";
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
  await assert.rejects(db.query("select public.lab_calendar_config()"), /permission denied/);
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

test("Read two calendars, skip private entries and duplicate invitations, and write only to intended calendars", async t=>{
  const calls=[];
  const event={id:"lab-event",iCalUID:"shared",summary:"세미나",start:{date:"2027-03-12"},end:{date:"2027-03-13"}};
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    const method=options.method||"GET";
    calls.push({url,method,body:options.body});
    if(method==="GET") {
      if(url.includes("fields=accessRole"))return Response.json({accessRole:"writerWithoutPrivateAccess"});
      const items=url.includes("/primary/") ? [
        {...event,id:"copy"},
        {...event,id:"secret",iCalUID:"hidden",visibility:"private"},
        {id:"busy",start:event.start,end:event.end},
        {...event,id:"other",iCalUID:"second",summary:"랩미팅"},
      ] : [event];
      return Response.json({items});
    }
    if(method==="POST"&&calls.filter(c=>c.method==="POST").length===2) return new Response(null,{status:409});
    return new Response(null,{status:204});
  });
  const seen=new Set();
  const read=id=>pull("test",id,"lab","2027-03-01","2027-03-31",seen);
  assert.deepEqual((await read("lab")).map(x=>x.id),["google-lab-event"]);
  assert.deepEqual((await read("primary")).map(x=>x.id),["google-other"]);
  assert.equal(await accessRole("test","leave"),"writerWithoutPrivateAccess");
  const x={id:crypto.randomUUID(),title:"세미나",first_day:"2027-03-12",last_day:"2027-03-12",kind:"lab"};
  await push("test",calendarKey(x.kind),x);
  await push("test",calendarKey(x.kind),{...x,title:"변경"});
  await push("test",calendarKey(x.kind),{...x,status:"cancelled"});
  await push("test",calendarKey("am"),{...x,id:crypto.randomUUID(),kind:"am",reason:"private reason",title:"오전 반차",name:"예시"});
  const writes=calls.filter(c=>c.method!=="GET");
  assert.deepEqual(writes.map(c=>c.method),["POST","POST","PATCH","DELETE","POST"]);
  assert.ok(writes.slice(0,4).every(c=>c.url.includes("/lab/events")));
  assert.match(writes[4].url,/\/leave\/events/);
  assert.doesNotMatch(writes[4].body,/private reason/);
});

test("Professor calendar is read only, filterable and never discloses private busy details",async t=>{
  const event={
    id:"sensitive",iCalUID:"personal",summary:"면담",location:"회의실",description:"안건",
    attendees:[{displayName:"hidden-guest"}],htmlLink:"https://calendar.google.com/sensitive",
    extendedProperties:{private:{mesyId:"sensitive"}},
    start:{dateTime:"2027-03-12T03:00:00Z"},end:{dateTime:"2027-03-12T04:00:00Z"},
  };
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    assert.equal(options.method??"GET","GET");
    if (url.includes("/lab/")) return Response.json({items:[{...event,iCalUID:"shared",start:{dateTime:"2027-03-12T12:00:00+09:00",timeZone:"Asia/Seoul"}}]});
    assert.ok(!new URL(url).searchParams.get("fields").includes("attendees"));
    return Response.json({items:[
      {...event,iCalUID:"shared"},event,
      {...event,iCalUID:"secret",visibility:"private"},
      {...event,iCalUID:undefined,summary:undefined},
      {...event,iCalUID:"secret-free",visibility:"private",transparency:"transparent"},
      {...event,iCalUID:"cancelled",status:"cancelled"},
    ]});
  });
  const seen=new Set();
  await pull("test","lab","lab","2027-03-01","2027-03-31",seen);
  const items=await pull("test","professor","lab","2027-03-01","2027-03-31",seen,"prof-id");
  assert.equal(items.length,3);
  assert.equal(items[0].title,"박지혁 교수 · 면담");
  assert.equal(category(items[0]),"professor");
  assert.equal(category({kind:"lab"}),"lab");
  assert.equal(items[0].details,"안건");
  assert.equal(items[0].place,"회의실");
  assert.ok(items.every(x=>x.external&&x.owner_id==="prof-id"&&x.begins==="12:00"&&x.finishes==="13:00"));
  assert.doesNotMatch(JSON.stringify(items),/sensitive|hidden-guest|portalId|htmlLink/);
  assert.ok(items.slice(1).every(x=>x.title==="박지혁 교수 · 바쁨"));
  assert.doesNotMatch(JSON.stringify(items.slice(1)),/안건|면담|회의실|secret/);
});

test("Google leave display tracks edits and moves independently from the accounting snapshot", async t=>{
  const raw={id:"moved",iCalUID:"shared",summary:"이연구_휴가",location:"hidden",description:"hidden",
    attendees:[{displayName:"hidden"}],htmlLink:"https://calendar.google.com/hidden",
    start:{date:"2027-08-30"},end:{date:"2027-09-02"}};
  t.mock.method(globalThis,"fetch",async url=>{
    const fields=new URL(url).searchParams.get("fields");
    if (url.includes("/leave/")) {
      assert.doesNotMatch(fields,/attendees|description|location|htmlLink/);
      return Response.json({items:[raw,{...raw,id:"private",iCalUID:"private",visibility:"private"},
        {...raw,id:"cancelled",iCalUID:"cancel",status:"cancelled"}]});
    }
    return Response.json({items:[{...raw,id:"copy"}]});
  });
  const seen=new Set();
  const from="2027-08-01",to="2027-09-05";
  const items=await pull("test","leave","leave",from,to,seen);
  assert.equal(items.length,1);
  assert.doesNotMatch(JSON.stringify(items),/hidden/);
  assert.deepEqual(await pull("test","primary","lab",from,to,seen),[]);
  const google={connected:true,leaveLoaded:true,from,to,items};
  const members=[{name:"이연구",id:"student"}];
  const [entry]=calendarItems([],google,members);
  assert.equal(entry.last_day,"2027-09-01");
  assert.equal(category(entry),"leave");
  assert.equal(entry.owner_id,"student");
  assert.equal(absent([entry],"2027-08-31",[]).length,1);
  assert.equal(balance({items:[entry],holidays:[],allowances:[],today:from},"student",term(from)).left,7);
  assert.equal(calendarItems([],google,[...members,{name:"이연구",id:"duplicate"}])[0].owner_id,undefined);
  assert.equal(readEvent({...raw,summary:"이연구 오후 반차"},"leave").kind,"pm");
  const base={id:"approved",owner_id:"student",kind:"full",status:"approved",first_day:"2027-08-23",last_day:"2027-08-23",dirty:false};
  const edited={...google,items:[{...items[0],portalId:base.id}]};
  const [display]=calendarItems([base],edited,members);
  assert.equal(calendarItems([base],edited,members).length,1);
  assert.equal(display.first_day,"2027-08-30");
  assert.equal(display.original.first_day,"2027-08-23");
  assert.equal(calendarItems([base],{...google,items:[]}).length,0);
  assert.equal(calendarItems([base],{...google,items:[],leaveLoaded:false}).length,1);
  assert.equal(calendarItems([{...base,dirty:true}],edited)[0].first_day,base.first_day);
  assert.equal(calendarItems([{...base,status:"cancelled"}],edited).length,0);
});

test("Google leave names, aliases, half days, academic years and export markers",()=>{
  const roster=[{id:"a",name:"이연구"},{id:"b",name:"최학생"},{id:"c",name:"김교수",student:false}];
  assert.equal(leaveOwner("연구 가족여행",roster),"a");
  assert.equal(leaveOwner("이연구휴가",roster),"a");
  for (const title of ["구 여행","연구실","이연구, 최학생","김교수 휴가","모르는 이름"])
    assert.equal(leaveOwner(title,roster),undefined);
  assert.equal(leaveOwner("연구 휴가",[...roster,{name:"박연구",id:"d"}]),undefined);
  const raw={id:"manual",summary:"연구 오후 반차",start:{date:"2027-01-05"},end:{date:"2027-01-06"}};
  const e=readEvent(raw,"leave");
  assert.deepEqual(leaveSnapshot([e,{...e,portalId:"origin"},{...e,id:"google-leave-ae5"+"a".repeat(32)},
    readEvent({...raw,summary:"연구 반차"},"leave"),{...e,source:"professor"}],roster),
    [{owner_id:"a",first_day:"2027-01-05",last_day:"2027-01-05",slots:2}]);
  assert.deepEqual(leaveWindow("2027-01-01"),{a:"2025-03-01",b:"2028-02-29"});
});

test("Only trusted Google snapshots change usage, overlap is charged once and limits hold on the server",async t=>{
  const {db,admin,student,other,call,as}=await setup(t);
  const rpc=async (action="list",payload={})=>(await db.query("select public.lab_schedule($1,$2) as d",[action,payload])).rows[0].d;
  for(const [id,name] of [[student,"이연구"],[other,"김학생"]]){
    await as(id); await call("request",{name}); await as(admin); await call("approve",{id});
  }
  const y=Math.max(2030,Number((await rpc()).today.slice(0,4))+1);
  let d=y+"-08-31",n=y+"-09-01";
  while(!working(d,[]))d=add(d,-1);
  while(!working(n,[]))n=add(n,1);
  const entry=(slots,first_day=d,last_day=d,owner_id=student)=>({owner_id,slots,first_day,last_day});
  let clock=0;
  const sync=async (rows,at=++clock)=>(await db.query(
    "select public.lab_google_leave($1,$2,$3,$4) as ok",[y+"-03-01",(y+1)+"-02-28",new Date(at*1000).toISOString(),JSON.stringify(rows)])).rows[0].ok;
  await assert.rejects(sync([]),/permission denied/);
  await assert.rejects(db.query("select mesy_private.schedule_base('list','{}')"),/permission denied/);
  await assert.rejects(db.query("select * from mesy_private.google_leave_days"),/permission denied/);
  await as(student);
  const [request]=(await rpc("apply",{kind:"am",first_day:d,last_day:d})).items;
  await db.exec("set role service_role");
  const rows=[entry(1),entry(1),entry(2),entry(3,d,n),entry(3,d,d,admin)];
  assert.equal(await sync(rows),true);
  assert.equal(await sync(rows),true);
  assert.equal(await sync([],1),false);
  await as(other);
  assert.deepEqual((await rpc()).googleDays,[]);
  await as(admin);
  const data=await rpc();
  assert.deepEqual(balance(data,student,term(d)),{allowance:7,used:0,planned:0.5,pending:0.5,left:6});
  assert.equal(balance(data,student,term(n)).left,6);
  assert.equal(balance(data,admin,term(d)).left,7);
  assert.equal(googleUsage(data).find(x=>x.first_day===d).kind,"pm");
  const approved=await rpc("approve",request);
  assert.equal(balance(approved,student,term(d)).left,6);
  assert.equal(balance({...approved,today:d},student,term(d)).used,1);
  await assert.rejects(rpc("allowance",{member_id:student,term:term(d),days:0.5}),/leave_limit/);
  await rpc("allowance",{member_id:student,term:term(d),days:1});
  await as(student);
  await assert.rejects(rpc("apply",{kind:"full",first_day:add(d,-7),last_day:add(d,-7)}),/leave_limit/);
  await as(admin);
  const holiday=await rpc("holiday",{first_day:n});
  assert.equal(balance(holiday,student,term(n)).left,7);
  await db.exec("set role service_role");
  await sync([entry(3,n,add(n,15))]);
  await as(student);
  const moved=await rpc();
  assert.equal(balance(moved,student,term(d)).left,0.5);
  assert.ok(balance(moved,student,term(n)).left<0);
  await as(other);
  await rpc("apply",{kind:"full",first_day:d,last_day:d});
  await db.exec("set role service_role");
  await sync([]);
  await as(student);
  assert.equal(balance(await rpc(),student,term(n)).left,7);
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
