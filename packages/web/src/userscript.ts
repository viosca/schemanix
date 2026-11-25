import { createWebSchemanixApp } from "./aid-bridge.js";

declare const unsafeWindow: (Window & { Schemanix?: unknown }) | undefined;
declare const GM_registerMenuCommand:
  | ((caption: string, onClick: () => void) => void)
  | undefined;

(function bootstrapSchemanixUserscript(): void {
  const targetWindow =
    typeof unsafeWindow !== "undefined"
      ? unsafeWindow
      : typeof window !== "undefined"
        ? (window as Window & { Schemanix?: unknown })
        : undefined;

  const app = createWebSchemanixApp({
    windowObj: targetWindow as Window | undefined
  });
  app.modal.install();

  if (targetWindow) {
    targetWindow.Schemanix = app;
  }

  if (typeof GM_registerMenuCommand === "function") {
    try {
      GM_registerMenuCommand("⌨️ Toggle Schemanix Terminal (Alt+Ctrl+`)", () => {
        void app.toggle();
      });
    } catch {
      // Non-fatal outside Tampermonkey
    }
  }
})();
