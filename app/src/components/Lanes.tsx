// The whole match at a glance, one row each for highlights, kills, deaths
// and assists. Click anywhere to seek; click a mark to jump just before it.
import type { MouseEvent, ReactNode } from "react";
import type { EventKind, MatchEvent } from "../api";
import { clock, kindLabel } from "../format";
import { t } from "../i18n";

const KINDS: EventKind[] = ["kill", "death", "assist"];

export function Lanes({
  duration,
  current,
  events,
  bands,
  lead,
  onSeek,
  onBand,
}: {
  duration: number;
  current: number;
  events: MatchEvent[];
  bands: { start: number; end: number; active: boolean }[];
  /** Seconds to start before a clicked event. */
  lead: number;
  onSeek: (t: number) => void;
  onBand: (index: number) => void;
}) {
  const pct = (s: number) => `${Math.min(100, Math.max(0, (s / Math.max(duration, 0.001)) * 100))}%`;

  const seekAt = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onSeek(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * duration);
  };

  const lane = (key: string, label: string, marks: ReactNode) => (
    <div className={`lane ${key}`} key={key}>
      <span>{label}</span>
      <div className="lane-track" onClick={seekAt}>
        {marks}
        <i className="lane-head" style={{ left: pct(current) }} />
      </div>
    </div>
  );

  return (
    <>
      {lane(
        "band",
        t("md.legendHighlight"),
        bands.map((b, i) => (
          <button
            key={i}
            className={`lane-mark ${b.active ? "active" : ""}`}
            style={{ left: pct(b.start), width: `calc(${pct(b.end)} - ${pct(b.start)})` }}
            title={`${clock(b.start)} – ${clock(b.end)}`}
            onClick={(e) => {
              e.stopPropagation();
              onBand(i);
            }}
          />
        )),
      )}
      {KINDS.map((kind) =>
        lane(
          kind,
          kindLabel(kind),
          events
            .filter((e) => e.kind === kind)
            .map((e, i) => (
              <button
                key={i}
                className="lane-mark"
                style={{ left: pct(e.t) }}
                title={`${kindLabel(kind)} · ${clock(e.t)}`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSeek(Math.max(0, e.t - lead));
                }}
              />
            )),
        ),
      )}
    </>
  );
}
