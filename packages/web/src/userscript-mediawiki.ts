import {
  createMediaWikiWebApp,
  detectMediaWikiSite,
  type MediaWikiWindowLike
} from "./mediawiki-bridge.js";

declare const unsafeWindow: (MediaWikiWindowLike & { Schemanix?: unknown }) | undefined;
declare const GM_registerMenuCommand:
  | ((caption: string, onClick: () => void) => void)
  | undefined;

(function bootstrapMediaWikiUserscript(): void {
  const targetWindow =
    typeof unsafeWindow !== "undefined"
      ? unsafeWindow
      : typeof window !== "undefined"
        ? (window as MediaWikiWindowLike & { Schemanix?: unknown })
        : undefined;

  const site = detectMediaWikiSite(targetWindow);
  if (!site.detected && !/wikipedia|wiktionary|wikisource|wikidata|wikimedia|uesp|wiki/i.test(targetWindow?.location?.hostname || "")) {
    return;
  }
  if (targetWindow?.Schemanix) {
    return;
  }

  const app = createMediaWikiWebApp({
    windowObj: targetWindow
  });
  app.modal.install();

  if (targetWindow) {
    targetWindow.Schemanix = app;
  }

  if (typeof GM_registerMenuCommand === "function") {
    try {
      GM_registerMenuCommand("⌨️ Toggle Schemanix MediaWiki Terminal (Alt+Ctrl+`)", () => {
        void app.toggle();
      });
    } catch {
      // Non-fatal outside Tampermonkey
    }
  }
})();
