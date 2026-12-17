import { useEffect, useRef, useState, type RefObject } from 'react';

import { useRemeasure } from '../editorShared';
import { readSlideAt, type AutomationLike, type SlideEdit } from './slideEdits';

interface Props {
  rootRef: RefObject<HTMLElement | null>;
  edits: SlideEdit[];
  automation: () => AutomationLike | null;
  slideInfo: () => { currentSlide: number; slideWidth: number; slideHeight: number } | null;
  tick: number;
}

interface Box {
  key: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

const EMU_PER_POINT = 12700;

export default function SlideHighlights({ rootRef, edits, automation, slideInfo, tick }: Props) {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const targets = useRef<{ slideW: number; marks: { key: string; left: number; top: number; width: number; height: number }[] }>({
    slideW: 0,
    marks: [],
  });

  const place = () => {
    const root = rootRef.current;
    const stage = root?.querySelector<HTMLElement>('.pptx-surface__stage');
    const { slideW, marks } = targets.current;
    if (!root || !stage || !slideW || !marks.length) return setBoxes([]);
    const base = root.getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    const scale = s.width / slideW;
    setBoxes(
      marks.map((m) => ({
        key: m.key,
        left: s.left - base.left + m.left * scale,
        top: s.top - base.top + m.top * scale,
        width: m.width * scale,
        height: m.height * scale,
      })),
    );
  };
  const schedule = useRemeasure(rootRef, place, { attributes: ['style', 'transform', 'width', 'height'] });

  useEffect(() => {
    const host = automation();
    const info = host ? slideInfo() : null;
    const editorSnapshot = info && { index: info.currentSlide, slideW: info.slideWidth / EMU_PER_POINT, slideH: info.slideHeight / EMU_PER_POINT };
    if (!host || !edits.length || !editorSnapshot) {
      targets.current = { slideW: 0, marks: [] };
      schedule();
      return;
    }
    const timer = setTimeout(() => {
      const slide = readSlideAt(host, editorSnapshot.index);
      const marks: typeof targets.current.marks = [];
      if (slide) {
        edits.forEach((e, i) => {
          if (e.op === 'deleteSlide' && e.slide === slide.id) {
            marks.push({ key: `d${i}`, left: 0, top: 0, width: editorSnapshot.slideW, height: editorSnapshot.slideH });
          } else if ((e.op === 'text' || e.op === 'cell') && e.slide === slide.id) {
            const shape = slide.shapes.find((s) => s.id === e.shape);
            if (shape) marks.push({ key: `s${i}`, ...shape.box });
          }
        });
      }
      targets.current = { slideW: editorSnapshot.slideW, marks };
      schedule();
    }, 150);
    return () => clearTimeout(timer);
  }, [edits, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!boxes.length) return null;
  const clip = clipRect(rootRef.current);
  return (
    <div aria-hidden="true" style={{ position: 'absolute', ...clip, overflow: 'hidden', pointerEvents: 'none', zIndex: 5 }}>
      {boxes.map((b) => (
        <div
          key={b.key}
          data-suggested-shape={b.key}
          style={{
            position: 'absolute',
            left: b.left - clip.left - 3,
            top: b.top - clip.top - 3,
            width: b.width + 6,
            height: b.height + 6,
            background: 'rgba(245, 158, 11, 0.12)',
            border: '2px solid #f59e0b',
            borderRadius: 3,
            boxSizing: 'border-box',
          }}
        />
      ))}
    </div>
  );
}

function clipRect(root: HTMLElement | null): { left: number; top: number; width: number; height: number } {
  const canvas = root?.querySelector<HTMLElement>('.pptx-canvas');
  if (!root || !canvas) return { left: 0, top: 0, width: 0, height: 0 };
  const base = root.getBoundingClientRect();
  const c = canvas.getBoundingClientRect();
  return { left: c.left - base.left, top: c.top - base.top, width: c.width, height: c.height };
}
