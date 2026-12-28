const compact = s => s.replace(/\s+/g, "");
const money = s => s && /^\d[\d,.]*$/.test(s) ? Number(s.replace(/[,.]/g, "")) : null;
const clean = s => s.replace(/\s+/g, " ").replace(/([[（(]) /g, "$1").replace(/ ([\]）)])/g, "$1").trim();
const center = w => w.x + w.w / 2;

// Both PDF text and Windows OCR are read in visual order, including columns
// emitted separately by the file producer.
export function statementLines(tokens, page, scanned = false) {
  const rows = [];
  const words = tokens.map(([text,x,y,w,h]) => ({text:text.trim(),x,y,w,h}))
    .filter(w => w.text).sort((a,b) => a.y - b.y);
  for (const word of words) {
    let line = rows.at(-1);
    if (!line || word.y - line.y > (scanned ? .6 : .43) * Math.max(word.h,line.h)) {
      line = { y:word.y, h:word.h, words:[], page, scanned };
      rows.push(line);
    }
    line.words.push(word);
  }
  for (const line of rows) {
    line.words.sort((a,b) => a.x - b.x);
    line.text = joinWords(line.words);
  }
  return rows;
}

function joinWords(words) {
  return clean(words.map((word,i) => {
    const prev = words[i-1];
    const gap = prev && word.x - prev.x - prev.w;
    return (gap > word.h * .18 ? " " : "") + word.text;
  }).join(""));
}

function orderRows(lines) {
  const rows = [];
  for (let i=2; i<lines.length; i++) {
    const price = lines[i].text.match(/^([\d,]+)\s*원/);
    if (!price) continue;
    let j = i-1;
    if (/^사은품/.test(lines[j].text)) j--;
    if (j < 1) continue;
    const match = lines[j].text.match(/(?:^|\s|수량)([\d,]+)\s*(개|세트|대|장|팩|기[|]?)(?:\s*\([+-].*\))?$/);
    if (!match) continue;
    let option = lines[j].text.slice(0,match.index).trim();
    if (!option && j>1 && /^옵션/.test(lines[j-1].text)) option = lines[--j].text;
    if (j<1) continue;
    let name = lines[j-1].text;
    const original = name;
    let note = "";
    if (/^사은품|배송비|주문금액|쿠폰할인/.test(name)) continue;
    option = option.replace(/^옵션\s*/, "").replace(/\s*:\s*/g, ": ").replace(/^수량$/, "");
    const cut = option.match(/재단치수[^:]*: ([^/]+)/);
    if (cut) {
      name = name.replace(/\s*제작\s*절단.*$/,"") + " · 재단 " + cut[1].trim();
      note = "판매 단위 기준입니다. 절단 후 실제 인수 수량을 확인하세요.";
    } else if (/^옵션명:/.test(option)) {
      name = option.replace(/(?:옵션명|규격|두께|길이):\s*/g,"").replace(/\s*\/\s*/g," ").replace(/^\d+\.\s*/,"");
    } else if (/제품명:.*상세사이즈:/.test(option)) {
      name = option.replace(/(?:제품명|상세사이즈|색상):\s*/g,"").replace(/\s*\/\s*/g," ");
      note = "상품 제목 대신 선택한 옵션을 반영했습니다.";
    } else if (lines[j].scanned && /선택/.test(option) && /[A-Z]+\d[A-Z\d-]{4,}$/i.test(option)) {
      // A truncated order title may describe a different variant.
      let model = option.match(/[A-Z]+\d[A-Z\d-]{4,}$/i)[0];
      const series = name.split(/\s+/).find(t=>/^[A-Z]+\d+$/i.test(t) && model.startsWith(t) && model.length>t.length+4);
      if (series) model = model.slice(series.length);
      name = name.replace(/\s*\([^)]*$/, "").replace(/\s*게\s*이\s*밍$/, "") + " · " + model;
      note = "옵션의 모델명과 수량을 확인하세요.";
    } else if (option) {
      name += " · " + option;
    }
    if (/\d+\s*EA\b/i.test(name)) note = "묶음당 개수와 주문 수량을 확인하세요.";
    if (/^\[추가상품\]/.test(name)) {
      name = name.replace(/^\[추가상품\]\s*(?:\d+\.\s*)?/,"");
      if (/^\[/.test(name)) note = "추가상품의 정확한 품명을 확인하세요.";
    }
    const quantity = match[1] + match[2].replace(/^기.*$/,"개");
    rows.push({name,quantity,amount:money(price[1]),page:lines[j-1].page,note,
      source:[original,option].filter(Boolean).join(" / ")});
  }
  return rows;
}

function tableRows(lines) {
  const rows = [];
  let qtyX, specX, english, pc, code, hasTax;
  for (const [i,line] of lines.entries()) {
    const s = compact(line.text);
    if (/수량|qty/i.test(s) && /단가|공급가|금액|합계|price|세액|품명|품목|상품명/i.test(s)) {
      english = /qty/i.test(s);
      hasTax = /세액|tax/i.test(s);
      const pos = line.words.findIndex(w => /^(수량?|qty)$/i.test(w.text));
      if (pos<0) continue;
      const mid = n => line.words[n].text.length===1 && line.words[n+1]
        ? (center(line.words[n])+center(line.words[n+1]))/2 : center(line.words[n]);
      qtyX = mid(pos);
      const spec = line.words.findIndex(w => /^(규격?|모델명|모델)$/.test(w.text));
      specX = spec>=0 ? mid(spec) : 0;
      pc = false;
      code = "";
      continue;
    }
    if (!qtyX) continue;
    if (/^(?:[<〈]?구성품|합계|총계|소계|total|공급가액|세액)/i.test(s)) {
      qtyX = null;
      continue;
    }
    if (english && /^P\.?C\.?$/i.test(s)) pc = true;
    if (pc && /^[\w-]+-\s+[A-Z]\./.test(line.text)) code = line.words[0].text;
    const q = line.words.findIndex(w => Math.abs(center(w)-qtyX)<line.h*1.9 && /^[\d,]+(?:개|장|대|세트|EA)?$/i.test(w.text));
    if (q<=0) continue;
    const before = line.words.slice(0,q);
    const prices = line.words.slice(q+1).map(w=>money(w.text)).filter(v=>v!==null);
    const unit = line.words[q+1]?.text;
    const qty = line.words[q].text + (/^(개|장|대|세트|EA|팩|권|조|매|식)$/i.test(unit) ? unit : "");
    if (english && pc) {
      const [brand,model] = before;
      if (!model || !prices[1]) continue;
      const suffix = lines[i+1]?.words[0];
      const end = suffix && Math.abs(suffix.x-model.x)<line.h ? suffix.text : "";
      rows.push({name:"P.C ("+brand.text+" "+code+model.text+end+")",quantity:qty+"대",
        amount:prices[1]+(prices[2]||0),page:line.page,note:"부품 사양을 제외했습니다. 모델명을 확인하세요."});
      continue;
    }
    if (/^\d+[.)]?$/.test(before[0]?.text)) before.shift();
    if (!before.length) continue;
    const boundary = specX ? specX-(qtyX-specX)*.53 : qtyX;
    const names = before.filter(w=>center(w)<boundary);
    const specs = before.filter(w=>center(w)>=boundary);
    let name = joinWords(names);
    if (!name) continue;
    const next = lines[i+1];
    if (next && next.y-line.y<line.h*2.2 && next.words.every(w=>center(w)<boundary)
      && Math.abs(next.words[0].x-names[0].x)<line.h && !/구성품|합계/.test(next.text)) name+=" "+next.text;
    if (specs.length) name+=" "+joinWords(specs);
    const amount = hasTax && prices.length>=2 ? prices.at(-2)+prices.at(-1) : prices.at(-1) ?? null;
    const source = name;
    if (line.scanned) name = name.replace(/(\d)자원(?=\s*데이터)/g,"$1차원").replace(/데이터\s*캡치(?=\s*분석)/g,"데이터 캡처");
    rows.push({name,quantity:qty,amount,page:line.page,source,note:/\d$/.test(qty)?"원본에 수량 단위가 없습니다.":""});
  }
  return rows;
}

export function parseStatement(lines) {
  const text = lines.map(l=>compact(l.text)).join("\n");
  const order = /주문상세|주문상품|상품주문번호/.test(text);
  const rows = order ? orderRows(lines) : tableRows(lines);
  const find = pattern => money(text.match(pattern)?.[1]);
  const total = order ? find(/주문금액(?:총)?([\d,]+)원/) :
    find(/(?:^|\n)(?:합계(?:금액)?(?:\(VAT포함\))?|총계|.*[₩￦])([\d,.]+)원?(?:\n|$)/i);
  const shipping = order ? money(text.split("주문금액").at(-1).match(/배송비([\d,]+)원/)?.[1]) || 0 : 0;
  const count = (text.match(/상품주문번호/g)||[]).length;
  return {rows,total,shipping,incomplete:count>0 && count!==rows.length};
}
