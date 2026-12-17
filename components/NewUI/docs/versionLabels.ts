import type { DocVersion } from '@/services/docsService';

export function formatVersionTime(iso: string, now: Date = new Date()): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const mins = Math.round((now.getTime() - t.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const time = t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (t.toDateString() === now.toDateString()) return time;
  const sameYear = t.getFullYear() === now.getFullYear();
  return `${t.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })}, ${time}`;
}

export const editorLabel = (v: Pick<DocVersion, 'editedBy'>) => (v.editedBy === 'ai' ? 'AI edit' : 'You');
