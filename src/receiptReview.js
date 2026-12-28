// Shared guard for the local review screen and the authenticated API.
export function privateText(text) {
  const s = text.normalize("NFKC").replace(/[\s\p{Cf}]/gu,"");
  return /@|https?:|www\.|(?:tel|fax|e-?mail|phone|mobile)[:.0-9]|연락처|전화번호|대표자|담당자|성명|수령인|수취인|인수자|교수님|귀하|귀중|주소|배송지|수신인|사업자|등록번호|계좌|카드번호|주문번호|과제번호|학번|기밀|대외비|비공개|[가-힣]+(?:대로|로|길)\d{1,5}(?:번길|번지|$)|\d{2,3}[-.()]\d{2,4}[-.()]\d{4,}|(?:\d[-.()*,]*){9}|AIza[\w-]+|AQ\.[\w-]{12}/i.test(s);
}

export function reviewProblem(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length>40) return "한 번에 1~40개 품목을 선택하세요.";
  for (const r of rows) {
    if (!r || typeof r.name!=="string" || typeof r.quantity!=="string" ||
        Object.keys(r).some(k=>k!=="name" && k!=="quantity") ||
        !r.name.trim() || r.name.length>160 || r.quantity.length>15 ||
        /[\p{Cc}\p{Cf}]/u.test(r.name+r.quantity)) return "품명과 규격은 160자 이내로 정리하세요.";
    if (privateText(r.name) || privateText(r.quantity)) return "개인정보나 식별번호로 보이는 내용이 있습니다. 지우거나 해당 행을 제외하세요.";
    if (/[₩￦$]|\d\s*원(?:\s|$)|\d{1,3}(?:,\d{3})+(?:\s|$)|공급가액|세액|단가|총액/.test(r.name))
      return "금액으로 보이는 내용이 있습니다. 품명과 규격만 남겨 주세요.";
    if (r.quantity && !/^[0-9][0-9,.]*\s*[가-힣A-Za-z]{0,4}$/.test(r.quantity))
      return "수량은 숫자와 단위만 입력하거나 비워 두세요.";
  }
  return "";
}

export function reviewRows(rows) {
  return rows.filter(r=>r.include).map(r=>({name:r.name.trim(),quantity:r.quantity.trim()}));
}

// For unusual templates present only plausible item lines below a header.
// Every candidate is local, unchecked and editable until the member opts in.
export function candidateRows(lines) {
  const rows = [];
  let active = false;
  for (const {text,page} of lines) {
    const s = text.replace(/\s/g,"");
    if (/품명|품목명|상품명|물품명|품목코드|description|itemname/i.test(s) && /수량|단가|규격|합계|금액|qty|price/i.test(s)) {
      active=true;
      continue;
    }
    if (!active) continue;
    if (/^(합계|소계|총계|총액|배송비|공급가액|결제|비고|구성품|total)/i.test(s)) { active=false; continue; }
    const name = text.replace(/^\s*\d{1,3}[.)]?\s+/,"").replace(/(?:\s+[₩￦]?\d{1,3}(?:,\d{3})+원?)+\s*$/,"").trim();
    if (name.length>160 || !/[가-힣a-z]/i.test(name) || privateText(name)) continue;
    rows.push({name,quantity:"",amount:null,page,include:false,note:"품목 후보입니다. 품명·규격·수량만 남겨 주세요."});
    if (rows.length===40) break;
  }
  return rows;
}
