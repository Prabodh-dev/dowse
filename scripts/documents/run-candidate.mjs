// Runs one candidate library on one document and prints a JSON line. It is copied into the
// folder where the candidate was installed (so that `import 'pdfjs-dist/...'` finds it) and
// started there by scripts/documents/compare.mjs, once per document, in a fresh process so
// that time and memory are the cost of one document.
//
//   node run-candidate.mjs <candidate> <document> [<dist folder of dowse>]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [candidate, file, dist] = process.argv.slice(2);
const data = readFileSync(file);
const report = {
  candidate,
  file: path.basename(file),
  pages: null,
  text: '',
  importMs: 0,
  extractMs: 0,
};

async function main() {
  const t0 = performance.now();
  let extract;
  if (candidate === 'pdfjs-dist') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    extract = async () => {
      const task = pdfjs.getDocument({
        data: new Uint8Array(data),
        isEvalSupported: false,
        useSystemFonts: false,
        verbosity: 0,
      });
      const doc = await task.promise;
      report.pages = doc.numPages;
      const pages = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n);
        const content = await page.getTextContent();
        pages.push(
          content.items
            .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
            .join(''),
        );
        page.cleanup();
      }
      await task.destroy();
      return pages.join('\n');
    };
  } else if (candidate === 'unpdf') {
    const { getDocumentProxy, extractText } = await import('unpdf');
    extract = async () => {
      const pdf = await getDocumentProxy(new Uint8Array(data));
      const result = await extractText(pdf, { mergePages: false });
      report.pages = result.totalPages;
      return result.text.join('\n');
    };
  } else if (candidate === 'mammoth' || candidate === 'mammoth-raw') {
    const mammoth = (await import('mammoth')).default;
    extract = async () => {
      if (candidate === 'mammoth-raw')
        return (await mammoth.extractRawText({ buffer: data })).value;
      // The HTML conversion is the one that includes footnotes; the tags and the entities are
      // taken out again so that only text is left.
      const html = (await mammoth.convertToHtml({ buffer: data })).value;
      return html
        .replace(/<[^>]*>/g, ' ')
        .replace(
          /&(amp|lt|gt|quot|#39);/g,
          (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e],
        );
    };
  } else if (candidate === 'own-docx') {
    const { extractDocx } = await import(pathToFileURL(path.join(dist, 'extract', 'docx.js')).href);
    const { DEFAULT_DOCUMENT_LIMITS } = await import(
      pathToFileURL(path.join(dist, 'extract', 'types.js')).href
    );
    extract = async () => {
      const result = extractDocx(new Uint8Array(data), DEFAULT_DOCUMENT_LIMITS);
      if (result.kind === 'skip') return '';
      return result.sections.map((s) => s.text).join('\n');
    };
  } else {
    throw new Error(`unknown candidate ${candidate}`);
  }
  report.importMs = performance.now() - t0;
  const t1 = performance.now();
  try {
    report.text = await extract();
  } catch (error) {
    report.error = `${error?.name ?? 'Error'}: ${error?.message ?? error}`;
  }
  report.extractMs = performance.now() - t1;
}

try {
  await main();
} catch (error) {
  report.error = `${error?.name ?? 'Error'}: ${error?.message ?? error}`;
}
report.maxRssKb = process.resourceUsage().maxRSS;
process.stdout.write(JSON.stringify(report));
process.exit(0);
