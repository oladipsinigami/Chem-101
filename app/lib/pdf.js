'use strict';

/**
 * Pure Node.js PDF generator for Chemistry 101 Official Record & Detailed Review.
 *
 * Uses PDFKit + QRCode with the repository's self-hosted webfonts and seal so
 * serverless deployments (e.g. Vercel) can stream downloadable PDFs directly
 * from a stored submission snapshot without Docker or Chromium.
 */

const fs = require('node:fs');
const path = require('node:path');
const QRCode = require('qrcode');

let cachedPDFDocument = null;
async function getPDFDocument() {
  if (!cachedPDFDocument) {
    const mod = await import('pdfkit');
    cachedPDFDocument = mod.default || mod;
  }
  return cachedPDFDocument;
}

const MM = 72 / 25.4;
const PAGE_W = 595.28; // A4 width in pt
const PAGE_H = 841.89; // A4 height in pt
const MARGIN_X = 20 * MM;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 170mm
const HEADER_RESERVE = 40 * MM;
const FOOTER_RESERVE = 20 * MM;
const BODY_BOTTOM = PAGE_H - FOOTER_RESERVE;

const COLORS = {
  ink: '#171A18',
  muted: '#616A63',
  pine: '#1D4B3B',
  amber: '#8A5A12',
  brick: '#8E3B31',
  hairline: '#DDD9CF',
  paper: '#FFFFFF',
  magenta: '#E6007A',
  navy: '#222C72',
  tintPine: '#EEF3F0',
  tintBrick: '#F9ECEA',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const DOC_META = {
  official: {
    title: '{courseCode} {paperTitle} — Official Record',
    subject: 'Official examination result, reference {reference}',
    keywords: 'examination, result, {courseCode}',
  },
  review: {
    title: '{courseCode} {paperTitle} — Detailed Review',
    subject: 'Detailed answer review, reference {reference}',
    keywords: 'examination, review, {courseCode}',
  },
};

function paperSlugFor(paperTitle) {
  const lower = String(paperTitle || '').toLowerCase();
  if (lower.includes('mock test')) return 'mock-test';
  if (lower.includes('mock exam')) return 'mock-exam';
  return 'mid-semester';
}

const MATH_CHAR_RE = /([Δ→⇌∑√∞βγδθφℕ∅∈∉∩∪≠≡≤⊂αμξ])/;

let cachedSeal = null;
function loadSealBuffer(root) {
  if (cachedSeal !== null) return cachedSeal;
  const sealPath = path.join(root, 'app', 'public', 'seal.png');
  try {
    cachedSeal = fs.existsSync(sealPath) ? fs.readFileSync(sealPath) : false;
  } catch {
    cachedSeal = false;
  }
  return cachedSeal;
}

function registerFonts(doc, fontsDir) {
  const map = {
    sans: 'atkinson-400.ttf',
    sansBold: 'atkinson-700.ttf',
    serif: 'crimson-pro-400.ttf',
    serifSemi: 'crimson-pro-600.ttf',
    mono: 'plex-mono-400.ttf',
    monoMed: 'plex-mono-500.ttf',
    math: 'math-symbols.ttf',
  };
  const loaded = {};
  for (const [name, filename] of Object.entries(map)) {
    const file = path.join(fontsDir, filename);
    if (fs.existsSync(file)) {
      doc.registerFont(name, file);
      loaded[name] = name;
    } else if (name === 'math') {
      loaded[name] = null;
    } else {
      loaded[name] = name.includes('mono') ? 'Courier' : name.includes('Bold') ? 'Helvetica-Bold' : 'Helvetica';
    }
  }
  if (!loaded.math) loaded.math = loaded.sans;
  loaded.stem = loaded.sans;
  return loaded;
}

function parseIso(value) {
  const date = new Date(value || Date.now());
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function displayDate(value) {
  const d = parseIso(value);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function displayTime(value) {
  const d = parseIso(value);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function displayDatetime(value) {
  return `${displayDate(value)}, ${displayTime(value)}`;
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

/**
 * Parses a question stem into block elements (`text` blocks and `table` blocks)
 * preserving <sub>, <sup>, <br>, <div class="formula">, and <table class="stem-table">.
 */
function parseStemBlocks(rawHtml) {
  const blocks = [];
  let html = String(rawHtml || '');
  const tableRe = /<table[^>]*>([\s\S]*?)<\/table>/gi;
  let last = 0;
  let match;
  while ((match = tableRe.exec(html)) !== null) {
    const before = html.slice(last, match.index);
    pushInlineBlocks(before, blocks);
    blocks.push({ type: 'table', rows: parseTableRows(match[1]) });
    last = tableRe.lastIndex;
  }
  pushInlineBlocks(html.slice(last), blocks);
  return blocks;
}

function pushInlineBlocks(fragment, blocks) {
  const parts = String(fragment || '')
    .replace(/<\/div>/gi, '\n')
    .replace(/<div[^>]*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .split('\n');
  for (const part of parts) {
    if (part.trim()) blocks.push({ type: 'line', html: part });
  }
}

function parseTableRows(tableInner) {
  const rows = [];
  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let tr;
  while ((tr = trRe.exec(tableInner)) !== null) {
    const cells = [];
    let isHeader = false;
    const cellRe = /<(th|td)[^>]*>([\s\S]*?)<\/\1>/gi;
    let cell;
    while ((cell = cellRe.exec(tr[1])) !== null) {
      if (cell[1].toLowerCase() === 'th') isHeader = true;
      cells.push(cell[2].trim());
    }
    if (cells.length) rows.push({ header: isHeader, cells });
  }
  return rows;
}

/**
 * Tokenizes inline HTML with <sub>/<sup> and <span class="frac"> into wrapped
 * runs and math/chemistry symbols.
 */
function tokenizeInline(htmlText) {
  const tokens = [];
  const tagRe = /(<span\s+class="frac"[^>]*>\s*<span\s+class="num"[^>]*>([\s\S]*?)<\/span>\s*<span\s+class="den"[^>]*>([\s\S]*?)<\/span>\s*<\/span>)|(<(sub|sup)>([\s\S]*?)<\/\5>)/gi;
  let last = 0;
  let match;

  const pushPlain = (str, script) => {
    const clean = decodeEntities(str.replace(/<[^>]+>/g, ''));
    // Split keeping spaces and special glyphs separate so wrapping preserves spacing.
    const parts = clean.split(/(\s+|[Δ→⇌∑√∞βγδθφℕ∅∈∉∩∪≠≡≤⊂αμξ])/g).filter(Boolean);
    for (const part of parts) {
      if (part === '→' || part === '⇌') {
        tokens.push({ glyph: part, script });
      } else if (MATH_CHAR_RE.test(part)) {
        tokens.push({ text: part, math: true, script });
      } else if (/^\s+$/.test(part)) {
        tokens.push({ space: true, text: ' ', script });
      } else {
        tokens.push({ text: part, script });
      }
    }
  };

  while ((match = tagRe.exec(htmlText)) !== null) {
    if (match.index > last) pushPlain(htmlText.slice(last, match.index), null);
    if (match[1]) {
      tokens.push({
        frac: true,
        num: tokenizeInline(match[2]),
        den: tokenizeInline(match[3]),
      });
    } else {
      pushPlain(match[6], match[5].toLowerCase());
    }
    last = tagRe.lastIndex;
  }
  if (last < htmlText.length) pushPlain(htmlText.slice(last), null);
  return tokens;
}

function measureTokenListWidth(doc, tokens, fontName, baseSize, mathFont) {
  let total = 0;
  for (const tok of tokens) {
    total += measureTokenWidth(doc, tok, fontName, baseSize, mathFont);
  }
  return total;
}

function measureTokenWidth(doc, tok, fontName, baseSize, mathFont) {
  if (tok.frac) {
    const subSize = baseSize * 0.72;
    const numW = measureTokenListWidth(doc, tok.num, fontName, subSize, mathFont);
    const denW = measureTokenListWidth(doc, tok.den, fontName, subSize, mathFont);
    return Math.max(numW, denW) + 5;
  }
  if (tok.glyph) {
    const factor = tok.glyph === '⇌' ? 1.15 : tok.glyph === '→' ? 1.05 : 0.72;
    return baseSize * factor;
  }
  if (tok.math && (!mathFont || mathFont === fontName) && tok.text === 'Δ') {
    return baseSize * 0.72;
  }
  const sz = tok.script ? baseSize * 0.7 : baseSize;
  const targetFont = tok.math && mathFont ? mathFont : fontName;
  doc.font(targetFont).fontSize(sz);
  return doc.widthOfString(tok.text);
}

function layoutRichLines(doc, htmlText, maxWidth, fontName, baseSize, mathFont) {
  const tokens = tokenizeInline(htmlText);
  const lines = [];
  let line = [];
  let lineW = 0;

  for (const tok of tokens) {
    const w = measureTokenWidth(doc, tok, fontName, baseSize, mathFont);
    if (tok.space && line.length === 0) continue;
    if (!tok.space && line.length > 0 && lineW + w > maxWidth) {
      while (line.length && line[line.length - 1].space) {
        lineW -= line[line.length - 1].w;
        line.pop();
      }
      lines.push(line);
      line = [];
      lineW = 0;
    }
    line.push({ ...tok, w });
    lineW += w;
  }
  while (line.length && line[line.length - 1].space) line.pop();
  if (line.length) lines.push(line);
  return lines.length ? lines : [[]];
}

function drawVectorGlyph(doc, glyph, x, y, size, color) {
  doc.save();
  doc.strokeColor(color).fillColor(color).lineWidth(0.75);
  const midY = y + size * 0.56;
  if (glyph === 'Δ') {
    const w = size * 0.64;
    const h = size * 0.64;
    const baseY = y + size * 0.84;
    doc
      .moveTo(x + w / 2, baseY - h)
      .lineTo(x + w, baseY)
      .lineTo(x + 0.4, baseY)
      .closePath()
      .stroke();
  } else if (glyph === '→') {
    const x0 = x + 1;
    const x1 = x + size * 0.92;
    doc.moveTo(x0, midY).lineTo(x1, midY).stroke();
    doc
      .moveTo(x1 - 2.6, midY - 2)
      .lineTo(x1, midY)
      .lineTo(x1 - 2.6, midY + 2)
      .stroke();
  } else if (glyph === '⇌') {
    const x0 = x + 1;
    const x1 = x + size * 1.02;
    const topY = midY - 1.5;
    const botY = midY + 1.5;
    doc.moveTo(x0, topY).lineTo(x1, topY).stroke();
    doc.moveTo(x1 - 2.6, topY - 1.8).lineTo(x1, topY).stroke();
    doc.moveTo(x0, botY).lineTo(x1, botY).stroke();
    doc.moveTo(x0 + 2.6, botY + 1.8).lineTo(x0, botY).stroke();
  }
  doc.restore();
}

function drawSingleToken(doc, tok, x, y, size, color, font, mathFont) {
  const width = tok.w ?? measureTokenWidth(doc, tok, font, size, mathFont);
  if (tok.frac) {
    const subSize = size * 0.72;
    const numW = measureTokenListWidth(doc, tok.num, font, subSize, mathFont);
    const denW = measureTokenListWidth(doc, tok.den, font, subSize, mathFont);
    const barY = y + size * 0.56;
    doc.save();
    doc.moveTo(x + 1.5, barY).lineTo(x + width - 1.5, barY).lineWidth(0.55).strokeColor(color).stroke();
    doc.restore();
    let nx = x + (width - numW) / 2;
    const ny = barY - subSize - 1.4;
    for (const nt of tok.num) nx += drawSingleToken(doc, nt, nx, ny, subSize, color, font, mathFont);
    let dx = x + (width - denW) / 2;
    const dy = barY + 0.8;
    for (const dt of tok.den) dx += drawSingleToken(doc, dt, dx, dy, subSize, color, font, mathFont);
    return width;
  }
  if (tok.glyph) {
    drawVectorGlyph(doc, tok.glyph, x, y, size, color);
    return width;
  }
  if (tok.math && (!mathFont || mathFont === font) && tok.text === 'Δ') {
    drawVectorGlyph(doc, 'Δ', x, y, size, color);
    return width;
  }
  const sz = tok.script ? size * 0.7 : size;
  const dy = tok.script === 'sub' ? size * 0.34 : tok.script === 'sup' ? -size * 0.16 : 0;
  const targetFont = tok.math && mathFont ? mathFont : font;
  doc.font(targetFont).fontSize(sz).fillColor(color).text(tok.text, x, y + dy, { lineBreak: false });
  return width;
}

function drawRichHtml(doc, htmlText, x, y, maxWidth, { font, mathFont, size = 10, color = COLORS.ink, lineGap = 3.5, dryRun = false }) {
  const lines = layoutRichLines(doc, htmlText, maxWidth, font, size, mathFont);
  let cy = y;
  for (const line of lines) {
    const hasFrac = line.some((tok) => tok.frac);
    const rowH = hasFrac ? size + lineGap + 7 : size + lineGap;
    if (!dryRun) {
      let cx = x;
      const ly = hasFrac ? cy + 3 : cy;
      for (const tok of line) {
        cx += drawSingleToken(doc, tok, cx, ly, size, color, font, mathFont);
      }
    }
    cy += rowH;
  }
  return cy - y;
}

function drawStemBlocks(doc, stemHtml, x, y, maxWidth, fonts, { size = 10.5, dryRun = false } = {}) {
  const blocks = parseStemBlocks(stemHtml);
  let cy = y;
  for (const block of blocks) {
    if (block.type === 'line') {
      cy += drawRichHtml(doc, block.html, x, cy, maxWidth, {
        font: fonts.stem,
        mathFont: fonts.math,
        size,
        color: COLORS.ink,
        lineGap: 3.5,
        dryRun,
      });
      cy += 2;
    } else if (block.type === 'table' && block.rows.length) {
      cy += 2;
      const cols = Math.max(...block.rows.map((r) => r.cells.length));
      const colW = Math.min(maxWidth / cols, 115);
      const tableW = colW * cols;
      const rowH = 17;
      if (!dryRun) {
        block.rows.forEach((row, rIdx) => {
          const ry = cy + rIdx * rowH;
          doc
            .moveTo(x, ry + rowH)
            .lineTo(x + tableW, ry + rowH)
            .lineWidth(row.header ? 0.8 : 0.4)
            .strokeColor(row.header ? COLORS.ink : COLORS.hairline)
            .stroke();
          row.cells.forEach((cellHtml, cIdx) => {
            drawRichHtml(doc, cellHtml, x + cIdx * colW + 4, ry + 3, colW - 8, {
              font: row.header ? fonts.sansBold : fonts.sans,
              mathFont: fonts.math,
              size: 8.5,
              color: COLORS.ink,
              lineGap: 1,
            });
          });
        });
      }
      cy += block.rows.length * rowH + 4;
    }
  }
  return cy - y;
}

function drawNifesBadge(doc, fonts, x, y, size) {
  const r = size / 2;
  const cx = x + r;
  const cy = y + r;
  const s = size / 100;

  doc.save();
  doc.circle(cx, cy, r).fillAndStroke('#FFFFFF', COLORS.hairline);

  // Magenta Latin cross
  doc.fillColor(COLORS.magenta);
  doc.rect(x + 56 * s, y + 12 * s, 12 * s, 74 * s).fill();
  doc.rect(x + 42 * s, y + 32 * s, 44 * s, 12 * s).fill();

  // Royal navy "n" (top-left) and "fes" (bottom row) using embedded sansBold inside circle
  doc.fillColor(COLORS.navy);
  doc.font(fonts?.sansBold || 'Helvetica-Bold').fontSize(size * 0.34);
  doc.text('n', x + 21 * s, y + 24 * s, { lineBreak: false });
  doc.fontSize(size * 0.32);
  doc.text('f', x + 10 * s, y + 48 * s, { lineBreak: false });
  doc.text('e', x + 31 * s, y + 51 * s, { lineBreak: false });
  doc.text('s', x + 65 * s, y + 51 * s, { lineBreak: false });
  doc.restore();
}

function drawHeader(doc, fonts, root, docLabel, warning) {
  const topY = 6 * MM;
  const badgeSize = 9.5 * MM;
  let textX = MARGIN_X;

  const sealBuf = loadSealBuffer(root);
  if (sealBuf) {
    doc.save();
    doc.circle(MARGIN_X + badgeSize / 2, topY + badgeSize / 2, badgeSize / 2).clip();
    doc.image(sealBuf, MARGIN_X, topY, { width: badgeSize, height: badgeSize });
    doc.restore();
    doc.circle(MARGIN_X + badgeSize / 2, topY + badgeSize / 2, badgeSize / 2).lineWidth(0.5).strokeColor(COLORS.hairline).stroke();
  }
  drawNifesBadge(doc, fonts, MARGIN_X + badgeSize + 1.8 * MM, topY, badgeSize);
  textX = MARGIN_X + badgeSize * 2 + 4.3 * MM;

  doc.font(fonts.sansBold).fontSize(8.5).fillColor(COLORS.ink).text('Campus Christian Fellowship–', textX, topY + 0.5, { lineBreak: false });
  doc.font(fonts.sansBold).fontSize(7.2).fillColor(COLORS.ink).text('Nigeria Fellowship of Evangelical Students', textX, topY + 10.5, { lineBreak: false });
  doc.font(fonts.sans).fontSize(6.5).fillColor(COLORS.muted).text('Examinations Committee · CCF-NIFES Chapter', textX, topY + 19.5, { lineBreak: false });

  doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text(docLabel, MARGIN_X, topY + 2, {
    width: CONTENT_W,
    align: 'right',
    lineBreak: false,
  });
  if (warning) {
    doc.font(fonts.mono).fontSize(6.5).fillColor(COLORS.amber).text('PERSONAL — CONTAINS THE ANSWER KEY', MARGIN_X, topY + 13, {
      width: CONTENT_W,
      align: 'right',
      lineBreak: false,
    });
  }

  const ruleY = topY + badgeSize + 4.5 * MM;
  doc.moveTo(MARGIN_X, ruleY).lineTo(PAGE_W - MARGIN_X, ruleY).lineWidth(0.5).strokeColor(COLORS.hairline).stroke();
}

function drawFooters(doc, fonts, reference, generated, isReview) {
  const range = doc.bufferedPageRange();
  const total = range.count;
  const footTop = PAGE_H - 18 * MM;

  for (let i = 0; i < total; i += 1) {
    doc.switchToPage(i);
    doc.moveTo(MARGIN_X, footTop).lineTo(PAGE_W - MARGIN_X, footTop).lineWidth(0.5).strokeColor(COLORS.hairline).stroke();
    const textY = footTop + 4 * MM;
    doc.font(fonts.mono).fontSize(7.5).fillColor(COLORS.muted).text(`${reference} · Generated ${generated}`, MARGIN_X, textY, {
      lineBreak: false,
    });
    if (isReview) {
      doc.font(fonts.mono).fontSize(7.5).fillColor(COLORS.amber).text('PERSONAL — CONTAINS THE ANSWER KEY', MARGIN_X, textY, {
        width: CONTENT_W,
        align: 'center',
        lineBreak: false,
      });
    }
    doc.font(fonts.mono).fontSize(7.5).fillColor(COLORS.ink).text(`Page ${i + 1} of ${total}`, MARGIN_X, textY, {
      width: CONTENT_W,
      align: 'right',
      lineBreak: false,
    });
  }
}

function drawResultBand(doc, fonts, result, y) {
  const top = y;
  const bot = y + 20 * MM;
  doc.moveTo(MARGIN_X, top).lineTo(PAGE_W - MARGIN_X, top).lineWidth(0.5).strokeColor(COLORS.hairline).stroke();
  doc.moveTo(MARGIN_X, bot).lineTo(PAGE_W - MARGIN_X, bot).lineWidth(0.5).strokeColor(COLORS.hairline).stroke();

  const cols = [
    { label: 'SCORE', val: `${result.score} / ${result.total}`, x: MARGIN_X, big: true },
    { label: 'PERCENTAGE', val: `${Number(result.percentage).toFixed(1)}%`, x: MARGIN_X + 54 * MM },
    { label: 'GRADE', val: String(result.grade || '—'), x: MARGIN_X + 96 * MM },
    { label: 'OUTCOME', val: String(result.outcome || '—'), x: MARGIN_X + 128 * MM, sans: true },
  ];
  for (const col of cols) {
    doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text(col.label, col.x, top + 3.2 * MM, { lineBreak: false });
    doc
      .font(col.sans ? fonts.sans : fonts.monoMed)
      .fontSize(col.big ? 24 : 13.5)
      .fillColor(COLORS.ink)
      .text(col.val, col.x, top + (col.big ? 7.5 : 10.5) * MM, { lineBreak: false });
  }
  return bot;
}

function drawTopicTable(doc, fonts, topics, result, y) {
  doc.font(fonts.serif).fontSize(14).fillColor(COLORS.ink).text('Performance by topic', MARGIN_X, y, { lineBreak: false });
  let cy = y + 8 * MM;

  const colTopicW = 94 * MM;
  const colNumW = 25 * MM;
  const headers = [
    { label: 'TOPIC', x: MARGIN_X, w: colTopicW, align: 'left' },
    { label: 'QUESTIONS', x: MARGIN_X + colTopicW, w: colNumW, align: 'right' },
    { label: 'CORRECT', x: MARGIN_X + colTopicW + colNumW, w: colNumW, align: 'right' },
    { label: '%', x: MARGIN_X + colTopicW + colNumW * 2, w: CONTENT_W - colTopicW - colNumW * 2, align: 'right' },
  ];

  for (const h of headers) {
    doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text(h.label, h.x, cy, {
      width: h.w,
      align: h.align,
      lineBreak: false,
    });
  }
  cy += 4.5 * MM;
  doc.moveTo(MARGIN_X, cy).lineTo(PAGE_W - MARGIN_X, cy).lineWidth(0.5).strokeColor(COLORS.hairline).stroke();

  const rowH = 6.4 * MM;
  for (const topic of topics || []) {
    cy += 1.8 * MM;
    doc.font(fonts.sans).fontSize(9.5).fillColor(COLORS.ink).text(String(topic.label), MARGIN_X, cy, { width: colTopicW, lineBreak: false });
    doc.font(fonts.mono).fontSize(9.5).fillColor(COLORS.ink).text(String(topic.questions), headers[1].x, cy, { width: headers[1].w, align: 'right', lineBreak: false });
    doc.font(fonts.mono).fontSize(9.5).fillColor(COLORS.ink).text(String(topic.correct), headers[2].x, cy, { width: headers[2].w, align: 'right', lineBreak: false });
    doc.font(fonts.mono).fontSize(9.5).fillColor(COLORS.ink).text(Number(topic.percentage).toFixed(1), headers[3].x, cy, { width: headers[3].w, align: 'right', lineBreak: false });
    cy += rowH - 1.8 * MM;
    doc.moveTo(MARGIN_X, cy).lineTo(PAGE_W - MARGIN_X, cy).lineWidth(0.5).strokeColor(COLORS.hairline).stroke();
  }

  doc.moveTo(MARGIN_X, cy).lineTo(PAGE_W - MARGIN_X, cy).lineWidth(0.8).strokeColor(COLORS.ink).stroke();
  cy += 2 * MM;
  doc.font(fonts.sansBold).fontSize(9.5).fillColor(COLORS.ink).text('Total', MARGIN_X, cy, { width: colTopicW, lineBreak: false });
  doc.font(fonts.mono).fontSize(9.5).fillColor(COLORS.ink).text(String(result.total), headers[1].x, cy, { width: headers[1].w, align: 'right', lineBreak: false });
  doc.font(fonts.mono).fontSize(9.5).fillColor(COLORS.ink).text(String(result.score), headers[2].x, cy, { width: headers[2].w, align: 'right', lineBreak: false });
  doc.font(fonts.mono).fontSize(9.5).fillColor(COLORS.ink).text(Number(result.percentage).toFixed(1), headers[3].x, cy, { width: headers[3].w, align: 'right', lineBreak: false });
  return cy + 6 * MM;
}

function drawQrCode(doc, url, x, y, size) {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const count = qr.modules.size;
  const cell = size / count;
  doc.save();
  doc.rect(x, y, size, size).fill('#FFFFFF');
  doc.fillColor(COLORS.ink);
  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      if (qr.modules.get(r, c)) {
        doc.rect(x + c * cell, y + r * cell, cell + 0.08, cell + 0.08).fill();
      }
    }
  }
  doc.restore();
}

function renderOfficial(doc, fonts, snapshot) {
  const { result, candidate, exam, reference, verification } = snapshot;
  const generated = displayDatetime(snapshot.generatedAt);
  let y = HEADER_RESERVE;

  doc.font(fonts.serif).fontSize(24).fillColor(COLORS.ink).text('Examination Result', MARGIN_X, y, { lineBreak: false });
  y += 10 * MM;
  doc.font(fonts.sans).fontSize(10).fillColor(COLORS.muted).text(`${exam.courseCode} · ${exam.courseTitle}`, MARGIN_X, y, { lineBreak: false });
  y += 6.5 * MM;
  doc.moveTo(MARGIN_X, y).lineTo(MARGIN_X + 40 * MM, y).lineWidth(1.5 * MM).strokeColor(COLORS.pine).stroke();
  y += 7 * MM;

  const candRows = [['ID', candidate.id || '—']];
  if (candidate.name) candRows.unshift(['Name', candidate.name]);
  if (candidate.programme) candRows.push(['Programme', candidate.programme]);
  if (candidate.cohort) candRows.push(['Cohort', candidate.cohort]);

  const examRows = [
    ['Course', exam.courseCode || '—'],
    ['Paper', exam.paperTitle || '—'],
    ['Date', displayDate(exam.date)],
    ['Start time', displayTime(exam.startedAt)],
    ['Duration', `${exam.durationMinutes} minutes`],
    ['Questions', String(exam.questions)],
    ['Total marks', String(exam.totalMarks)],
  ];

  const colLeftX = MARGIN_X;
  const colRightX = MARGIN_X + 90 * MM;
  doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text('CANDIDATE', colLeftX, y, { lineBreak: false });
  doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text('EXAMINATION', colRightX, y, { lineBreak: false });

  const drawMetaList = (rows, x, startY) => {
    let ry = startY;
    for (const [k, v] of rows) {
      doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text(k.toUpperCase(), x, ry + 1, { width: 25 * MM, lineBreak: false });
      doc.font(fonts.sans).fontSize(9.5).fillColor(COLORS.ink).text(String(v), x + 26 * MM, ry, { width: 54 * MM, lineBreak: false });
      ry += 5.4 * MM;
    }
    return ry;
  };

  const candBottom = drawMetaList(candRows, colLeftX, y + 5 * MM);
  const examBottom = drawMetaList(examRows, colRightX, y + 5 * MM);
  y = Math.max(candBottom, examBottom) + 6 * MM;

  y = drawResultBand(doc, fonts, result, y) + 7 * MM;
  y = drawTopicTable(doc, fonts, snapshot.topics, result, y) + 6 * MM;

  doc.font(fonts.sans).fontSize(8.5).fillColor(COLORS.muted).text(
    'This record is generated from the examination system and is valid when verified at the address below.',
    MARGIN_X,
    y,
    { width: 150 * MM },
  );
  y += 10 * MM;

  const qrSize = 22 * MM;
  const verifyUrl = verification?.url || '';
  doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text('REFERENCE', MARGIN_X, y, { lineBreak: false });
  doc.font(fonts.monoMed).fontSize(9).fillColor(COLORS.ink).text(reference, MARGIN_X, y + 3.5 * MM, { lineBreak: false });
  doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text('VERIFY', MARGIN_X, y + 10 * MM, { lineBreak: false });
  doc.font(fonts.mono).fontSize(8.5).fillColor(COLORS.ink).text(verifyUrl, MARGIN_X, y + 13.5 * MM, { width: 118 * MM, lineBreak: false });
  doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text('GENERATED', MARGIN_X, y + 20 * MM, { lineBreak: false });
  doc.font(fonts.mono).fontSize(8.5).fillColor(COLORS.muted).text(generated, MARGIN_X, y + 23.5 * MM, { lineBreak: false });

  if (verifyUrl) drawQrCode(doc, verifyUrl, PAGE_W - MARGIN_X - qrSize, y, qrSize);
}

function drawQuestionBlock(doc, fonts, question, y, dryRun) {
  let cy = y + 4 * MM;
  const headerText = `Q${String(question.n).padStart(2, '0')}`;
  const outcome = String(question.outcome || '').toUpperCase();
  const outcomeColor =
    question.outcome === 'correct' ? COLORS.pine : question.outcome === 'unanswered' ? COLORS.amber : COLORS.brick;

  if (!dryRun) {
    doc.font(fonts.monoMed).fontSize(9).fillColor(COLORS.pine).text(headerText, MARGIN_X, cy, { lineBreak: false });
    doc.font(fonts.sans).fontSize(8).fillColor(COLORS.muted).text(String(question.topicLabel || ''), MARGIN_X + 12 * MM, cy + 0.5, { lineBreak: false });
    doc.font(fonts.mono).fontSize(7.5).fillColor(outcomeColor).text(outcome, MARGIN_X, cy + 0.5, {
      width: CONTENT_W,
      align: 'right',
      lineBreak: false,
    });
  }
  cy += 7 * MM;

  cy += drawStemBlocks(doc, question.stemHtml, MARGIN_X, cy, CONTENT_W, fonts, { size: 10.5, dryRun });
  cy += 3 * MM;

  const tagWidth = 42 * MM;
  const letterWidth = 6 * MM;
  const optTextWidth = CONTENT_W - letterWidth - tagWidth - 4 * MM;

  for (const opt of question.options || []) {
    const chosen = Boolean(opt.chosen);
    const correct = Boolean(opt.correct);
    let label = '';
    let labelColor = COLORS.muted;
    if (chosen && correct) {
      label = 'YOUR ANSWER · CORRECT';
      labelColor = COLORS.pine;
    } else if (chosen) {
      label = 'YOUR ANSWER';
      labelColor = COLORS.brick;
    } else if (correct) {
      label = 'CORRECT ANSWER';
      labelColor = COLORS.pine;
    }

    const optH = drawRichHtml(doc, opt.html, MARGIN_X + letterWidth + 2 * MM, cy, optTextWidth, {
      font: fonts.sans,
      mathFont: fonts.math,
      size: 9.5,
      color: COLORS.ink,
      lineGap: 2.8,
      dryRun: true,
    });

    if (!dryRun) {
      if (chosen) {
        doc
          .moveTo(MARGIN_X, cy)
          .lineTo(MARGIN_X, cy + optH - 2)
          .lineWidth(1 * MM)
          .strokeColor(correct ? COLORS.pine : COLORS.brick)
          .stroke();
      }
      doc.font(fonts.mono).fontSize(9.5).fillColor(COLORS.muted).text(String(opt.letter || ''), MARGIN_X + 2.2 * MM, cy, { lineBreak: false });
      drawRichHtml(doc, opt.html, MARGIN_X + letterWidth + 2.2 * MM, cy, optTextWidth, {
        font: fonts.sans,
        mathFont: fonts.math,
        size: 9.5,
        color: COLORS.ink,
        lineGap: 2.8,
      });
      if (label) {
        doc.font(fonts.mono).fontSize(6.5).fillColor(labelColor).text(label, MARGIN_X, cy + 1.5, {
          width: CONTENT_W,
          align: 'right',
          lineBreak: false,
        });
      }
    }
    cy += optH + 2.2 * MM;
  }

  cy += 3 * MM;
  if (!dryRun) {
    doc.moveTo(MARGIN_X, cy).lineTo(PAGE_W - MARGIN_X, cy).lineWidth(0.5).strokeColor(COLORS.hairline).stroke();
  }
  return cy - y;
}

function renderReview(doc, fonts, root, snapshot) {
  const { result, exam, candidate, reference } = snapshot;
  const date = displayDate(exam.date);
  const candLine = [candidate.name, candidate.id, date].filter(Boolean).join(' · ');

  let y = HEADER_RESERVE;
  doc.font(fonts.serif).fontSize(24).fillColor(COLORS.ink).text('Detailed Review', MARGIN_X, y, { lineBreak: false });
  y += 10 * MM;
  doc.font(fonts.sans).fontSize(10).fillColor(COLORS.muted).text(`${exam.courseCode} · ${exam.courseTitle} · ${exam.paperTitle}`, MARGIN_X, y, { lineBreak: false });
  y += 5.5 * MM;
  doc.font(fonts.sans).fontSize(10).fillColor(COLORS.ink).text(candLine, MARGIN_X, y, { lineBreak: false });
  y += 6 * MM;
  doc.moveTo(MARGIN_X, y).lineTo(MARGIN_X + 40 * MM, y).lineWidth(1.5 * MM).strokeColor(COLORS.pine).stroke();
  y += 7 * MM;

  y = drawResultBand(doc, fonts, result, y) + 7 * MM;
  y = drawTopicTable(doc, fonts, snapshot.topics, result, y) + 9 * MM;

  doc.moveTo(MARGIN_X, y).lineTo(PAGE_W - MARGIN_X, y).lineWidth(0.5).strokeColor(COLORS.hairline).stroke();
  y += 4 * MM;
  doc.font(fonts.monoMed).fontSize(7.5).fillColor(COLORS.muted).text('HOW TO READ THIS DOCUMENT', MARGIN_X, y, { lineBreak: false });
  y += 4.5 * MM;
  doc.font(fonts.sans).fontSize(8.5).fillColor(COLORS.muted).text(
    'Each question shows your answer and the correct answer. A question you left blank is marked Unanswered. This document contains the answer key. Do not share it.',
    MARGIN_X,
    y,
    { width: 150 * MM },
  );

  doc.addPage();
  drawHeader(doc, fonts, root, 'DETAILED REVIEW', true);
  y = HEADER_RESERVE;

  for (const question of snapshot.questions || []) {
    const h = drawQuestionBlock(doc, fonts, question, y, true);
    if (y > HEADER_RESERVE && y + h > BODY_BOTTOM) {
      doc.addPage();
      drawHeader(doc, fonts, root, 'DETAILED REVIEW', true);
      y = HEADER_RESERVE;
    }
    const drawn = drawQuestionBlock(doc, fonts, question, y, false);
    y += drawn;
  }

  if (y + 18 * MM > BODY_BOTTOM) {
    doc.addPage();
    drawHeader(doc, fonts, root, 'DETAILED REVIEW', true);
    y = HEADER_RESERVE;
  }
  const endY = y + 8 * MM;
  doc.moveTo(MARGIN_X, endY).lineTo(MARGIN_X + 20 * MM, endY).lineWidth(0.75).strokeColor(COLORS.ink).stroke();
  doc.font(fonts.mono).fontSize(8).fillColor(COLORS.muted).text(`End of review · ${reference}`, MARGIN_X, endY + 3 * MM, { lineBreak: false });
}

async function renderPdfBuffer(kind, snapshot, options = {}) {
  if (kind !== 'official' && kind !== 'review') {
    throw new Error(`Unknown PDF document kind: ${kind}`);
  }
  const root = options.root || path.resolve(__dirname, '..', '..');
  const fontsDir = options.fontsDir || path.join(root, 'assets', 'fonts');
  const reference = snapshot.reference;
  const courseCode = snapshot.exam?.courseCode || 'CHE 101';
  const paperTitle = snapshot.exam?.paperTitle || 'Mid-semester CBT';
  const courseSlug = courseCode.replace(/[^A-Za-z0-9]+/g, '').toUpperCase() || 'CHE101';
  const paperSlug = paperSlugFor(paperTitle);
  const meta = DOC_META[kind];

  const PDFDocument = await getPDFDocument();
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    bufferPages: true,
    info: {
      Title: meta.title.replace('{courseCode}', courseCode).replace('{paperTitle}', paperTitle),
      Author: 'CCF NIFES',
      Subject: meta.subject.replace('{reference}', reference),
      Keywords: meta.keywords.replace('{courseCode}', courseCode),
      Creator: 'CCF NIFES Examination System',
    },
  });

  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
  });

  const fonts = registerFonts(doc, fontsDir);
  const label = kind === 'official' ? 'OFFICIAL EXAMINATION RECORD' : 'DETAILED REVIEW';
  drawHeader(doc, fonts, root, label, kind === 'review');

  if (kind === 'official') renderOfficial(doc, fonts, snapshot);
  else renderReview(doc, fonts, root, snapshot);

  const generated = displayDatetime(snapshot.generatedAt);
  const pages = doc.bufferedPageRange().count;
  drawFooters(doc, fonts, reference, generated, kind === 'review');
  doc.end();

  const buffer = await done;
  const suffix = kind === 'official' ? 'official-record' : 'review';
  return {
    buffer,
    pages,
    bytes: buffer.length,
    filename: `${courseSlug}-${paperSlug}-${suffix}-${reference}.pdf`,
  };
}

module.exports = { renderPdfBuffer };
