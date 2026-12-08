import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { EditorTool, FlattenedPath, FrameSettings, ItemTransform, SizeLimit, SvgItem } from "../types";
import { flattenSvgGeometry, parseSvgDocSize, parseSvgMetadata } from "../lib/svgFlatten";
import { defaultTransform, itemCenter, itemWorldBBox, localToWorld } from "../lib/geometryTransform";
import { AUTO_EXCLUDE_GROUP_RE, listColors, includedPaths } from "../lib/partFilter";

// In-flight flatten promises, kept outside the reactive store (purely a de-dupe cache, never
// rendered) so multiple callers (e.g. clicking "Generate G-code" while a background flatten is
// still running) can all await the same work instead of triggering it twice.
const pendingFlattens = new Map<string, Promise<void>>();

interface MeasurePoints {
  a: { x: number; y: number } | null;
  b: { x: number; y: number } | null;
}

interface ViewState {
  pixelsPerMm: number;
  panX: number;
  panY: number;
}

interface DesignState {
  frame: FrameSettings;
  /** Largest size any item may be placed at; items are scaled down to fit it. */
  sizeLimit: SizeLimit;
  items: SvgItem[];
  selectedId: string | null;
  tool: EditorTool;
  view: ViewState;
  measure: MeasurePoints;
  /** True while an SVG import is being parsed/sampled (see lib/svgFlatten.ts). */
  importing: boolean;

  setFrame: (frame: Partial<FrameSettings>) => void;
  setSizeLimit: (limit: Partial<SizeLimit>) => void;
  setTool: (tool: EditorTool) => void;
  setView: (view: Partial<ViewState>) => void;

  importSvgFile: (file: File) => Promise<string>;
  /** Resolves once the item's cut/draw geometry has been flattened in the background (see
   *  lib/svgFlatten.ts). Safe to call any number of times / concurrently for the same item. */
  ensureItemGeometry: (id: string) => Promise<void>;
  removeItem: (id: string) => void;
  selectItem: (id: string | null) => void;
  updateTransform: (id: string, transform: Partial<SvgItem["transform"]>) => void;
  /** Scales the item down (about its centre) until it fits the size limit. No-op if it already does. */
  fitItemToLimit: (id: string) => void;
  setItemVisible: (id: string, visible: boolean) => void;
  setItemLocked: (id: string, locked: boolean) => void;
  reorderItem: (id: string, direction: "up" | "down") => void;
  renameItem: (id: string, name: string) => void;

  /** Excludes (or re-includes) source elements, identified by FlattenedPath.partIdx, from the cut. */
  setPartsExcluded: (id: string, partIdxs: number[], excluded: boolean) => void;
  /** Turns cutting of one colour (#rrggbb) on or off. */
  setColorEnabled: (id: string, color: string, enabled: boolean) => void;
  /** Cuts only this colour, switching every other colour off. */
  soloColor: (id: string, color: string) => void;
  /** Re-includes every excluded part and switches every colour back on. */
  resetCutFilters: (id: string) => void;

  setMeasurePoint: (which: "a" | "b", point: { x: number; y: number } | null) => void;
  clearMeasure: () => void;
}

const DEFAULT_FRAME: FrameSettings = { widthMm: 640, heightMm: 300 };

function centerTransformFor(item: Pick<SvgItem, "naturalWidthMm" | "naturalHeightMm">, frame: FrameSettings) {
  const t = defaultTransform();
  t.x = Math.max(0, (frame.widthMm - item.naturalWidthMm) / 2);
  t.y = Math.max(0, (frame.heightMm - item.naturalHeightMm) / 2);
  return t;
}

/**
 * If the item (axis-aligned, after rotation) is larger than the limit, returns the transform scaled
 * down uniformly about the item's centre until it fits; otherwise returns it unchanged.
 */
function limitTransform(item: SvgItem, next: ItemTransform, limit: SizeLimit): ItemTransform {
  if (!limit.enabled || limit.widthMm <= 0 || limit.heightMm <= 0) return next;
  const candidate: SvgItem = { ...item, transform: next };
  const box = itemWorldBBox(candidate);
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  const factor = Math.min(1, limit.widthMm / w, limit.heightMm / h);
  if (factor >= 1 - 1e-9) return next;

  const before = itemCenter(candidate);
  const scaled: ItemTransform = { ...next, scaleX: next.scaleX * factor, scaleY: next.scaleY * factor };
  const after = itemCenter({ ...item, transform: scaled });
  return { ...scaled, x: scaled.x + before.x - after.x, y: scaled.y + before.y - after.y };
}

/**
 * Crops the item's box down to the geometry that is actually cut (excluded parts and switched-off
 * colours don't count). The paths, the native SVG's viewBox and the transform are all re-based
 * together, and the transform is compensated so the artwork stays exactly where it was on screen.
 * Returns the item unchanged if it is already tight or nothing is included.
 */
function tightenToIncluded(item: SvgItem): SvgItem {
  const kept = includedPaths(item);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of kept) {
    for (const [x, y] of p.points) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX) || !item.paths) return item;

  const oldW = item.naturalWidthMm;
  const oldH = item.naturalHeightMm;
  const naturalWidthMm = Math.max(maxX - minX, 0.01);
  const naturalHeightMm = Math.max(maxY - minY, 0.01);
  const eps = 0.001;
  if (Math.abs(minX) < eps && Math.abs(minY) < eps && Math.abs(naturalWidthMm - oldW) < eps && Math.abs(naturalHeightMm - oldH) < eps) {
    return item;
  }

  // The SVG's declared canvas (width/height/viewBox) often includes extra margin beyond the actual
  // artwork - cropping the item's bounding box to the cut content keeps the box the user drags and
  // resizes on the design canvas identical to what gets cut. The native SVG's viewBox is re-cropped
  // to the same region so both stay in sync.
  const vb = item.viewBox;
  const mmPerUnitX = vb.w > 0 ? oldW / vb.w : 1;
  const mmPerUnitY = vb.h > 0 ? oldH / vb.h : 1;
  const viewBox = {
    x: minX / mmPerUnitX + vb.x,
    y: (oldH - maxY) / mmPerUnitY + vb.y,
    w: naturalWidthMm / mmPerUnitX,
    h: naturalHeightMm / mmPerUnitY,
  };
  const paths: FlattenedPath[] = item.paths.map((p) => ({
    ...p,
    points: p.points.map(([x, y]) => [x - minX, y - minY] as [number, number]),
  }));

  // Old and new transforms share the same linear part (rotation x scale), so matching where one
  // point lands in world space - the new local origin - matches everything, at any rotation.
  const anchor = localToWorld(item, minX, minY);
  const resized: SvgItem = {
    ...item,
    naturalWidthMm,
    naturalHeightMm,
    viewBox,
    paths,
    transform: { ...item.transform, x: 0, y: 0 },
  };
  const origin = localToWorld(resized, 0, 0);
  return { ...resized, transform: { ...item.transform, x: anchor.x - origin.x, y: anchor.y - origin.y } };
}

/** Moves the item to the middle of the frame, ignoring rotation (used right after import). */
function centerOnFrame(item: SvgItem, frame: FrameSettings): SvgItem {
  const w = item.naturalWidthMm * item.transform.scaleX;
  const h = item.naturalHeightMm * item.transform.scaleY;
  return {
    ...item,
    transform: { ...item.transform, x: (frame.widthMm - w) / 2, y: (frame.heightMm - h) / 2 },
  };
}

/** Applies fn to one item by id. A hoisted function so the store's actions can use it; it only runs
 *  after useDesignStore exists. */
function mapItem(id: string, fn: (item: SvgItem) => SvgItem) {
  useDesignStore.setState((s) => ({ items: s.items.map((i) => (i.id === id ? fn(i) : i)) }));
}

export const useDesignStore = create<DesignState>()(
  persist(
    (set, get) => ({
      frame: DEFAULT_FRAME,
      sizeLimit: { enabled: true, widthMm: DEFAULT_FRAME.widthMm, heightMm: DEFAULT_FRAME.heightMm },
      items: [],
      selectedId: null,
      tool: "select",
      view: { pixelsPerMm: 2.2, panX: 40, panY: 40 },
      measure: { a: null, b: null },
      importing: false,

      setFrame: (frame) => set((s) => ({ frame: { ...s.frame, ...frame } })),
      setSizeLimit: (limit) => set((s) => ({ sizeLimit: { ...s.sizeLimit, ...limit } })),
      setTool: (tool) => set({ tool, measure: { a: null, b: null } }),
      setView: (view) => set((s) => ({ view: { ...s.view, ...view } })),

      importSvgFile: async (file: File) => {
        set({ importing: true });
        try {
          const id = crypto.randomUUID();
          const text = await file.text();
          // Fast, synchronous metadata-only parse (size/viewBox/markup) - no geometry sampling, so
          // this is effectively instant even for very complex files. The item is draggable/resizable
          // immediately, rendered as the real native SVG; actual cut/draw geometry is flattened
          // separately in the background (kicked off below) without blocking the import at all.
          const meta = parseSvgMetadata(text, id);

          const item: SvgItem = {
            id,
            name: file.name.replace(/\.svg$/i, ""),
            naturalWidthMm: meta.naturalWidthMm,
            naturalHeightMm: meta.naturalHeightMm,
            transform: centerTransformFor(meta, get().frame),
            viewBox: meta.viewBox,
            innerSvgHTML: meta.innerSvgHTML,
            rawSvgText: text,
            paths: null,
            visible: true,
            locked: false,
            excludedParts: [],
            disabledColors: [],
            fitOnReady: true,
          };
          set((s) => ({ items: [...s.items, item], selectedId: id }));

          // Fire-and-forget: start the background flatten now so it's typically already done by the
          // time the user gets around to generating G-code, without making them wait for it here.
          void get().ensureItemGeometry(id);

          return id;
        } finally {
          set({ importing: false });
        }
      },

      ensureItemGeometry: async (id: string) => {
        const existing = pendingFlattens.get(id);
        if (existing) return existing;

        const item = get().items.find((i) => i.id === id);
        if (!item || item.paths || !item.rawSvgText) return;

        const promise = (async () => {
          let rawPaths: FlattenedPath[] = [];
          try {
            rawPaths = await flattenSvgGeometry(item.rawSvgText);
          } catch (err) {
            console.error("Failed to flatten SVG geometry for cutting:", err);
            mapItem(id, (i) => ({ ...i, paths: [] }));
            pendingFlattens.delete(id);
            return;
          }

          const rawDoc = parseSvgDocSize(item.rawSvgText);

          set((s) => {
            const current = s.items.find((i) => i.id === id);
            if (!current) return s;

            // flattenSvgGeometry returns points in the original document's space, but the item's
            // local space may already be cropped (see tightenToIncluded) - e.g. after reloading a
            // saved session. The current viewBox says exactly where the local origin sits inside
            // the original document, so shift the points by that to land in local space.
            const mmPerUnitX = rawDoc.vb.w > 0 ? rawDoc.widthMm / rawDoc.vb.w : 1;
            const mmPerUnitY = rawDoc.vb.h > 0 ? rawDoc.heightMm / rawDoc.vb.h : 1;
            const originX = (current.viewBox.x - rawDoc.vb.x) * mmPerUnitX;
            const originY = (rawDoc.vb.y + rawDoc.vb.h - (current.viewBox.y + current.viewBox.h)) * mmPerUnitY;
            const paths = rawPaths.map((p) => ({
              ...p,
              points: p.points.map(([x, y]) => [x - originX, y - originY] as [number, number]),
            }));

            let next: SvgItem = { ...current, paths };

            // First time only: leave reference geometry (e.g. a board outline) out of the cut.
            if (!next.partsInitialized) {
              const auto = new Set<number>(next.excludedParts ?? []);
              for (const p of paths) if (AUTO_EXCLUDE_GROUP_RE.test(p.partGroup)) auto.add(p.partIdx);
              next = { ...next, excludedParts: [...auto], partsInitialized: true };
            }

            next = tightenToIncluded(next);

            if (next.fitOnReady) {
              const fitted = { ...next, transform: limitTransform(next, next.transform, s.sizeLimit), fitOnReady: false };
              next = centerOnFrame(fitted, s.frame);
            }

            return { items: s.items.map((i) => (i.id === id ? next : i)) };
          });
          pendingFlattens.delete(id);
        })();

        pendingFlattens.set(id, promise);
        return promise;
      },

      removeItem: (id) => {
        pendingFlattens.delete(id);
        set((s) => ({
          items: s.items.filter((i) => i.id !== id),
          selectedId: s.selectedId === id ? null : s.selectedId,
        }));
      },

      selectItem: (id) => set({ selectedId: id }),

      updateTransform: (id, transform) =>
        set((s) => ({
          items: s.items.map((i) =>
            i.id === id ? { ...i, transform: limitTransform(i, { ...i.transform, ...transform }, s.sizeLimit) } : i
          ),
        })),

      fitItemToLimit: (id) =>
        set((s) => ({
          items: s.items.map((i) => (i.id === id ? { ...i, transform: limitTransform(i, i.transform, s.sizeLimit) } : i)),
        })),

      setItemVisible: (id, visible) =>
        set((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, visible } : i)) })),

      setItemLocked: (id, locked) =>
        set((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, locked } : i)) })),

      reorderItem: (id, direction) =>
        set((s) => {
          const idx = s.items.findIndex((i) => i.id === id);
          if (idx < 0) return s;
          const swapWith = direction === "up" ? idx - 1 : idx + 1;
          if (swapWith < 0 || swapWith >= s.items.length) return s;
          const items = [...s.items];
          [items[idx], items[swapWith]] = [items[swapWith], items[idx]];
          return { items };
        }),

      renameItem: (id, name) =>
        set((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, name } : i)) })),

      setPartsExcluded: (id, partIdxs, excluded) =>
        mapItem(id, (item) => {
          const next = new Set(item.excludedParts ?? []);
          for (const idx of partIdxs) {
            if (excluded) next.add(idx);
            else next.delete(idx);
          }
          return tightenToIncluded({ ...item, excludedParts: [...next] });
        }),

      setColorEnabled: (id, color, enabled) =>
        mapItem(id, (item) => {
          const next = new Set(item.disabledColors ?? []);
          if (enabled) next.delete(color);
          else next.add(color);
          return tightenToIncluded({ ...item, disabledColors: [...next] });
        }),

      soloColor: (id, color) =>
        mapItem(id, (item) =>
          tightenToIncluded({
            ...item,
            disabledColors: listColors(item)
              .map((c) => c.color)
              .filter((c) => c !== color),
          })
        ),

      resetCutFilters: (id) => mapItem(id, (item) => tightenToIncluded({ ...item, excludedParts: [], disabledColors: [] })),

      setMeasurePoint: (which, point) => set((s) => ({ measure: { ...s.measure, [which]: point } })),
      clearMeasure: () => set({ measure: { a: null, b: null } }),
    }),
    {
      name: "vcgb-design-state",
      // Persist the whole design session (cutting frame, imported items + their placement,
      // selection, pan/zoom) so reloading the page picks up right where you left off. Flattened
      // cut geometry (`paths`) is deliberately dropped before saving - it can be a large amount
      // of point data for complex art, and it's cheap/safe to recompute in the background right
      // after rehydration (see onFinishHydration below) instead of bloating localStorage with it.
      partialize: (state) => ({
        frame: state.frame,
        sizeLimit: state.sizeLimit,
        items: state.items.map((i) => ({ ...i, paths: null })),
        selectedId: state.selectedId,
        view: state.view,
      }),
    }
  )
);

// Once a persisted session is restored, kick off background geometry flattening for every
// restored item (mirroring what happens right after a fresh import) so G-code generation and
// accurate on-canvas bounding boxes are ready shortly after reload without blocking it.
useDesignStore.persist.onFinishHydration((state) => {
  for (const item of state.items) {
    if (!item.paths && item.rawSvgText) {
      void useDesignStore.getState().ensureItemGeometry(item.id);
    }
  }
});
