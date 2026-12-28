import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { HwpDocument, initSync } from "@rhwp/core";
import CFB from "cfb";
import { makeReceipt, receiptPages, MAX_RECEIPT_ITEMS } from "../src/receiptHwp.js";

initSync({ module: readFileSync(new URL("../node_modules/@rhwp/core/rhwp_bg.wasm", import.meta.url)) });
const common = { receiver: "이인수", date: "2026-07-09" };
const items = Array.from({length: MAX_RECEIPT_ITEMS}, (_, i) => ({ name: "부품" + (i+1), quantity: (i+1) + "개" }));

test("only the final top-level paragraph header terminates the HWP section", () => {
  // Other readers tolerate the missing flag, but Hancom Office rejects the file.
  const file = makeReceipt(common, items.slice(0, 5));
  const container = CFB.read(Buffer.from(file), {type:"buffer"});
  const bytes = inflateRawSync(CFB.find(container,"Section0").content);
  const ends = [];
  for (let i = 0; i < bytes.length;) {
    const header = bytes.readUInt32LE(i);
    if ((header & 0xfffff) === 66) ends.push(bytes.readUInt32LE(i + 4) >>> 31);
    i += 4 + (header >>> 20);
  }
  assert.equal(ends.pop(), 1);
  assert.ok(ends.every(value => !value));
});

function render(file) {
  const doc = new HwpDocument(file);
  try {
    return Array.from({ length: doc.pageCount() }, (_, i) => {
      const svg = doc.renderPageSvg(i);
      return {
        text: [...svg.matchAll(/<text [^>]*>([^<]*)</g)].map(m => m[1]).join("").replace(/\s/g, ""),
        images: (svg.match(/<image/g) || []).length,
      };
    });
  } finally { doc.free(); }
}

test("receipt uses four positions per page and repeats the date and recipient without sample data", () => {
  for (const n of [1,4,5,8,9,MAX_RECEIPT_ITEMS]) {
    const file = makeReceipt(common, items.slice(0,n));
    const pages = render(file);
    assert.equal(pages.length, receiptPages(n));
    assert.equal(pages.length, Math.ceil(n/4));
    for (const [i, page] of pages.entries()) {
      assert.equal(page.images, 0);
      assert.match(page.text, /2026년07월09일물품인수자:이인수\(인\)/);
      assert.doesNotMatch(page.text, /박지혁|오디세이|안내문|Sample/);
      const matches = [...page.text.matchAll(/부품(\d+)\((\d+)개\)/g)].map(m => [Number(m[1]),Number(m[2])]);
      assert.deepEqual(matches, Array.from({length: Math.min(n-4*i,4)}, (_,k) => [i*4+k+1,i*4+k+1]));
    }
    const fileData = CFB.read(Buffer.from(file), {type:"buffer"});
    assert.ok(!fileData.FullPaths.some(p => /Scripts|BinData|PrvImage|SummaryInformation/.test(p)));
  }
  assert.throws(() => makeReceipt(common, []), /품목/);
  assert.throws(() => makeReceipt(common, [...items,items[0]]), /품목/);
});

test("each receipt page gets the same full signature in the signature space",()=>{
  const sig=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAGQAAAAtCAYAAABYtc7wAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAABYSURBVHic7dExDsAgEAQxwv//nNSUFIiJZNdXrG7GAAAAADqejdv34I7bdv5w1Lw9gJUgMYLECBIjSIwgMYLECBIjSIwgMYLECBIjSIwgAAAAAAAAAMAvfN0LAR57cni8AAAAAElFTkSuQmCC","base64");
  const file=makeReceipt(common,items,sig);
  const doc=new HwpDocument(file);
  try {
    assert.equal(doc.pageCount(),10);
    for(let i=0;i<10;i++){
      const svg=doc.renderPageSvg(i);
      assert.match(svg,/<image x="68\d[^"]*" y="100\d/);
      assert.ok(svg.includes(sig.toString("base64")));
    }
  } finally {doc.free();}
});

test("photo references are packed in input order even if the first and middle positions are empty", () => {
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAADAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJVAA//Z", "base64");
  // Embed an item number in a JPEG comment for verifying ordering.
  const numbered = i => Buffer.concat([jpeg.subarray(0,2), Buffer.from([255,254,0,3,i]), jpeg.subarray(2)]);
  const withPhotos = items.slice(0, 5).map((r,i) => ({...r, jpeg: [1,3,4].includes(i) ? numbered(i) : null}));
  const file = makeReceipt(common,withPhotos);
  const container = CFB.read(Buffer.from(file), {type:"buffer"});
  assert.equal(container.FullPaths.filter(p=>p.endsWith(".jpg")).length, 3);
  for (const [i,number] of [1,3,4].entries()) {
    assert.equal(CFB.find(container,"BIN000" + (i+1) + ".jpg").content[6],number);
  }
  assert.deepEqual(render(file).map(p=>p.images),[2,1]);
  const signed=makeReceipt(common,withPhotos,Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAGQAAAAtCAYAAABYtc7wAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAABYSURBVHic7dExDsAgEAQxwv//nNSUFIiJZNdXrG7GAAAAADqejdv34I7bdv5w1Lw9gJUgMYLECBIjSIwgMYLECBIjSIwgMYLECBIjSIwgAAAAAAAAAMAvfN0LAR57cni8AAAAAElFTkSuQmCC","base64"));
  assert.deepEqual(render(signed).map(p=>p.images),[3,2]);
});
