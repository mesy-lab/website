import { add, seoul, types, isLeave, working } from "../src/schedule.js";

const today = seoul();
const next = [1, 2, 3, 4, 5, 6, 7].map((n) => add(today, n)).find((d) => working(d, []));
const demo = {
  today,
  allowances: [],
  holidays: [today.slice(0, 4) + "-12-25"],
  auto: false,
  items: [
    {
      id: "meeting",
      kind: "lab",
      title: "정기 랩미팅",
      owner_id: "admin",
      first_day: today,
      last_day: today,
      begins: "14:00",
      finishes: "15:00",
      weeks: 5,
      place: "세미나실",
      status: "approved",
      revision: 1,
    },
    {
      id: "trip",
      kind: "trip",
      title: "학회 출장",
      owner_id: "member",
      first_day: today,
      last_day: add(today, 2),
      place: "부산 벡스코",
      status: "approved",
      revision: 1,
    },
    {
      id: "leave",
      kind: "pm",
      title: "오후 반차",
      owner_id: "member",
      first_day: next,
      last_day: next,
      status: "pending",
      revision: 1,
    },
    {
      id: "report",
      kind: "deadline",
      title: "연구보고서 제출",
      owner_id: "admin",
      first_day: add(today, 2),
      last_day: add(today, 2),
      status: "approved",
      revision: 1,
    },
  ],
};
export function previewSchedule(accounts, user, action, payload) {
  const item = demo.items.find((x) => x.id === payload.id);
  if (action === "event" || action === "apply") {
    const next = {
      ...payload,
      owner_id: item?.owner_id || user.id,
      id: payload.id || crypto.randomUUID(),
      title: types[payload.kind] || payload.title,
      revision: (item?.revision || 0) + 1,
      status: action === "apply" && !demo.auto ? "pending" : "approved",
    };
    demo.items = [next, ...demo.items.filter((x) => x !== item)];
  } else if (item) {
    item.status = { approve: "approved", reject: "rejected", cancel: "cancelled" }[action];
    item.decision = payload.decision;
    item.revision++;
  } else if (action === "mode") demo.auto = payload.auto;
  else if (action === "holiday")
    demo.holidays = payload.remove
      ? demo.holidays.filter((d) => d !== payload.first_day)
      : [...demo.holidays, payload.first_day];
  else if (action === "allowance")
    demo.allowances = [
      payload,
      ...demo.allowances.filter((x) => x.term !== payload.term || x.member_id !== payload.member_id),
    ];
  return structuredClone({
    ...demo,
    members: Object.values(accounts).filter((x) => x.status === "active"),
    items: demo.items
      .filter(
        (x) => x.status === "approved" || (isLeave(x) && (x.owner_id === user.id || user.role !== "member")),
      )
      .map((x) => ({ ...x, name: accounts[x.owner_id].name })),
  });
}
