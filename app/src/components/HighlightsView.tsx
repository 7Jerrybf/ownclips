// The clips exported from matches (the files in the recordings' `clips`
// folder), newest first.
import { useState } from "react";
import type { ClipSummary } from "../api";
import { api } from "../api";
import { clock, type DateRange, inRange, size, stampOf, timeOf } from "../format";
import { DayGroups, RangeFilter } from "./DayGroups";
import { IconClips, IconFolder, IconTrash } from "./Icons";
import { Check, SelectBar, useSelection } from "./Selection";
import { VideoThumb } from "./VideoThumb";
import { t } from "../i18n";

/** What a clip shows as its title: the map it came from, or its file name. */
export const clipTitle = (c: ClipSummary) => c.info?.map ?? c.name;

/** The folder a file is in. */
const folderOf = (path: string) => path.replace(/[\\/][^\\/]+$/, "");

const paths = (cs: ClipSummary[]) => cs.map((c) => c.path);

export function HighlightsView({
  clips,
  onOpen,
  notify,
}: {
  clips: ClipSummary[];
  onOpen: (c: ClipSummary) => void;
  notify: (message: string, kind?: "error" | "success") => void;
}) {
  const [range, setRange] = useState<DateRange>("all");
  const [hovered, setHovered] = useState<string | null>(null);
  /** Each clip's own length (seconds), learned from its video as the cards load. */
  const [durations, setDurations] = useState<Record<string, number>>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const sel = useSelection();
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const shown = clips.filter((c) => inRange(stampOf(c.modified_ms), range));
  const total = clips.reduce((n, c) => n + c.size, 0);
  const selected = shown.filter((c) => sel.picked.has(c.path));
  const selecting = selected.length > 0;

  function pick(ids: string[], on?: boolean) {
    setConfirmBulk(false);
    if (on === undefined) sel.toggle(ids);
    else sel.set(ids, on);
  }

  function clear() {
    sel.clear();
    setConfirmBulk(false);
  }

  async function remove(c: ClipSummary) {
    setConfirm(null);
    try {
      await api.deleteClips([c.path]);
      notify(t("common.trashed"), "success");
    } catch (e) {
      notify(String(e), "error");
    }
  }

  async function removeSelected() {
    setDeleting(true);
    try {
      const n = await api.deleteClips(paths(selected));
      notify(t("common.trashedCount", { count: t("common.unitClips", { n }) }), "success");
      clear();
    } catch (e) {
      notify(String(e), "error");
    }
    setDeleting(false);
    setConfirmBulk(false);
  }

  function askDelete(c: ClipSummary) {
    if (selecting) {
      sel.set([c.path], true);
      setConfirmBulk(true);
    } else {
      setConfirm(c.path);
    }
  }

  return (
    <div className={`page ${selecting ? "selecting" : ""}`}>
      <div className="page-head">
        <div>
          <h1 className="page-title">{t("nav.highlights")}</h1>
          <div className="page-sub num">
            {t("common.unitClips", { n: clips.length })}
            {clips.length > 0 && ` · ${size(total)}`}
          </div>
        </div>
        {clips.length > 0 && (
          <div className="page-actions">
            <button className="btn ghost icon-btn" title={t("common.openFolder")} onClick={() => api.openPath(folderOf(clips[0].path))}>
              <IconFolder size={16} />
            </button>
          </div>
        )}
      </div>

      {clips.length > 0 && (
        <div className="filter-row">
          <RangeFilter value={range} onChange={setRange} />
        </div>
      )}

      {shown.length === 0 ? (
        <div className="empty">
          <IconClips size={34} />
          <h3>{clips.length === 0 ? t("highlights.empty") : t("highlights.none")}</h3>
          {clips.length === 0 && <div>{t("highlights.emptyHint")}</div>}
        </div>
      ) : (
        <DayGroups
          items={shown}
          startedAt={(c) => stampOf(c.modified_ms)}
          summary={(day) => t("common.unitClips", { n: day.length })}
          headStart={(day) => <Check state={sel.state(paths(day))} onClick={() => pick(paths(day))} title={t("common.selectDay")} />}
        >
          {(c) => {
            const isPicked = sel.picked.has(c.path);
            return (
              <div
                key={c.path}
                className={`card ${isPicked ? "picked" : ""}`}
                onClick={() => (selecting ? pick([c.path], !isPicked) : onOpen(c))}
                onMouseEnter={() => setHovered(c.path)}
                onMouseLeave={() => setHovered(null)}
              >
                <div className="thumb">
                  <VideoThumb
                    path={c.path}
                    at={0.5}
                    hovered={hovered === c.path}
                    onDuration={(d) => setDurations((m) => (m[c.path] === d ? m : { ...m, [c.path]: d }))}
                  />
                  <div className="shade" />
                  <div className="badge-tr card-check">
                    <Check state={isPicked ? "all" : "none"} onClick={() => pick([c.path], !isPicked)} />
                  </div>
                  <div className="corner">
                    <span style={{ fontWeight: 700, textShadow: "0 2px 8px rgba(0,0,0,.6)" }}>{clipTitle(c)}</span>
                  </div>
                </div>
                <div className="card-body">
                  <div className="card-row">
                    <span className="card-meta num">
                      {[c.info?.mode, durations[c.path] !== undefined ? clock(durations[c.path]) : null].filter(Boolean).join(" · ")}
                    </span>
                    <span className="card-meta" style={{ marginLeft: "auto" }}>
                      {timeOf(stampOf(c.modified_ms))}
                    </span>
                  </div>
                  <div className="card-row" onClick={(e) => e.stopPropagation()}>
                    <span className="card-meta">{size(c.size)}</span>
                    <div className="card-actions" style={{ marginLeft: "auto" }}>
                      {confirm === c.path && !selecting ? (
                        <>
                          <button className="btn sm danger" onClick={() => remove(c)}>
                            {t("common.delete")}
                          </button>
                          <button className="btn sm ghost" onClick={() => setConfirm(null)}>
                            {t("common.cancel")}
                          </button>
                        </>
                      ) : (
                        <>
                          <button className="btn sm ghost" title={t("common.reveal")} onClick={() => api.reveal(c.path)}>
                            <IconFolder size={15} />
                          </button>
                          <button
                            className="btn sm ghost"
                            title={selecting ? t("matches.deleteSelected") : t("common.delete")}
                            onClick={() => askDelete(c)}
                          >
                            <IconTrash size={15} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          }}
        </DayGroups>
      )}

      <SelectBar
        count={selected.length}
        detail={size(selected.reduce((n, c) => n + c.size, 0))}
        allState={sel.state(paths(shown))}
        onAll={() => pick(paths(shown))}
        confirming={confirmBulk}
        busy={deleting}
        onDelete={() => setConfirmBulk(true)}
        onConfirm={removeSelected}
        onCancel={() => setConfirmBulk(false)}
        onClear={clear}
      />
    </div>
  );
}
