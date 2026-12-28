import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { HwpDocument, initSync } from "@rhwp/core";
import CFB from "cfb";
import { zipSync, unzipSync } from "fflate";
import { fileName, makeHwp, reportFields } from "../src/equipmentHwp.js";

initSync({ module: readFileSync(new URL("../node_modules/@rhwp/core/rhwp_bg.wasm", import.meta.url)) });
const common = {
  college: "공학대학", department: "기계공학과", investigator: "김연구", sponsor: "지원기관",
  start: "2026-01-01", end: "2026-12-31", project: "시험 과제", code: "TEST-123",
  phone: "000-0000-0000", place: "실험실", space: "R7", room: "1호", unit: "산학협력단",
  fund: "산업체연구비", team: "담당학과", reported: "2026-12-15",
};
const item = {
  kind: "소프트웨어", name: "계측기", model: "ABC", asset: "자기자산", purpose: "연구용",
  amount: "300000", acquired: "2026-10-09", country: "대한민국", manufacturer: "제조회사",
  supplier: "공급업체", businessNo: "000-00-00000", years: "3", route: "구매", exemption: "", importNo: "",
};
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

test("investigator signature is separate from the optional equipment photograph",()=>{
  const sig=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAGQAAAAtCAYAAABYtc7wAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAABYSURBVHic7dExDsAgEAQxwv//nNSUFIiJZNdXrG7GAAAAADqejdv34I7bdv5w1Lw9gJUgMYLECBIjSIwgMYLECBIjSIwgMYLECBIjSIwgAAAAAAAAAMAvfN0LAR57cni8AAAAAElFTkSuQmCC","base64");
  for(const photo of [null,png]){
    const {svg}=render(makeHwp(common,{...item,photo},sig));
    assert.match(svg,/<image x="66\d[^"]*" y="1[78]\d/);
    assert.ok(svg.includes(sig.toString("base64")));
    assert.equal((svg.match(/<image /g)||[]).length,photo?2:1);
  }
});

function render(bytes) {
  const doc = new HwpDocument(bytes);
  try {
    assert.equal(doc.pageCount(), 1);
    const svg = doc.renderPageSvg(0);
    const text = [...svg.matchAll(/<text [^>]*>([^<]*)</g)].map(m => m[1]).join("").replace(/\s/g, "");
    return { svg, text };
  } finally { doc.free(); }
}

test("editable investigator, manager, title, date, cost and check boxes", () => {
  const f = reportFields(common, item);
  assert.equal(f.manager, "김연구");
  assert.equal(f.title, "계측기 구매");
  assert.equal(f.amount, "300,000원");
  assert.equal(f.acquired, "26.10.09");
  assert.match(f.kind, /소프트웨어\( √/);
  assert.match(f.fund, /산업체연구비\( √/);
  assert.equal(reportFields({ ...common, manager: "이관리" }, item).manager, "이관리");
  assert.equal(reportFields(common, { ...item, title: "수정 제목" }).title, "수정 제목");
});

test("the HWP reader renders the completed school form without the former signature or photo", () => {
  const bytes = makeHwp(common, item);
  const file = CFB.read(Buffer.from(bytes), { type: "buffer" });
  assert.ok(!file.FullPaths.some(p => /Scripts|PrvImage|BinData|SummaryInformation/.test(p)));
  const body = inflateRawSync(CFB.find(file, "Section0").content).toString("utf16le");
  assert.doesNotMatch(body, /모니터|삼성전자|박지혁|010-\d{4}-\d{4}/);
  const { svg, text } = render(bytes);
  assert.doesNotMatch(svg, /<image/);
  for (const expected of ["연구기자재반입보고서", "김연구(인)", "(TEST-123)시험과제", "소프트웨어(√)",
    "관리책임자김연구", "300,000원", "26.10.09", "실험실/R7", "산업체연구비(√)", "2026.12.15.", "산학협력단장귀하"]) {
    assert.ok(text.includes(expected), expected);
  }
});

test("one HWP per item in ZIP, with independent photo, model and filename", () => {
  const items = [{ ...item, photo: png }, { ...item, model: "XYZ" }];
  const files = unzipSync(zipSync(Object.fromEntries(items.map((entry, index) =>
    [fileName(entry, index), makeHwp(common, entry)]))));
  const names = Object.keys(files);
  assert.equal(names.length, 2);
  assert.match(names[0], /^01_계측기_20261009_.*\.hwp$/);
  assert.doesNotMatch(fileName({ ...item, name: "../A:B" }, 0), /[/:]/);
  const first = render(files[names[0]]);
  const second = render(files[names[1]]);
  assert.ok(first.svg.includes(png.toString("base64")));
  assert.equal(first.svg.match(/<image/g).length, 1);
  assert.match(first.text, /ABC/);
  assert.doesNotMatch(second.svg, /<image/);
  assert.match(second.text, /XYZ/);
  assert.doesNotMatch(second.text, /ABC/);
});
