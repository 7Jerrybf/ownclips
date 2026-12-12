import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ClipSummary, MatchSummary, RecorderStatus, Toast } from "./api";
import { api } from "./api";
import { ClipDetail } from "./components/ClipDetail";
import { HighlightsView } from "./components/HighlightsView";
import { IconClips, IconMatches, IconSettings } from "./components/Icons";
import { MatchDetail } from "./components/MatchDetail";
import { MatchesView } from "./components/MatchesView";
import { type Category, SettingsView } from "./components/SettingsView";
import { Toasts, type ToastItem } from "./components/Toasts";
import { UpdateCard, useUpdates } from "./components/Update";
import { SourcePicker } from "./components/SourcePicker";
import { TitleBar } from "./components/TitleBar";
import { clock, hotkeyLabel } from "./format";
import { resolveLang, t, useLang } from "./i18n";

type Page = "matches" | "highlights" | "settings";

export default function App() {
  const { setLang } = useLang(); // also redraws the app when the language changes
  const [page, setPage] = useState<Page>("matches");
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [open, setOpen] = useState<{ match: MatchSummary; range?: [number, number] } | null>(null);
  const [clips, setClips] = useState<ClipSummary[]>([]);
  const [openClip, setOpenClip] = useState<ClipSummary | null>(null);
  const [clipSecs, setClipSecs] = useState<[number, number]>([8, 3]);
  const [storageLimit, setStorageLimit] = useState<number | null>(null);
  const [category, setCategory] = useState<Category>("recording");
  const [status, setStatus] = useState<RecorderStatus | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [calibrated, setCalibrated] = useState(true);
  const [picking, setPicking] = useState(false);
  const [hotkey, setHotkey] = useState<string | null>(null);
  const nextId = useRef(1);

  const notify = useCallback((message: string, kind: Toast["kind"] = "info") => {
    const id = nextId.current++;
    setToasts((t) => [...t, { id, kind, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  const updates = useUpdates(notify);

  const refreshClips = useCallback(() => {
    api.listClips().then(setClips).catch((e) => notify(String(e), "error"));
  }, [notify]);

  const refresh = useCallback(() => {
    api.listMatches().then(setMatches).catch((e) => notify(String(e), "error"));
    refreshClips();
    api.getConfig().then((c) => {
      setCalibrated(!!c.killfeed_region);
      setHotkey(c.manual_hotkey);
      setClipSecs([c.clip_pre_seconds, c.clip_post_seconds]);
      setStorageLimit(c.storage_limit_gb);
      const lang = resolveLang(c.language);
      setLang(lang);
      // Remember the language picked from the system, so the tray menu and
      // notifications from the backend use it too.
      if (!c.language) api.saveConfig({ ...c, language: lang }).catch(() => {});
    });
  }, [notify, refreshClips, setLang]);

  // A clip was just exported: show it.
  const openClipByPath = useCallback(async (path: string) => {
    const same = (a: string, b: string) => a.replace(/\//g, "\\").toLowerCase() === b.replace(/\//g, "\\").toLowerCase();
    try {
      const list = await api.listClips();
      setClips(list);
      const clip = list.find((c) => same(c.path, path));
      if (clip) {
        setPage("highlights");
        setOpen(null);
        setOpenClip(clip);
      }
    } catch (e) {
      notify(String(e), "error");
    }
  }, [notify]);

  useEffect(() => {
    refresh();
    api.status().then(setStatus);
    api.hotkeyError().then((e) => e && notify(e, "error"));
    const unlisten = [
      listen<RecorderStatus>("recorder-status", (e) => {
        setStatus(e.payload);
        if (e.payload.state === "recording") refresh();
      }),
      listen<Toast>("toast", (e) => notify(e.payload.message, e.payload.kind)),
      listen("library-changed", () => refresh()),
      listen("clips-changed", () => refreshClips()),
    ];
    return () => unlisten.forEach((p) => p.then((f) => f()));
  }, [refresh, refreshClips, notify]);

  // Drop the open clip once it's deleted.
  useEffect(() => {
    setOpenClip((c) => (c && clips.some((x) => x.path === c.path) ? c : null));
  }, [clips]);

  // Keep the open match in sync after a refresh.
  useEffect(() => {
    if (!open) return;
    const m = matches.find((x) => x.video === open.match.video);
    setOpen(m ? { ...open, match: m } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches]);

  const go = (p: Page) => {
    setPage(p);
    setOpen(null);
    setOpenClip(null);
  };

  return (
    <div className="app">
      <TitleBar title="OwnClips" />
      <div className="shell">
      <aside className="sidebar">
        <button
          className={`nav-item ${page === "matches" ? "active" : ""}`}
          title={t("nav.matches")}
          aria-label={t("nav.matches")}
          onClick={() => go("matches")}
        >
          <IconMatches size={22} />
          <span className="nav-label">{t("nav.matches")}</span>
          {matches.length > 0 && <span className="count num">{matches.length}</span>}
        </button>
        <button
          className={`nav-item ${page === "highlights" ? "active" : ""}`}
          title={t("nav.highlights")}
          aria-label={t("nav.highlights")}
          onClick={() => go("highlights")}
        >
          <IconClips size={22} />
          <span className="nav-label">{t("nav.highlights")}</span>
          {clips.length > 0 && <span className="count num">{clips.length}</span>}
        </button>
        <button
          className={`nav-item ${page === "settings" ? "active" : ""}`}
          title={t("nav.settings")}
          aria-label={t("nav.settings")}
          onClick={() => go("settings")}
        >
          <IconSettings size={22} />
          <span className="nav-label">{t("nav.settings")}</span>
        </button>
        <div className="sidebar-spacer" />
        <UpdateCard updates={updates} recording={status?.state === "recording"} />
        <StatusCard
          status={status}
          calibrated={calibrated}
          hotkey={hotkey}
          onFix={() => {
            setCategory("games"); // the killfeed calibration lives there
            go("settings");
          }}
          onRecord={() => setPicking(true)}
          notify={notify}
        />
      </aside>

      <main className="main">
        {open ? (
          <MatchDetail
            key={`${open.match.video}@${open.range?.[0] ?? ""}`}
            match={open.match}
            pre={clipSecs[0]}
            post={clipSecs[1]}
            initialRange={open.range}
            onBack={() => setOpen(null)}
            onExported={openClipByPath}
            notify={notify}
          />
        ) : page === "matches" ? (
          <MatchesView
            matches={matches}
            pre={clipSecs[0]}
            post={clipSecs[1]}
            storageLimit={storageLimit}
            onOpen={(m) => setOpen({ match: m })}
            onExported={openClipByPath}
            onChanged={refresh}
            notify={notify}
          />
        ) : page === "highlights" && openClip ? (
          <ClipDetail
            key={openClip.path}
            clip={openClip}
            onBack={() => setOpenClip(null)}
            onOpenMatch={(() => {
              const match = matches.find((m) => m.video === openClip.source);
              return match && ((range: [number, number]) => setOpen({ match, range }));
            })()}
            notify={notify}
          />
        ) : page === "highlights" ? (
          <HighlightsView clips={clips} onOpen={setOpenClip} notify={notify} />
        ) : null}
        {!open && page === "settings" && (
          <SettingsView category={category} onCategory={setCategory} notify={notify} onSaved={refresh} updates={updates} />
        )}
      </main>
      {picking && (
        <SourcePicker
          notify={notify}
          onClose={() => setPicking(false)}
          onPick={(target) => {
            setPicking(false);
            api.startManual(target).catch((e) => notify(String(e), "error"));
          }}
        />
      )}
      </div>
      <Toasts items={toasts} />
    </div>
  );
}

function StatusCard({
  status,
  calibrated,
  hotkey,
  onFix,
  onRecord,
  notify,
}: {
  status: RecorderStatus | null;
  calibrated: boolean;
  hotkey: string | null;
  onFix: () => void;
  onRecord: () => void;
  notify: (message: string, kind?: Toast["kind"]) => void;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  // Stopping takes a moment; it's over once the status moves on.
  const [stopping, setStopping] = useState(false);
  useEffect(() => setStopping(false), [status?.video]);

  const recording = status?.state === "recording";
  const elapsed = recording && status.started_at ? (Date.now() - status.started_at) / 1000 : 0;
  const keys = hotkey ? hotkeyLabel(hotkey) : null;

  function stop() {
    setStopping(true);
    api.stopManual().catch((e) => {
      setStopping(false);
      notify(String(e), "error");
    });
  }

  if (recording && status.manual) {
    return (
      <div className="status-card recording">
        <button
          className="rec-btn on"
          disabled={stopping}
          title={keys ? t("rec.stopKeys", { keys }) : t("rec.stop")}
          aria-label={t("rec.stop")}
          onClick={stop}
        >
          <span className="rec-dot stop" />
        </button>
        <span className="num status-time" title={status.map ?? undefined}>
          {clock(elapsed)}
        </span>
      </div>
    );
  }
  if (recording) {
    // Manual recordings and games noticed in the foreground report no kills.
    const kd = `${t("kind.kill")} ${status.kills} · ${t("kind.death")} ${status.deaths} · ${t("kind.assist")} ${status.assists}`;
    return (
      <div className="status-card recording" title={`${t("rec.recording")}\n${status.mode} · ${status.map}\n${kd}`}>
        <span className="dot live" />
        <span className="num status-time">{clock(elapsed)}</span>
        <span className="num status-kd" aria-label={kd}>
          <span style={{ color: "var(--kill)" }}>{status.kills}</span>/
          <span style={{ color: "var(--death)" }}>{status.deaths}</span>/
          <span style={{ color: "var(--assist)" }}>{status.assists}</span>
        </span>
      </div>
    );
  }
  return (
    <div className="status-card">
      <button
        className="rec-btn"
        disabled={!status}
        onClick={onRecord}
        title={keys ? t("rec.pickKeys", { keys }) : t("rec.pick")}
        aria-label={t("rec.button")}
      >
        <span className="rec-dot" />
      </button>
      <button
        className="dot-btn"
        title={calibrated ? t("status.standby") : `${t("status.uncalibrated")} · ${t("status.calibrate")}`}
        onClick={calibrated ? undefined : onFix}
        style={calibrated ? { cursor: "default" } : undefined}
      >
        <span className={`dot ${calibrated ? "ok" : "warn"}`} />
        {t(calibrated ? "status.standbyShort" : "status.uncalibratedShort")}
      </button>
    </div>
  );
}
