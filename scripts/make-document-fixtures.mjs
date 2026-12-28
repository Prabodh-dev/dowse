// Writes the document fixtures of tests/fixtures/documents/ from scratch.
//
//   node scripts/make-document-fixtures.mjs [outputFolder]
//
// The PDF and zip containers are written by hand from the file format descriptions, so this needs
// nothing but Node.js. All text is invented for this repository. Running it again gives the same
// bytes (no dates, no random numbers), so a change in the output is a change in this script.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const out = path.resolve(
  process.argv[2] ?? path.join(import.meta.dirname, '..', 'tests', 'fixtures', 'documents'),
);
mkdirSync(out, { recursive: true });

// ---------------------------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------------------------

const pdfEscape = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);

/** One text line at a position. `size` is in points. */
const at = (x, y, text, size = 11, font = 'F1') =>
  `BT /${font} ${size} Tf ${x} ${y} Td (${pdfEscape(text)}) Tj ET\n`;

/**
 * Writes a PDF. `pages` is a list of { content, images? } where content is a content stream
 * string. `encrypt` ({ userText, ownerText }) turns on the standard security handler,
 * revision 2 (RC4, 40 bit), which is what an old "password to open" PDF is.
 */
function writePdf(pages, { encrypt } = {}) {
  const objects = []; // index = object number - 1, value = function(key) => Buffer
  const add = (make) => objects.push(make) && objects.length;
  const catalog = add(() => null);
  const pagesObj = add(() => null);
  const font = add(() =>
    Buffer.from(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ),
  );
  const bold = add(() =>
    Buffer.from(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    ),
  );
  const pageIds = [];
  for (const page of pages) {
    const imageRefs = [];
    for (const image of page.images ?? []) {
      const hex = Buffer.from(Buffer.from(image.pixels).toString('hex') + '>');
      imageRefs.push(
        add((key, num) =>
          stream(
            `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode`,
            hex,
            key,
            num,
          ),
        ),
      );
    }
    const content = add((key, num) => stream('<<', Buffer.from(page.content, 'latin1'), key, num));
    const xobjects = imageRefs.length
      ? ` /XObject << ${imageRefs.map((r, i) => `/Im${i + 1} ${r} 0 R`).join(' ')} >>`
      : '';
    pageIds.push(
      add(() =>
        Buffer.from(
          `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >>${xobjects} >> >>`,
        ),
      ),
    );
  }
  objects[catalog - 1] = () => Buffer.from(`<< /Type /Catalog /Pages ${pagesObj} 0 R >>`);
  objects[pagesObj - 1] = () =>
    Buffer.from(
      `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
    );

  const id = createHash('md5').update(`dowse fixture ${pages.length}`).digest();
  let encryptKey = null;
  let encryptObj = 0;
  if (encrypt) {
    const o = ownerEntry(encrypt.ownerText, encrypt.userText);
    const p = -44; // print and copy allowed, as a signed 32 bit number
    encryptKey = fileKey(encrypt.userText, o, p, id);
    const u = rc4(encryptKey, PAD);
    encryptObj = add(() =>
      Buffer.from(
        `<< /Filter /Standard /V 1 /R 2 /O <${o.toString('hex')}> /U <${u.toString('hex')}> /P ${p} >>`,
      ),
    );
  }

  function stream(dict, data, key, num) {
    const body = key ? rc4(objectKey(key, num), data) : data;
    return Buffer.concat([
      Buffer.from(`${dict} /Length ${body.length} >>\nstream\n`),
      body,
      Buffer.from('\nendstream'),
    ]);
  }

  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [];
  let length = chunks[0].length;
  objects.forEach((make, index) => {
    const num = index + 1;
    offsets.push(length);
    const chunk = Buffer.concat([
      Buffer.from(`${num} 0 obj\n`),
      make(num === encryptObj ? null : encryptKey, num),
      Buffer.from('\nendobj\n'),
    ]);
    chunks.push(chunk);
    length += chunk.length;
  });
  const xref = length;
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) table += `${String(offset).padStart(10, '0')} 00000 n \n`;
  const trailer =
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R` +
    (encrypt ? ` /Encrypt ${encryptObj} 0 R` : '') +
    ` /ID [<${id.toString('hex')}> <${id.toString('hex')}>] >>\nstartxref\n${xref}\n%%EOF\n`;
  chunks.push(Buffer.from(table + trailer));
  return Buffer.concat(chunks);
}

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const pad32 = (text) => Buffer.concat([Buffer.from(text, 'latin1'), PAD]).subarray(0, 32);

function rc4(key, data) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const outBuf = Buffer.alloc(data.length);
  let a = 0;
  let b = 0;
  for (let n = 0; n < data.length; n++) {
    a = (a + 1) & 255;
    b = (b + s[a]) & 255;
    [s[a], s[b]] = [s[b], s[a]];
    outBuf[n] = data[n] ^ s[(s[a] + s[b]) & 255];
  }
  return outBuf;
}

const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts)).digest();

// The PDF format requires MD5 and RC4 for this entry (the standard security handler, revision 2),
// so they are used here exactly as the format says. The file made with them is only a test fixture.
function ownerEntry(ownerText, userText) {
  const key = md5(pad32(ownerText)).subarray(0, 5);
  return rc4(key, pad32(userText));
}

function fileKey(userText, o, p, id) {
  const pBytes = Buffer.alloc(4);
  pBytes.writeInt32LE(p);
  return md5(pad32(userText), o, pBytes, id).subarray(0, 5);
}

function objectKey(key, num) {
  const extra = Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0]);
  return md5(key, extra).subarray(0, Math.min(key.length + 5, 16));
}

const wrapLines = (text, width) => {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
};

// ---- report.pdf: headings, paragraphs and a table -------------------------------------------

function reportPdf() {
  let c = '';
  c += at(72, 720, 'Annual Harbour Report', 20, 'F2');
  c += at(72, 696, 'Fenwick Reach Ferry Cooperative', 12);
  c += at(72, 660, '1. Summary', 15, 'F2');
  let y = 638;
  for (const line of wrapLines(
    'The cooperative carried more passengers across the estuary this year than in any earlier year. Ridership rose because the new timetable added an early crossing for market traders. Fuel costs stayed flat after the engines were tuned in spring.',
    78,
  )) {
    c += at(72, y, line);
    y -= 15;
  }
  y -= 14;
  c += at(72, y, '2. Crossings by quarter', 15, 'F2');
  y -= 26;
  const columns = [72, 180, 300, 420];
  const rows = [
    ['Quarter', 'Crossings', 'Passengers', 'Cancelled'],
    ['Winter', '1840', '23100', '31'],
    ['Spring', '2210', '30450', '12'],
    ['Summer', '2650', '41200', '9'],
    ['Autumn', '2105', '28760', '17'],
  ];
  rows.forEach((row, r) => {
    row.forEach((cell, i) => {
      c += at(columns[i], y, cell, 11, r === 0 ? 'F2' : 'F1');
    });
    y -= 18;
  });
  y -= 14;
  c += at(72, y, '3. Outlook', 15, 'F2');
  y -= 22;
  for (const line of wrapLines(
    'Next year the cooperative plans to retire the older ferry named Heron and to buy a quieter vessel with a lower deck for wheelchairs and bicycles.',
    78,
  )) {
    c += at(72, y, line);
    y -= 15;
  }
  return writePdf([{ content: c }]);
}

// ---- article.pdf: two columns --------------------------------------------------------------

function articlePdf() {
  const left = wrapLines(
    'Salt marshes along the northern coast act as a slow sponge for storm water. When the tide climbs, the marsh grasses hold the first surge and let it drain over many hours instead of minutes. Farmers who keep sheep on the high marsh say the grass recovers within a week of a flood.',
    36,
  );
  const right = wrapLines(
    'Surveyors counted forty species of wading birds on the mudflats beyond the sea wall. Several of them travel thousands of kilometres each spring to feed here. Volunteers record every sighting in a paper logbook that is kept at the village hall.',
    36,
  );
  let c = at(72, 730, 'The Quiet Work of the Marsh', 18, 'F2');
  let y = 690;
  for (const line of left) {
    c += at(72, y, line, 11);
    y -= 15;
  }
  y = 690;
  for (const line of right) {
    c += at(330, y, line, 11);
    y -= 15;
  }
  // Second page: the left column continues with a new paragraph, then the right.
  const left2 = wrapLines(
    'Restoring a marsh takes patience. Engineers breach the old embankment in three places and wait for the channels to carve themselves.',
    36,
  );
  const right2 = wrapLines(
    'Within five years the first cordgrass seedlings anchor the new mud, and the nursery fish return to the creeks.',
    36,
  );
  let c2 = '';
  y = 710;
  for (const line of left2) {
    c2 += at(72, y, line, 11);
    y -= 15;
  }
  y = 710;
  for (const line of right2) {
    c2 += at(330, y, line, 11);
    y -= 15;
  }
  return writePdf([{ content: c }, { content: c2 }]);
}

// ---- scanned.pdf: one page that is only a picture -------------------------------------------

function scannedPdf() {
  const width = 16;
  const height = 16;
  const pixels = Buffer.alloc(width * height);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 7) % 256;
  const content = 'q 400 0 0 400 106 196 cm /Im1 Do Q\n';
  return writePdf([{ content, images: [{ width, height, pixels }] }]);
}

// ---- long.pdf: 60 pages ---------------------------------------------------------------------

const LONG_PAGES = 60;
function longPdf() {
  const subjects = ['lighthouse', 'harbour', 'ferry', 'orchard', 'quarry', 'meadow'];
  const pages = [];
  for (let n = 1; n <= LONG_PAGES; n++) {
    const subject = subjects[n % subjects.length];
    let c = at(72, 720, `Chapter ${n}: notes on the ${subject}`, 16, 'F2');
    let y = 690;
    for (let p = 0; p < 3; p++) {
      for (const line of wrapLines(
        `On page ${n} the keeper of the ${subject} wrote that waypoint${n} was reached before noon. The entry for paragraph ${p + 1} records a calm morning, a short list of repairs and the name of the helper, Marlow${n}. Nothing else of note happened until the evening bell.`,
        80,
      )) {
        c += at(72, y, line);
        y -= 15;
      }
      y -= 12;
    }
    pages.push({ content: c });
  }
  return writePdf(pages);
}

function encryptedPdf() {
  const c = at(72, 700, 'This sentence is hidden behind a password.', 14);
  return writePdf([{ content: c }], {
    encrypt: { userText: 'fixture-user-password', ownerText: 'fixture-owner-password' },
  });
}

// ---------------------------------------------------------------------------------------------
// zip and docx
// ---------------------------------------------------------------------------------------------

/** A zip file. `files` is a list of [name, string | Buffer]. */
function writeZip(files, { store = false } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const packed = store ? data : deflateRawSync(data, { level: 9 });
    const nameBytes = Buffer.from(name, 'utf8');
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // names are UTF-8
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt16LE(0x6000, 10); // fixed time: 12:00:00
    local.writeUInt16LE(0x5821, 12); // fixed date: 2024-01-01
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, packed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(store ? 0 : 8, 10);
    entry.writeUInt16LE(0x6000, 12);
    entry.writeUInt16LE(0x5821, 14);
    entry.writeUInt32LE(checksum, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const run = (text, props = '') =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
const p = (text, style) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${typeof text === 'string' ? run(text) : text.join('')}</w:p>`;
const li = (text, numId = 1) =>
  `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${run(text)}</w:p>`;
const cell = (text) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
const table = (rows) =>
  `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr>${rows
    .map((r) => `<w:tr>${r.map(cell).join('')}</w:tr>`)
    .join('')}</w:tbl>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/></w:style>
</w:styles>`;

const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}>
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="-"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

/** A docx: `body` is the inside of w:body, `extra` maps part names to XML and relationships. */
function docx(body, { parts = {}, rels = [], sectPr = '' } = {}) {
  const partTypes = {
    'word/header1.xml': 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
    'word/footer1.xml': 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
    'word/footnotes.xml':
      'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
    'word/endnotes.xml':
      'application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml',
    'word/comments.xml':
      'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
  };
  const overrides = Object.keys(parts)
    .map((name) => `<Override PartName="/${name}" ContentType="${partTypes[name]}"/>`)
    .join('');
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>${overrides}</Types>`;
  const relType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const allRels = [
    ['rIdStyles', `${relType}/styles`, 'styles.xml'],
    ['rIdNumbering', `${relType}/numbering`, 'numbering.xml'],
    ...rels,
  ];
  return writeZip([
    ['[Content_Types].xml', contentTypes],
    [
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relType}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ],
    [
      'word/_rels/document.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${allRels
        .map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`)
        .join('')}</Relationships>`,
    ],
    ['word/styles.xml', STYLES],
    ['word/numbering.xml', NUMBERING],
    [
      'word/document.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}${sectPr}</w:body></w:document>`,
    ],
    ...Object.entries(parts),
  ]);
}

function headingsDocx() {
  const body = [
    p('Quarterly Maintenance Plan', 'Title'),
    p('Introduction', 'Heading1'),
    p('This plan describes how the volunteer crew keeps the old signal tower safe for visitors.'),
    p('Scope', 'Heading2'),
    p(
      'The plan covers the staircase, the lamp room and the railings. It does not cover the boathouse.',
    ),
    li('Inspect every stair tread for rot'),
    li('Oil the lamp room hinges'),
    li('Repaint the railings in marine grey'),
    p('Budget', 'Heading1'),
    p('Q2', 'Heading2'),
    p('The second quarter needs timber, paint and two days of scaffolding.'),
    li('Order seasoned oak planks', 2),
    li('Book the scaffolding crew', 2),
    li('Collect the paint donation', 2),
    p('Q3', 'Heading2'),
    p('The third quarter is kept free for weather delays.'),
  ].join('');
  return docx(body);
}

function tableDocx() {
  const body = [
    p('Tide Gauge Readings', 'Heading1'),
    p('The table lists the weekly readings taken at the north pier.'),
    table([
      ['Week', 'High mark', 'Low mark', 'Observer'],
      ['First', '4.2', '0.6', 'Ines'],
      ['Second', '4.5', '0.4', 'Tobias'],
      ['Third', '3.9', '0.8', 'Wren'],
      ['Fourth', '4.8', '0.3', 'Ines'],
    ]),
    p('After the table', 'Heading2'),
    p('Readings above four metres are repeated by a second observer the following morning.'),
  ].join('');
  return docx(body);
}

function notesDocx() {
  const sep = (id, type) =>
    `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>`;
  const note = (id, text) =>
    `<w:footnote w:id="${id}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>${run(` ${text}`)}</w:p></w:footnote>`;
  const footnotes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes ${W}>${sep(-1, 'separator')}${sep(0, 'continuationSeparator')}${note(1, 'The copper kettle was a gift from the harbour school.')}${note(2, 'Records of the second winter are kept in the cellar chest.')}</w:footnotes>`;
  const ref = (id) =>
    `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`;
  const body = [
    p('Notes on the Old Kitchen', 'Heading1'),
    p([
      run('The kitchen stove burned peat through the whole first winter.'),
      ref(1),
      run(' The cook kept a diary of every loaf.'),
      ref(2),
    ]),
    p('Closing remarks', 'Heading2'),
    p('The stove was finally replaced in the third year.'),
  ].join('');
  const header = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}>${p('Tower Kitchen Journal')}</w:hdr>`;
  const footer = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${W}>${p('Kept by the Fenwick volunteers')}</w:ftr>`;
  const relType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return docx(body, {
    parts: {
      'word/footnotes.xml': footnotes,
      'word/header1.xml': header,
      'word/footer1.xml': footer,
    },
    rels: [
      ['rIdFootnotes', `${relType}/footnotes`, 'footnotes.xml'],
      ['rIdHeader1', `${relType}/header`, 'header1.xml'],
      ['rIdFooter1', `${relType}/footer`, 'footer1.xml'],
    ],
    sectPr:
      '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader1"/><w:footerReference w:type="default" r:id="rIdFooter1"/></w:sectPr>',
  });
}

function trackedDocx() {
  const ins = (text) =>
    `<w:ins w:id="10" w:author="Reviewer One" w:date="2024-01-01T00:00:00Z">${run(text)}</w:ins>`;
  const del = (text) =>
    `<w:del w:id="11" w:author="Reviewer One" w:date="2024-01-01T00:00:00Z"><w:r><w:delText xml:space="preserve">${xml(text)}</w:delText></w:r></w:del>`;
  const comments = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments ${W}><w:comment w:id="0" w:author="Reviewer Two" w:date="2024-01-01T00:00:00Z"><w:p>${run('Please double check the figure for the cellar roof before printing.')}</w:p></w:comment></w:comments>`;
  const body = [
    p('Repair Proposal', 'Heading1'),
    p([
      run('The committee agreed to repair the '),
      del('slate '),
      ins('copper '),
      run('roof of the cellar'),
      '<w:commentRangeStart w:id="0"/>',
      run(' before the autumn gales.'),
      '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>',
    ]),
    p([
      del('The old gutters will be sold for scrap. '),
      ins('The old gutters will be reused in the orchard shed.'),
    ]),
  ].join('');
  const relType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return docx(body, {
    parts: { 'word/comments.xml': comments },
    rels: [['rIdComments', `${relType}/comments`, 'comments.xml']],
  });
}

/** Not a real encrypted document: the first bytes of the OLE container that Word puts around one. */
function protectedDocx() {
  const header = Buffer.alloc(512);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header);
  header.write('EncryptedPackage', 128, 'latin1');
  return header;
}

// ---------------------------------------------------------------------------------------------

/** Which fixtures exist and what must (and must not) come out of them. */
const files = {
  'report.pdf': { data: reportPdf() },
  'article.pdf': { data: articlePdf() },
  'scanned.pdf': { data: scannedPdf() },
  'long.pdf': { data: longPdf() },
  'encrypted.pdf': { data: encryptedPdf() },
  'headings.docx': { data: headingsDocx() },
  'table.docx': { data: tableDocx() },
  'notes.docx': { data: notesDocx() },
  'tracked.docx': { data: trackedDocx() },
  'protected.docx': { data: protectedDocx() },
};

for (const [name, { data }] of Object.entries(files)) writeFileSync(path.join(out, name), data);

export const expected = {
  'report.pdf': {
    required:
      'annual harbour report fenwick reach ferry cooperative summary crossings quarter passengers cancelled winter spring summer autumn 1840 23100 2650 41200 outlook heron wheelchairs bicycles',
    phrases: [
      'more passengers across the estuary',
      'early crossing for market traders',
      'a quieter vessel with a lower deck',
    ],
  },
  'article.pdf': {
    required:
      'quiet work marsh salt marshes storm water cordgrass seedlings wading birds logbook village hall',
    phrases: [
      'let it drain over many hours instead of minutes',
      'recovers within a week of a flood',
      'travel thousands of kilometres each spring to feed here',
      'carve themselves',
      'nursery fish return to the creeks',
    ],
  },
  'scanned.pdf': { required: '', phrases: [], noText: true },
  'long.pdf': {
    required:
      'chapter lighthouse harbour ferry orchard quarry meadow waypoint1 waypoint30 waypoint60 marlow1 marlow30 marlow60 evening bell',
    phrases: [
      'on page 30 the keeper',
      'waypoint60 was reached before noon',
      'chapter 45 notes on the',
    ],
  },
  'headings.docx': {
    required:
      'quarterly maintenance plan introduction volunteer crew signal tower scope staircase lamp room railings boathouse inspect stair tread rot oil hinges repaint marine grey budget timber paint scaffolding seasoned oak planks donation weather delays',
    phrases: ['does not cover the boathouse', 'book the scaffolding crew'],
  },
  'table.docx': {
    required:
      'tide gauge readings week high mark low mark observer first second third fourth ines tobias wren north pier second observer',
    phrases: ['readings above four metres', 'first 4 2 0 6 ines', 'fourth 4 8 0 3 ines'],
  },
  'notes.docx': {
    required:
      'notes old kitchen stove peat winter cook diary loaf closing remarks copper kettle gift harbour school records second winter cellar chest tower kitchen journal kept by the fenwick volunteers',
    phrases: [
      'the copper kettle was a gift from the harbour school',
      'kept by the fenwick volunteers',
    ],
  },
  'tracked.docx': {
    required:
      'repair proposal committee agreed repair copper roof cellar autumn gales gutters reused orchard shed',
    phrases: ['the old gutters will be reused in the orchard shed'],
    forbidden: 'slate scrap double check figure printing',
  },
};

// Words are split the way the accuracy check splits them: runs of letters and digits.
for (const [name, e] of Object.entries(expected)) {
  const lines = [
    '# What the extracted text of this document must contain.',
    ...(e.noText
      ? ['# This document has no text layer: nothing may be extracted.', 'notext: yes']
      : []),
    `required: ${e.required}`,
    `phrases: ${e.phrases.join(' | ')}`,
    ...(e.forbidden ? [`forbidden: ${e.forbidden}`] : []),
    '',
  ];
  writeFileSync(path.join(out, `${name}.expected.txt`), lines.join('\n'));
}
console.log(`wrote ${Object.keys(files).length} documents to ${out}`);
