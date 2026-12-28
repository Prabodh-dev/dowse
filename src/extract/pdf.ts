import type { DocumentLimits, DocumentSection, ExtractResult } from './types.js';

/**
 * Reads the text layer of a PDF with unpdf (a build of pdf.js that has no other dependency and
 * needs no canvas). A page is one section, so a chunk never spans two pages. Nothing in the file
 * is run: the evaluation of embedded font programs is switched off, and no JavaScript of a PDF
 * is ever executed by this library.
 *
 * There is no OCR. A PDF whose pages have no text (a scan, or pictures of text) is skipped as
 * "scanned".
 */

/** Joins the lines that a PDF breaks only because the page is narrow, and keeps real paragraph breaks. */
export function joinWrappedLines(pageText: string): string {
  const lines = pageText
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '');
  if (lines.length === 0) return '';
  const longest = Math.max(...lines.map((line) => line.length));
  const paragraphs: string[] = [];
  let current = '';
  let previous = '';
  for (const line of lines) {
    // A line that runs almost to the right edge and does not end a sentence continues in the next.
    const wrapped = previous.length >= longest * 0.7 && !/[.!?:;]$/.test(previous);
    if (current !== '' && wrapped) current += ` ${line}`;
    else {
      if (current !== '') paragraphs.push(current);
      current = line;
    }
    previous = line;
  }
  paragraphs.push(current);
  return paragraphs.join('\n');
}

/** Maps a pdf.js exception to a skip reason. */
function reasonFor(error: unknown): 'passwordProtected' | 'corrupt' {
  const name = error instanceof Error ? error.name : '';
  return name === 'PasswordException' ? 'passwordProtected' : 'corrupt';
}

export async function extractPdf(data: Uint8Array, limits: DocumentLimits): Promise<ExtractResult> {
  const { getDocumentProxy, extractText } = await import('unpdf');
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(data, {
      useSystemFonts: false,
      verbosity: 0,
    });
  } catch (error) {
    return { kind: 'skip', reason: reasonFor(error) };
  }
  try {
    if (pdf.numPages > limits.maxPages) return { kind: 'skip', reason: 'tooManyPages' };
    let pages: string[];
    try {
      pages = (await extractText(pdf, { mergePages: false })).text;
    } catch (error) {
      return { kind: 'skip', reason: reasonFor(error) };
    }
    const sections: DocumentSection[] = [];
    pages.forEach((pageText, index) => {
      const text = joinWrappedLines(pageText);
      if (text !== '') sections.push({ location: { kind: 'page', page: index + 1 }, text });
    });
    if (sections.length === 0)
      return { kind: 'skip', reason: pdf.numPages > 0 ? 'scanned' : 'noText' };
    return { kind: 'document', sections };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
