import { useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { call, desktop } from "../api";
import { message } from "../components/ui";
import type { UpdateInfo, UpdateProgress } from "../domain";
import {
  formatError,
  type Confirmation,
  type UpdateStatus,
} from "../lib/appUtils";

export function useUpdater({
  totalActive,
  setConfirm,
}: {
  totalActive: number;
  setConfirm: (confirmation: Confirmation | null) => void;
}) {
  const [appVersion, setAppVersion] = useState(desktop ? "" : __APP_VERSION__);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>("idle");
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateError, setUpdateError] = useState("");
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(
    null,
  );
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const updateBusyRef = useRef(false);
  const updateInfoRef = useRef<UpdateInfo | null>(null);
  const startupUpdateCheckedRef = useRef(false);
  updateInfoRef.current = updateInfo;

  const checkForUpdates = useCallback(async (silent = false) => {
    if (!desktop || updateBusyRef.current) return;
    updateBusyRef.current = true;
    setUpdateStatus("checking");
    if (!silent) setUpdateError("");
    try {
      const next = await call<UpdateInfo | null>("check_update", {
        automatic: silent,
      });
      setCheckedAt(Date.now());
      setUpdateError("");
      if (next) {
        setUpdateInfo(next);
        setUpdateStatus("available");
        setUpdateDismissed(false);
        if (!silent) message.info(`发现新版本 v${next.version}`);
      } else {
        setUpdateInfo(null);
        setUpdateStatus("up-to-date");
        if (!silent) message.success("当前已是最新版本。");
      }
    } catch (e) {
      if (silent) {
        setUpdateStatus(updateInfoRef.current ? "available" : "idle");
      } else {
        const text = formatError(e);
        setUpdateError(text);
        setUpdateStatus(updateInfoRef.current ? "available" : "error");
        message.error(text);
      }
    } finally {
      updateBusyRef.current = false;
    }
  }, []);

  const installUpdate = useCallback(async () => {
    if (!desktop || updateBusyRef.current) return;
    updateBusyRef.current = true;
    setUpdateStatus("installing");
    setUpdateError("");
    setUpdateProgress({ stage: "downloading", downloaded: 0, total: null });
    try {
      await call("install_update");
    } catch (e) {
      const text = formatError(e);
      setUpdateError(text);
      setUpdateProgress(null);
      setUpdateStatus(updateInfoRef.current ? "available" : "error");
      message.error(text);
    } finally {
      updateBusyRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!desktop) return;
    const unlistenProgress = listen<UpdateProgress>(
      "update-progress",
      (event) => setUpdateProgress(event.payload),
    );
    return () => {
      void unlistenProgress.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!desktop || startupUpdateCheckedRef.current) return;
    startupUpdateCheckedRef.current = true;
    void getVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion(__APP_VERSION__));
    void checkForUpdates(true);
  }, [checkForUpdates]);

  const requestInstallUpdate = () => {
    if (totalActive > 0) {
      setConfirm({
        title: `安装 v${updateInfo?.version ?? ""} 更新？`,
        body: `当前仍有 ${totalActive} 个运行实例。下载并校验安装包后，将先停止全部受管任务，再自动安装并重启软件。`,
        label: "下载并安装",
        action: () => void installUpdate(),
      });
    } else {
      void installUpdate();
    }
  };

  return {
    appVersion,
    updateStatus,
    updateInfo,
    updateError,
    updateProgress,
    updateDismissed,
    setUpdateDismissed,
    checkedAt,
    checkForUpdates,
    requestInstallUpdate,
  };
}
