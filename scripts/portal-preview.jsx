// Local UI fixture. Never imported by the site or included in dist/.
import React from "react";
import { createRoot } from "react-dom/client";
import "../src/styles.css";
import { Workspace } from "../src/components/LabPortal.jsx";
import { previewSchedule } from "./schedule-preview.js";

const accounts = {
  student: { id: "student", email: "new@example.org", status: "new", role: "member" },
  admin: { id: "admin", email: "admin@example.org", status: "active", role: "admin", name: "김관리" },
  member: { id: "member", email: "member@example.org", status: "active", role: "member", name: "이연구" },
};
const root = createRoot(document.querySelector("#root"));
const actor = document.querySelector("#actor");
const projects = new Map([["demo", {
  id: "demo", code: "DEMO-01", title: "예시 연구과제", sponsor: "예시 지원기관", investigator: "박지혁",
  starts_on: "2026-01-01", ends_on: "2028-12-31", participants: ["member"], revision: 1, archived: false,
}]]);
function previewProjects(user, action, payload) {
  const manage = user.role !== "member";
  const active = Object.values(accounts).filter(m => m.status === "active");
  let changed = null;
  if (manage && action !== "list") {
    changed = payload.id || crypto.randomUUID();
    const old = projects.get(changed);
    if (action === "save") {
      if ([...projects.values()].some(p => p.id !== changed && p.code.toLowerCase() === payload.code.toLowerCase())) {
        throw Object.assign(new Error("Duplicate"), { code: "23505" });
      }
      projects.set(changed, { ...payload, id: changed, revision: (old?.revision || 0) + 1, archived: false });
    } else if (old) {
      projects.set(changed, { ...old, archived: action === "archive", revision: old.revision + 1 });
    }
  }
  return {
    changed,
    roster: manage ? active : [],
    projects: [...projects.values()]
      .filter(p => manage || (!p.archived && p.participants.includes(user.id)))
      .map(p => ({ ...p, participants: active.filter(m => p.participants.includes(m.id)) })),
  };
}
function render() {
  const user = accounts[actor.value];
  async function request(action, payload = {}, endpoint) {
    if (endpoint === "lab_schedule") return previewSchedule(accounts,user,action,payload);
    if (endpoint === "lab_projects") return previewProjects(user, action, payload);
    if (action === "members") return Object.values(accounts).filter(row => row.status !== "new");
    if (action === "request") Object.assign(user, payload, { status: "pending" });
    if (action === "profile") Object.assign(user, payload);
    if (action === "approve") Object.assign(accounts[payload.id], { status: "active", role: "member" });
    if (action === "disable") accounts[payload.id].status = "disabled";
    if (action === "set_role") accounts[payload.id].role = payload.role;
    return { ...user };
  }
  root.render(<Workspace key={user.id} email={user.email} request={request} logout={() => {
    root.render(<p>로그아웃했습니다. 위 메뉴에서 예시 계정을 선택해 주세요.</p>);
    actor.selectedIndex = -1;
    return {};
  }} />);
}
actor.onchange = render;
render();
