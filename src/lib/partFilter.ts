import type { FlattenedPath, SvgItem } from "../types";

/** Groups whose id matches this are reference geometry (e.g. a board outline), not meant to be cut,
 *  so they start out excluded the first time an item's geometry is flattened. */
export const AUTO_EXCLUDE_GROUP_RE = /do[-_ ]?not[-_ ]?cut|reference/i;

export interface PartInfo {
  idx: number;
  label: string;
  group: string;
  color: string;
  pathCount: number;
  /** False if the part itself is excluded or its colour is switched off. */
  included: boolean;
  /** True if the part is individually excluded (as opposed to only being hidden by its colour). */
  excluded: boolean;
}

export interface ColorInfo {
  color: string;
  pathCount: number;
  enabled: boolean;
}

export function isPartExcluded(item: Pick<SvgItem, "excludedParts">, partIdx: number): boolean {
  return item.excludedParts?.includes(partIdx) ?? false;
}

export function isColorDisabled(item: Pick<SvgItem, "disabledColors">, color: string): boolean {
  return item.disabledColors?.includes(color) ?? false;
}

/** True if this path is part of the cut: neither its element nor its colour has been switched off. */
export function isPathIncluded(item: Pick<SvgItem, "excludedParts" | "disabledColors" | "soloParts">, path: FlattenedPath): boolean {
  if (item.soloParts?.length && !item.soloParts.includes(path.partIdx)) return false;
  return !isPartExcluded(item, path.partIdx) && !isColorDisabled(item, path.color);
}

/** The custom group whose members are exactly the given selection, if there is one. */
export function matchingGroup(item: Pick<SvgItem, "partGroups">, selection: number[]) {
  const sel = new Set(selection);
  return (item.partGroups ?? []).find((g) => g.parts.length === sel.size && g.parts.every((p) => sel.has(p)));
}

export function includedPaths(item: SvgItem): FlattenedPath[] {
  return item.paths ? item.paths.filter((p) => isPathIncluded(item, p)) : [];
}

/** One entry per source element, in document order. */
export function listParts(item: SvgItem): PartInfo[] {
  const byIdx = new Map<number, PartInfo>();
  for (const p of item.paths ?? []) {
    const existing = byIdx.get(p.partIdx);
    if (existing) {
      existing.pathCount++;
      continue;
    }
    const excluded = isPartExcluded(item, p.partIdx);
    byIdx.set(p.partIdx, {
      idx: p.partIdx,
      label: p.partLabel,
      group: p.partGroup,
      color: p.color,
      pathCount: 1,
      excluded,
      included: isPathIncluded(item, p),
    });
  }
  return [...byIdx.values()].sort((a, b) => a.idx - b.idx);
}

/** One entry per distinct colour, most paths first. */
export function listColors(item: SvgItem): ColorInfo[] {
  const counts = new Map<string, number>();
  for (const p of item.paths ?? []) counts.set(p.color, (counts.get(p.color) ?? 0) + 1);
  return [...counts.entries()]
    .map(([color, pathCount]) => ({ color, pathCount, enabled: !isColorDisabled(item, color) }))
    .sort((a, b) => b.pathCount - a.pathCount);
}

/** Element indices that are not part of the cut, for dimming them on the canvas. */
export function skippedPartIdxs(item: SvgItem): number[] {
  const out = new Set<number>();
  for (const p of item.paths ?? []) if (!isPathIncluded(item, p)) out.add(p.partIdx);
  return [...out];
}

/** Elements the user removed: hidden on the canvas, as opposed to merely dimmed by a colour filter. */
export function removedPartIdxs(item: SvgItem): number[] {
  return item.excludedParts ?? [];
}

/** Elements left out of the cut only because their colour is switched off. */
export function dimmedPartIdxs(item: SvgItem): number[] {
  const removed = new Set(removedPartIdxs(item));
  return skippedPartIdxs(item).filter((idx) => !removed.has(idx));
}

/** Widens a set of clicked elements to every member of any custom group they belong to. */
export function expandToGroups(item: Pick<SvgItem, "partGroups">, idxs: number[]): number[] {
  const out = new Set(idxs);
  for (const g of item.partGroups ?? []) {
    if (g.parts.some((p) => out.has(p))) for (const p of g.parts) out.add(p);
  }
  return [...out];
}
