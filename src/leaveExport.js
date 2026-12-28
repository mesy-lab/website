import { strToU8, zipSync } from "fflate";
import { charges, statuses, types, termName } from "./schedule.js";

const escape = (s) =>
  String(s)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const xml = (body) => strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + body);
const schema = "http://schemas.openxmlformats.org/";
const ns = schema + "spreadsheetml/2006/main";
const rel = schema + "officeDocument/2006/relationships";
function sheet(rows) {
  const cols = rows[0]
    .map((_, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="18" customWidth="1"/>')
    .join("");
  const body = rows
    .map(
      (row) =>
        "<row>" +
        row
          .map((value) =>
            typeof value === "number"
              ? "<c><v>" + value + "</v></c>"
              : '<c t="inlineStr"><is><t>' + escape(value) + "</t></is></c>",
          )
          .join("") +
        "</row>",
    )
    .join("");
  return xml(
    '<worksheet xmlns="' + ns + '"><cols>' + cols + "</cols><sheetData>" + body + "</sheetData></worksheet>",
  );
}
export function leaveBook(year, summary, records, holidays) {
  const totals = [["이름", "학기", "부여", "사용", "예정", "대기", "잔여"]];
  const history = [["이름", "학기", "시작일", "종료일", "종류", "일수", "상태"]];
  for (const m of summary)
    m.terms.forEach((b, i) =>
      totals.push([m.name, i + 1 + "학기", b.allowance, b.used, b.planned, b.pending, b.left]),
    );
  for (const x of records)
    for (const [t, cost] of Object.entries(charges(x, holidays))) {
      if (t.startsWith(year + "-"))
        history.push([x.name, termName(t), x.first_day, x.last_day, types[x.kind], cost, statuses[x.status]]);
    }
  const relationships = (nodes) =>
    xml(
      '<Relationships xmlns="' +
        schema +
        'package/2006/relationships">' +
        nodes
          .map(
            ([type, path], i) =>
              '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + "/" + type + '" Target="' + path + '"/>',
          )
          .join("") +
        "</Relationships>",
    );
  return zipSync({
    "[Content_Types].xml": xml(
      '<Types xmlns="' +
        schema +
        'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        [1, 2]
          .map(
            (i) =>
              '<Override PartName="/xl/worksheets/sheet' +
              i +
              '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
          )
          .join("") +
        "</Types>",
    ),
    "_rels/.rels": relationships([["officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": xml(
      '<workbook xmlns="' +
        ns +
        '" xmlns:r="' +
        rel +
        '"><sheets><sheet name="학기별 현황" sheetId="1" r:id="rId1"/><sheet name="신청 내역" sheetId="2" r:id="rId2"/></sheets></workbook>',
    ),
    "xl/_rels/workbook.xml.rels": relationships([
      ["worksheet", "worksheets/sheet1.xml"],
      ["worksheet", "worksheets/sheet2.xml"],
    ]),
    "xl/worksheets/sheet1.xml": sheet(totals),
    "xl/worksheets/sheet2.xml": sheet(history),
  });
}
export function exportLeave(year, ...args) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([leaveBook(year, ...args)], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
  );
  a.download = year + "학년도_휴가현황.xlsx";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
