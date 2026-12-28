import { useRef, useState } from "react";
import type { OverviewResult } from "./app-types";
import { isSuccessStatus } from "./app-shared";
import { t } from "@/i18n";
import { launchCompletionNotice, resolveLaunchStatus } from "./launch-status";
import { type LaunchCommandResult, numberOrDefault } from "./app-support";
import type { AppCore } from "./app-core";

export type LaunchDeps = Pick<AppCore, "showNotice" | "run" | "call"> & {
  refreshOverview: (silent?: boolean, force?: boolean) => Promise<OverviewResult | null>;
};

/** 启动、重启、停止 Codex，以及等待启动结果。 */
export function useLaunch({ showNotice, refreshOverview, run, call }: LaunchDeps) {
  const [dreamSkinRestartPending, setDreamSkinRestartPending] = useState(false);
  const [launchForm, setLaunchForm] = useState({
    appPath: "",
    debugPort: "9229",
    helperPort: "57321",
  });
  const prevLaunchStatusRef = useRef<string | null>(null);
  const handledTerminalLaunchRef = useRef<string | null>(null);
  const launchPendingRef = useRef(false);
  const [launchPending, setLaunchPending] = useState(false);

  /** 启动 Codex；返回是否确认启动成功（托盘面板据此决定要不要把主窗口叫出来看提示）。 */
  const launch = async (): Promise<boolean> => {
    if (launchPendingRef.current) return false;
    launchPendingRef.current = true;
    setLaunchPending(true);
    try {
      showNotice(t("启动任务"), t("正在等待 Codex 启动结果…"), "accepted");
      const result = await launchCommand("launch_codex_plus");
      if (!result) return false;
      if (!isSuccessStatus(result.status)) {
        showNotice(t("启动任务"), result.message, result.status);
        return false;
      }
      const completion = await waitForLaunchCompletion(result.launchStartedAtMs);
      showLaunchCompletionNotice(t("启动任务"), completion, result.launchStartedAtMs);
      return Boolean(
        completion
        && resolveLaunchStatus(completion.latest_launch, result.launchStartedAtMs ?? 0) === "success",
      );
    } finally {
      launchPendingRef.current = false;
      setLaunchPending(false);
    }
  };

  const restart = async (syncActiveRelay = false) => {
    if (launchPendingRef.current) return false;
    launchPendingRef.current = true;
    setLaunchPending(true);
    try {
      showNotice(t("重启 Codex"), t("正在等待 Codex 重新启动…"), "accepted");
      const result = await launchCommand("restart_codex_plus", syncActiveRelay);
      if (!result) return false;
      if (!isSuccessStatus(result.status)) {
        showNotice(t("重启 Codex"), result.message, result.status);
        return false;
      }
      if (result.nativeBrowserRestoreFailed) {
        showNotice(t("重启 Codex"), t("原生浏览器文件恢复失败，仍会继续启动。"), "failed");
      }
      const completion = await waitForLaunchCompletion(result.launchStartedAtMs);
      showLaunchCompletionNotice(t("重启 Codex"), completion, result.launchStartedAtMs);
      const succeeded = Boolean(
        completion
        && resolveLaunchStatus(completion.latest_launch, result.launchStartedAtMs ?? 0) === "success",
      );
      if (succeeded) setDreamSkinRestartPending(false);
      return succeeded;
    } finally {
      launchPendingRef.current = false;
      setLaunchPending(false);
    }
  };

  /** 侧栏 Codex 行的「停止」：结束主 Codex，和重启共用停止流程。 */
  const stopCodex = async (): Promise<boolean> => {
    if (launchPendingRef.current) return false;
    launchPendingRef.current = true;
    setLaunchPending(true);
    try {
      const result = await launchCommand("stop_codex_plus");
      if (result) showNotice(t("停止 Codex"), result.message, result.status);
      await refreshOverview(true, true);
      return Boolean(result && isSuccessStatus(result.status));
    } finally {
      launchPendingRef.current = false;
      setLaunchPending(false);
    }
  };

  const launchCommand = async (command: "launch_codex_plus" | "restart_codex_plus" | "stop_codex_plus", syncActiveRelay = false) => {
    const result = await run(() =>
      call<LaunchCommandResult>(command, {
        request: {
          appPath: launchForm.appPath,
          debugPort: numberOrDefault(launchForm.debugPort, 9229),
          helperPort: numberOrDefault(launchForm.helperPort, 57321),
          syncActiveRelay,
        },
      }),
    );
    return result;
  };

  const waitForLaunchCompletion = async (requestStartedAtMs?: number) => {
    if (!requestStartedAtMs) {
      await refreshOverview(true, true);
      return null;
    }
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const result = await refreshOverview(true, true);
      if (result) {
        const resolution = resolveLaunchStatus(result.latest_launch, requestStartedAtMs);
        if (resolution === "success" || resolution === "failed") return result;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 400));
    }
    return refreshOverview(true, true);
  };

  const showLaunchCompletionNotice = (title: string, result: OverviewResult | null, requestedAt?: number) => {
    const notice = launchCompletionNotice(result?.latest_launch ?? null, requestedAt ?? 0);
    showNotice(title, t(notice.message), notice.status);
  };

  return {
    prevLaunchStatusRef,
    handledTerminalLaunchRef,
    setLaunchForm,
    launchForm,
    setDreamSkinRestartPending,
    launch,
    restart,
    stopCodex,
    launchPending,
    dreamSkinRestartPending,
  };
}
