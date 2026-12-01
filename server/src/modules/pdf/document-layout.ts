export type PageBox = { width: number; height: number };
export type TextLine = PageBox & {
  text: string; x: number; y: number; fontSize: number; baseline?: number; paragraphStart?: boolean;
};
export type PageText = PageBox & { lines: TextLine[] };
export type TextParagraph = { text: string; y: number; lineHeight: number };

// The low byte of a Symbol PUA glyph is its Adobe Symbol encoding.
const greekUpper = 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ';
const greekLower = 'αβχδεφγηιϕκλμνοπθρστυϖωξψζ';
const symbolMath: Record<number, string> = {
  0x22: '∀', 0x24: '∃', 0x27: '∋', 0x2a: '∗', 0x40: '≅', 0x5c: '∴', 0x5e: '⊥', 0x7e: '∼',
  0xa0: '€', 0xa1: 'ϒ', 0xa2: '′', 0xa3: '≤', 0xa4: '⁄', 0xa5: '∞', 0xa6: 'ƒ',
  0xab: '↔', 0xac: '←', 0xad: '↑', 0xae: '→', 0xaf: '↓',
  0xb0: '°', 0xb1: '±', 0xb2: '″', 0xb3: '≥', 0xb4: '×', 0xb5: '∝', 0xb6: '∂',
  0xb7: '•', 0xb8: '÷', 0xb9: '≠', 0xba: '≡', 0xbb: '≈', 0xbc: '…', 0xbf: '↵',
  0xc0: 'ℵ', 0xc1: 'ℑ', 0xc2: 'ℜ', 0xc3: '℘', 0xc4: '⊗', 0xc5: '⊕', 0xc6: '∅',
  0xc7: '∩', 0xc8: '∪', 0xc9: '⊃', 0xca: '⊇', 0xcb: '⊄', 0xcc: '⊂', 0xcd: '⊆', 0xce: '∈', 0xcf: '∉',
  0xd0: '∠', 0xd1: '∇', 0xd5: '∏', 0xd6: '√', 0xd7: '⋅', 0xd8: '¬', 0xd9: '∧', 0xda: '∨',
  0xdb: '⇔', 0xdc: '⇐', 0xdd: '⇑', 0xde: '⇒', 0xdf: '⇓', 0xe0: '◊', 0xe5: '∑', 0xf2: '∫',
};

function decodePrivateGlyph(glyph: string) {
  const code = glyph.charCodeAt(0) - 0xf000;
  if (code >= 0x41 && code <= 0x5a) return greekUpper[code - 0x41];
  if (code >= 0x61 && code <= 0x7a) return greekLower[code - 0x61];
  if (symbolMath[code]) return symbolMath[code];
  // These punctuation, digit and arithmetic slots coincide with ASCII (including = + -).
  if ((code >= 0x20 && code <= 0x3f) || [0x5b, 0x5d, 0x5f, 0x7b, 0x7c, 0x7d].includes(code)) {
    return String.fromCharCode(code);
  }
  return '';
}

function cleanLine(text: string) {
  return text.replace(/[\uE000-\uF8FF]/g, decodePrivateGlyph)
    .replace(/[^\u0009\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '').trim();
}

const pageNumber = /^(?:\d+|[-−–—]\d+[-−–—]|第\d+页)$/u;
const sectionStart = /^[一二三四五六七八九十百〇零]+\s*[、.．]/u;
const itemStart = /^(?:[（(]\s*(?:[\d０-９]+|[一二三四五六七八九十]+)\s*[)）]|[\d０-９]+\s*(?:、|[.．](?![\d０-９])))/u;
const sentenceEnd = /[。？！：；.!?:;][”’」』）)]*$/u;

function joinLines(left: string, right: string) {
  // Keep line-wrapped Latin words separate, without inserting spaces in Chinese or after a hyphen.
  const needsSpace = /[\p{Script=Latin}\d,.;:!?%)\]]$/u.test(left) && /^[\p{Script=Latin}\d(]/u.test(right);
  return left + (needsSpace ? ' ' : '') + right;
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  return values[Math.floor((values.length - 1) / 2)];
}

function lineStep(first: TextLine, second: TextLine) {
  if (first.baseline !== undefined && second.baseline !== undefined) return second.baseline - first.baseline;
  return second.y - first.y;
}

export function paragraphsFromLayout(page: PageText): TextParagraph[] {
  const lines = page.lines.map(line => ({ ...line, text: cleanLine(line.text) })).filter(line => {
    const center = line.y + line.height / 2;
    const edge = center <= page.height * 0.08 || center >= page.height * 0.92;
    return line.text && !(edge && pageNumber.test(line.text.normalize('NFKC').replace(/\s+/g, '')));
  }).sort((a, b) => a.y - b.y || a.x - b.x);
  if (!lines.length) return [];

  const em = median(lines.map(line => line.fontSize)) || 12;
  const steps = lines.slice(1).map((line, i) => lineStep(lines[i], line))
    .filter(step => step > 0.6 * em && step < 2.2 * em);
  const typicalStep = Math.min(median(steps) || 1.35 * em, 1.6 * em);
  // Even the longest line on a sparse exam page may be well short of its text margin.
  const rightEdge = lines.reduce((right, line) => Math.max(right, line.x + line.width), page.width * 0.75);
  const leftEdge = lines.reduce((left, line) => Math.min(left, line.x), page.width);
  const paragraphs: TextParagraph[] = [];
  for (const [index, line] of lines.entries()) {
    const previous = lines[index - 1];
    let start = !previous || line.paragraphStart || itemStart.test(line.text) || sectionStart.test(line.text);
    if (!start && previous) {
      const remaining = rightEdge - previous.x - previous.width;
      const short = remaining > Math.max(2 * em, (rightEdge - leftEdge) * 0.12);
      const indented = line.x - previous.x > 0.95 * em && !itemStart.test(previous.text);
      const heading = sectionStart.test(previous.text) && previous.width < page.width * 0.8;
      const fontChange = Math.max(previous.fontSize, line.fontSize) > 1.28 * Math.min(previous.fontSize, line.fontSize);
      start = lineStep(previous, line) > typicalStep * 1.4 || indented || heading || fontChange ||
        (short && sentenceEnd.test(previous.text));
    }
    if (start) paragraphs.push({ text: line.text, y: line.y, lineHeight: line.height });
    else {
      const paragraph = paragraphs[paragraphs.length - 1];
      paragraph.text = joinLines(paragraph.text, line.text);
    }
  }
  return paragraphs;
}

// Some OCR providers only return plain text. Keep their blank lines and reconstruct wrapped list items.
export function paragraphsFromText(text: string, pageHeight: number): TextParagraph[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map(cleanLine);
  const paragraphs: TextParagraph[] = [];
  const longest = lines.reduce((max, line) => Math.max(max, line.length), 0);
  let previous = '';
  for (const [index, line] of lines.entries()) {
    if (line) {
      if (!previous || sectionStart.test(line) || itemStart.test(line) || sectionStart.test(previous) ||
          (sentenceEnd.test(previous) && previous.length < longest * 0.85)) {
        paragraphs.push({ text: line, y: pageHeight * index / lines.length, lineHeight: 0 });
      } else {
        const last = paragraphs[paragraphs.length - 1];
        last.text = joinLines(last.text, line);
      }
    }
    previous = line;
  }
  return paragraphs;
}
