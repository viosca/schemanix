import { createAidWebApp } from "./aid-bridge.js";

declare const unsafeWindow: (Window & { Schemanix?: unknown }) | undefined;
declare const GM_registerMenuCommand:
  | ((caption: string, onClick: () => void) => void)
  | undefined;

(function bootstrapSchemanixAidUserscript(): void {
  const targetWindow =
    typeof unsafeWindow !== "undefined"
      ? unsafeWindow
      : typeof window !== "undefined"
        ? (window as Window & { Schemanix?: unknown })
        : undefined;

  const app = createAidWebApp({
    windowObj: targetWindow as Window | undefined
  });
  app.modal.install();

  if (targetWindow) {
    targetWindow.Schemanix = app;
  }

  if (typeof GM_registerMenuCommand === "function") {
    try {
      GM_registerMenuCommand("⌨️ Toggle Schemanix AI Dungeon Terminal (Alt+Ctrl+`)", () => {
        void app.toggle();
      });
    } catch {
      // Non-fatal outside Tampermonkey
    }
  }
})();
