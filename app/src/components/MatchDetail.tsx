// One match: the full recording with a marked timeline, the event list,
// and its highlight ranges (played straight from the recording; a range can
// be exported to a file on request).
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EventKind, MatchSummary } from "../api";
import { api, fileUrl } from "../api";
import { clock, count, gameLabel, hasKda, kindLabel, shortDate } from "../format";
import { t } from "../i18n";
import { type Highlight, highlights, killLabel } from "../highlights";
import {
  IconAssist,
  IconBack,
  IconDeath,
  IconKeep,
  IconKill,
  IconMarkIn,
  IconMarkOut,
  IconPlay,
  IconScissors,
  IconX,
} from "./Icons";
import { Lanes } from "./Lanes";
import { Player } from "./Player";
import { ShareButton } from "./ShareButton";
import { Timeline } from "./Timeline";

const LEAD_IN = 3;

export function EventIcon({ kind }: { kind: EventKind }) {
  const Icon = kind === "kill" ? IconKill : kind === "death" ? IconDeath : IconAssist;
  return (
    <span className={`ev-icon ${kind}`}>
      <Icon size={15} />
    </span>
  );
}

export function MatchDetail({
  match,
  pre,
  post,
  initialRange,
  onBack,
  onExported,
  notify,
}: {
  match: MatchSummary;
  pre: number;
  post: number;
  /** Start playing this range right away (opened from the highlights page). */
  initialRange?: [number, number];
  onBack: () => void;
  /** A range was exported as a clip (its path); the app opens it. */
  onExported: (path: string) => void;
  notify: (message: string, kind?: "error" | "success") => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [current, setCurrent] = useState(0);
  const [reanalyzing, setReanalyzing] = useState<number | null>(null);

  useEffect(() => {
    const unlisten = listen<[string, number]>("reanalyze-progress", (e) => {
      if (e.payload[0] === match.video) setReanalyzing(e.payload[1]);
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, [match.video]);

  async function reanalyze() {
    setReanalyzing(0);
    try {
      await api.reanalyze(match.video);
      notify(t("md.reanalyzed"), "success");
    } catch (e) {
      notify(String(e), "error");
    }
    setReanalyzing(null);
  }
  const [duration, setDuration] = useState(match.info.duration ?? 0);
  const [range, setRange] = useState<[number | null, number | null]>([null, null]);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"ranges" | "events">("ranges");
  /** Range being played; playback pauses at its end. */
  const playingRange = useRef<[number, number] | null>(initialRange ?? null);

  const kda = hasKda(match.info.game);
  const events = useMemo(() => [...match.info.events].sort((a, b) => a.t - b.t), [match]);
  const ranges = useMemo(() => highlights(match, pre, post), [match, pre, post]);

  // Smooth playhead while playing; stop at the end of a highlight range.
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const v = video.current;
      if (v) {
        setCurrent(v.currentTime);
        const r = playingRange.current;
        if (r && v.currentTime >= r[1]) {
          v.pause();
          playingRange.current = null;
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const seek = useCallback((t: number, play = true) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = t;
    if (play) void v.play();
  }, []);

  const playHighlight = useCallback(
    (h: { start: number; end: number }) => {
      playingRange.current = [h.start, h.end];
      seek(h.start);
    },
    [seek],
  );

  const jump = useCallback(
    (dir: 1 | -1) => {
      // The event we're "at" is the one whose lead-in we're inside.
      const now = current + LEAD_IN + 0.5 * dir;
      const target = dir > 0 ? events.find((e) => e.t > now) : [...events].reverse().find((e) => e.t < now - 1);
      if (target) {
        playingRange.current = null;
        seek(Math.max(0, target.t - LEAD_IN));
      }
    },
    [current, events, seek],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT") return;
      const v = video.current;
      if (!v) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      // Space, arrows, < > and F are the player's own.
      if (e.key === ".") jump(1);
      else if (e.key === ",") jump(-1);
      else if (e.key === "i") setRange([v.currentTime, null]);
      else if (e.key === "o") setRange(([s]) => [s ?? 0, v.currentTime]);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [jump]);

  async function exportRange(start: number, end: number) {
    setBusy(true);
    try {
      const path = await api.cutRange(match.video, start, end);
      notify(t("md.exported", { range: `${clock(start)} – ${clock(end)}` }), "success");
      setRange([null, null]);
      onExported(path);
    } catch (err) {
      notify(String(err), "error");
    }
    setBusy(false);
  }

  const currentEvent = events.findIndex((e) => current >= e.t - LEAD_IN - 0.2 && current <= e.t + 2);
  const activeHighlight = ranges.findIndex((h) => current >= h.start && current <= h.end);
  const [rin, rout] = range;

  return (
    <div className="page">
      <div className="page-head match-head">
        <button className="btn ghost" onClick={onBack}>
          <IconBack size={16} /> {t("common.back")}
        </button>
        <h1 className="page-title">{match.info.map}</h1>
        <span className="page-sub num">
          {gameLabel(match.info.game)} · {match.info.mode} · {shortDate(match.info.started_at)} · {clock(duration)}
        </span>
        {kda && (
          <span className="kda num" title={`${t("kind.kill")} / ${t("kind.death")} / ${t("kind.assist")}`}>
            <b className="kill">{count(events, "kill")}</b> / <b className="death">{count(events, "death")}</b> /{" "}
            <b className="assist">{count(events, "assist")}</b>
          </span>
        )}
        <div className="page-actions">
          <button
            className={`btn ${match.info.keep ? "keep-on" : ""}`}
            disabled={match.recording}
            onClick={() => api.setKeep(match.video, !match.info.keep).catch((e) => notify(String(e), "error"))}
            title={t("md.keepTip")}
          >
            <IconKeep size={16} filled={match.info.keep} /> {match.info.keep ? t("md.kept") : t("md.keep")}
          </button>
          <ShareButton path={match.video} disabled={match.recording} notify={notify} />
          {match.info.game === "valorant" && (
            <button
              className="btn"
              disabled={reanalyzing !== null || match.recording}
              onClick={reanalyze}
              title={t("md.reanalyzeTip")}
            >
              {reanalyzing === null ? t("md.reanalyze") : t("md.reanalyzing", { p: Math.round(reanalyzing * 100) })}
            </button>
          )}
        </div>
      </div>

      <div className={`viewer ${kda ? "" : "solo"}`}>
        <div>
          <Player
            videoRef={video}
            src={fileUrl(match.video)}
            current={current}
            duration={duration}
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration);
              if (initialRange) seek(initialRange[0]);
            }}
            onSeeking={(e) => {
              // A manual seek outside the range ends "play this highlight".
              const t = e.currentTarget.currentTime;
              const r = playingRange.current;
              if (r && (t < r[0] - 0.5 || t > r[1])) playingRange.current = null;
            }}
            timeline={
              <Timeline
                duration={duration}
                current={current}
                events={events}
                range={range}
                bands={ranges.map((h, i) => ({
                  start: h.start,
                  end: h.end,
                  active: i === activeHighlight,
                }))}
                onSeek={(t) => {
                  playingRange.current = null;
                  seek(t);
                }}
                onRangeChange={(r, t) => {
                  setRange(r);
                  // Preview the frame at the edge being dragged.
                  const v = video.current;
                  if (!v) return;
                  playingRange.current = null;
                  v.pause();
                  v.currentTime = t;
                }}
              />
            }
            onEvent={jump}
            editTools={
              <span className="clip-tools">
                <button
                  className={`player-btn ${rin !== null ? "on" : ""}`}
                  onClick={() => setRange([current, null])}
                  title={rin !== null ? t("md.inSet", { t: clock(rin) }) : t("md.inNew")}
                >
                  <IconMarkIn size={18} />
                </button>
                <button
                  className={`player-btn ${rout !== null ? "on" : ""}`}
                  onClick={() => setRange(([s]) => [s ?? 0, current])}
                  title={rout !== null ? t("md.outSet", { t: clock(rout) }) : t("md.outNew")}
                >
                  <IconMarkOut size={18} />
                </button>
                <button
                  className="player-btn"
                  disabled={busy || rin === null || rout === null || rout <= rin}
                  onClick={() => rin !== null && rout !== null && exportRange(rin, rout)}
                  title={rin !== null && rout !== null ? t("md.exportRange", { range: `${clock(rin)} – ${clock(rout)}` }) : t("md.exportHint")}
                >
                  <IconScissors size={18} />
                </button>
                {rin !== null && (
                  <button className="player-btn" onClick={() => setRange([null, null])} title={t("md.clearRange")}>
                    <IconX size={18} />
                  </button>
                )}
                <span className="player-sep" />
              </span>
            }
          />

          <div className="lanes">
            {kda && (
              <Lanes
                duration={duration}
                current={current}
                events={events}
                bands={ranges.map((h, i) => ({ start: h.start, end: h.end, active: i === activeHighlight }))}
                lead={LEAD_IN}
                onSeek={(t) => {
                  playingRange.current = null;
                  seek(t);
                }}
                onBand={(i) => playHighlight(ranges[i])}
              />
            )}
            <div className="clip-bar">
              <span className="num card-meta">
                {clock(current)} / {clock(duration)}
              </span>
              {rin !== null && (
                <button className="btn sm ghost" onClick={() => setRange([null, null])} title={t("md.clearRange")}>
                  <IconX size={14} /> {clock(rin)} – {rout === null ? "…" : clock(rout)}
                </button>
              )}
              <div className="clip-buttons">
                <button
                  className="btn sm"
                  onClick={() => setRange([current, null])}
                  title={rin !== null ? t("md.inSet", { t: clock(rin) }) : t("md.inNew")}
                >
                  <IconMarkIn size={15} /> {t("md.markIn")} <span className="kbd">I</span>
                </button>
                <button
                  className="btn sm"
                  onClick={() => setRange(([s]) => [s ?? 0, current])}
                  title={rout !== null ? t("md.outSet", { t: clock(rout) }) : t("md.outNew")}
                >
                  <IconMarkOut size={15} /> {t("md.markOut")} <span className="kbd">O</span>
                </button>
                <button
                  className="btn sm primary"
                  disabled={busy || rin === null || rout === null || rout <= rin}
                  onClick={() => rin !== null && rout !== null && exportRange(rin, rout)}
                  title={t("md.exportHint")}
                >
                  <IconScissors size={15} /> {t("md.exportClip")}
                </button>
              </div>
            </div>
          </div>

          <div className="player-hint">
            <span>
              <span className="kbd">Space</span>{t("md.keyPlay")} <span className="kbd">←</span>
              <span className="kbd">→</span>{t("md.keySeek")} {kda && (<><span className="kbd">,</span>
              <span className="kbd">.</span>{t("md.keyEvent")} </>)}<span className="kbd">&lt;</span>
              <span className="kbd">&gt;</span>{t("md.keySpeed")} <span className="kbd">F</span>{t("md.keyFullscreen")} <span className="kbd">I</span>
              <span className="kbd">O</span>{t("md.keyRange")}
            </span>
          </div>
        </div>

        {kda && (
        <div className="side-panel">
          <div className="side-tabs">
            <button className={tab === "ranges" ? "on" : ""} onClick={() => setTab("ranges")}>
              {t("md.ranges", { n: ranges.length })}
            </button>
            <button className={tab === "events" ? "on" : ""} onClick={() => setTab("events")}>
              {t("md.events", { n: events.length })}
            </button>
          </div>
          {tab === "ranges" ? (
            <div className="event-list highlight-list">
              {ranges.length === 0 && <div className="side-empty">{t("md.noKills")}</div>}
              {ranges.map((h, i) => (
                <HighlightRow
                  key={i}
                  h={h}
                  active={i === activeHighlight}
                  busy={busy}
                  onPlay={() => playHighlight(h)}
                  onExport={() => exportRange(h.start, h.end)}
                />
              ))}
            </div>
          ) : (
            <div className="event-list">
              {events.length === 0 && <div className="side-empty">{t("md.noEvents")}</div>}
              {events.map((e, i) => (
                <button
                  key={i}
                  className={`event-item ${i === currentEvent ? "current" : ""}`}
                  onClick={() => {
                    playingRange.current = null;
                    seek(Math.max(0, e.t - LEAD_IN));
                  }}
                >
                  <EventIcon kind={e.kind} />
                  {kindLabel(e.kind)}
                  <span className="t num">{clock(e.t)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        )}
      </div>
    </div>
  );
}

function HighlightRow({
  h,
  active,
  busy,
  onPlay,
  onExport,
}: {
  h: Highlight;
  active: boolean;
  busy: boolean;
  onPlay: () => void;
  onExport: () => void;
}) {
  return (
    <div className={`highlight-row ${active ? "active" : ""}`} onClick={onPlay}>
      <span className="ev-icon kill">
        <IconPlay size={13} />
      </span>
      <div className="highlight-text">
        <span className={`chip ${h.kills >= 2 ? "gold" : "kill"}`}>{killLabel(h.kills)}</span>
        <span className="card-meta num">
          {clock(h.start)} – {clock(h.end)} · {t("md.seconds", { n: Math.round(h.end - h.start) })}
        </span>
      </div>
      <button
        className="btn sm ghost"
        disabled={busy}
        title={t("md.saveRange")}
        onClick={(e) => {
          e.stopPropagation();
          onExport();
        }}
      >
        {t("md.export")}
      </button>
    </div>
  );
}
