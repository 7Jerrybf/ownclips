// "分享" menu: upload a recording or clip to Google Drive, OneDrive, Litterbox
// or catbox.moe and copy the link. The last link stays one click away in the
// copy button next to it; uploading again replaces it.
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import type { ShareProgress, ShareProvider, ShareRecord, ShareStatus } from "../api";
import { api } from "../api";
import { t } from "../i18n";
import { IconCheck, IconShare } from "./Icons";

const NAMES: Record<ShareProvider, string> = {
  google: "Google Drive",
  onedrive: "OneDrive",
  catbox: "catbox.moe",
  litterbox: "Litterbox",
};

/** Litterbox deletes files after this long (see share.rs). */
const LITTERBOX_TTL_MS = 72 * 3600 * 1000;

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const expired = (r: ShareRecord) => r.provider === "litterbox" && Date.now() > r.at + LITTERBOX_TTL_MS;

export function ShareButton({
  path,
  disabled,
  notify,
}: {
  path: string;
  disabled?: boolean;
  notify: (message: string, kind?: "error" | "success") => void;
}) {
  const [menu, setMenu] = useState(false);
  const [status, setStatus] = useState<ShareStatus | null>(null);
  const [record, setRecord] = useState<ShareRecord | null>(null);
  const [busy, setBusy] = useState<ShareProvider | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [justCopied, setJustCopied] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRecord(null);
    api.getShare(path).then(setRecord).catch(() => {});
  }, [path]);

  useEffect(() => {
    const un = listen<ShareProgress>("share-progress", (e) => {
      if (e.payload.path === path && e.payload.total > 0) setPct(e.payload.sent / e.payload.total);
    });
    return () => void un.then((f) => f());
  }, [path]);

  // Close the menu on an outside click.
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);

  function toggle() {
    if (!menu) api.shareStatus().then(setStatus).catch((e) => notify(String(e), "error"));
    setMenu(!menu);
  }

  async function copyLink(url: string) {
    const ok = await copy(url);
    notify(ok ? t("common.linkCopied") : t("common.copyFailed"), ok ? "success" : "error");
    if (ok) {
      setJustCopied(true);
      setTimeout(() => setJustCopied(false), 1500);
    }
  }

  async function share(provider: ShareProvider) {
    setMenu(false);
    setBusy(provider);
    setPct(null);
    try {
      if ((provider === "google" || provider === "onedrive") && !status?.[provider].connected) {
        notify(t("share.login", { name: NAMES[provider] }));
        await api.connectAccount(provider);
        setStatus(await api.shareStatus());
      }
      const rec = await api.shareFile(path, provider); // replaces any earlier link
      setRecord(rec);
      notify((await copy(rec.url)) ? t("share.copied") : t("share.done"), "success");
    } catch (e) {
      notify(String(e), "error");
    } finally {
      setBusy(null);
      setPct(null);
    }
  }

  const label = busy
    ? `${t("share.uploading", { name: NAMES[busy] })} ${pct === null ? "" : `${Math.round(pct * 100)}%`}`
    : t("share.button");
  const gone = record !== null && expired(record);

  return (
    <div className="share" ref={root}>
      <button className="btn" disabled={disabled || busy !== null} onClick={toggle}>
        <IconShare size={16} /> {label}
      </button>
      {record && busy === null && (
        <button
          className="btn"
          disabled={gone}
          title={gone ? t("share.expired") : t("share.copyLinkTip", { name: NAMES[record.provider] })}
          onClick={() => copyLink(record.url)}
        >
          {justCopied ? <IconCheck size={16} /> : <IconShare size={16} />} {t("share.copyLink")}
        </button>
      )}
      {menu && (
        <div className="share-menu">
          {record && (
            <div className="share-last">
              <span>{t("share.last", { name: NAMES[record.provider] })}</span>
              <div className="share-link">
                <input readOnly value={record.url} onFocus={(e) => e.currentTarget.select()} />
                <button className="btn sm" onClick={() => copyLink(record.url)}>
                  {t("common.copy")}
                </button>
                <button className="btn sm" onClick={() => api.openUrl(record.url).catch((e) => notify(String(e), "error"))}>
                  {t("common.open")}
                </button>
              </div>
              {gone && <div className="share-warn">{t("share.expired")}</div>}
            </div>
          )}
          {(["google", "onedrive"] as const).map((p) => (
            <button key={p} className="share-item" onClick={() => share(p)}>
              <b>{NAMES[p]}</b>
              <span>
                {!status
                  ? "…"
                  : !status[p].configured
                    ? t("share.needsSetup")
                    : status[p].connected
                      ? t("share.cloud")
                      : t("share.firstTime")}
              </span>
            </button>
          ))}
          <button className="share-item" onClick={() => share("litterbox")}>
            <b>{NAMES.litterbox}</b>
            <span>{t("share.litterbox")}</span>
          </button>
          <button className="share-item" onClick={() => share("catbox")}>
            <b>{NAMES.catbox}</b>
            <span>{t("share.catbox")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
