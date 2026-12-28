import { parseStatement, statementLines } from "./receiptStatement.js";
import { candidateRows, reviewProblem } from "./receiptReview.js";

function localResult(lines,method) {
  const data=parseStatement(lines);
  if (data.rows.length) return {...data,method};
  return {...data,method,rows:candidateRows(lines),candidates:true,incomplete:true};
}

export async function receiptRequest(client, action, file) {
  const auth = client && await client.auth.getSession();
  if (!auth?.data?.session) throw new Error("login");
  const headers = { Authorization:"Bearer "+auth.data.session.access_token };
  if (action==="ai") {
    if (reviewProblem(file)) throw new Error("422");
    headers["X-Receipt-Consent"]="reviewed-items-only";
    headers["Content-Type"]="application/json";
    file=JSON.stringify(file);
  }
  const response = await fetch("/api/receipt/"+action, {
    method:"POST",headers,body:file,redirect:"error",signal:AbortSignal.timeout(95000),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

async function scanPage(page) {
  const {width,height} = page.getViewport({scale:1});
  const viewport = page.getViewport({scale:1800/Math.max(width,height)});
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    await page.render({canvasContext:canvas.getContext("2d"),viewport}).promise;
    return await new Promise((resolve,reject) => canvas.toBlob(b=>b?resolve(b):reject(new Error()),"image/png"));
  } finally { canvas.width=canvas.height=0; }
}

async function resizePhoto(file) {
  const photo = await createImageBitmap(file);
  try {
    const scale = 3600/Math.max(photo.width,photo.height);
    if (scale>=1) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(photo.width*scale);
    canvas.height = Math.round(photo.height*scale);
    canvas.getContext("2d").drawImage(photo,0,0,canvas.width,canvas.height);
    return await new Promise((resolve,reject) => canvas.toBlob(b=>b?resolve(b):reject(new Error()),"image/jpeg",.96));
  } finally { photo.close(); }
}

export async function readStatement(file,client,progress,forceScan=false) {
  if (file.type!=="application/pdf") {
    const tokens = await receiptRequest(client,"ocr",await resizePhoto(file));
    return localResult(statementLines(tokens,1,true),"문자 인식");
  }
  const [pdf,worker] = await Promise.all([import("pdfjs-dist/build/pdf.mjs"),import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdf.GlobalWorkerOptions.workerSrc=worker.default;
  const task = pdf.getDocument({data:await file.arrayBuffer(),verbosity:0, isEvalSupported:false});
  const lines = [];
  let scanned=false;
  try {
    const doc=await task.promise;
    if (doc.numPages>15) throw new Error("413");
    for (let n=1;n<=doc.numPages;n++) {
      progress(n+" / "+doc.numPages+"쪽 읽는 중…");
      const page=await doc.getPage(n);
      const {items}=await page.getTextContent();
      const tokens=items.filter(w=>w.str?.trim()).map(w=>[w.str,w.transform[4],-w.transform[5],w.width,w.height]);
      if (!client && tokens.length<5) throw new Error("login");
      if (client && (forceScan || tokens.length<5 || page.rotate)) {
        progress(n+" / "+doc.numPages+"쪽 문자 인식 중…");
        lines.push(...statementLines(await receiptRequest(client,"ocr",await scanPage(page)),n,true));
        scanned=true;
      } else lines.push(...statementLines(tokens,n));
      page.cleanup();
    }
    return localResult(lines,scanned?"문자 인식":"PDF 텍스트");
  } finally { await task.destroy(); }
}
