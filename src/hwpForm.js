import CFB from "cfb";
import { deflateSync, inflateSync, strFromU8 } from "fflate";
export const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
export const readLayout = template => JSON.parse(strFromU8(inflateSync(decode(template))));
export const view = data => new DataView(data.buffer, data.byteOffset, data.byteLength);

function utf16(value) {
  const bytes = new Uint8Array(value.length * 2);
  const data = view(bytes);
  for (let i = 0; i < value.length; i++) data.setUint16(i * 2, value.charCodeAt(i), true);
  return bytes;
}

// HWP 5 short records carry a 10-bit tag, 10-bit level and 12-bit byte length.
function recordsBytes(records) {
  const out = new Uint8Array(records.reduce((n, [, bytes]) => n + 4 + bytes.length, 0));
  const data = view(out);
  let offset = 0;
  for (const [tag, bytes] of records) {
    if (bytes.length >= 4095) throw new Error("한글 입력값이 너무 깁니다.");
    data.setUint32(offset, tag | (bytes.length << 20), true);
    out.set(bytes, offset + 4);
    offset += 4 + bytes.length;
  }
  return deflateSync(out);
}

export const unpack = records => records.map(([tag, data]) => [tag, decode(data)]);
export function paragraph(parts, value) {
  const [[tag, head], shape, [lineTag, original]] = parts;
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ");
  const data = view(head);
  data.setUint32(0, (data.getUint32(0, true) & 0x80000000) | (text.length + 1), true);
  data.setUint32(4, 0, true);
  data.setUint16(16, 1, true);
  // Discard cached continuation offsets from the original content.
  const line = original.slice(0, 36);
  const out = [[tag, head]];
  if (text) out.push([tag + 1025, utf16(text + "\r")]);
  out.push(shape, [lineTag, line]);
  return out;
}

export function hwpFile(header, properties, body, text, images) {
  const file = CFB.utils.cfb_new();
  const add = (name, bytes) => CFB.utils.cfb_add(file, name, bytes);
  add("FileHeader", decode(header));
  add("DocInfo", recordsBytes(properties));
  add("BodyText/Section0", recordsBytes(body));
  add("PrvText", utf16(text.filter(Boolean).join("\r\n")));
  for (const [name, data] of images) add("BinData/" + name, data);
  return new Uint8Array(CFB.write(file, { type: "array" }));
}
