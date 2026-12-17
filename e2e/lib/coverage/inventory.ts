import { readFileSync } from 'node:fs';
import { DEPTHS, type Depth, type Inventory } from './types.ts';

export function loadInventory(file: string): Inventory {
  return JSON.parse(readFileSync(file, 'utf8')) as Inventory;
}

/** "chat.stop@flow" -> { id, depth }. A missing or unknown depth is kept as null so the check can name it. */
export function parseFeatureAnnotation(raw: string): { id: string; depth: Depth | null; raw: string } {
  const [id, depth] = raw.trim().split('@');
  return { id, depth: (DEPTHS as string[]).includes(depth) ? (depth as Depth) : null, raw };
}

const ID_RE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;

/** Structural problems with the inventory file itself. */
export function validateInventory(inv: Inventory): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const f of inv.features ?? []) {
    if (!f.id || !ID_RE.test(f.id)) problems.push(`feature id "${f.id}" must look like "area.thing" (lower case, digits and hyphens)`);
    if (seen.has(f.id)) problems.push(`feature id "${f.id}" appears twice`);
    seen.add(f.id);
    if (!f.name?.trim()) problems.push(`feature "${f.id}" has no name`);
    if (!inv.categories?.includes(f.category)) problems.push(`feature "${f.id}" has category "${f.category}", which is not in "categories"`);
    if (f.exempt !== undefined && !f.exempt.trim()) problems.push(`feature "${f.id}" is exempt without a reason`);
    for (const r of f.routes ?? []) if (!/^[a-z0-9-]+:\/[A-Za-z0-9_-]+$/.test(r)) problems.push(`feature "${f.id}": route "${r}" must look like "service:/segment"`);
  }
  return problems;
}
