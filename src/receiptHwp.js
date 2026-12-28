import { readLayout, unpack, paragraph, view, hwpFile } from "./hwpForm.js";
import template from "./receiptTemplate.js";
import { signatureImage, signedParagraph } from "./signatureHwp.js";

const form = readLayout(template);
const slots = [606, 615, 632, 641];
const names = [611, 620, 637, 646];
const pictures = [624, 628, 650, 654];
export const MAX_RECEIPT_ITEMS = 40;
export const receiptPages = count => Math.ceil(count / 4);

function photoRecords(id, width) {
  const records = unpack(form.picture);
  const line = view(records[3][1]);
  line.setUint32(28, width, true);
  const control = view(records[4][1]);
  control.setUint32(24, id + 100, true);
  control.setUint32(36, 0x51000000 + id, true);
  const pic = view(records[6][1]);
  pic.setUint16(71, id, true);
  pic.setUint32(74, 0x31000000 + id, true);
  return records;
}

function imageDescriptor(id) {
  // Embedded JPEG with no secondary stream compression.
  const bytes = Uint8Array.of(33, 0, 0, 0, 3, 0, 106, 0, 112, 0, 103, 0);
  view(bytes).setUint16(2, id, true);
  return [18 + 1024, bytes];
}

export function makeReceipt({ receiver, date }, items, signature=null) {
  if (!items.length || items.length > MAX_RECEIPT_ITEMS) throw new Error("품목 수를 확인해 주세요.");
  const [y, m, d] = date.split("-");
  const signed = " ".repeat(59) + "물품 인수자 :   " + [...receiver.trim()].join("  ") + "   (인)";
  const day = y + " 년  " + m + " 월  " + d + " 일";
  const body = [], text = [], images = [];
  const info = unpack(form.info);
  const signatureId = signature && signatureImage(images,info,signature);
  for (let page = 0; page < receiptPages(items.length); page++) {
    const start = unpack(page ? form.next : form.first);
    if (page) start[0][1][11] = 4; // force a new sheet
    body.push(...start);
    text.push("물품 인수 확인서");
    const rows = unpack(form.page);
    const at = n => rows[n - 575];
    const table = view(at(590)[1]);
    table.setUint32(24, page + 1, true);
    table.setUint32(36, 0x50000000 + page, true);
    const replacements = new Map([[667, day], [671, signed]]);
    for (let slot = 0; slot < 4; slot++) {
      const i = page * 4 + slot;
      const item = items[i];
      replacements.set(slots[slot], (i + 1) + ". 품명");
      if (!item) continue;
      const quantity = String(item.quantity).trim();
      replacements.set(names[slot], item.name.trim() + (quantity ? " (" + quantity + ")" : ""));
    }

    for (let n = 575; n < 682; n++) {
      if (replacements.has(n)) {
        const value = replacements.get(n);
        const shape = (at(n+1)[0] & 1023) === 67 ? n+2 : n+1;
        if (slots.includes(n)) view(at(shape)[1]).setUint32(8, value.length, true);
        const parts=paragraph([at(n), at(shape), at(shape+1)], value);
        body.push(...(signature && n===667 ? signedParagraph(parts,signature,signatureId,page+1) : parts));
        text.push(value);
        n = shape + 1;
      } else if (pictures.includes(n)) {
        const jpeg = items[page * 4 + pictures.indexOf(n)]?.jpeg;
        if (!jpeg) { body.push(at(n)); continue; }
        const id = images.length + 1;
        images.push(["BIN" + id.toString(16).toUpperCase().padStart(4, "0") + ".jpg", jpeg]);
        info.splice(id + 1, 0, imageDescriptor(id));
        body.push(...photoRecords(id, view(at(n+2)[1]).getUint32(28, true)));
        n += 2;
      } else body.push(at(n));
    }
    text.push("한양대학교 산학협력단장 귀하");
  }
  view(info[1][1]).setUint32(0, images.length, true);
  // HWP requires the end-of-list bit on the final top-level paragraph header.
  const last = body.findLast(([tag]) => tag === 66);
  last[1][3] |= 0x80;
  return hwpFile(form.header, info, body, text, images);
}

// Combine multiple views of one line item in its own picture cell.
export async function receiptPhoto(files) {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 960;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let cols = 2;
  try {
    for (const [i, file] of files.entries()) {
      const image = await createImageBitmap(file, { imageOrientation: "from-image" });
      try {
        if (i === 0 && (files.length === 1 || (files.length === 2 && image.width > image.height))) cols = 1;
        const w = canvas.width / cols, h = canvas.height / Math.ceil(files.length / cols);
        const scale = Math.min((w - 6) / image.width, (h - 6) / image.height);
        const width = image.width * scale, height = image.height * scale;
        ctx.drawImage(image, i % cols * w + (w - width) / 2, Math.floor(i / cols) * h + (h - height) / 2, width, height);
      } finally { image.close(); }
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.92));
    return new Uint8Array(await blob.arrayBuffer());
  } finally { canvas.width = canvas.height = 0; }
}
