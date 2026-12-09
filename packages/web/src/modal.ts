import { computeDiffOps, type EditorOpenOptions } from "@schemanix/shell";
import { DEFAULT_TOGGLE_HOTKEY } from "./index.js";
import type { XtermReadlineController } from "./readline.js";
import {
  SCHEMANIX_MODAL_ATTR,
  SCHEMANIX_MODAL_ROOT_CLASS,
  buildScopedSchemanixCss
} from "./styles.js";

export interface EditorDiffLine {
  kind: "hdr" | "hunk" | "add" | "del" | "ctx" | "empty";
  text: string;
}

/**
 * Computes structured unified diff lines for the modal `Alt+D` pre-save preview.
 */
export function computeUnifiedDiffLines(
  before: string,
  after: string,
  label = "file"
): EditorDiffLine[] {
  if (before === after) {
    return [
      { kind: "hdr", text: `--- a/${label}` },
      { kind: "hdr", text: `+++ b/${label}` },
      { kind: "empty", text: "(No changes)" }
    ];
  }
  const { aCount, bCount, ops } = computeDiffOps(before, after);
  const lines: EditorDiffLine[] = [
    { kind: "hdr", text: `--- a/${label}` },
    { kind: "hdr", text: `+++ b/${label}` },
    { kind: "hunk", text: `@@ -1,${aCount} +1,${bCount} @@` }
  ];
  for (const op of ops) {
    lines.push({
      kind: op.type === "-" ? "del" : op.type === "+" ? "add" : "ctx",
      text: `${op.type}${op.line}`
    });
  }
  return lines;
}

export interface ParsedHotkey {
  alt: boolean;
  ctrl: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
}

export interface KeyboardEventLike {
  key: string;
  code?: string;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat?: boolean;
}

export interface DroppedLocalFile {
  path: string;
  content: Uint8Array;
}

export interface SchemanixModalOptions {
  readline: XtermReadlineController;
  hotkey?: string;
  trapKeyboardEvents?: boolean;
  title?: string;
  initialBadge?: string;
  onBeforeOpen?: () => void | Promise<void>;
  onMountLocalClick?: () => void | Promise<void>;
  onUploadClick?: () => void | Promise<void>;
  onDropFiles?: (files: DroppedLocalFile[]) => void | Promise<void>;
}

const STYLE_ELEMENT_ID = "schemanix-scoped-styles";

export function parseHotkey(spec: string): ParsedHotkey {
  const parts = spec
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);

  let alt = false;
  let ctrl = false;
  let shift = false;
  let meta = false;
  let key = "`";

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "alt" || lower === "option") {
      alt = true;
    } else if (lower === "ctrl" || lower === "control") {
      ctrl = true;
    } else if (lower === "shift") {
      shift = true;
    } else if (lower === "meta" || lower === "cmd" || lower === "command") {
      meta = true;
    } else {
      key = lower === "backquote" ? "`" : part.toLowerCase();
    }
  }

  return { alt, ctrl, shift, meta, key };
}

export function matchesHotkey(event: KeyboardEventLike, spec: string): boolean {
  if (event.repeat) return false;
  const parsed = parseHotkey(spec);
  if (event.altKey !== parsed.alt) return false;
  if (event.shiftKey !== parsed.shift) return false;

  const hasCtrlOrMeta = parsed.meta ? event.metaKey : event.ctrlKey || event.metaKey;
  if (parsed.ctrl && !hasCtrlOrMeta) return false;
  if (!parsed.ctrl && !parsed.meta && (event.ctrlKey || event.metaKey)) return false;
  if (parsed.meta && !event.metaKey) return false;

  const evKey = (event.key || "").toLowerCase();
  if (parsed.key === "`") {
    return evKey === "`" || evKey === "~" || event.code === "Backquote";
  }
  return evKey === parsed.key;
}

/**
 * Lazy-mounted, draggable, resizable dark Xterm.js modal with keystroke isolation.
 */
export class SchemanixModalHost {
  readonly hotkey: string;
  readonly trapKeyboardEvents: boolean;
  private readonly readline: XtermReadlineController;
  private readonly title: string;
  private readonly onBeforeOpen?: () => void | Promise<void>;
  private readonly onMountLocalClick?: () => void | Promise<void>;
  private readonly onUploadClick?: () => void | Promise<void>;
  private readonly onDropFiles?: (files: DroppedLocalFile[]) => void | Promise<void>;

  private rootEl: HTMLElement | null = null;
  private badgeEl: HTMLElement | null = null;
  private terminalHostEl: HTMLElement | null = null;
  private editorOverlayEl: HTMLElement | null = null;
  private editorPathEl: HTMLElement | null = null;
  private editorDiffBtnEl: HTMLButtonElement | null = null;
  private editorFmtBtnEl: HTMLButtonElement | null = null;
  private editorStatusEl: HTMLElement | null = null;
  private editorTextareaEl: HTMLTextAreaElement | null = null;
  private editorDiffEl: HTMLElement | null = null;
  private activeEditorFormat: "json" | "yaml" | "raw" = "raw";
  private originalEditorFormat: "json" | "yaml" | "raw" = "raw";
  private originalEditorContent = "";
  private diffPreviewOpen = false;
  private activeEditorPath = "";
  private activeEditorOptions: EditorOpenOptions | undefined;
  private resizeObserver: ResizeObserver | null = null;
  private fitAddon: { fit(): void } | null = null;
  private xtermInstance: {
    write(data: string): void;
    clear(): void;
    focus(): void;
    dispose(): void;
    onData(cb: (data: string) => unknown): { dispose(): void };
    loadAddon(addon: unknown): void;
    open(container: HTMLElement): void;
    cols: number;
    rows: number;
  } | null = null;

  private mountingPromise: Promise<void> | null = null;
  private visible = false;
  private minimized = false;
  private installed = false;
  private badgeText: string;
  private pendingEditorResolve: ((value: string | null) => void) | null = null;
  private boundGlobalKeydown: ((e: KeyboardEvent) => void) | null = null;

  constructor(options: SchemanixModalOptions) {
    this.readline = options.readline;
    this.hotkey = options.hotkey ?? DEFAULT_TOGGLE_HOTKEY;
    this.trapKeyboardEvents = options.trapKeyboardEvents ?? true;
    this.title = options.title ?? "Schemanix VFS Shell";
    this.badgeText = options.initialBadge ?? "global";
    this.onBeforeOpen = options.onBeforeOpen;
    this.onMountLocalClick = options.onMountLocalClick;
    this.onUploadClick = options.onUploadClick;
    this.onDropFiles = options.onDropFiles;
  }

  get isOpen(): boolean {
    return this.visible;
  }

  get isMounted(): boolean {
    return this.rootEl !== null;
  }

  get element(): HTMLElement | null {
    return this.rootEl;
  }

  install(): void {
    if (this.installed) return;
    const target: EventTarget | undefined =
      typeof document !== "undefined" ? document : typeof window !== "undefined" ? window : undefined;
    if (!target) return;

    this.installed = true;
    this.boundGlobalKeydown = (e: KeyboardEvent) => {
      if (matchesHotkey(e, this.hotkey)) {
        e.preventDefault();
        e.stopPropagation();
        void this.toggle().catch((err) => {
          console.error("[Schemanix] Toggle error:", err);
        });
      }
    };
    target.addEventListener("keydown", this.boundGlobalKeydown as EventListener, true);
  }

  uninstall(): void {
    if (this.boundGlobalKeydown) {
      const target: EventTarget | undefined =
        typeof document !== "undefined" ? document : typeof window !== "undefined" ? window : undefined;
      target?.removeEventListener("keydown", this.boundGlobalKeydown as EventListener, true);
      this.boundGlobalKeydown = null;
    }
    this.installed = false;
    this.destroy();
  }

  setBadge(text: string): void {
    this.badgeText = text;
    if (this.badgeEl) {
      this.badgeEl.textContent = text;
    }
  }

  focusTerminal(): void {
    this.xtermInstance?.focus();
  }

  fit(): void {
    try {
      this.fitAddon?.fit();
    } catch {
      // Ignore layout fit errors while hidden
    }
  }

  async open(): Promise<void> {
    await this.onBeforeOpen?.();
    await this.ensureMounted();
    if (!this.rootEl) return;
    this.visible = true;
    this.minimized = false;
    this.rootEl.classList.remove("schemanix-hidden", "schemanix-minimized");
    this.fit();
    this.focusTerminal();
  }

  close(): void {
    if (!this.rootEl) return;
    this.visible = false;
    this.rootEl.classList.add("schemanix-hidden");
    if (this.pendingEditorResolve) {
      this.closeEditorOverlay(null);
    }
  }

  async toggle(): Promise<void> {
    if (this.visible) {
      this.close();
    } else {
      await this.open();
    }
  }

  destroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.readline.dispose();
    this.xtermInstance?.dispose();
    this.xtermInstance = null;
    this.fitAddon = null;
    this.rootEl?.remove();
    this.rootEl = null;
    this.badgeEl = null;
    this.terminalHostEl = null;
    this.editorOverlayEl = null;
    this.editorPathEl = null;
    this.editorDiffBtnEl = null;
    this.editorFmtBtnEl = null;
    this.editorStatusEl = null;
    this.editorTextareaEl = null;
    this.editorDiffEl = null;
    this.mountingPromise = null;
    this.visible = false;
  }

  private async ensureMounted(): Promise<void> {
    if (this.rootEl) return;
    if (this.mountingPromise) return this.mountingPromise;

    this.mountingPromise = (async () => {
      try {
        if (typeof document === "undefined") {
          throw new Error("SchemanixModalHost requires a browser DOM.");
        }

        if (!document.body) {
          await new Promise<void>((resolveReady) => {
            document.addEventListener("DOMContentLoaded", () => resolveReady(), { once: true });
          });
        }

      if (!document.getElementById(STYLE_ELEMENT_ID)) {
        const styleEl = document.createElement("style");
        styleEl.id = STYLE_ELEMENT_ID;
        styleEl.textContent = buildScopedSchemanixCss();
        document.head.appendChild(styleEl);
      }

      const [xtermMod, fitMod, linksMod] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
        import("@xterm/addon-web-links")
      ]);

      const TerminalCtor =
        (xtermMod as unknown as { Terminal?: new (opts?: unknown) => unknown }).Terminal ??
        (xtermMod as unknown as { default?: { Terminal?: new (opts?: unknown) => unknown } }).default
          ?.Terminal;
      const FitAddonCtor =
        (fitMod as unknown as { FitAddon?: new () => unknown }).FitAddon ??
        (fitMod as unknown as { default?: { FitAddon?: new () => unknown } }).default?.FitAddon;
      const WebLinksAddonCtor =
        (linksMod as unknown as { WebLinksAddon?: new () => unknown }).WebLinksAddon ??
        (linksMod as unknown as { default?: { WebLinksAddon?: new () => unknown } }).default
          ?.WebLinksAddon;

      if (!TerminalCtor || !FitAddonCtor) {
        throw new Error("Failed to load @xterm/xterm or @xterm/addon-fit.");
      }

      const root = document.createElement("div");
      root.className = `${SCHEMANIX_MODAL_ROOT_CLASS} schemanix-hidden`;
      root.setAttribute(SCHEMANIX_MODAL_ATTR, "true");

      const initW = Math.min(window.innerWidth - 32, 820);
      const initH = Math.min(window.innerHeight - 32, 500);
      root.style.width = `${Math.max(420, initW)}px`;
      root.style.height = `${Math.max(260, initH)}px`;
      root.style.left = `${Math.max(8, Math.round((window.innerWidth - Math.max(420, initW)) / 2))}px`;
      root.style.top = `${Math.max(8, Math.round((window.innerHeight - Math.max(260, initH)) / 2))}px`;

      const header = document.createElement("div");
      header.className = "schemanix-header";

      const titleGroup = document.createElement("div");
      titleGroup.className = "schemanix-title-group";

      const logo = document.createElement("span");
      logo.className = "schemanix-logo";
      logo.textContent = this.title;

      const badge = document.createElement("span");
      badge.className = "schemanix-badge";
      badge.id = "schemanix-active-badge";
      badge.textContent = this.badgeText;

      titleGroup.append(logo, badge);

      const controls = document.createElement("div");
      controls.className = "schemanix-controls";

      const mountBtn = document.createElement("button");
      mountBtn.type = "button";
      mountBtn.className = "schemanix-btn";
      mountBtn.textContent = "Mount /local";
      mountBtn.addEventListener("click", () => {
        void this.onMountLocalClick?.();
      });

      const uploadBtn = document.createElement("button");
      uploadBtn.type = "button";
      uploadBtn.className = "schemanix-btn";
      uploadBtn.textContent = "Upload";
      uploadBtn.addEventListener("click", () => {
        void this.onUploadClick?.();
      });

      const minBtn = document.createElement("button");
      minBtn.type = "button";
      minBtn.className = "schemanix-btn";
      minBtn.title = "Minimize / Restore";
      minBtn.textContent = "_";
      minBtn.addEventListener("click", () => {
        this.minimized = !this.minimized;
        root.classList.toggle("schemanix-minimized", this.minimized);
        if (!this.minimized) {
          this.fit();
          this.focusTerminal();
        }
      });

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "schemanix-btn schemanix-btn-close";
      closeBtn.title = `Hide (${this.hotkey})`;
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", () => this.close());

      controls.append(mountBtn, uploadBtn, minBtn, closeBtn);
      header.append(titleGroup, controls);

      const body = document.createElement("div");
      body.className = "schemanix-body";

      const termHost = document.createElement("div");
      termHost.className = "schemanix-terminal-host";
      termHost.addEventListener("mousedown", () => {
        this.focusTerminal();
      });

      const resizeHandles: Array<{ el: HTMLElement; dir: string; cursor: string }> = [];
      const resizeSpecs = [
        { dir: "n", cursor: "ns-resize" },
        { dir: "s", cursor: "ns-resize" },
        { dir: "e", cursor: "ew-resize" },
        { dir: "w", cursor: "ew-resize" },
        { dir: "nw", cursor: "nwse-resize" },
        { dir: "ne", cursor: "nesw-resize" },
        { dir: "sw", cursor: "nesw-resize" },
        { dir: "se", cursor: "nwse-resize" }
      ];
      for (const spec of resizeSpecs) {
        const handle = document.createElement("div");
        handle.className = `schemanix-resize-handle schemanix-resize-${spec.dir}`;
        handle.dataset.schemanixResizeDir = spec.dir;
        if (spec.dir === "se") {
          handle.title = "Drag any edge or corner to resize";
        }
        resizeHandles.push({ el: handle, dir: spec.dir, cursor: spec.cursor });
      }

      const editorOverlay = document.createElement("div");
      editorOverlay.className = "schemanix-editor-overlay schemanix-hidden";

      const editorBar = document.createElement("div");
      editorBar.className = "schemanix-editor-bar";

      const editorPath = document.createElement("span");
      const editorBtns = document.createElement("div");
      editorBtns.className = "schemanix-controls";

      const diffBtn = document.createElement("button");
      diffBtn.type = "button";
      diffBtn.className = "schemanix-btn";
      diffBtn.textContent = "Diff (Alt+D)";

      const fmtToggleBtn = document.createElement("button");
      fmtToggleBtn.type = "button";
      fmtToggleBtn.className = "schemanix-btn schemanix-hidden";
      fmtToggleBtn.textContent = "YAML (Alt+Y)";

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "schemanix-btn";
      saveBtn.textContent = "Save (Ctrl+S)";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "schemanix-btn schemanix-btn-close";
      cancelBtn.textContent = "Cancel (Esc)";

      editorBtns.append(diffBtn, fmtToggleBtn, saveBtn, cancelBtn);
      editorBar.append(editorPath, editorBtns);

      const editorStatus = document.createElement("div");
      editorStatus.className = "schemanix-editor-status schemanix-hidden";

      const editorTextarea = document.createElement("textarea");
      editorTextarea.className = "schemanix-editor-textarea";
      editorTextarea.spellcheck = false;

      const editorDiff = document.createElement("pre");
      editorDiff.className = "schemanix-editor-diff schemanix-hidden";
      editorDiff.tabIndex = 0;

      diffBtn.addEventListener("click", () => {
        this.toggleDiffPreview();
      });
      fmtToggleBtn.addEventListener("click", () => {
        this.toggleEditorFormat();
      });
      saveBtn.addEventListener("click", () => {
        this.commitEditorSave();
      });
      cancelBtn.addEventListener("click", () => {
        this.closeEditorOverlay(null);
      });
      editorTextarea.addEventListener("input", () => {
        this.setEditorError(null);
      });
      editorOverlay.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          this.commitEditorSave();
        } else if (
          e.altKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          (e.key.toLowerCase() === "d" || e.code === "KeyD")
        ) {
          e.preventDefault();
          this.toggleDiffPreview();
        } else if (
          e.altKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          (e.key.toLowerCase() === "y" || e.code === "KeyY")
        ) {
          if (this.activeEditorOptions?.canToggleYaml && this.activeEditorOptions.convertFormat) {
            e.preventDefault();
            if (this.diffPreviewOpen) {
              this.setDiffPreview(false);
            }
            this.toggleEditorFormat();
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          if (this.diffPreviewOpen) {
            this.setDiffPreview(false);
          } else {
            this.closeEditorOverlay(null);
          }
        }
      });

      editorOverlay.append(editorBar, editorStatus, editorTextarea, editorDiff);
      body.append(termHost, editorOverlay);
      root.append(header, body, ...resizeHandles.map((h) => h.el));
      document.body.appendChild(root);

      this.setupDragAndResize(root, header, resizeHandles);
      this.setupEventIsolation(root);

      const terminal = new TerminalCtor({
        cursorBlink: true,
        convertEol: true,
        scrollback: 2000,
        fontFamily:
          'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        fontSize: 13,
        lineHeight: 1.35,
        theme: {
          background: "#0d1117",
          foreground: "#e6edf3",
          cursor: "#58a6ff",
          selectionBackground: "rgba(56, 139, 253, 0.35)"
        }
      }) as NonNullable<SchemanixModalHost["xtermInstance"]>;

      const fitAddon = new FitAddonCtor() as { fit(): void };
      terminal.loadAddon(fitAddon);
      if (WebLinksAddonCtor) {
        terminal.loadAddon(new WebLinksAddonCtor());
      }
      terminal.open(termHost);
      fitAddon.fit();

      this.rootEl = root;
      this.badgeEl = badge;
      this.terminalHostEl = termHost;
      this.editorOverlayEl = editorOverlay;
      this.editorPathEl = editorPath;
      this.editorDiffBtnEl = diffBtn;
      this.editorFmtBtnEl = fmtToggleBtn;
      this.editorStatusEl = editorStatus;
      this.editorTextareaEl = editorTextarea;
      this.editorDiffEl = editorDiff;
      this.xtermInstance = terminal;
      this.fitAddon = fitAddon;

      if (typeof ResizeObserver !== "undefined") {
        this.resizeObserver = new ResizeObserver(() => this.fit());
        this.resizeObserver.observe(termHost);
      }

      this.readline.attachTerminal(terminal, true);
      } catch (err) {
        this.mountingPromise = null;
        console.error("[Schemanix] Failed to mount terminal modal:", err);
        throw err;
      }
    })();

    return this.mountingPromise;
  }

  private setupEventIsolation(root: HTMLElement): void {
    const emacsCtrlKeys = new Set([
      "p",
      "n",
      "r",
      "s",
      "f",
      "b",
      "a",
      "e",
      "d",
      "k",
      "u",
      "w",
      "y",
      "t",
      "g",
      "l"
    ]);
    const emacsAltKeys = new Set(["b", "f", "d", "backspace", "<", ">"]);

    const preventBrowserEmacsConflicts = (e: KeyboardEvent): void => {
      if (!this.trapKeyboardEvents || this.pendingEditorResolve) return;
      if (matchesHotkey(e, this.hotkey)) return;
      const key = (e.key || "").toLowerCase();
      if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && emacsCtrlKeys.has(key)) {
        e.preventDefault();
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && emacsAltKeys.has(key)) {
        e.preventDefault();
      }
    };

    const trapBubbleKey = (e: Event): void => {
      if (!this.trapKeyboardEvents) return;
      if (e.type === "keydown" && matchesHotkey(e as KeyboardEvent, this.hotkey)) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
        return;
      }
      e.stopPropagation();
    };

    root.addEventListener("keydown", preventBrowserEmacsConflicts as EventListener, true);
    root.addEventListener("keydown", trapBubbleKey, false);
    root.addEventListener("keyup", trapBubbleKey, false);
    root.addEventListener("keypress", trapBubbleKey, false);
    root.addEventListener("wheel", (e) => e.stopPropagation(), false);
    root.addEventListener("paste", (e) => e.stopPropagation(), false);

    root.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    root.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.onDropFiles || !e.dataTransfer?.files?.length) return;
      const dropped: DroppedLocalFile[] = [];
      for (const file of Array.from(e.dataTransfer.files)) {
        const buf = await file.arrayBuffer();
        dropped.push({ path: file.name, content: new Uint8Array(buf) });
      }
      await this.onDropFiles(dropped);
    });
  }

  private setupDragAndResize(
    root: HTMLElement,
    header: HTMLElement,
    resizeHandles: Array<{ el: HTMLElement; dir: string; cursor: string }>
  ): void {
    header.addEventListener("pointerdown", (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, .schemanix-resize-handle")) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = root.getBoundingClientRect();
      const origLeft = rect.left;
      const origTop = rect.top;

      header.setPointerCapture?.(e.pointerId);
      const onMove = (mv: PointerEvent): void => {
        const maxLeft = Math.max(8, window.innerWidth - root.offsetWidth - 8);
        const maxTop = Math.max(8, window.innerHeight - 48);
        root.style.left = `${Math.max(8, Math.min(maxLeft, origLeft + (mv.clientX - startX)))}px`;
        root.style.top = `${Math.max(8, Math.min(maxTop, origTop + (mv.clientY - startY)))}px`;
      };
      const onUp = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });

    const minW = 420;
    const minH = 240;

    for (const { el: handle, dir, cursor } of resizeHandles) {
      handle.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || this.minimized) return;
        e.preventDefault();
        e.stopPropagation();

        const startX = e.clientX;
        const startY = e.clientY;
        const rect = root.getBoundingClientRect();
        const origLeft = rect.left;
        const origTop = rect.top;
        const origW = rect.width;
        const origH = rect.height;
        const origRight = rect.right;
        const origBottom = rect.bottom;

        handle.classList.add("resizing");
        document.body.style.cursor = cursor;
        handle.setPointerCapture?.(e.pointerId);

        const onMove = (mv: PointerEvent): void => {
          const dx = mv.clientX - startX;
          const dy = mv.clientY - startY;
          const maxBoundW = Math.max(minW, window.innerWidth - 16);
          const maxBoundH = Math.max(minH, window.innerHeight - 16);

          let newLeft = origLeft;
          let newTop = origTop;
          let newW = origW;
          let newH = origH;

          if (dir.includes("e")) {
            newW = Math.max(minW, Math.min(maxBoundW - origLeft + 8, Math.round(origW + dx)));
          } else if (dir.includes("w")) {
            newLeft = Math.max(8, Math.min(origRight - minW, Math.round(origLeft + dx)));
            newW = Math.max(minW, Math.round(origRight - newLeft));
          }

          if (dir.includes("s")) {
            newH = Math.max(minH, Math.min(maxBoundH - origTop + 8, Math.round(origH + dy)));
          } else if (dir.includes("n")) {
            newTop = Math.max(8, Math.min(origBottom - minH, Math.round(origTop + dy)));
            newH = Math.max(minH, Math.round(origBottom - newTop));
          }

          if (dir.includes("w")) root.style.left = `${newLeft}px`;
          if (dir.includes("n")) root.style.top = `${newTop}px`;
          if (dir.includes("e") || dir.includes("w")) root.style.width = `${newW}px`;
          if (dir.includes("n") || dir.includes("s")) root.style.height = `${newH}px`;
          this.fit();
        };

        const onUp = (): void => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          handle.classList.remove("resizing");
          document.body.style.cursor = "";
          this.fit();
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }
  }

  private setEditorError(message: string | null): void {
    if (!this.editorStatusEl) return;
    if (message) {
      this.editorStatusEl.textContent = message;
      this.editorStatusEl.classList.remove("schemanix-hidden");
    } else {
      this.editorStatusEl.textContent = "";
      this.editorStatusEl.classList.add("schemanix-hidden");
    }
  }

  get isDiffPreviewOpen(): boolean {
    return this.diffPreviewOpen;
  }

  private getBeforeContentInActiveFormat(): string {
    if (
      this.originalEditorFormat !== this.activeEditorFormat &&
      (this.originalEditorFormat === "json" || this.originalEditorFormat === "yaml") &&
      (this.activeEditorFormat === "json" || this.activeEditorFormat === "yaml") &&
      this.activeEditorOptions?.convertFormat
    ) {
      try {
        return this.activeEditorOptions.convertFormat(
          this.originalEditorContent,
          this.originalEditorFormat,
          this.activeEditorFormat
        );
      } catch {
        return this.originalEditorContent;
      }
    }
    return this.originalEditorContent;
  }

  getDiffPreviewLines(): EditorDiffLine[] {
    if (!this.editorTextareaEl) return [];
    const before = this.getBeforeContentInActiveFormat();
    const after = this.editorTextareaEl.value;
    const fmtSuffix =
      this.activeEditorOptions?.canToggleYaml && this.activeEditorFormat !== "raw"
        ? ` [${this.activeEditorFormat.toUpperCase()}]`
        : "";
    return computeUnifiedDiffLines(before, after, `${this.activeEditorPath}${fmtSuffix}`);
  }

  private setDiffPreview(open: boolean): void {
    if (!this.editorTextareaEl || !this.editorDiffEl) return;
    this.diffPreviewOpen = open;
    if (open) {
      const diffLines = this.getDiffPreviewLines();
      this.editorDiffEl.replaceChildren();
      for (const line of diffLines) {
        const row = document.createElement("div");
        row.className = `schemanix-diff-${line.kind}`;
        row.textContent = line.text;
        this.editorDiffEl.appendChild(row);
      }
      this.editorTextareaEl.classList.add("schemanix-hidden");
      this.editorDiffEl.classList.remove("schemanix-hidden");
      this.editorDiffEl.focus();
    } else {
      this.editorDiffEl.classList.add("schemanix-hidden");
      this.editorTextareaEl.classList.remove("schemanix-hidden");
      this.editorTextareaEl.focus();
    }
    this.updateEditorChrome();
  }

  toggleDiffPreview(): boolean {
    if (!this.pendingEditorResolve || !this.editorTextareaEl || !this.editorDiffEl) {
      return false;
    }
    this.setDiffPreview(!this.diffPreviewOpen);
    return true;
  }

  private updateEditorChrome(): void {
    if (this.editorPathEl) {
      const modeTag =
        this.activeEditorOptions?.canToggleYaml && this.activeEditorFormat !== "raw"
          ? ` [${this.activeEditorFormat.toUpperCase()}]`
          : "";
      const diffTag = this.diffPreviewOpen ? " [DIFF]" : "";
      this.editorPathEl.textContent = `Editing${modeTag}${diffTag}: ${this.activeEditorPath}`;
    }
    if (this.editorDiffBtnEl) {
      this.editorDiffBtnEl.textContent = this.diffPreviewOpen ? "Edit (Alt+D)" : "Diff (Alt+D)";
    }
    if (this.editorFmtBtnEl) {
      const showToggle = Boolean(
        this.activeEditorOptions?.canToggleYaml && this.activeEditorOptions.convertFormat
      );
      this.editorFmtBtnEl.classList.toggle("schemanix-hidden", !showToggle);
      if (showToggle) {
        this.editorFmtBtnEl.textContent =
          this.activeEditorFormat === "yaml" ? "JSON (Alt+Y)" : "YAML (Alt+Y)";
      }
    }
  }

  toggleEditorFormat(): boolean {
    if (
      !this.editorTextareaEl ||
      !this.activeEditorOptions?.canToggleYaml ||
      !this.activeEditorOptions.convertFormat ||
      (this.activeEditorFormat !== "json" && this.activeEditorFormat !== "yaml")
    ) {
      return false;
    }
    const nextFormat = this.activeEditorFormat === "yaml" ? "json" : "yaml";
    try {
      const converted = this.activeEditorOptions.convertFormat(
        this.editorTextareaEl.value,
        this.activeEditorFormat,
        nextFormat
      );
      this.editorTextareaEl.value = converted;
      this.activeEditorFormat = nextFormat;
      this.setEditorError(null);
      this.updateEditorChrome();
      return true;
    } catch (err) {
      this.setEditorError(
        `Cannot convert ${this.activeEditorFormat.toUpperCase()} -> ${nextFormat.toUpperCase()}: ${err instanceof Error ? err.message : String(err)}`
      );
      return false;
    }
  }

  private commitEditorSave(): void {
    if (!this.editorTextareaEl) return;
    let value = this.editorTextareaEl.value;
    if (
      this.activeEditorFormat === "yaml" &&
      this.activeEditorOptions?.convertFormat &&
      value.trim() !== ""
    ) {
      try {
        value = this.activeEditorOptions.convertFormat(value, "yaml", "json");
      } catch (err) {
        this.setEditorError(
          `Invalid YAML: ${err instanceof Error ? err.message : String(err)}`
        );
        return;
      }
    }
    this.setEditorError(null);
    this.closeEditorOverlay(value);
  }

  private closeEditorOverlay(result: string | null): void {
    const resolve = this.pendingEditorResolve;
    this.pendingEditorResolve = null;
    this.activeEditorOptions = undefined;
    this.activeEditorFormat = "raw";
    this.originalEditorFormat = "raw";
    this.originalEditorContent = "";
    this.diffPreviewOpen = false;
    this.setEditorError(null);
    if (this.editorDiffEl) {
      this.editorDiffEl.classList.add("schemanix-hidden");
      this.editorDiffEl.replaceChildren();
    }
    if (this.editorTextareaEl) {
      this.editorTextareaEl.classList.remove("schemanix-hidden");
    }
    if (this.editorOverlayEl) {
      this.editorOverlayEl.classList.add("schemanix-hidden");
    }
    this.focusTerminal();
    resolve?.(result);
  }

  openEditor(
    filePath: string,
    initialContent: string,
    signal?: AbortSignal,
    options?: EditorOpenOptions
  ): Promise<string | null> {
    if (!this.editorOverlayEl || !this.editorTextareaEl || !this.editorPathEl) {
      return Promise.resolve(null);
    }
    if (signal?.aborted) {
      return Promise.resolve(null);
    }

    return new Promise<string | null>((resolve) => {
      let onAbort: (() => void) | undefined;
      this.pendingEditorResolve = (val) => {
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
          onAbort = undefined;
        }
        resolve(val);
      };

      if (signal) {
        onAbort = () => this.closeEditorOverlay(null);
        signal.addEventListener("abort", onAbort, { once: true });
      }

      this.activeEditorPath = filePath;
      this.activeEditorOptions = options;
      this.activeEditorFormat = options?.initialFormat ?? "raw";
      this.originalEditorFormat = this.activeEditorFormat;
      this.originalEditorContent = initialContent;
      this.diffPreviewOpen = false;
      if (this.editorDiffEl) {
        this.editorDiffEl.classList.add("schemanix-hidden");
      }
      this.editorTextareaEl!.classList.remove("schemanix-hidden");
      this.setEditorError(null);
      this.updateEditorChrome();
      this.editorTextareaEl!.value = initialContent;
      this.editorOverlayEl!.classList.remove("schemanix-hidden");
      this.editorTextareaEl!.focus();
    });
  }
}
