import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rename, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { collectGallery, isWithin, normalizePostId, validatePost } from "./sync-gallery.mjs";

const post = { published: true, title: "Lab meeting", date: "2022-03-04", category: "lab-life", body: "Our lab." };
test("registered Drive source preserves the selected folder ID and cloud mode", async () => {
  const config = JSON.parse(await readFile(new URL("../config/gallery-source.json", import.meta.url), "utf8"));
  assert.equal(config.folderId, "1Gu3HzY7zMQYlBWwYUgJ8juNDqVsgCAC_");
  assert.equal(new URL(config.folderUrl).pathname, `/drive/folders/${config.folderId}`);
  assert.equal(config.mode, "google-drive-api");
});

test("validates dates, IDs, categories and video IDs", () => {
  assert.doesNotThrow(() => validatePost(post, "lab-meeting"));
  for (const bad of [{ date: "2022-02-30" }, { endDate: "2022-01-01" }, { title: "" }, { category: "unknown" }, { youtube: ["bad"] }, { sourceUrl: "javascript:alert(1)" }]) {
    assert.throws(() => validatePost({ ...post, ...bad }, "lab-meeting"));
  }
  assert.throws(() => validatePost(post, "../outside"));
  assert.equal(isWithin(path.resolve("root"), path.resolve("root/file.jpg")), true);
  assert.equal(isWithin(path.resolve("root"), path.resolve("root-other/file.jpg")), false);
});

test("imports only published posts, naturally orders media, and leaves source intact", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mesy-gallery-test-"));
  for (const name of ["lab-meeting", "draft", "no-metadata"]) await mkdir(path.join(root, name));
  const metadata = JSON.stringify({ ...post, youtube: ["NLL3g8xb5E8"] });
  await writeFile(path.join(root, "lab-meeting/post.json"), metadata);
  await writeFile(path.join(root, "draft/post.json"), JSON.stringify({ ...post, published: false }));
  await writeFile(path.join(root, "lab-meeting/10.mp4"), "test video fixture");
  await writeFile(path.join(root, "lab-meeting/02.jpg"), "test image fixture");
  const result = await collectGallery(root);
  assert.equal(result.posts.length, 1);
  assert.deepEqual(result.posts[0].media.map((item) => item.type), ["image", "video", "youtube"]);
  assert.match(result.posts[0].media[0].src, /^\/media\/news\/imported\/[a-f0-9]{20}\.jpg$/);
  assert.equal(await readFile(path.join(root, "lab-meeting/post.json"), "utf8"), metadata);
  assert.equal(result.assets.length, 2);
  assert.deepEqual(await collectGallery(root), result);
  await assert.rejects(collectGallery(root, ["lab-meeting"]), /Duplicate/);
  await writeFile(path.join(root, "lab-meeting/post.json"), "bad json");
  await assert.rejects(collectGallery(root), /lab-meeting/);
});

test("archive has ten dated posts, fifteen local photos and two verified video IDs", async () => {
  const archive = JSON.parse(await readFile(new URL("../src/data/galleryArchive.json", import.meta.url), "utf8"));
  assert.equal(archive.length, 10);
  assert.equal(new Set(archive.map((item) => item.id)).size, 10);
  assert.ok(archive.every((item) => item.date <= "2022-12-31"));
  const media = archive.flatMap((item) => item.media);
  assert.equal(media.filter((item) => item.type === "image").length, 15);
  assert.deepEqual(media.filter((item) => item.type === "youtube").map((item) => item.videoId), ["NLL3g8xb5E8", "lJQMOdQA9go"]);
  for (const item of media.filter((item) => item.type === "image")) {
    assert.ok((await readFile(new URL(`../public${item.src}`, import.meta.url))).length > 0);
  }
});


test("normalizes ASCII folder case without accepting invalid names", () => {
  assert.equal(normalizePostId("2022-Kickboard-Award"), "2022-kickboard-award");
  assert.equal(normalizePostId("lab-event"), "lab-event");
  for (const name of ["../outside", "Lab Event", "lab_event", "-event", "event--name", "행사", ""]) {
    assert.throws(() => normalizePostId(name), /ASCII folder name/);
  }
});

test("imports mixed-case local folders using canonical IDs and preserves source", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mesy-gallery-case-"));
  const folder = path.join(root, "2022-Kickboard-Award");
  await mkdir(folder);
  const metadata = JSON.stringify(post);
  await writeFile(path.join(folder, "post.json"), metadata);
  await writeFile(path.join(folder, "01.jpg"), "photo fixture");
  const result = await collectGallery(root);
  assert.equal(result.posts[0].id, "2022-kickboard-award");
  assert.equal(result.posts[0].title, post.title);
  assert.equal(result.assets.length, 1);
  assert.equal(await readFile(path.join(folder, "post.json"), "utf8"), metadata);
  await assert.rejects(collectGallery(root, ["2022-kickboard-award"]), /Duplicate post ID/);
});

test("moving local posts into a year folder preserves the manifest and media bytes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mesy-gallery-year-"));
  const originalFolder = path.join(root, "Lab-Event");
  const movedFolder = path.join(root, "2022", "Lab-Event");
  await mkdir(originalFolder);
  await writeFile(path.join(originalFolder, "post.json"), JSON.stringify({ ...post, mediaAlt: { "01.jpg": "Event" } }));
  await writeFile(path.join(originalFolder, "01.jpg"), "photo bytes");
  const original = await collectGallery(root);
  await mkdir(path.join(root, "2022"));
  assert.ok(isWithin(root, originalFolder) && isWithin(root, movedFolder));
  await rename(originalFolder, movedFolder);
  const moved = await collectGallery(root);
  assert.deepEqual(moved.posts, original.posts);
  assert.equal(moved.assets[0].name, original.assets[0].name);
  assert.equal(await readFile(moved.assets[0].source, "utf8"), "photo bytes");
  await assert.rejects(collectGallery(root, ["lab-event"]), /Duplicate post ID/);
  await mkdir(originalFolder);
  await writeFile(path.join(originalFolder, "post.json"), JSON.stringify(post));
  await assert.rejects(collectGallery(root), /Duplicate post ID/);
});

test("local import mixes flat and year posts while skipping drafts and deeper folders", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mesy-gallery-mixed-"));
  for (const name of ["flat", "2022/event", "2022/draft", "2022/2021/hidden", "notes/hidden", "2027"]) {
    const dir = path.join(root, name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "post.json"), JSON.stringify({ ...post, published: !name.endsWith("draft") }));
  }
  const result = await collectGallery(root);
  assert.deepEqual(result.posts.map((item) => item.id).sort(), ["2027", "event", "flat"]);
  assert.ok(result.posts.every((item) => item.date === post.date));
  await writeFile(path.join(root, "2022/event/post.json"), "invalid json");
  await assert.rejects(collectGallery(root), /2022\/event/);
});

test("year traversal cannot import a directory junction outside the source", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mesy-gallery-boundary-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "mesy-gallery-outside-"));
  await writeFile(path.join(outside, "post.json"), JSON.stringify(post));
  await mkdir(path.join(root, "2022"));
  await symlink(outside, path.join(root, "2022", "linked-event"), "junction");
  // Some filesystems expose junctions as symlinks and skip them; others resolve and reject them.
  try { assert.deepEqual((await collectGallery(root)).posts, []); }
  catch (error) { assert.match(error.message, /Folder outside source/); }
});
