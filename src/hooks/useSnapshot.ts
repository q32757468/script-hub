import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, emptySnapshot } from "../api";
import { message } from "../components/ui";
import type { Snapshot } from "../domain";
import { formatError } from "../lib/appUtils";

export function useSnapshot() {
  const [data, setData] = useState<Snapshot>({
    ...emptySnapshot,
    root: desktop ? "" : emptySnapshot.root,
  });
  const lastSnapshotErrorRef = useRef("");

  const refresh = useCallback(async () => {
    if (!desktop) return emptySnapshot;
    const next = await call<Snapshot>("snapshot");
    setData((previous) => {
      const configIdentical =
        JSON.stringify(previous.config) === JSON.stringify(next.config);
      const filesIdentical =
        JSON.stringify(previous.files) === JSON.stringify(next.files);
      const runsIdentical =
        JSON.stringify(previous.runs) === JSON.stringify(next.runs);
      if (
        configIdentical &&
        filesIdentical &&
        runsIdentical &&
        previous.root === next.root &&
        previous.configError === next.configError &&
        previous.runtimeError === next.runtimeError &&
        previous.appError === next.appError
      ) {
        return previous;
      }
      return {
        ...next,
        config: configIdentical ? previous.config : next.config,
        files: filesIdentical ? previous.files : next.files,
        runs: runsIdentical ? previous.runs : next.runs,
      };
    });
    return next;
  }, []);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (!disposed) {
          await refresh();
          lastSnapshotErrorRef.current = "";
        }
      } catch (e) {
        if (!disposed) {
          const text = formatError(e);
          if (text !== lastSnapshotErrorRef.current) {
            lastSnapshotErrorRef.current = text;
            message.error(text, { key: "snapshot-poll" });
          }
        }
      }
      if (!disposed) timer = setTimeout(poll, 1000);
    }
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!desktop) return;
    const unlistenError = listen<string>("hub-error", (event) =>
      message.error(formatError(event.payload)),
    );
    return () => {
      void unlistenError.then((fn) => fn());
    };
  }, []);

  return { data, refresh };
}
