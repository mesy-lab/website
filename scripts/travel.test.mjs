import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { mergeTravelFiles, MAX_BYTES, fileKind } from "../src/travelPdf.js";
import { activeMember, checkFolder, travelName, upload, validatePdf, travelMiddleware } from "./travel-drive.mjs";

async function documentFile(widths, form = false) {
  const doc = await PDFDocument.create();
  for (const width of widths) doc.addPage([width, 600]);
  if (form) doc.getForm().createTextField("name");
  return { file: new File([await doc.save()], "fixture.pdf") };
}

test("merge keeps input order and all paper sizes without a cover", async () => {
  const a = await documentFile([300, 800]);
  const b = await documentFile([500]);
  const progress = [];
  const result = await mergeTravelFiles([b, a], n => progress.push(n));
  assert.deepEqual(progress, [1, 2]);
  assert.equal(result.pages, 3);
  assert.deepEqual((await PDFDocument.load(result.bytes)).getPages().map(p => p.getWidth()), [500, 300, 800]);
  await validatePdf(Buffer.from(result.bytes));
});

test("invalid content, forms and excessive attachments are rejected", async () => {
  assert.equal(fileKind(Buffer.from("RIFF0000WEBP")), "WEBP");
  assert.equal(fileKind(Uint8Array.of(255, 216, 255)), "JPG");
  assert.equal(fileKind(Uint8Array.of(137,80,78,71,13,10,26,10)), "PNG");
  await assert.rejects(mergeTravelFiles([{ file: new File(["invalid"], "photo.jpg") }]), /1번 photo.jpg/);
  await assert.rejects(mergeTravelFiles([await documentFile([100], true)]), /입력 양식/);
  await assert.rejects(mergeTravelFiles(Array(25)), /24/);
  await assert.rejects(mergeTravelFiles([{ file: { size: MAX_BYTES + 1 } }]), /30MB/);
  await assert.rejects(mergeTravelFiles([await documentFile(Array(121).fill(200))]), /120/);
  await assert.rejects(validatePdf(Buffer.from("anything")), /pdf/);
});

test("server generates names and validates calendar dates", () => {
  assert.equal(travelName("2026-02-28","이연구","부산/벡스코"), "20260228_이연구_부산벡스코_출장서류.pdf");
  assert.throws(() => travelName("2026-02-29","이연구","서울"), /fields/);
  assert.throws(() => travelName("2026-02-28","이연구","  "), /fields/);
});

const env = { VITE_SUPABASE_URL: "https://example.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "fixture" };
test("a pending or suspended user cannot upload, a member cannot initiate OAuth", async t => {
  await assert.rejects(activeMember("", env), /auth/);
  let status = "pending";
  t.mock.method(globalThis, "fetch", async () => Response.json({ id: "fixture", role: "member", status }));
  await assert.rejects(activeMember("Bearer fixture", env), /auth/);
  status = "suspended";
  await assert.rejects(activeMember("Bearer fixture", env), /auth/);
  status = "active";
  const req = { method: "POST", url: "/api/travel/connect", socket: { remoteAddress: "127.0.0.1" },
    headers: { host: "127.0.0.1:5180", origin: "http://127.0.0.1:5180", authorization: "Bearer fixture" } };
  const res = { setHeader() {}, writeHead(code) { this.status = code; }, end(body) { this.body = JSON.parse(body); } };
  await travelMiddleware(env)(req, res);
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "auth");
  req.headers.origin = "https://example.org";
  await travelMiddleware(env)(req, res);
  assert.equal(res.body.error, "local");
});

const folder = { name: "MESY Lab 출장서류", mimeType: "application/vnd.google-apps.folder", ownedByMe: true,
  owners: [{ emailAddress: "mechatronics.hy@gmail.com" }], shared: false, trashed: false };
test("only the lab's private folder can receive a PDF", async t => {
  let fields;
  t.mock.method(globalThis, "fetch", async () => Response.json({ ...folder, ...fields }));
  await checkFolder("fixture", "folder");
  for (fields of [{ owners: [] }, { shared: true }, { shared: undefined }, { trashed: true }, { name: "Other" }]) {
    await assert.rejects(checkFolder("fixture", "folder"), /folder/);
  }
});

test("Drive receives only the merged bytes and a retry finds the same file", async t => {
  const bytes = Buffer.from((await mergeTravelFiles([await documentFile([330])])).bytes);
  const files = [];
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "POST") {
      assert.deepEqual(JSON.parse(options.body).parents, ["folder"]);
      return new Response(null, { headers: { location: "https://www.googleapis.com/upload/drive/v3/files?upload_id=test" } });
    }
    if (options.method === "PUT") {
      writes++;
      assert.deepEqual(options.body, bytes);
      files.push({ name: "test.pdf", size: String(bytes.length) });
      return Response.json(files[0]);
    }
    return Response.json(url.includes("/folder?") ? folder : { files });
  });
  for (let i = 0; i < 2; i++) assert.equal(await upload("fixture", "folder", "test.pdf", bytes, "abc"), "test.pdf");
  assert.equal(writes, 1);
});
