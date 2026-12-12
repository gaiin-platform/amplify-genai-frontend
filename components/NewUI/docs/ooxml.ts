const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[e];
  });
}

export const escapeXml = (s: string): string =>
  s
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function allMatches(text: string, re: RegExp): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  let m;
  while ((m = re.exec(text))) out.push(m);
  return out;
}

export function docxParagraphText(paragraphXml: string): string {
  const xml = paragraphXml.replace(/<w:delText\b[\s\S]*?<\/w:delText>/g, '');
  let text = '';
  for (const t of allMatches(xml, /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g)) {
    if (t[0].startsWith('<w:tab')) text += '\t';
    else if (t[0].startsWith('<w:br')) text += ' ';
    else text += decodeXml(t[1] ?? '');
  }
  return text;
}

export interface DocxRun {
  text: string;
  bold: boolean;
  italic: boolean;
}

const switchedOn = (rPr: string, tag: string) => {
  const m = new RegExp(`<w:${tag}(?:\\s+w:val="([^"]*)")?\\s*/>`).exec(rPr);
  return !!m && !/^(0|false|off)$/i.test(m[1] ?? '');
};

export function docxParagraphRuns(paragraphXml: string): DocxRun[] {
  const runs: DocxRun[] = [];
  for (const [, body] of allMatches(paragraphXml, /<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g)) {
    const text = docxParagraphText(body);
    if (!text) continue;
    const rPr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(body)?.[1] ?? '';
    const run = { text, bold: switchedOn(rPr, 'b'), italic: switchedOn(rPr, 'i') };
    const last = runs[runs.length - 1];
    if (last && last.bold === run.bold && last.italic === run.italic) last.text += text;
    else runs.push(run);
  }
  return runs;
}

export function runsToMarkdown(runs: readonly DocxRun[]): string {
  return runs
    .map(({ text, bold, italic }) => {
      if ((!bold && !italic) || !text.trim()) return text;
      const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
      const mark = bold && italic ? '***' : bold ? '**' : '*';
      return `${lead}${mark}${core}${mark}${trail}`;
    })
    .join('');
}

export type DocxBlock = { table: string[][] } | { paragraph: string; style: string };

export function docxBlocks(documentXml: string): DocxBlock[] {
  const body = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(documentXml)?.[1] ?? documentXml;
  return allMatches(body, /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/w:p>)/g).map(([xml]): DocxBlock => {
    if (!xml.startsWith('<w:tbl')) return { paragraph: xml, style: /<w:pStyle w:val="([^"]+)"/.exec(xml)?.[1] ?? '' };
    const cellText = (tc: string) => allMatches(tc, /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g).map((p) => docxParagraphText(p[1])).join(' ');
    return { table: allMatches(xml, /<w:tr\b[\s\S]*?<\/w:tr>/g).map((tr) => allMatches(tr[0], /<w:tc\b[\s\S]*?<\/w:tc>/g).map((tc) => cellText(tc[0]))) };
  });
}
