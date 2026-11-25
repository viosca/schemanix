import { createWebSchemanixApp } from "./aid-bridge.js";

declare const unsafeWindow: (Window & { Schemanix?: unknown }) | undefined;
declare const GM_registerMenuCommand:
  | ((caption: string, onClick: () => void) => void)
  | undefined;

(function bootstrapSchemanixUserscript(): void {
  const app = createWebSchemanixApp();
  app.modal.install();

  const targetWindow =
    typeof unsafeWindow !== "undefined"
      ? unsafeWindow
      : typeof window !== "undefined"
        ? (window as Window & { Schemanix?: unknown })
        : undefined;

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
