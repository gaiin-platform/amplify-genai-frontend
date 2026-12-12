import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

import { useRemeasure } from '../editorShared';
import { parseCellRef } from './xlsxRead';

export interface OverlayValue {
  text: string;
  align: 'left' | 'right' | 'center';
}

interface Props {
  rootRef: RefObject<HTMLElement | null>;
  values: Map<string, OverlayValue>;
  highlights: string[];
  editingCell: string | null;
  zoom: number;
}

interface Box {
  ref: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fill: string;
}

interface Layout {
  clip: { left: number; top: number; width: number; height: number } | null;
  values: Box[];
  highlights: Box[];
}

const EMPTY: Layout = { clip: null, values: [], highlights: [] };
const FONT_PX = 14.67;

export default function SheetOverlay({ rootRef, values, highlights, editingCell, zoom }: Props) {
  const [layout, setLayout] = useState<Layout>(EMPTY);
  const inputs = useRef({ values, highlights, editingCell });
  inputs.current = { values, highlights, editingCell };

  const measure = () => {
    const root = rootRef.current;
    const scroller = root?.querySelector<HTMLElement>('.xlsx-scroller');
    const colHeads = root?.querySelector<HTMLElement>('.xlsx-column-heads');
    const rowHeads = root?.querySelector<HTMLElement>('.xlsx-row-heads');
    hideStaleNotice(root);
    if (!root || !scroller) return setLayout(EMPTY);
    const { values, highlights, editingCell } = inputs.current;
    if (!values.size && !highlights.length) return setLayout(EMPTY);

    const base = root.getBoundingClientRect();
    const sr = scroller.getBoundingClientRect();
    const left = rowHeads ? rowHeads.getBoundingClientRect().right : sr.left;
    const top = colHeads ? colHeads.getBoundingClientRect().bottom : sr.top;
    const right = sr.left + scroller.clientWidth;
    const bottom = sr.top + scroller.clientHeight;
    const clip = { left: left - base.left, top: top - base.top, width: right - left, height: bottom - top };
    if (clip.width <= 0 || clip.height <= 0) return setLayout(EMPTY);

    const canvas = root.querySelector<HTMLCanvasElement>('.xlsx-canvas canvas, .xlsx-scroller canvas');
    const fillAt = sampler(canvas);
    const box = (ref: string, withFill: boolean): Box | null => {
      const pos = parseCellRef(ref);
      if (!pos) return null;
      const ch = colHeads?.querySelector<HTMLElement>(`.xlsx-head[data-col="${pos.col}"]`);
      const rh = rowHeads?.querySelector<HTMLElement>(`.xlsx-head[data-row="${pos.row}"]`);
      if (!ch || !rh) return null;
      const c = ch.getBoundingClientRect();
      const r = rh.getBoundingClientRect();
      const b = { left: c.left - left, top: r.top - top, width: c.width, height: r.height };
      return { ref, ...b, fill: withFill ? fillAt(c.left + 2, r.top + 2) : '' };
    };

    const valueBoxes: Box[] = [];
    values.forEach((_, ref) => {
      if (ref === editingCell) return;
      const b = box(ref, true);
      if (b) valueBoxes.push(b);
    });
    const highlightBoxes = highlights.map((ref) => box(ref, false)).filter((b): b is Box => !!b);
    setLayout({ clip, values: valueBoxes, highlights: highlightBoxes });
  };

  const schedule = useRemeasure(rootRef, measure, { attributes: ['style', 'data-col', 'data-row'], childList: true, windowResize: true });

  useLayoutEffect(schedule, [values, highlights, editingCell, zoom]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!layout.clip) return null;
  return (
    <div
      aria-hidden="true"
      style={{ position: 'absolute', ...layout.clip, overflow: 'hidden', pointerEvents: 'none', zIndex: 5 }}
    >
      {layout.values.map((b) => {
        const v = values.get(b.ref);
        if (!v) return null;
        return (
          <div
            key={`v-${b.ref}`}
            data-computed-cell={b.ref}
            style={{
              position: 'absolute',
              left: b.left + 1,
              top: b.top + 1,
              width: Math.max(0, b.width - 2),
              height: Math.max(0, b.height - 2),
              background: b.fill || '#ffffff',
              color: '#000000',
              font: `${FONT_PX * zoom}px Carlito, Calibri, 'Segoe UI', sans-serif`,
              lineHeight: `${Math.max(0, b.height - 2)}px`,
              textAlign: v.align,
              padding: `0 ${2 * zoom}px`,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              boxSizing: 'border-box',
            }}
          >
            {v.text}
          </div>
        );
      })}
      {layout.highlights.map((b) => (
        <div
          key={`h-${b.ref}`}
          data-suggested-cell={b.ref}
          style={{
            position: 'absolute',
            left: b.left,
            top: b.top,
            width: b.width,
            height: b.height,
            background: 'rgba(245, 158, 11, 0.18)',
            border: '2px solid #f59e0b',
            boxSizing: 'border-box',
          }}
        />
      ))}
    </div>
  );
}

function sampler(canvas: HTMLCanvasElement | null): (x: number, y: number) => string {
  const ctx = canvas?.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings);
  if (!canvas || !ctx) return () => '';
  const rect = canvas.getBoundingClientRect();
  const sx = canvas.width / (rect.width || 1);
  const sy = canvas.height / (rect.height || 1);
  return (x, y) => {
    try {
      const d = ctx.getImageData(Math.floor((x - rect.left) * sx), Math.floor((y - rect.top) * sy), 1, 1).data;
      return d[3] < 10 ? '' : `rgb(${d[0]}, ${d[1]}, ${d[2]})`;
    } catch {
      return '';
    }
  };
}

function hideStaleNotice(root: HTMLElement | null | undefined) {
  root?.querySelectorAll<HTMLElement>('.xlsx-status-strip .xlsx-notice').forEach((n) => {
    if (/recalculat/i.test(n.textContent ?? '') && n.style.display !== 'none') n.style.display = 'none';
  });
}
