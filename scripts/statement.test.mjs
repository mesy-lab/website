import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { candidateRows,reviewProblem,reviewRows } from "../src/receiptReview.js";
import { parseStatement,statementLines } from "../src/receiptStatement.js";
import { analyzeReceipt,receiptMiddleware } from "./receipt-api.mjs";

const lines = (page,...list) => list.map(text=>({text,page}));

test("order rows cross pages, keep repeated extras, prefer options and discounted prices",()=>{
  const data = parseStatement([
    ...lines(1,"주문 상세정보","배송비 900원","타공판 600x600 화이트","옵션 제품명: 타공판 / 상세사이즈: 300x200 / 색상: 검정 2개",
      "사은품 나사","1,000원 1,500","상품주문번호 A","[추가상품] [소]블랙","수량 1개"),
    ...lines(2,"200원","상품주문번호 B","[추가상품] [소]블랙","수량 1개","300원","상품주문번호 C",
      "주문금액 총 2,000원","배송비 500원","추천상품","1,100원 500원"),
  ]);
  assert.deepEqual(data.rows.map(r=>[r.name,r.quantity,r.amount,r.page]),[
    ["타공판 300x200 검정","2개",1000,1],["[소]블랙","1개",200,1],["[소]블랙","1개",300,2],
  ]);
  assert.equal(data.total,2000);
  assert.equal(data.shipping,500);
  assert.equal(data.incomplete,false);
});

test("retain order count and flag packages, custom cuts and missing order rows",()=>{
  const data = parseStatement(lines(1,"주문상품","바 100mm","옵션 원하는 재단치수: 250 / 선택: 100mm","8 개",
    "1,000 원","볼트","옵션 옵션명: 볼트 / 규격: 8mm (10EA) 2개","3,000원","상품주문번호 A"));
  assert.deepEqual(data.rows.map(r=>r.quantity),["8개","2개"]);
  assert.match(data.rows[0].note,/절단/);
  assert.match(data.rows[1].note,/묶음/);
  assert.equal(data.incomplete,true);
});

test("OCR columns group by visual position and ignore components and empty lines",()=>{
  const data=parseStatement(statementLines([
    ["1",303,44,8,12],["구성품",30,65,50,12],["케이블",30,85,36,12],["1",303,85,8,12],
    ["품명",30,1,24,12],["규격",200,0,24,12],["수",290,0,12,12],["량",310,1,12,12],
    ["단가",400,0,24,12],["공급가액",500,0,48,12],["세액",600,0,24,12],
    ["장비",30,43,24,12],["M2",204,45,12,12],["1,000",400,44,30,12],
    ["1,000",501,43,30,12],["100",600,44,25,12],
  ],1,true));
  assert.equal(data.rows.length,1);
  assert.equal(data.rows[0].name,"장비 M2");
  assert.equal(data.rows[0].amount,1100);
  assert.equal(data.rows[0].quantity,"1");
});

test("local OCR and AI routes require loopback, origin and authenticated membership",async()=>{
  const middleware=receiptMiddleware({});
  for(const action of ["ocr","ai","status"]) {
    const req={method:"POST",url:"/api/receipt/"+action,socket:{remoteAddress:"127.0.0.1"},
      headers:{host:"127.0.0.1:5180",origin:"http://127.0.0.1:5180"}};
    const res={setHeader(){},end(){}};
    await middleware(req,res);
    assert.equal(res.statusCode,401);
    req.headers.origin="https://example.org";
    await middleware(req,res);
    assert.equal(res.statusCode,403);
  }
});

test("review includes only checked names and quantities, no document metadata",()=>{
  const rows=reviewRows([{name:" 볼트 M3 ",quantity:"1팩",include:true,amount:3000,source:"배송지",page:1},
    {name:"제외",quantity:"3",include:false}]);
  assert.deepEqual(rows,[{name:"볼트 M3",quantity:"1팩"}]);
  assert.equal(reviewProblem(rows),"");
  for(const name of ["홍길동 교수님","abc＠example.com","010 1234 5678","사업자 123-12-12345","연구 대외비","포스터 15,000원","계좌","테스트\n추가"])
    assert.ok(reviewProblem([{name,quantity:"1개"}]),name);
  assert.ok(reviewProblem([{...rows[0],source:"secret"}]));
  assert.ok(reviewProblem([{name:"test",quantity:"01012345678"}]));
});

test("unrecognized item columns are only local, unselected candidates",()=>{
  const rows=candidateRows(lines(1,"서울 주소","품명 규격 수량 금액","1 연필 2개 1,000","담당자 010-1234-1234","합계 1,000","홍길동"));
  assert.equal(rows.length,1);
  assert.equal(rows[0].name,"연필 2개");
  assert.deepEqual(reviewRows(rows),[]);
});

const sample=[{name:"연필 HB",quantity:"2개"}];
function answer(rows,finishReason="STOP"){
  return Response.json({candidates:[{finishReason,content:{parts:[{text:JSON.stringify({rows})}]}}]});
}

test("Gemini request is text only, rejects missing/reordered output and preserves quantities",async()=>{
  const suggestion={index:1,name:"HB 연필",quantity:"10개",note:"",private:"ignored"};
  const result=await analyzeReceipt(sample,"sample-key",async(url,req)=>{
    assert.ok(!url.includes("sample-key"));
    assert.equal(req.headers["x-goog-api-key"],"sample-key");
    const {parts}=JSON.parse(req.body).contents[0];
    assert.equal(parts.length,2);
    assert.deepEqual(parts[1],{text:JSON.stringify(sample)});
    assert.ok(!req.body.includes("inlineData"));
    return answer([suggestion]);
  });
  assert.equal(result.rows[0].quantity,"2개");
  assert.equal(result.rows[0].private,undefined);
  for (const mock of [()=>answer([]),()=>answer([{...suggestion,index:2}]),()=>answer([suggestion],"MAX_TOKENS")])
    await assert.rejects(analyzeReceipt(sample,"sample-key",mock));
});

test("guard against old uploads, missing confirmation, private text and quota retries",async()=>{
  let calls=0;
  const middleware=receiptMiddleware({},{
    member:async()=>({status:"active"}),available:async()=>true,load:async()=>"sample-key",
    send:async()=>{calls++;return new Response(null,{status:429});},
  });
  async function submit(body,consent="reviewed-items-only",type="application/json"){
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{
      method:"POST",url:"/api/receipt/ai",socket:{remoteAddress:"127.0.0.1"},
      headers:{host:"127.0.0.1:5180",origin:"http://127.0.0.1:5180","x-receipt-consent":consent,"content-type":type},
    });
    const res={setHeader(){},end(text){assert.equal(text,"{}");}};
    await middleware(req,res);
    return res.statusCode;
  }
  assert.equal(await submit(sample,"send","application/pdf"),403);
  assert.equal(await submit(sample,"reviewed-items-only","image/jpeg"),415);
  assert.equal(await submit([{...sample[0],email:"person@example.com"}]),422);
  assert.equal(await submit([{name:"연필 010-1111-2222",quantity:"1"}]),422);
  assert.equal(calls,0);
  assert.equal(await submit(sample),429);
  assert.equal(calls,1);
});
