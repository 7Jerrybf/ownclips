// "分享" menu: upload a recording or clip to Google Drive, OneDrive or
// catbox.moe and copy the link. Remembers links already made for the file.
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import type { ShareProgress, ShareProvider, ShareRecord, ShareStatus } from "../api";
import { api } from "../api";
import { IconShare } from "./Icons";

const NAMES: Record<ShareProvider, string> = {
  google: "Google Drive",
  onedrive: "OneDrive",
  catbox: "catbox.moe",
  litterbox: "Litterbox",
};

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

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

  async function share(provider: ShareProvider) {
    setMenu(false);
    setBusy(provider);
    setPct(null);
    try {
      if (provider === "google" || provider === "onedrive") {
        const acct = status?.[provider];
        if (!acct?.connected) {
          notify(`請在瀏覽器登入 ${NAMES[provider]}…`);
          await api.connectAccount(provider);
          setStatus(await api.shareStatus());
        }
      }
      const rec = await api.shareFile(path, provider);
      setRecord(rec);
      const copied = await copy(rec.url);
      notify(copied ? "分享連結已複製" : "上傳完成", "success");
    } catch (e) {
      notify(String(e), "error");
    } finally {
      setBusy(null);
      setPct(null);
    }
  }

  const label = busy
    ? `上傳到 ${NAMES[busy]}… ${pct === null ? "" : `${Math.round(pct * 100)}%`}`
    : "分享";

  return (
    <div className="share" ref={root}>
      <button className="btn" disabled={disabled || busy !== null} onClick={toggle}>
        <IconShare size={16} /> {label}
      </button>
      {menu && (
        <div className="share-menu">
          {record && (
            <div className="share-last">
              <span>上次分享({NAMES[record.provider]})</span>
              <div className="share-link">
                <input readOnly value={record.url} onFocus={(e) => e.currentTarget.select()} />
                <button
                  className="btn sm"
                  onClick={async () => notify((await copy(record.url)) ? "連結已複製" : "複製失敗", "success")}
                >
                  複製
                </button>
                <button className="btn sm" onClick={() => api.openUrl(record.url).catch((e) => notify(String(e), "error"))}>
                  開啟
                </button>
              </div>
            </div>
          )}
          {(["google", "onedrive"] as const).map((p) => (
            <button key={p} className="share-item" onClick={() => share(p)}>
              <b>{NAMES[p]}</b>
              <span>
                {!status
                  ? "…"
                  : !status[p].configured
                    ? "尚未設定 · 到設定 → 分享"
                    : status[p].connected
                      ? "上傳到你自己的雲端,知道連結的人可看"
                      : "第一次需要登入"}
              </span>
            </button>
          ))}
          <button className="share-item" onClick={() => share("litterbox")}>
            <b>{NAMES.litterbox}</b>
            <span>免登入,公開匿名,72 小時後自動刪除,單檔 ≤ 1 GB</span>
          </button>
          <button className="share-item" onClick={() => share("catbox")}>
            <b>{NAMES.catbox}</b>
            <span>免登入,公開匿名,永久保存,單檔 ≤ 200 MB</span>
          </button>
        </div>
      )}
    </div>
  );
}
