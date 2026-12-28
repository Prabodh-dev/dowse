/**
 * A tiny PDF and a tiny Word document, built in memory, so `dowse doctor` can check that the
 * document readers load and work on this computer without needing a file of the user's.
 */
export const SAMPLE_WORD = 'dowsecheck';

/** A one page PDF with the sample word on it. */
export function samplePdf(): Uint8Array {
  const stream = `BT /F1 18 Tf 72 700 Td (Sample page ${SAMPLE_WORD}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** A Word document with one heading and one paragraph that holds the sample word. */
export async function sampleDocx(): Promise<Uint8Array> {
  const { zipSync } = await import('fflate');
  const enc = new TextEncoder();
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body =
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Sample</w:t></w:r></w:p>' +
    `<w:p><w:r><w:t>A paragraph with ${SAMPLE_WORD} in it.</w:t></w:r></w:p>`;
  return zipSync({
    'word/document.xml': enc.encode(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${w}"><w:body>${body}</w:body></w:document>`,
    ),
  });
}
