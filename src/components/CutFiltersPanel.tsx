import { useMemo } from "react";
import { useDesignStore } from "../store/designStore";
import { listColors, listParts } from "../lib/partFilter";
import { itemWorldBBox } from "../lib/geometryTransform";
import type { SvgItem } from "../types";

/** Largest size items may be placed at; items are scaled down to fit it. */
export function SizeLimitSection() {
  const frame = useDesignStore((s) => s.frame);
  const limit = useDesignStore((s) => s.sizeLimit);
  const setSizeLimit = useDesignStore((s) => s.setSizeLimit);
  const items = useDesignStore((s) => s.items);
  const selectedId = useDesignStore((s) => s.selectedId);
  const fitItemToLimit = useDesignStore((s) => s.fitItemToLimit);

  const item = items.find((i) => i.id === selectedId) ?? null;
  const size = item ? bboxSize(item) : null;
  const tooBig = !!size && limit.enabled && (size.w > limit.widthMm + 0.01 || size.h > limit.heightMm + 0.01);

  return (
    <>
      <h3>Size Limit</h3>
      <label className="checkbox-field">
        <input type="checkbox" checked={limit.enabled} onChange={(e) => setSizeLimit({ enabled: e.target.checked })} />
        <span>Don&apos;t let items get bigger than this</span>
      </label>
      <div className="field-grid">
        <LimitField label="Max width (mm)" value={limit.widthMm} disabled={!limit.enabled} onChange={(v) => setSizeLimit({ widthMm: v })} />
        <LimitField label="Max height (mm)" value={limit.heightMm} disabled={!limit.enabled} onChange={(v) => setSizeLimit({ heightMm: v })} />
      </div>
      <div className="btn-row">
        <button className="btn small" onClick={() => setSizeLimit({ widthMm: frame.widthMm, heightMm: frame.heightMm })}>
          Match frame
        </button>
        {item && (
          <button className="btn small" onClick={() => fitItemToLimit(item.id)} disabled={!tooBig}>
            Fit selected item
          </button>
        )}
      </div>
      {tooBig && size && (
        <p className="warn small">
          Selected item is {size.w.toFixed(0)}&times;{size.h.toFixed(0)} mm, over the limit.
        </p>
      )}
    </>
  );
}

/** Per-item choice of which colours and which source shapes are actually cut. */
export function CutFiltersSection({ item }: { item: SvgItem }) {
  const setColorEnabled = useDesignStore((s) => s.setColorEnabled);
  const soloColor = useDesignStore((s) => s.soloColor);
  const setPartsExcluded = useDesignStore((s) => s.setPartsExcluded);
  const resetCutFilters = useDesignStore((s) => s.resetCutFilters);
  const selectedParts = useDesignStore((s) => s.selectedParts);
  const groupSelectedParts = useDesignStore((s) => s.groupSelectedParts);
  const deleteSelectedParts = useDesignStore((s) => s.deleteSelectedParts);
  const ungroup = useDesignStore((s) => s.ungroup);
  const pickParts = useDesignStore((s) => s.pickParts);
  const setTool = useDesignStore((s) => s.setTool);
  const tool = useDesignStore((s) => s.tool);
  const clearPartSelection = useDesignStore((s) => s.clearPartSelection);

  const colors = useMemo(() => listColors(item), [item.paths, item.disabledColors]);
  const parts = useMemo(() => listParts(item), [item.paths, item.excludedParts, item.disabledColors]);
  const groups = useMemo(() => {
    const byGroup = new Map<string, typeof parts>();
    for (const p of parts) byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), p]);
    return [...byGroup.entries()];
  }, [parts]);

  if (!item.paths) return <p className="muted small">Reading shapes&hellip;</p>;
  const filtered = (item.excludedParts?.length ?? 0) > 0 || (item.disabledColors?.length ?? 0) > 0;

  return (
    <>
      <h3>Sections</h3>
      {tool !== "parts" ? (
        <button className="btn small" onClick={() => setTool("parts")}>
          Pick sections on the canvas
        </button>
      ) : (
        <p className="muted small">Click shapes on the canvas (Shift adds more).</p>
      )}
      {selectedParts.length > 0 && (
        <div className="btn-row">
          <span className="muted small">{selectedParts.length} picked</span>
          <button className="btn small" disabled={selectedParts.length < 2} onClick={() => groupSelectedParts(item.id)}>
            Group
          </button>
          <button className="btn small danger" onClick={() => deleteSelectedParts(item.id)}>
            Delete
          </button>
        </div>
      )}
      {item.soloParts && item.soloParts.length > 0 && (
        <p className="warn small">
          Cutting only the selected group ({item.soloParts.length} shapes).{" "}
          <button className="btn small" onClick={clearPartSelection}>
            Cut everything
          </button>
        </p>
      )}
      {(item.partGroups ?? []).length > 0 && (
        <ul className="filter-list">
          {(item.partGroups ?? []).map((g) => (
            <li key={g.id} className="filter-row">
              <button className="btn small" title="Select this group - only its shapes are cut while it is selected" onClick={() => pickParts(item.id, g.parts, false)}>
                {g.name} ({g.parts.length})
              </button>
              <button className="btn small" onClick={() => ungroup(item.id, g.id)}>
                Ungroup
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">Delete / Backspace removes the picked sections; Ctrl+G groups them. Removed shapes can be put back in the Parts list below.</p>

      <div className="panel-header-row">
        <h3>Colours to cut</h3>
        {filtered && (
          <button className="btn small" onClick={() => resetCutFilters(item.id)}>
            Cut everything
          </button>
        )}
      </div>
      <ul className="filter-list">
        {colors.map((c) => (
          <li key={c.color} className="filter-row">
            <label className="filter-label">
              <input type="checkbox" checked={c.enabled} onChange={(e) => setColorEnabled(item.id, c.color, e.target.checked)} />
              <span className="swatch" style={{ background: c.color }} />
              <span>{c.color}</span>
              <span className="muted small">&nbsp;{c.pathCount} paths</span>
            </label>
            <button className="btn small" title="Cut only this colour" onClick={() => soloColor(item.id, c.color)}>
              Only
            </button>
          </li>
        ))}
      </ul>
      <p className="muted small">Untick a colour to leave it out of the G-code. Left-out shapes are dimmed on the canvas.</p>

      <h3>Parts</h3>
      {groups.map(([group, groupParts]) => {
        const allIncluded = groupParts.every((p) => !p.excluded);
        return (
          <details key={group} className="parts-group">
            <summary>
              <label className="filter-label" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  checked={allIncluded}
                  onChange={(e) =>
                    setPartsExcluded(
                      item.id,
                      groupParts.map((p) => p.idx),
                      !e.target.checked
                    )
                  }
                />
                <span>{group}</span>
                <span className="muted small">&nbsp;{groupParts.length}</span>
              </label>
            </summary>
            <ul className="filter-list">
              {groupParts.slice(0, MAX_LISTED_PARTS).map((p) => (
                <li key={p.idx} className="filter-row">
                  <label className="filter-label">
                    <input type="checkbox" checked={!p.excluded} onChange={(e) => setPartsExcluded(item.id, [p.idx], !e.target.checked)} />
                    <span className="swatch" style={{ background: p.color }} />
                    <span>{p.label}</span>
                  </label>
                </li>
              ))}
              {groupParts.length > MAX_LISTED_PARTS && (
                <li className="muted small">+{groupParts.length - MAX_LISTED_PARTS} more (use the group checkbox)</li>
              )}
            </ul>
          </details>
        );
      })}
      <p className="muted small">Untick a group or a single shape to remove it from the cut (e.g. a board outline).</p>
    </>
  );
}

const MAX_LISTED_PARTS = 200;

function bboxSize(item: SvgItem): { w: number; h: number } {
  const b = itemWorldBBox(item);
  return { w: b.maxX - b.minX, h: b.maxY - b.minY };
}

function LimitField({ label, value, disabled, onChange }: { label: string; value: number; disabled: boolean; onChange: (v: number) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        min={1}
        disabled={disabled}
        value={Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0}
        onChange={(e) => {
          const v = parseFloat(e.target.value);
          if (Number.isFinite(v) && v > 0) onChange(v);
        }}
      />
    </label>
  );
}
