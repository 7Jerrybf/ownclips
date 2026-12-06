// One exported clip, played with the same on-video controls as a match.
import { useEffect, useRef, useState } from "react";
import type { ClipSummary } from "../api";
import { api, fileUrl } from "../api";
import { clock, shortDate, size, stampOf } from "../format";
import { clipTitle } from "./HighlightsView";
import { IconBack, IconFolder, IconMatches, IconTrash } from "./Icons";
import { Player } from "./Player";
import { ShareButton } from "./ShareButton";
import { Timeline } from "./Timeline";
import { t } from "../i18n";

export function ClipDetail({
  clip,
  onBack,
  onOpenMatch,
  notify,
}: {
  clip: ClipSummary;
  onBack: () => void;
  /** Opens the source match on this clip's range; absent when it's gone. */
  onOpenMatch?: (range: [number, number]) => void;
  notify: (message: string, kind?: "error" | "success") => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [confirm, setConfirm] = useState(false);

  // Smooth playhead.
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      if (video.current) setCurrent(video.current.currentTime);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  async function remove() {
    try {
      await api.deleteClips([clip.path]);
      notify(t("common.trashed"), "success");
      onBack();
    } catch (e) {
      notify(String(e), "error");
    }
  }

  const seek = (t: number) => {
    const v = video.current;
    if (!v) return;
    v.currentTime = t;
    void v.play();
  };
  const at = clip.at;

  return (
    <div className="page">
      <button className="btn ghost back" onClick={onBack}>
        <IconBack size={16} /> {t("common.back")}
      </button>
      <div className="page-head">
        <div>
          <h1 className="page-title">
            {clipTitle(clip)}{" "}
            {clip.info && (
              <span className="chip" style={{ verticalAlign: 4 }}>
                {clip.info.mode}
              </span>
            )}
          </h1>
          <div className="page-sub num">
            {t("clip.exportedAt", { date: shortDate(stampOf(clip.modified_ms)) })}
            {at !== null && ` · ${t("clip.from", { t: clock(at) })}`} · {clock(duration)} · {size(clip.size)}
          </div>
        </div>
        <div className="page-actions">
          {onOpenMatch && at !== null && (
            <button className="btn" onClick={() => onOpenMatch([at, at + duration])} title={t("clip.sourceTip")}>
              <IconMatches size={16} /> {t("clip.source")}
            </button>
          )}
          <ShareButton path={clip.path} notify={notify} />
          <button className="btn" onClick={() => api.reveal(clip.path)}>
            <IconFolder size={16} /> {t("clip.reveal")}
          </button>
          {confirm ? (
            <>
              <button className="btn danger" onClick={remove}>
                {t("common.confirmDelete")}
              </button>
              <button className="btn ghost" onClick={() => setConfirm(false)}>
                {t("common.cancel")}
              </button>
            </>
          ) : (
            <button className="btn" onClick={() => setConfirm(true)}>
              <IconTrash size={16} /> {t("common.delete")}
            </button>
          )}
        </div>
      </div>

      <Player
        videoRef={video}
        src={fileUrl(clip.path)}
        current={current}
        duration={duration}
        onLoadedMetadata={(e) => {
          setDuration(e.currentTarget.duration);
          void e.currentTarget.play().catch(() => {});
        }}
        onSeeking={() => {}}
        timeline={
          <Timeline duration={duration} current={current} events={[]} range={[null, null]} bands={[]} onSeek={seek} />
        }
      />
    </div>
  );
}
