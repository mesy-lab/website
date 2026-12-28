import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { saveReceiptKey } from "./receipt-key.mjs";
import { analyzeReceipt } from "./receipt-api.mjs";

// Temporary, loopback-only installer. Run explicitly on the operator's PC.
// Shut down after a successful synthetic test, or after ten minutes.
const path="/"+randomBytes(24).toString("hex");
let origin, busy=false;
const server=createServer(async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Referrer-Policy","same-origin");
  res.setHeader("Content-Security-Policy","default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("Content-Type","text/html; charset=utf-8");
  const end=(status,text)=>{res.writeHead(status);res.end(text);};
  if (req.url!==path || "http://"+req.headers.host!==origin || req.socket.remoteAddress!=="127.0.0.1") return end(404,"");
  if (req.method==="GET") return end(200,
    '<html lang="ko"><title>MESY Lab · Gemini 연결</title><h2>물품인수확인서 전용 키 등록</h2>'+
    '<p>무료 등급 프로젝트의 키만 입력하세요. 가상 품목으로 Gemini 연결을 확인한 후 이 PC에 암호화해 저장합니다.</p>'+
    '<form method="post" autocomplete="off"><label>무료 API 키 <input required name="key" type="password" autocomplete="new-password"></label>'+
    '<button>연결 확인 후 저장</button></form></html>');
  if (busy || req.method!=="POST" || req.headers.origin!==origin ||
      req.headers["content-type"]!=="application/x-www-form-urlencoded" ||
      !(Number(req.headers["content-length"])<=1024)) return end(403,"잘못된 등록 요청");
  busy=true;
  try {
    let body="";
    for await (const chunk of req) body+=chunk;
    const key=new URLSearchParams(body).get("key")?.trim();
    if (!key || !/^[a-zA-Z0-9_.-]{25,500}$/.test(key)) return end(400,"키 형식을 확인해 주세요.");
    const {rows}=await analyzeReceipt([{name:"테스트용 연필 HB",quantity:"2개"}],key,async(url,options)=>{
      const response=await fetch(url,options);
      console.log("Gemini HTTP",response.status);
      return response;
    });
    if (!rows[0].name.includes("연필")) return end(502,"가상 품목 검토 실패");
    await saveReceiptKey(key);
    end(200,"가상 품목 분석 성공 · 연필 2개 · 전용 키 암호화 저장 완료");
    server.close();
    clearTimeout(timer);
  } catch (err) {
    console.log("Registration failed",err.status || err.cause?.code || err.name);
    end(200,err.status===429 ? "무료 사용 한도에 도달했습니다." :
      err.status===502 ? "Gemini 응답을 확인할 수 없습니다." : "연결 또는 Windows 암호화 저장 실패");
  } finally { busy=false; }
});
server.listen(0,"127.0.0.1",()=>{
  origin="http://127.0.0.1:"+server.address().port;
  console.log(origin+path);
});
const timer=setTimeout(()=>server.close(),600000);
