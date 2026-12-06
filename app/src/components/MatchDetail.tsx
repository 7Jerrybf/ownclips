// One match: the full recording with a marked timeline, the event list,
// and its highlight ranges (played straight from the recording; a range can
// be exported to a file on request).
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EventKind, MatchSummary } from "../api";
import { api, fileUrl } from "../api";
import { clock, count, gameLabel, hasKda, kindLabel, shortDate } from "../format";
import { type Highlight, highlights, killLabel } from "../highlights";
import {
  IconAssist,
  IconBack,
  IconDeath,
  IconFolder,
  IconKeep,
  IconKill,
  IconMarkIn,
  IconMarkOut,
  IconPlay,
  IconScissors,
  IconX,
} from "./Icons";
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
  notify,
}: {
  match: MatchSummary;
  pre: number;
  post: number;
  /** Start playing this range right away (opened from the highlights page). */
  initialRange?: [number, number];
  onBack: () => void;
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
      notify("已重新偵測擊殺 / 死亡 / 助攻", "success");
    } catch (e) {
      notify(String(e), "error");
    }
    setReanalyzing(null);
  }
  const [duration, setDuration] = useState(match.info.duration ?? 0);
  const [range, setRange] = useState<[number | null, number | null]>([null, null]);
  const [busy, setBusy] = useState(false);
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
      notify(`已匯出 ${clock(start)} – ${clock(end)}`, "success");
      void api.reveal(path);
      setRange([null, null]);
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
      <button className="btn ghost back" onClick={onBack}>
        <IconBack size={16} /> 返回
      </button>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            {match.info.map}{" "}
            <span className="chip" style={{ verticalAlign: 4 }}>
              {match.info.mode}
            </span>
          </h1>
          <div className="page-sub">
            {gameLabel[match.info.game]} · {shortDate(match.info.started_at)} · {clock(duration)}
          </div>
        </div>
        <div className="page-actions">
          <button
            className={`btn ${match.info.keep ? "keep-on" : ""}`}
            disabled={match.recording}
            onClick={() => api.setKeep(match.video, !match.info.keep).catch((e) => notify(String(e), "error"))}
            title="保留的錄影超過容量上限時不會被自動刪除"
          >
            <IconKeep size={16} filled={match.info.keep} /> {match.info.keep ? "已保留" : "保留"}
          </button>
          <ShareButton path={match.video} disabled={match.recording} notify={notify} />
          {match.info.game === "valorant" && (
            <button
              className="btn"
              disabled={reanalyzing !== null || match.recording}
              onClick={reanalyze}
              title="用最新的偵測方式重新掃描整場錄影,補上漏掉的擊殺 / 死亡 / 助攻"
            >
              {reanalyzing === null ? "重新偵測 KDA" : `偵測中… ${Math.round(reanalyzing * 100)}%`}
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
              <>
                <button
                  className={`player-btn ${rin !== null ? "on" : ""}`}
                  onClick={() => setRange([current, null])}
                  title={rin !== null ? `起點 ${clock(rin)} · 按這裡改成目前位置 ( I )` : "設為起點 ( I )"}
                >
                  <IconMarkIn size={18} />
                </button>
                <button
                  className={`player-btn ${rout !== null ? "on" : ""}`}
                  onClick={() => setRange(([s]) => [s ?? 0, current])}
                  title={rout !== null ? `終點 ${clock(rout)} · 按這裡改成目前位置 ( O )` : "設為終點 ( O )"}
                >
                  <IconMarkOut size={18} />
                </button>
                <button
                  className="player-btn"
                  disabled={busy || rin === null || rout === null || rout <= rin}
                  onClick={() => rin !== null && rout !== null && exportRange(rin, rout)}
                  title={rin !== null && rout !== null ? `匯出 ${clock(rin)} – ${clock(rout)} 成影片檔` : "匯出選取的片段(先設起點與終點)"}
                >
                  <IconScissors size={18} />
                </button>
                {rin !== null && (
                  <button className="player-btn" onClick={() => setRange([null, null])} title="清除起終點">
                    <IconX size={18} />
                  </button>
                )}
                <span className="player-sep" />
              </>
            }
          />

          <div className="player-hint">
            {kda ? (
            <div className="legend">
              <span>
                <i style={{ background: "var(--kill)" }} />
                擊殺
              </span>
              <span>
                <i style={{ background: "var(--death)" }} />
                死亡
              </span>
              <span>
                <i style={{ background: "var(--assist)" }} />
                助攻
              </span>
              <span>
                <i style={{ background: "rgba(255, 201, 64, 0.35)" }} />
                精華
              </span>
            </div>
            ) : (
              <div />
            )}
            <span>
              <span className="kbd">Space</span>播放 <span className="kbd">←</span>
              <span className="kbd">→</span>5 秒 {kda && (<><span className="kbd">,</span>
              <span className="kbd">.</span>跳事件 </>)}<span className="kbd">&lt;</span>
              <span className="kbd">&gt;</span>倍速 <span className="kbd">F</span>全螢幕 <span className="kbd">I</span>
              <span className="kbd">O</span>起終點 · 拖曳把手微調
            </span>
          </div>

          {kda && (
          <div className="page-head" style={{ marginTop: 28, marginBottom: 14 }}>
            <h2 className="page-title" style={{ fontSize: 18 }}>
              精華區間 · {ranges.length}
            </h2>
          </div>
          )}
          {!kda ? null : ranges.length === 0 ? (
            <div className="empty" style={{ padding: 28 }}>
              無擊殺
            </div>
          ) : (
            <div className="highlight-list">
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
          )}
        </div>

        {kda && (
        <div className="side-panel">
          <div className="stat-row">
            <div className="stat">
              <b className="num" style={{ color: "var(--kill)" }}>
                {count(events, "kill")}
              </b>
              <span>擊殺</span>
            </div>
            <div className="stat">
              <b className="num" style={{ color: "var(--death)" }}>
                {count(events, "death")}
              </b>
              <span>死亡</span>
            </div>
            <div className="stat">
              <b className="num" style={{ color: "var(--assist)" }}>
                {count(events, "assist")}
              </b>
              <span>助攻</span>
            </div>
          </div>
          <h3>事件 · {events.length}</h3>
          <div className="event-list">
            {events.length === 0 && <div style={{ padding: 16, color: "var(--muted)" }}>這場沒有偵測到事件</div>}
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
                {kindLabel[e.kind]}
                <span className="t num">{clock(e.t)}</span>
              </button>
            ))}
          </div>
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
      <span className="num">
        {clock(h.start)} – {clock(h.end)}
      </span>
      <span className={`chip ${h.kills >= 2 ? "gold" : "kill"}`}>{killLabel(h.kills)}</span>
      <span className="card-meta num">{Math.round(h.end - h.start)} 秒</span>
      <button
        className="btn sm ghost"
        style={{ marginLeft: "auto" }}
        disabled={busy}
        title="把這段存成獨立的影片檔"
        onClick={(e) => {
          e.stopPropagation();
          onExport();
        }}
      >
        <IconFolder size={14} /> 匯出
      </button>
    </div>
  );
}
