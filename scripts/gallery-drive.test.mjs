import test from "node:test";
import assert from "node:assert/strict";
import { collectDriveGallery, createDriveAuth, createDriveClient } from "./gallery-drive.mjs";

const folderType = "application/vnd.google-apps.folder";
const auth = { getAccessToken: async () => ({ token: "test-only" }) };
const published = { published: true, title: "Lab event", date: "2022-03-04", category: "news", youtube: ["NLL3g8xb5E8"] };

test("requires explicit service credentials and uses read-only scope", () => {
  assert.throws(() => createDriveAuth(""), /Missing/);
  assert.throws(() => createDriveAuth("bad-json"), /valid/);
  assert.throws(() => createDriveAuth('{}'), /Invalid/);
  const client = createDriveAuth(JSON.stringify({ type: "service_account", client_email: "fixture@example.test", private_key: "not-a-real-key" }));
  assert.deepEqual(client.scopes, ["https://www.googleapis.com/auth/drive.readonly"]);
});

test("lists only the requested folder with pagination", async () => {
  const requests = [];
  const client = createDriveClient(auth, async (url, options) => {
    requests.push({ url, options });
    return Response.json(requests.length === 1 ? { files: [{ id: "one" }], nextPageToken: "next" } : { files: [{ id: "two" }] });
  });
  assert.deepEqual(await client.list("root"), [{ id: "one" }, { id: "two" }]);
  assert.equal(requests[0].url.searchParams.get("q"), "'root' in parents and trashed = false");
  assert.equal(requests[1].url.searchParams.get("pageToken"), "next");
  assert.equal(requests[0].url.origin, "https://www.googleapis.com");
  assert.equal(requests[0].options.headers.Authorization, "Bearer test-only");
});

test("stops on incomplete listings, request failures and oversize downloads", async () => {
  await assert.rejects(createDriveClient(auth, async () => Response.json({ files: [], incompleteSearch: true })).list("root"), /incomplete/);
  await assert.rejects(createDriveClient(auth, async () => new Response("private", { status: 403 })).list("root"), /HTTP 403/);
  await assert.rejects(createDriveClient(auth, async () => Response.json({ files: [], nextPageToken: "same" })).list("root"), /repeated/);
  const client = createDriveClient(auth, async () => new Response("123456"));
  await assert.rejects(client.download({ id: "file", name: "photo.jpg", size: "100" }, 5), /size limit/);
  await assert.rejects(client.download({ id: "file", name: "photo.jpg" }, 5), /size limit/);
});

function fixture() {
  const downloads = [];
  const data = {
    root: [{ id: "post", name: "lab-event", mimeType: folderType }, { id: "draft", name: "draft", mimeType: folderType }],
    post: [{ id: "meta", name: "post.json", mimeType: "application/json" }, { id: "image", name: "01.jpg", mimeType: "image/jpeg" }, { id: "shortcut", name: "02.jpg", mimeType: "application/vnd.google-apps.shortcut" }],
    draft: [{ id: "draft-meta", name: "post.json", mimeType: "application/json" }, { id: "private-photo", name: "secret.jpg", mimeType: "image/jpeg" }],
  };
  return { data, downloads, client: {
    folder: async () => ({ mimeType: folderType }),
    list: async (id) => data[id],
    download: async (file) => {
      downloads.push(file.id);
      return Buffer.from(file.id === "meta" ? JSON.stringify(published) : file.id === "draft-meta" ? '{"published":false}' : "image fixture");
    },
  } };
}

test("imports published post media without fetching drafts or resolving shortcuts", async () => {
  const { client, downloads } = fixture();
  const result = await collectDriveGallery("root", [], client);
  assert.equal(result.posts.length, 1);
  assert.deepEqual(result.posts[0].media.map((item) => item.type), ["image", "youtube"]);
  assert.equal(result.assets.length, 1);
  assert.equal(result.assets[0].data.toString(), "image fixture");
  assert.ok(!downloads.includes("private-photo"));
  assert.ok(!downloads.includes("shortcut"));
  assert.match(result.assets[0].name, /^[a-f0-9]{20}\.jpg$/);
});

test("fails on duplicate metadata, IDs and inaccessible roots instead of clearing content", async () => {
  const first = fixture();
  first.data.post.push({ id: "second-meta", name: "post.json" });
  await assert.rejects(collectDriveGallery("root", [], first.client), /duplicate post.json/);
  await assert.rejects(collectDriveGallery("root", ["lab-event"], fixture().client), /Duplicate post ID/);
  const duplicate = fixture();
  duplicate.data.root.push({ id: "second-post", name: "lab-event", mimeType: folderType });
  duplicate.data["second-post"] = duplicate.data.post;
  await assert.rejects(collectDriveGallery("root", [], duplicate.client), /Duplicate post ID/);
  const other = fixture();
  other.client.folder = async () => ({ mimeType: "image/jpeg" });
  await assert.rejects(collectDriveGallery("root", [], other.client), /not an available folder/);
});


test("imports mixed-case Drive folders without changing source names or content", async () => {
  const mixed = fixture();
  mixed.data.root[0].name = "2022-Kickboard-Award";
  const result = await collectDriveGallery("root", [], mixed.client);
  assert.equal(result.posts[0].id, "2022-kickboard-award");
  assert.equal(result.posts[0].title, published.title);
  assert.equal(result.posts[0].date, published.date);
  assert.equal(result.assets[0].data.toString(), "image fixture");
  assert.equal(mixed.data.root[0].name, "2022-Kickboard-Award");
  await assert.rejects(collectDriveGallery("root", ["2022-kickboard-award"], mixed.client), /Duplicate post ID/);
});

test("rejects Drive folders that collide after case normalization", async () => {
  const duplicate = fixture();
  duplicate.data.root.push({ id: "second-post", name: "Lab-Event", mimeType: folderType });
  duplicate.data["second-post"] = duplicate.data.post;
  await assert.rejects(collectDriveGallery("root", [], duplicate.client), /Duplicate post ID: lab-event/);
});

test("moving Drive posts into year folders preserves IDs, dates, media and draft privacy", async () => {
  const moved = fixture();
  const original = await collectDriveGallery("root", [], moved.client);
  moved.data.year = moved.data.root;
  moved.data.root = [{ id: "year", name: "2022", mimeType: folderType }];
  assert.deepEqual(await collectDriveGallery("root", [], moved.client), original);
  assert.ok(!moved.downloads.includes("private-photo"));
});

test("imports a mix of flat posts and year folders, keeping metadata dates authoritative", async () => {
  const mixed = fixture();
  mixed.data.root.push({ id: "year", name: "2026", mimeType: folderType });
  mixed.data.year = [{ id: "new-post", name: "Patent-University-Award", mimeType: folderType }];
  mixed.data["new-post"] = mixed.data.post;
  const result = await collectDriveGallery("root", [], mixed.client);
  assert.deepEqual(result.posts.map((post) => post.id).sort(), ["lab-event", "patent-university-award"]);
  assert.ok(result.posts.every((post) => post.date === published.date));
});

test("detects duplicate IDs across years and between flat and nested posts", async () => {
  const duplicate = fixture();
  duplicate.data.root.push({ id: "year", name: "2023", mimeType: folderType });
  duplicate.data.year = [{ id: "copy", name: "Lab-Event", mimeType: folderType }];
  duplicate.data.copy = duplicate.data.post;
  await assert.rejects(collectDriveGallery("root", [], duplicate.client), /Duplicate post ID: lab-event/);
  duplicate.data.otherYear = [duplicate.data.root[0]];
  duplicate.data.root[0] = { id: "otherYear", name: "2022", mimeType: folderType };
  await assert.rejects(collectDriveGallery("root", [], duplicate.client), /Duplicate post ID: lab-event.*2023\/Lab-Event/);
});

test("does not recurse into arbitrary folders, shortcuts, or deeper year containers", async () => {
  const hidden = fixture();
  const listed = [];
  hidden.client.list = async (id) => { listed.push(id); return hidden.data[id]; };
  hidden.data.root = [
    { id: "notes", name: "private-notes", mimeType: folderType },
    { id: "year", name: "2022", mimeType: folderType },
    { id: "link", name: "2023", mimeType: "application/vnd.google-apps.shortcut" },
  ];
  hidden.data.notes = [{ id: "secret", name: "event", mimeType: folderType }];
  hidden.data.year = [{ id: "deeper", name: "2021", mimeType: folderType }];
  hidden.data.deeper = [{ id: "secret", name: "event", mimeType: folderType }];
  assert.deepEqual(await collectDriveGallery("root", [], hidden.client), { posts: [], assets: [] });
  assert.ok(!listed.includes("secret"));
  assert.ok(!listed.includes("link"));
});

test("keeps legacy numeric post folders and fails closed on unreadable year contents", async () => {
  const legacy = fixture();
  legacy.data.root[0].name = "2022";
  assert.equal((await collectDriveGallery("root", [], legacy.client)).posts[0].id, "2022");
  const broken = fixture();
  broken.data.root = [{ id: "year", name: "2022", mimeType: folderType }];
  broken.client.list = async (id) => {
    if (id === "year") throw new Error("Year folder inaccessible");
    return broken.data[id];
  };
  await assert.rejects(collectDriveGallery("root", [], broken.client), /Year folder inaccessible/);
});
