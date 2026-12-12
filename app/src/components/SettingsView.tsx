// Settings, saved automatically as they change.
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AudioDevice, AudioMode, Config, ShareStatus, StorageUsage, VideoCodec, VideoQuality } from "../api";
import { api } from "../api";
import { Calibration } from "./Calibration";
import { GameRules } from "./GameRules";
import { HotkeyField } from "./HotkeyField";
import { size } from "../format";
import banner from "../assets/banner.jpg";
import { IconFolder } from "./Icons";
import type { Updates } from "./Update";
import { type Lang, resolveLang, t, useLang, type Key } from "../i18n";

const ENCODER_PREFIX: Record<VideoCodec, string> = { av1: "av1", h265: "hevc", h264: "h264" };
const CODECS: { codec: VideoCodec; label: string; hint: Key }[] = [
  { codec: "av1", label: "AV1", hint: "set.av1Hint" },
  { codec: "h265", label: "H.265", hint: "set.h265Hint" },
  { codec: "h264", label: "H.264", hint: "set.h264Hint" },
];

const QUALITIES: { quality: VideoQuality; label: Key }[] = [
  { quality: "high", label: "set.qualityHigh" },
  { quality: "standard", label: "set.qualityStandard" },
  { quality: "small", label: "set.qualitySmall" },
];

/** null = the game window's own size. */
const RESOLUTIONS: { height: number | null; label: string }[] = [
  { height: null, label: "" }, // "original", translated where it is drawn
  { height: 1440, label: "1440p" },
  { height: 1080, label: "1080p" },
  { height: 720, label: "720p" },
];

// The backend has one combined mode; the UI splits it into "what you hear"
// plus a separate microphone switch so the mic can't be missed.
type AudioSource = "game" | "system";
const AUDIO: { source: AudioSource; label: Key; hint: Key }[] = [
  { source: "game", label: "set.audioGame", hint: "set.audioGameHint" },
  { source: "system", label: "set.audioSystem", hint: "set.audioSystemHint" },
];

function audioSource(mode: AudioMode): AudioSource {
  return mode === "game_and_mic" ? "game" : mode === "system_and_mic" ? "system" : mode;
}

function hasMic(mode: AudioMode): boolean {
  return mode === "game_and_mic" || mode === "system_and_mic";
}

function audioMode(source: AudioSource, mic: boolean): AudioMode {
  if (!mic) return source;
  return source === "game" ? "game_and_mic" : "system_and_mic";
}

export type Category = "recording" | "games" | "storage" | "share" | "app";
const CATEGORIES: { id: Category; label: Key }[] = [
  { id: "recording", label: "set.catRecording" },
  { id: "games", label: "set.catGames" },
  { id: "storage", label: "set.storage" },
  { id: "share", label: "set.share" },
  { id: "app", label: "set.catApp" },
];

export function SettingsView({
  category,
  onCategory,
  notify,
  onSaved,
  updates,
}: {
  category: Category;
  onCategory: (c: Category) => void;
  notify: (message: string, kind?: "error" | "success") => void;
  onSaved: () => void;
  updates: Updates;
}) {
  const [checking, setChecking] = useState(false);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [dir, setDir] = useState("");
  const [ffmpeg, setFfmpeg] = useState<boolean | null>(null);
  const [encoder, setEncoder] = useState<string | null>(null);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [confirmClean, setConfirmClean] = useState(false);
  const [saved, setSaved] = useState(false);
  const { setLang } = useLang();
  const [share, setShare] = useState<ShareStatus | null>(null);
  const [linking, setLinking] = useState<"google" | "onedrive" | null>(null);
  const [mics, setMics] = useState<AudioDevice[]>([]);
  const first = useRef(true);

  useEffect(() => {
    api
      .getConfig()
      .then(setCfg)
      .catch((e) => notify(String(e), "error"));
    api.ffmpegAvailable().then(setFfmpeg);
    api.shareStatus().then(setShare).catch(() => {});
    api
      .listMicrophones()
      .then(setMics)
      .catch(() => {});
    api
      .getAutostart()
      .then(setAutostart)
      .catch(() => {});
  }, [notify]);

  // Which encoder the chosen format ends up using (AV1 falls back to H.264
  // on cards without an AV1 encoder).
  useEffect(() => {
    if (!cfg) return;
    setEncoder(null);
    api
      .encoderName(cfg.video_codec)
      .then(setEncoder)
      .catch(() => {});
  }, [cfg?.video_codec]);

  // Folder usage, and what the limit being set would delete.
  const limitGb = cfg?.storage_limit_gb ?? null;
  const refreshUsage = useCallback(() => {
    api
      .storageUsage(limitGb)
      .then(setUsage)
      .catch(() => {});
  }, [limitGb]);
  useEffect(() => {
    setConfirmClean(false);
    refreshUsage();
  }, [refreshUsage, dir]);

  // The folder the backend uses (it reads the saved config, so this is
  // refreshed again after each autosave).
  useEffect(() => {
    api.recordingsDir().then(setDir);
  }, []);

  // Autosave (debounced) after edits.
  useEffect(() => {
    if (!cfg) return;
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => {
      api
        .saveConfig(cfg)
        .then(() => {
          api.recordingsDir().then(setDir);
          onSaved();
          setSaved(true);
          setTimeout(() => setSaved(false), 1500);
        })
        .catch((e) => notify(String(e), "error"));
    }, 350);
    return () => clearTimeout(t);
  }, [cfg, notify, onSaved]);

  if (!cfg) return <div className="page" />;
  // Show a newly picked folder at once, before the autosave has stored it.
  const shownDir = cfg.recordings_dir ? cfg.recordings_dir.replace(/\//g, "\\") : dir;
  const set = <K extends keyof Config>(k: K, v: Config[K]) => setCfg({ ...cfg, [k]: v });
  const fallback = cfg.video_codec !== "h264" && !!encoder && !encoder.startsWith(ENCODER_PREFIX[cfg.video_codec]);
  // Until the encoder is known, show the controls for the chosen format.
  const av1 = cfg.video_codec === "av1" && !fallback;

  async function toggleAutostart() {
    const next = !autostart;
    try {
      await api.setAutostart(next);
      setAutostart(next);
    } catch (e) {
      notify(String(e), "error");
    }
  }

  async function cleanNow() {
    if (!cfg) return;
    try {
      await api.saveConfig(cfg); // the cleanup reads the saved limit
      const n = await api.cleanStorage();
      notify(t("set.cleaned", { n }), "success");
    } catch (e) {
      notify(String(e), "error");
    }
    setConfirmClean(false);
    refreshUsage();
  }

  async function pickDir() {
    const picked = await open({ directory: true, defaultPath: shownDir });
    if (typeof picked === "string") set("recordings_dir", picked);
  }

  const seg = <T,>(items: { v: T; label: string; title?: string }[], value: T, onPick: (v: T) => void) => (
    <div className="segmented">
      {items.map((i) => (
        <button key={i.label} title={i.title} className={value === i.v ? "on" : ""} onClick={() => onPick(i.v)}>
          {i.label}
        </button>
      ))}
    </div>
  );

  const volume = (key: "audio_volume" | "mic_volume") => (
    <div className="range-wrap">
      <input
        type="range"
        min={0}
        max={200}
        step={5}
        value={cfg[key]}
        onChange={(e) => set(key, Number(e.target.value))}
      />
      <span className="val num">{cfg[key]}%</span>
    </div>
  );

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t("set.title")}</h1>
          <div className="page-sub">{saved ? <span style={{ color: "var(--kill)" }}>{t("set.saved")}</span> : t("set.autosave")}</div>
        </div>
      </div>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t("set.title")}>
          {CATEGORIES.map((c) => (
            <button key={c.id} className={category === c.id ? "on" : ""} onClick={() => onCategory(c.id)}>
              {t(c.label)}
            </button>
          ))}
        </nav>
        <div className="settings">
          {category === "recording" && (
            <>
              <div className="section-title">{t("set.recording")}</div>
              <div className="section">
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.audio")}</b>
                    <span>{t(AUDIO.find((a) => a.source === audioSource(cfg.audio_mode))!.hint)}</span>
                  </div>
                  {seg(
                    AUDIO.map((a) => ({ v: a.source, label: t(a.label), title: t(a.hint) })),
                    audioSource(cfg.audio_mode),
                    (src) => set("audio_mode", audioMode(src, hasMic(cfg.audio_mode))),
                  )}
                </div>
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.volume")}</b>
                  </div>
                  {volume("audio_volume")}
                </div>
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.mic")}</b>
                  </div>
                  <div className="field-control">
                    {hasMic(cfg.audio_mode) && (
                      <select
                        className="select"
                        value={cfg.mic_device ?? ""}
                        onChange={(e) => set("mic_device", e.target.value || null)}
                      >
                        <option value="">{t("set.micDefault")}</option>
                        {mics.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                        {cfg.mic_device && !mics.some((m) => m.id === cfg.mic_device) && (
                          <option value={cfg.mic_device}>{t("set.micMissing")}</option>
                        )}
                      </select>
                    )}
                    <button
                      className={`switch ${hasMic(cfg.audio_mode) ? "on" : ""}`}
                      aria-pressed={hasMic(cfg.audio_mode)}
                      onClick={() =>
                        set("audio_mode", audioMode(audioSource(cfg.audio_mode), !hasMic(cfg.audio_mode)))
                      }
                    />
                  </div>
                </div>
                {hasMic(cfg.audio_mode) && (
                  <div className="field">
                    <div className="field-label">
                      <b>{t("set.micVolume")}</b>
                    </div>
                    {volume("mic_volume")}
                  </div>
                )}
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.format")}</b>
                    {fallback ? (
                      <span className="warn">{t(cfg.video_codec === "h265" ? "set.h265Fallback" : "set.av1Fallback")}</span>
                    ) : (
                      <span>{t(CODECS.find((c) => c.codec === cfg.video_codec)!.hint)}</span>
                    )}
                  </div>
                  <span
                    className="chip"
                    title={encoder?.endsWith("_nvenc") ? t("set.encoderNvenc") : encoder ? t("set.encoder") : t("set.encoderDetecting")}
                  >
                    {encoder ?? "…"}
                  </span>
                  {seg(
                    CODECS.map((c) => ({ v: c.codec, label: c.label, title: t(c.hint) })),
                    cfg.video_codec,
                    (c) => set("video_codec", c),
                  )}
                </div>
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.resolution")}</b>
                    <span>{t("set.resolutionHint")}</span>
                  </div>
                  {seg(
                    RESOLUTIONS.map((r) => ({ v: r.height, label: r.height === null ? t("set.resolutionOriginal") : r.label })),
                    cfg.video_height ?? null,
                    (h) => set("video_height", h),
                  )}
                </div>
                <div className="field">
                  <div className="field-label">
                    <b>FPS</b>
                  </div>
                  {seg(
                    [30, 60].map((f) => ({ v: f, label: String(f) })),
                    cfg.video_fps,
                    (f) => set("video_fps", f),
                  )}
                </div>
                {av1 ? (
                  <div className="field">
                    <div className="field-label">
                      <b>{t("set.quality")}</b>
                    </div>
                    {seg(
                      QUALITIES.map((q) => ({ v: q.quality, label: t(q.label) })),
                      cfg.video_quality,
                      (q) => set("video_quality", q),
                    )}
                  </div>
                ) : (
                  <div className="field">
                    <div className="field-label">
                      <b>{t("set.bitrate")}</b>
                      <span>{t("set.bitrateHint")}</span>
                    </div>
                    <div className="range-wrap">
                      <input
                        type="range"
                        min={6}
                        max={60}
                        step={2}
                        value={cfg.video_bitrate_mbps}
                        onChange={(e) => set("video_bitrate_mbps", Number(e.target.value))}
                      />
                      <span className="val num">{cfg.video_bitrate_mbps} Mbps</span>
                    </div>
                  </div>
                )}
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.location")}</b>
                  </div>
                  <div className="field-control">
                    <span className="path-box" title={shownDir}>
                      {shownDir}
                    </span>
                    <button className="btn" onClick={pickDir}>
                      {t("set.choose")}
                    </button>
                    <button className="btn ghost icon-btn" title={t("common.openFolder")} onClick={() => api.openPath(shownDir)}>
                      <IconFolder size={16} />
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
          {category === "games" && (
            <>
              <div className="section-title">{t("set.gameDetect")}</div>
              <div className="section">
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.autoOther")}</b>
                    <span>{t("set.autoOtherHint")}</span>
                  </div>
                  <button
                    className={`switch ${cfg.auto_detect_games ? "on" : ""}`}
                    aria-pressed={cfg.auto_detect_games}
                    onClick={() => set("auto_detect_games", !cfg.auto_detect_games)}
                  />
                </div>
                {cfg.auto_detect_games && (
                  <GameRules rules={cfg.game_rules} onChange={(rules) => set("game_rules", rules)} notify={notify} />
                )}
              </div>

              <div className="section-title">{t("set.clipRange")}</div>
              <div className="section">
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.before")}</b>
                  </div>
                  <div className="range-wrap">
                    <input
                      type="range"
                      min={2}
                      max={20}
                      step={1}
                      value={cfg.clip_pre_seconds}
                      onChange={(e) => set("clip_pre_seconds", Number(e.target.value))}
                    />
                    <span className="val num">{t("set.seconds", { n: cfg.clip_pre_seconds })}</span>
                  </div>
                </div>
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.after")}</b>
                  </div>
                  <div className="range-wrap">
                    <input
                      type="range"
                      min={1}
                      max={10}
                      step={1}
                      value={cfg.clip_post_seconds}
                      onChange={(e) => set("clip_post_seconds", Number(e.target.value))}
                    />
                    <span className="val num">{t("set.seconds", { n: cfg.clip_post_seconds })}</span>
                  </div>
                </div>
                {ffmpeg === false && (
                  <div className="field">
                    <div className="field-label">
                      <b className="warn">{t("set.noFfmpeg")}</b>
                      <span>winget install Gyan.FFmpeg</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="section-title">{t("set.detect")}</div>
              <div className="section">
                <Calibration
                  region={cfg.killfeed_region}
                  onSaved={(r) => {
                    first.current = true; // already saved by the backend
                    setCfg({ ...cfg, killfeed_region: r });
                  }}
                  notify={notify}
                />
              </div>
            </>
          )}
          {category === "storage" && (
            <>
              <div className="section-title">{t("set.storage")}</div>
              <div className="section">
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.limit")}</b>
                    <span title={t("set.limitTip")}>
                      {usage ? t("set.used", { size: size(usage.used) }) : "…"}
                      {cfg.storage_limit_gb !== null && t("set.overLimitAuto")}
                    </span>
                  </div>
                  <div className="field-control">
                    {cfg.storage_limit_gb !== null && (
                      <div className="range-wrap">
                        <input
                          type="range"
                          min={20}
                          max={2000}
                          step={10}
                          value={cfg.storage_limit_gb}
                          onChange={(e) => set("storage_limit_gb", Number(e.target.value))}
                        />
                        <span className="val num">{cfg.storage_limit_gb} GB</span>
                      </div>
                    )}
                    <button
                      className={`switch ${cfg.storage_limit_gb !== null ? "on" : ""}`}
                      aria-pressed={cfg.storage_limit_gb !== null}
                      onClick={() => set("storage_limit_gb", cfg.storage_limit_gb === null ? 100 : null)}
                    />
                  </div>
                </div>
                {usage && usage.delete_count > 0 && (
                  <div className="field">
                    <div className="field-label">
                      <b className="warn">{t("set.overLimit")}</b>
                      <span>
                        {t("set.willDelete", { n: usage.delete_count, size: size(usage.delete_bytes) })}
                      </span>
                    </div>
                    {confirmClean ? (
                      <div className="field-control">
                        <button className="btn danger" onClick={cleanNow}>
                          {t("set.deleteN", { n: usage.delete_count })}
                        </button>
                        <button className="btn ghost" onClick={() => setConfirmClean(false)}>
                          {t("common.cancel")}
                        </button>
                      </div>
                    ) : (
                      <button className="btn" onClick={() => setConfirmClean(true)}>
                        {t("set.cleanNow")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
          {category === "share" && (
            <>
              <div className="section-title">{t("set.share")}</div>
              <div className="section">
                {(["google", "onedrive"] as const).map((p) => {
                  const name = p === "google" ? "Google Drive" : "OneDrive";
                  const st = share?.[p];
                  return (
                    <div className="field" key={p}>
                      <div className="field-label">
                        <b>{name}</b>
                        <span>
                          {!st?.configured
                            ? t("set.needClientId")
                            : st.connected
                              ? t("set.linked")
                              : t("set.notLinked")}
                        </span>
                      </div>
                      {st?.connected ? (
                        <button
                          className="btn"
                          onClick={() =>
                            api
                              .disconnectAccount(p)
                              .then(() => api.shareStatus().then(setShare))
                              .catch((e) => notify(String(e), "error"))
                          }
                        >
                          {t("set.unlink")}
                        </button>
                      ) : (
                        <button
                          className="btn"
                          disabled={!st?.configured || linking !== null}
                          onClick={async () => {
                            setLinking(p);
                            try {
                              await api.connectAccount(p);
                              setShare(await api.shareStatus());
                              notify(t("set.linkedToast", { name }), "success");
                            } catch (e) {
                              notify(String(e), "error");
                            } finally {
                              setLinking(null);
                            }
                          }}
                        >
                          {linking === p ? t("set.linking") : t("set.link")}
                        </button>
                      )}
                    </div>
                  );
                })}
                <div className="field">
                  <div className="field-label">
                    <b>OAuth Client ID</b>
                    <span>{t("set.clientIdHint")}</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, width: 300 }}>
                    <input
                      className="text-input"
                      placeholder="Google Client ID"
                      value={cfg.google_client_id}
                      onChange={(e) => set("google_client_id", e.target.value)}
                    />
                    <input
                      className="text-input"
                      type="password"
                      placeholder="Google Client Secret"
                      value={cfg.google_client_secret}
                      onChange={(e) => set("google_client_secret", e.target.value)}
                    />
                    <input
                      className="text-input"
                      placeholder="OneDrive Application (client) ID"
                      value={cfg.onedrive_client_id}
                      onChange={(e) => set("onedrive_client_id", e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </>
          )}
          {category === "app" && (
            <>
              <div className="section-title">{t("set.hotkey")}</div>
              <div className="section">
                <HotkeyField
                  value={cfg.manual_hotkey}
                  notify={notify}
                  onChange={(hotkey) => {
                    first.current = true; // already saved by the backend
                    setCfg({ ...cfg, manual_hotkey: hotkey });
                    onSaved();
                  }}
                />
              </div>

              <div className="section-title">{t("set.background")}</div>
              <div className="section">
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.closeToTray")}</b>
                    <span>{t("set.closeToTrayHint")}</span>
                  </div>
                  <button
                    className={`switch ${cfg.close_to_tray ? "on" : ""}`}
                    aria-pressed={cfg.close_to_tray}
                    onClick={() => set("close_to_tray", !cfg.close_to_tray)}
                  />
                </div>
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.autostart")}</b>
                  </div>
                  <button
                    className={`switch ${autostart ? "on" : ""}`}
                    aria-pressed={!!autostart}
                    disabled={autostart === null}
                    onClick={toggleAutostart}
                  />
                </div>
              </div>

              <div className="section-title">{t("set.language")}</div>
              <div className="section">
                <div className="field">
                  <div className="field-label">
                    <b>{t("set.language")}</b>
                    <span>{t("set.languageHint")}</span>
                  </div>
                  {seg(
                    [
                      { v: "zh_TW" as Lang, label: "繁體中文" },
                      { v: "en" as Lang, label: "English" },
                    ],
                    resolveLang(cfg.language),
                    (l) => {
                      setLang(l);
                      set("language", l);
                    },
                  )}
                </div>
              </div>

              <div className="section-title">{t("set.about")}</div>
              <div className="section">
                <img className="about-banner" src={banner} alt="OwnClips" loading="lazy" draggable={false} />
                <div className="field">
                  <div className="field-label">
                    <b>OwnClips {updates.current}</b>
                    {updates.available && <span>{t("set.newVersion", { v: updates.available.version })}</span>}
                  </div>
                  <button
                    className="btn sm"
                    disabled={checking}
                    onClick={async () => {
                      setChecking(true);
                      await updates.check(true);
                      setChecking(false);
                    }}
                  >
                    {checking ? t("set.checking") : t("set.checkUpdate")}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
