// The window's own title bar (the system one is turned off): logo, drag area
// and minimize / maximize / close. Closing goes through the window's close
// request, so "close to tray" still applies.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import logo from "../assets/logo.png";
import { IconWinClose, IconWinMax, IconWinMin, IconWinRestore } from "./Icons";

export function TitleBar({ title }: { title: string }) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let frame = 0;
    const sync = () => {
      // Resizing fires many events; look at the state once per frame.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void win.isMaximized().then(setMaximized));
    };
    sync();
    const unlisten = win.onResized(sync);
    return () => {
      cancelAnimationFrame(frame);
      void unlisten.then((f) => f());
    };
  }, []);

  const win = getCurrentWindow();
  return (
    <div className="titlebar" data-tauri-drag-region>
      <img className="titlebar-logo" src={logo} alt="" draggable={false} data-tauri-drag-region />
      <span className="titlebar-title" data-tauri-drag-region>
        {title}
      </span>
      <div className="win-controls">
        <button className="win-btn" tabIndex={-1} aria-label="Minimize" onClick={() => void win.minimize()}>
          <IconWinMin />
        </button>
        <button
          className="win-btn"
          tabIndex={-1}
          aria-label={maximized ? "Restore" : "Maximize"}
          onClick={() => void win.toggleMaximize()}
        >
          {maximized ? <IconWinRestore /> : <IconWinMax />}
        </button>
        <button className="win-btn close" tabIndex={-1} aria-label="Close" onClick={() => void win.close()}>
          <IconWinClose />
        </button>
      </div>
    </div>
  );
}
