import { decode, readLayout, view, paragraph, unpack, hwpFile } from "./hwpForm.js";
import template from "./equipmentTemplate.js";
import { signatureImage, signedParagraph } from "./signatureHwp.js";

const { header, info, layout } = readLayout(template);
const flag = selected => selected ? "√" : " ";
const dotted = value => value.replaceAll("-", ".");

export function reportFields(common, item) {
  const [y, m, d] = common.reported.split("-");
  const value = item.kind;
  return {
    ...common, ...item,
    college: "대     학 :  " + common.college,
    department: "학부(학과) : " + common.department,
    investigator: "  " + [...common.investigator].join("  ") + "    (인)",
    period: [common.start, common.end].map(dotted).join("~ "),
    project: [common.code && "(" + common.code + ")", common.project].filter(Boolean).join(" "),
    kind: " 구분 : 기계기구( " + flag(value === "기계기구") + " ) , 집기.비품( " + flag(value === "집기·비품") +
      "  ), 소프트웨어( " + flag(value === "소프트웨어") + "  )                         (  )안에는 √ 표시  ",
    title: item.title || item.name + " 구매",
    manager: common.manager || common.investigator,
    english: item.english || "-",
    amount: Number(item.amount).toLocaleString("ko-KR") + "원",
    acquired: dotted(item.acquired).slice(2),
    supplier: [item.supplier, item.businessNo].filter(Boolean).join(" / "),
    place: [common.place, common.space].filter(Boolean).join(" / "),
    fund: " 정부연구비( " + flag(common.fund === "정부연구비") + " ), 산업체연구비( " + flag(common.fund === "산업체연구비") + " )",
    years: (item.years || "  ") + "년",
    reported: y + " .  " + m + " . " + d + "  .",
  };
}

export function makeHwp(common, item, signature=null) {
  const fields = reportFields(common, item);
  const photo = item.photo;
  const body = [];
  const text = [];
  for (const [key, value] of layout) {
    if (typeof key === "number") {
      const bytes = decode(value);
      body.push([key, bytes]);
      if ((key & 1023) === 67 && bytes[0] >= 32) text.push(new TextDecoder("utf-16le").decode(bytes).trim());
    } else if (key === "photo") {
      const parts = unpack(value);
      if (photo) body.push(...parts);
      else body.push(...paragraph([parts[0], parts[2], unpack(layout.find(([k]) => k === "room")[1])[2]], ""));
    } else {
      if (!Object.hasOwn(fields, key)) throw new Error("서식 항목 누락 · " + key);
      body.push(...paragraph(unpack(value), fields[key]));
      text.push(fields[key]);
    }
  }
  const properties = unpack(info);
  if (!photo) {
    view(properties[1][1]).setUint32(0, 0, true);
    properties.splice(2, 1);
  }
  const images=photo ? [["BIN0001.png", photo]] : [];
  if (signature) {
    const id=signatureImage(images,properties,signature);
    body.splice(34,4,...signedParagraph(body.slice(34,38),signature,id));
  }
  return hwpFile(header, properties, body, text, images);
}

export function fileName(item, index) {
  const name = item.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 60);
  return String(index + 1).padStart(2, "0") + "_" + name + "_" + item.acquired.replaceAll("-", "") + "_연구기자재반입보고서.hwp";
}

export async function itemPhoto(file) {
  if (file.size > 15 * 1024 * 1024) throw new Error("사진은 15MB 이하로 선택해 주세요.");
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("JPG, PNG, WebP 사진을 선택해 주세요.");
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  try {
    // The school's embedded picture frame has a fixed 4:3 aspect ratio.
    canvas.width = 1200;
    canvas.height = 900;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 1200, 900);
    const scale = Math.min(1200 / bitmap.width, 900 / bitmap.height);
    const w = bitmap.width * scale, h = bitmap.height * scale;
    ctx.drawImage(bitmap, (1200 - w) / 2, (900 - h) / 2, w, h);
    const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    return new Uint8Array(await png.arrayBuffer());
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}
