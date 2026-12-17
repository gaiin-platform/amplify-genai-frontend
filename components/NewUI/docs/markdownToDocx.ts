import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

import { BULLET_NUM_ID, buildDocx, documentXml, LIST_INDENT, MAX_LEVEL, TEXT_WIDTH, type OrderedList } from './blankDocx';
import { escapeXml as esc } from './ooxml';

type MdNode = {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  url?: string;
  alt?: string | null;
  lang?: string | null;
  align?: (string | null)[] | null;
  children?: MdNode[];
};

interface RunFormat {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: boolean;
}

interface Ctx {
  links: string[];
  orderedLists: OrderedList[];
}

function run(text: string, fmt: RunFormat): string {
  if (!text) return '';
  const props = [
    fmt.code ? '<w:rStyle w:val="CodeChar"/>' : fmt.link ? '<w:rStyle w:val="Hyperlink"/>' : '',
    fmt.bold ? '<w:b/><w:bCs/>' : '',
    fmt.italic ? '<w:i/><w:iCs/>' : '',
    fmt.strike ? '<w:strike/>' : '',
  ].join('');
  const rPr = props ? `<w:rPr>${props}</w:rPr>` : '';
  return `<w:r>${rPr}<w:t xml:space="preserve">${esc(text.replace(/\s*\n\s*/g, ' '))}</w:t></w:r>`;
}

function inlines(nodes: MdNode[] | undefined, fmt: RunFormat, ctx: Ctx): string {
  return (nodes ?? []).map((n) => inline(n, fmt, ctx)).join('');
}

function inline(node: MdNode, fmt: RunFormat, ctx: Ctx): string {
  switch (node.type) {
    case 'text':
      return run(node.value ?? '', fmt);
    case 'strong':
      return inlines(node.children, { ...fmt, bold: true }, ctx);
    case 'emphasis':
      return inlines(node.children, { ...fmt, italic: true }, ctx);
    case 'delete':
      return inlines(node.children, { ...fmt, strike: true }, ctx);
    case 'inlineCode':
      return run(node.value ?? '', { ...fmt, code: true });
    case 'break':
      return '<w:r><w:br/></w:r>';
    case 'link': {
      const url = node.url ?? '';
      const inner = inlines(node.children, { ...fmt, link: true }, ctx);
      if (!/^(https?:|mailto:)/i.test(url)) return inner;
      ctx.links.push(url);
      return `<w:hyperlink r:id="rId${ctx.links.length + 1}" w:history="1">${inner}</w:hyperlink>`;
    }
    case 'image':
      return node.alt ? run(`[${node.alt}]`, { ...fmt, italic: true }) : '';
    case 'html':
      return run((node.value ?? '').replace(/<br\s*\/?>/gi, ' '), fmt);
    case 'footnoteReference':
      return '';
    default:
      if (node.children) return inlines(node.children, fmt, ctx);
      return node.value ? run(node.value, fmt) : '';
  }
}

interface BlockState {
  quote?: boolean;
  numbering?: { numId: number; level: number };
  listIndent?: number;
}

function paragraph(content: string, state: BlockState, style?: string, extraPPr = ''): string {
  const pStyle = style ?? (state.quote ? 'Quote' : state.numbering ? 'ListParagraph' : undefined);
  const parts = [
    pStyle ? `<w:pStyle w:val="${pStyle}"/>` : '',
    state.numbering ? `<w:numPr><w:ilvl w:val="${state.numbering.level}"/><w:numId w:val="${state.numbering.numId}"/></w:numPr>` : '',
    !state.numbering && state.listIndent ? `<w:ind w:left="${state.listIndent}"/>` : '',
    extraPPr,
  ].join('');
  return `<w:p>${parts ? `<w:pPr>${parts}</w:pPr>` : ''}${content}</w:p>`;
}

function blocks(nodes: MdNode[] | undefined, state: BlockState, ctx: Ctx, level: number): string {
  return (nodes ?? []).map((n) => block(n, state, ctx, level)).join('');
}

function block(node: MdNode, state: BlockState, ctx: Ctx, level: number): string {
  switch (node.type) {
    case 'heading': {
      const depth = Math.min(Math.max(node.depth ?? 1, 1), 6);
      return paragraph(inlines(node.children, {}, ctx), {}, `Heading${depth}`);
    }
    case 'paragraph':
      return paragraph(inlines(node.children, {}, ctx), state);
    case 'blockquote':
      return blocks(node.children, { ...state, quote: true, numbering: undefined }, ctx, level);
    case 'list':
      return list(node, state, ctx, level);
    case 'code': {
      const lines = (node.value ?? '').split('\n');
      return lines
        .map((line, i) =>
          paragraph(run(line || ' ', {}), { listIndent: state.listIndent }, 'Code',
            i === lines.length - 1 ? '<w:spacing w:after="160"/>' : ''),
        )
        .join('');
    }
    case 'table':
      return table(node, ctx);
    case 'thematicBreak':
      return paragraph('', {}, undefined,
        '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>');
    case 'html': {
      const text = (node.value ?? '').replace(/<[^>]+>/g, '').trim();
      return text ? paragraph(run(text, {}), state) : '';
    }
    case 'math':
      return paragraph(run(node.value ?? '', { code: true }), state);
    case 'definition':
    case 'footnoteDefinition':
    case 'yaml':
      return '';
    default:
      if (node.children) return blocks(node.children, state, ctx, level);
      return node.value ? paragraph(run(node.value, {}), state) : '';
  }
}

function list(node: MdNode, state: BlockState, ctx: Ctx, parentLevel: number): string {
  const level = Math.min(parentLevel + 1, MAX_LEVEL);
  let numId = BULLET_NUM_ID;
  if (node.ordered) {
    numId = BULLET_NUM_ID + 1 + ctx.orderedLists.length;
    ctx.orderedLists.push({ numId, start: node.start ?? 1 });
  }
  const textIndent = LIST_INDENT * (level + 1);
  return (node.children ?? [])
    .map((item) => {
      const children = item.children ?? [];
      const box = item.checked === true ? '☒ ' : item.checked === false ? '☐ ' : '';
      let first = true;
      return children
        .map((child) => {
          if (child.type === 'list') return list(child, state, ctx, level);
          const childState: BlockState = first
            ? { quote: state.quote, numbering: { numId, level } }
            : { quote: state.quote, listIndent: textIndent };
          if (first && box && child.type === 'paragraph') {
            child = { ...child, children: [{ type: 'text', value: box }, ...(child.children ?? [])] };
          }
          first = false;
          return block(child, childState, ctx, level);
        })
        .join('') || paragraph('', { numbering: { numId, level } });
    })
    .join('');
}

function table(node: MdNode, ctx: Ctx): string {
  const rows = node.children ?? [];
  const cols = Math.max(1, ...rows.map((r) => (r.children ?? []).length));
  const colWidth = Math.floor(TEXT_WIDTH / cols);
  const align = node.align ?? [];
  const jc = (i: number) => {
    const a = align[i];
    return a === 'center' ? 'center' : a === 'right' ? 'right' : null;
  };
  const grid = `<w:tblGrid>${Array.from({ length: cols }, () => `<w:gridCol w:w="${colWidth}"/>`).join('')}</w:tblGrid>`;
  const body = rows
    .map((row, r) => {
      const cells = row.children ?? [];
      const tcs = Array.from({ length: cols }, (_, c) => {
        const cell = cells[c];
        const content = cell ? inlines(cell.children, r === 0 ? { bold: true } : {}, ctx) : '';
        const a = jc(c);
        const pPr = `<w:pPr><w:spacing w:after="0"/>${a ? `<w:jc w:val="${a}"/>` : ''}</w:pPr>`;
        const shade = r === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>' : '';
        return `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/>${shade}</w:tcPr><w:p>${pPr}${content}</w:p></w:tc>`;
      }).join('');
      const trPr = r === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
      return `<w:tr>${trPr}${tcs}</w:tr>`;
    })
    .join('');
  const tblPr = `<w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${colWidth * cols}" w:type="dxa"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>`;
  return `<w:tbl>${tblPr}${grid}${body}</w:tbl><w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>`;
}

export function markdownToDocumentXml(markdown: string): { xml: string; links: string[]; orderedLists: OrderedList[] } {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown ?? '') as unknown as MdNode;
  const ctx: Ctx = { links: [], orderedLists: [] };
  return { xml: documentXml(blocks(tree.children, {}, ctx, -1)), links: ctx.links, orderedLists: ctx.orderedLists };
}

export async function markdownToDocxBytes(markdown: string): Promise<Uint8Array> {
  return buildDocx(markdownToDocumentXml(markdown));
}
