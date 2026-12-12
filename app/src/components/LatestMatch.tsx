// The newest match, shown large above the cards: its score, its multi-kills
// and one click to watch or export the best highlight.
import { type ReactNode, useState } from "react";
import type { MatchSummary } from "../api";
import { api } from "../api";
import { clock, count, gameLabel, hasKda, shortDate } from "../format";
import { highlights, killLabel } from "../highlights";
import { t } from "../i18n";
import { IconKeep, IconPlay } from "./Icons";
import { thumbTime } from "./MatchesView";
import { Check } from "./Selection";
import { VideoThumb } from "./VideoThumb";

export function LatestMatch({
  match,
  pre,
  post,
  picked,
  selecting,
  onPick,
  onOpen,
  onExported,
  actions,
  notify,
}: {
  match: MatchSummary;
  pre: number;
  post: number;
  picked: boolean;
  /** Something is selected: a click picks instead of opening. */
  selecting: boolean;
  onPick: (on: boolean) => void;
  onOpen: () => void;
  onExported: (path: string) => void;
  /** Keep / reveal / delete buttons. */
  actions: ReactNode;
  notify: (message: string, kind?: "error" | "success") => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [busy, setBusy] = useState(false);
  const { info } = match;
  const kda = hasKda(info.game);
  const ranges = kda ? highlights(match, pre, post) : [];
  // Most kills wins; the earlier one on a tie.
  const best = ranges.reduce<(typeof ranges)[number] | null>((a, h) => (!a || h.kills > a.kills ? h : a), null);
  // "3 kills ×2": how often each multi-kill of three or more happened.
  const multi = new Map<string, number>();
  for (const h of [...ranges].sort((a, b) => b.kills - a.kills)) {
    if (h.kills >= 3) multi.set(killLabel(h.kills), (multi.get(killLabel(h.kills)) ?? 0) + 1);
  }
  const click = () => (selecting ? onPick(!picked) : onOpen());

  async function exportBest() {
    if (!best) return;
    setBusy(true);
    try {
      const path = await api.cutRange(match.video, best.start, best.end);
      notify(t("md.exported", { range: `${clock(best.start)} – ${clock(best.end)}` }), "success");
      onExported(path);
    } catch (e) {
      notify(String(e), "error");
    }
    setBusy(false);
  }

  return (
    <section className={`latest card ${picked ? "picked" : ""}`} aria-label={t("home.latest")}>
      <div className="thumb" onClick={click} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <VideoThumb path={match.video} at={thumbTime(match)} end={thumbTime(match) + 6} hovered={hovered} />
        <div className="shade" />
        <div className="badge-tl">
          {info.game === "league" && <span className="chip">{gameLabel("league")}</span>}
          {info.keep && (
            <span className="chip keep" title={t("matches.kept")}>
              <IconKeep size={12} filled />
            </span>
          )}
        </div>
        <div className="badge-tr card-check" onClick={(e) => e.stopPropagation()}>
          <Check state={picked ? "all" : "none"} onClick={() => onPick(!picked)} />
        </div>
        <div className="corner">
          <span className="map-name">{info.map}</span>
          {!!info.duration && <span className="duration-badge num">{clock(info.duration)}</span>}
        </div>
      </div>

      <div className="latest-info">
        <div className="card-meta num">
          {t("home.latest")} · {info.mode} · {shortDate(info.started_at)}
        </div>
        {kda && (
          <div className="latest-score num">
            {(["kill", "death", "assist"] as const).map((kind) => (
              <div key={kind}>
                <b className={kind}>{count(info.events, kind)}</b>
                <span>{t(`kind.${kind}`)}</span>
              </div>
            ))}
          </div>
        )}
        {ranges.length > 0 && (
          <div className="latest-chips">
            {[...multi].map(([label, n]) => (
              <span key={label} className="chip gold">
                {label} ×{n}
              </span>
            ))}
            <span className="chip">{t("home.clipCount", { n: ranges.length })}</span>
          </div>
        )}
        <div className="latest-actions">
          <button className="btn primary" onClick={onOpen}>
            <IconPlay size={14} /> {ranges.length > 0 ? t("home.watch") : t("home.open")}
          </button>
          {best && (
            <button className="btn" disabled={busy} onClick={exportBest}>
              {busy ? t("home.exporting") : t("home.exportBest")}
            </button>
          )}
          <div className="card-actions">{actions}</div>
        </div>
      </div>
    </section>
  );
}
