export interface FrameSettings {
  widthMm: number;
  heightMm: number;
}

export interface ItemTransform {
  /** Position in mm of the local (0,0) origin (bottom-left of the natural bbox) on the frame. */
  x: number;
  y: number;
  /** Scale multipliers applied on top of the natural size. 1 = imported size. */
  scaleX: number;
  scaleY: number;
  /** Rotation in degrees, clockwise, about the item's center. */
  rotation: number;
}

export interface FlattenedPath {
  /** Points in the item's local mm space (scale 1, no rotation, origin at natural bbox
   *  bottom-left, Y increases upward). */
  points: [number, number][];
  closed: boolean;
  /** Document-order index of the source SVG element (also stamped on the rendered markup as
   *  data-vcgb-idx), so a part can be excluded from the cut and dimmed on the canvas. */
  partIdx: number;
  /** id of the nearest ancestor <g> that has one (e.g. "WHITE-vinyl"), else "(ungrouped)". */
  partGroup: string;
  /** The element's own id, or "<tag> #<partIdx>". */
  partLabel: string;
  /** Effective colour as lowercase #rrggbb: the fill, or the stroke if the fill is none. */
  color: string;
}

export interface PartGroup {
  id: string;
  name: string;
  parts: number[];
}

/** Limit on how large an item may be placed (axis-aligned size after rotation). */
export interface SizeLimit {
  enabled: boolean;
  widthMm: number;
  heightMm: number;
}

export interface SvgViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SvgItem {
  id: string;
  name: string;
  /** Natural bounding-box size in mm at scale 1 (before user transform), derived instantly from
   *  the SVG's own width/height/viewBox attributes - no geometry sampling required. */
  naturalWidthMm: number;
  naturalHeightMm: number;
  transform: ItemTransform;
  visible: boolean;
  locked: boolean;

  /** Original SVG's viewBox, used to map its native (Y-down) content into our local
   *  (Y-up, bottom-left origin) item space when rendering it natively on the canvas. */
  viewBox: SvgViewBox;
  /** Serialized inner markup of the root <svg> (ids namespaced to this item to avoid collisions
   *  between multiple imports), embedded directly for instant, exact-fidelity rendering. */
  innerSvgHTML: string;
  /** Original raw SVG file text, kept so cut/draw geometry can be (re-)flattened in the
   *  background - including after reloading a persisted session, where `paths` always starts
   *  out null again rather than persisting potentially-huge point arrays to localStorage. */
  rawSvgText: string;

  /**
   * Flattened cut/draw geometry, computed in the background after import so dropping an SVG onto
   * the canvas is instant. `null` while the background conversion is still running - G-code
   * generation awaits it (see designStore.ensureItemGeometry), but dragging/resizing on the
   * canvas never needs to wait since it only uses naturalWidthMm/HeightMm + the native SVG render.
   */
  paths: FlattenedPath[] | null;

  /** Source elements (FlattenedPath.partIdx) that are NOT cut. Missing in sessions saved by older
   *  versions, which is treated as "nothing excluded". */
  excludedParts?: number[];
  /** Colours (#rrggbb) that are NOT cut, e.g. while cutting one vinyl colour at a time. */
  disabledColors?: string[];
  /** Set once the first geometry flatten has auto-excluded reference/"do not cut" groups. */
  partsInitialized?: boolean;
  /** User-made groups of source elements (FlattenedPath.partIdx) that are selected and deleted together. */
  partGroups?: PartGroup[];
  /** While a custom group is selected, only its source elements are cut. Never saved: it follows the selection. */
  soloParts?: number[];
}

/** How the head is actuated between travel and work moves. */
export type HeadActuationMode = "z" | "spindle";

/** Cut = drag-knife (blade swivel compensation + overcut). Draw = pen/marker/foil (no blade offset). */
export type CutMode = "cut" | "draw";

export interface MachineSettings {
  cutMode: CutMode;

  feedRateCutMmMin: number;
  feedRateTravelMmMin: number;

  headActuation: HeadActuationMode;
  /** Z height when tool/blade is lifted (mm). Used when headActuation === 'z'. */
  zUp: number;
  /** Z height when tool/blade is down and cutting (mm). Used when headActuation === 'z'. */
  zDown: number;
  /** Safe Z used at job start/end, clear of clamps/material (mm). Used when headActuation === 'z'. */
  safeZ: number;
  /** G-code emitted to engage the head, used when headActuation === 'spindle'. */
  spindleOnCode: string;
  /** G-code emitted to disengage the head, used when headActuation === 'spindle'. */
  spindleOffCode: string;

  /** Diameter of the swivelling drag-knife blade (mm). Used when cutMode === 'cut'. */
  toolDiameterMm: number;
  /** Extra distance (mm) to continue cutting past the loop start, to fully sever material. */
  overcutMm: number;
  /** Greedy nearest-neighbour path ordering + drag-knife blade-alignment optimisation. */
  optimizeToolpath: boolean;

  /** Number of times to repeat each cut/draw pass. */
  passes: number;
  /** Z change applied after each pass beyond the first (mm). Only used when headActuation === 'z'. */
  passHeightDeltaMm: number;

  originOffsetX: number;
  originOffsetY: number;
  invertY: boolean;
  startGcode: string;
  endGcode: string;
  decimals: number;
}

export type EditorTool = "select" | "parts" | "pan" | "measure";

export interface LogEntry {
  id: number;
  ts: number;
  dir: "tx" | "rx" | "info" | "error";
  text: string;
}

/** "lost" = the connection dropped mid-job (e.g. a flaky USB-serial adapter on macOS); the job
 *  is preserved (lines + current position) so it can be resumed once reconnected. */
export type JobStatus = "idle" | "running" | "paused" | "done" | "error" | "stopped" | "lost";
