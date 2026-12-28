import { readFile, readdir } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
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
