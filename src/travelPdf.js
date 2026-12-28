import { PDFDocument, PDFName, PageSizes } from "pdf-lib";

export const MAX_BYTES = 30 * 1024 * 1024;
export const MAX_PAGES = 120;
export const MAX_FILES = 24;

export function fileKind(bytes) {
  const matches = (...prefix) => prefix.every((v, i) => bytes[i] === v);
  if (matches(37, 80, 68, 70, 45)) return "PDF";
  if (matches(255, 216, 255)) return "JPG";
  if (matches(137, 80, 78, 71, 13, 10, 26, 10)) return "PNG";
  if (matches(82, 73, 70, 70) && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "WEBP";
  throw new Error("PDF, JPG, PNG, WebP 파일만 넣을 수 있습니다.");
}

// Decode EXIF orientation in the browser and remove camera metadata.
async function photo(file, degrees) {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  try {
    const scale = Math.min(1, 2800 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    canvas.width = degrees % 180 ? h : w;
    canvas.height = degrees % 180 ? w : h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(degrees * Math.PI / 180);
    ctx.drawImage(bitmap, -w / 2, -h / 2, w, h);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.94));
    return await blob.arrayBuffer();
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

async function addDocument(output, file) {
  let source;
  try {
    source = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  } catch (error) {
    throw new Error(error.message?.includes("encrypted")
      ? "암호가 설정된 PDF입니다. 암호를 해제한 사본을 넣어 주세요."
      : "읽을 수 없는 PDF입니다. 파일이 정상적으로 열리는지 확인해 주세요.");
  }
  if (!source.getPageCount()) throw new Error("내용이 없는 PDF입니다.");
  if (output.getPageCount() + source.getPageCount() > MAX_PAGES) throw new Error("전체 120쪽을 초과합니다.");
  if (source.catalog.has(PDFName.of("AcroForm"))) {
    if (source.catalog.getAcroForm()?.dict.has(PDFName.of("XFA")) || source.getForm().getFields().length) {
      throw new Error("전자서명 또는 입력 양식이 있습니다. 원본은 별도로 보관하고 인쇄용 PDF 사본을 넣어 주세요.");
    }
  }
  for (const page of await output.copyPages(source, source.getPageIndices())) output.addPage(page);
}

export async function mergeTravelFiles(entries, progress = () => {}, decodePhoto = photo) {
  if (!entries.length || entries.length > MAX_FILES) throw new Error("파일을 1~24개 선택해 주세요.");
  if (entries.reduce((total, entry) => total + entry.file.size, 0) > MAX_BYTES) throw new Error("첨부 파일 합계는 30MB 이하여야 합니다.");
  const pdf = await PDFDocument.create();
  pdf.setTitle("출장 서류");
  pdf.setCreator("MESY Lab Portal");
  for (const [index, { file, degrees = 0 }] of entries.entries()) {
    progress(index + 1);
    try {
      const kind = fileKind(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
      if (kind === "PDF") {
        await addDocument(pdf, file);
      } else {
        if (pdf.getPageCount() >= MAX_PAGES) throw new Error("전체 120쪽을 초과합니다.");
        const image = await pdf.embedJpg(await decodePhoto(file, degrees));
        const [short, long] = PageSizes.A4;
        const [w, h] = image.width > image.height ? [long, short] : [short, long];
        const size = image.scaleToFit(w - 48, h - 48);
        pdf.addPage([w, h]).drawImage(image, { ...size, x: (w - size.width) / 2, y: (h - size.height) / 2 });
      }
    } catch (err) {
      const reason = /[가-힣]/.test(err.message) ? err.message : "파일을 읽을 수 없습니다. 정상적인 파일인지 확인해 주세요.";
      throw new Error(`${index + 1}번 ${file.name} — ${reason}`);
    }
  }
  const bytes = await pdf.save();
  if (bytes.length > MAX_BYTES) throw new Error("완성된 PDF가 30MB를 초과합니다. 사진 크기나 첨부 수를 줄여 주세요.");
  return { bytes, pages: pdf.getPageCount() };
}
