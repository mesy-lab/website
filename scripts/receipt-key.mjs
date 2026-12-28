import { protect } from "./windows-protection.mjs";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const directory = join(homedir(), ".mesy-lab-portal");
const keyFile = join(directory, "receipt-gemini-free.dpapi");


export async function hasReceiptKey() {
  try { await access(keyFile); return true; } catch { return false; }
}

export async function getReceiptKey() {
  return (await protect(await readFile(keyFile),false)).toString("utf8");
}

export async function saveReceiptKey(key) {
  const secret = await protect(Buffer.from(key),true);
  if ((await protect(secret,false)).toString("utf8")!==key) throw new Error("key verification");
  await mkdir(directory,{recursive:true,mode:0o700});
  const tmp = keyFile+"."+randomUUID();
  await writeFile(tmp,secret,{flag:"wx",mode:0o600});
  await rename(tmp,keyFile);
}
