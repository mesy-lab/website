import { execFile } from "node:child_process";
import { join } from "node:path";

// Keep the key out of shell arguments, logs, web assets and the repository.
export function protect(value, encrypt) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    "$inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())",
    "$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser",
    "$outputBytes=[Security.Cryptography.ProtectedData]::" + (encrypt?"Protect":"Unprotect") + "($inputBytes,$null,$scope)",
    "[Console]::Write([Convert]::ToBase64String($outputBytes))",
  ].join("\n");
  return new Promise((resolve,reject)=>{
    const child = execFile(join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe"),
      ["-NoProfile","-NonInteractive","-Command",script],{windowsHide:true,timeout:15000,maxBuffer:4*1024*1024},
      (error,stdout)=>error ? reject(new Error("key storage")) : resolve(Buffer.from(stdout,"base64")));
    child.stdin.on("error",reject);
    child.stdin.end(value.toString("base64"));
  });
}
