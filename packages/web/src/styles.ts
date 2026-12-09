export const SCHEMANIX_MODAL_ROOT_CLASS = "schemanix-modal-root";
export const SCHEMANIX_MODAL_ATTR = "data-schemanix-modal";

/**
 * Builds self-contained CSS for the Schemanix terminal modal and Xterm.js viewport,
 * strictly scoped under `.schemanix-modal-root` so no styles leak into the host page.
 */
export function buildScopedSchemanixCss(): string {
  const root = `.${SCHEMANIX_MODAL_ROOT_CLASS}`;
  return `
${root} {
  position: fixed;
  z-index: 2147483000;
  display: flex;
  flex-direction: column;
  width: 820px;
  height: 500px;
  min-width: 420px;
  min-height: 240px;
  max-width: calc(100vw - 16px);
  max-height: calc(100vh - 16px);
  background: #0d1117;
  color: #e6edf3;
  border: 1px solid #30363d;
  border-radius: 5px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(255, 255, 255, 0.04);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
  overflow: hidden;
  box-sizing: border-box;
}

${root} *, ${root} *::before, ${root} *::after {
  box-sizing: border-box;
}

${root}.schemanix-hidden {
  display: none !important;
}

${root}.schemanix-minimized {
  height: 38px !important;
  min-height: 38px !important;
}

${root} .schemanix-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 38px;
  padding: 0 10px 0 12px;
  background: #161b22;
  border-bottom: 1px solid #262c36;
  cursor: move;
  user-select: none;
  flex-shrink: 0;
}

${root} .schemanix-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

${root} .schemanix-logo {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #58a6ff;
  white-space: nowrap;
}

${root} .schemanix-badge {
  font-size: 11px;
  line-height: 1.4;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(56, 139, 253, 0.14);
  border: 1px solid rgba(56, 139, 253, 0.32);
  color: #a5d6ff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 260px;
}

${root} .schemanix-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

${root} .schemanix-btn {
  appearance: none;
  border: 1px solid #30363d;
  background: #21262d;
  color: #c9d1d9;
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  padding: 5px 8px;
  border-radius: 5px;
  cursor: pointer;
}

${root} .schemanix-btn:hover {
  background: #30363d;
  color: #f0f6fc;
}

${root} .schemanix-btn-close:hover {
  background: rgba(248, 81, 73, 0.22);
  border-color: rgba(248, 81, 73, 0.55);
  color: #ffa198;
}

${root} .schemanix-body {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  padding: 8px;
  background: #0d1117;
  overflow: hidden;
}

${root} .schemanix-terminal-host {
  width: 100%;
  height: 100%;
  overflow: hidden;
}

${root} .schemanix-resize-handle {
  position: absolute;
  z-index: 45;
  pointer-events: auto;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  box-sizing: border-box;
  background-color: transparent;
}
${root}.schemanix-minimized .schemanix-resize-handle {
  display: none;
}
${root} .schemanix-resize-n {
  top: 0;
  left: 10px;
  right: 10px;
  height: 5px;
  cursor: ns-resize;
}
${root} .schemanix-resize-s {
  bottom: 0;
  left: 10px;
  right: 14px;
  height: 5px;
  cursor: ns-resize;
}
${root} .schemanix-resize-w {
  left: 0;
  top: 10px;
  bottom: 10px;
  width: 5px;
  cursor: ew-resize;
}
${root} .schemanix-resize-e {
  right: 0;
  top: 10px;
  bottom: 14px;
  width: 5px;
  cursor: ew-resize;
}
${root} .schemanix-resize-n:hover,
${root} .schemanix-resize-s:hover,
${root} .schemanix-resize-n.resizing,
${root} .schemanix-resize-s.resizing,
${root} .schemanix-resize-e:hover,
${root} .schemanix-resize-w:hover,
${root} .schemanix-resize-e.resizing,
${root} .schemanix-resize-w.resizing {
  background-color: rgba(88, 166, 255, 0.25);
}
${root} .schemanix-resize-nw {
  top: 0;
  left: 0;
  width: 12px;
  height: 12px;
  cursor: nwse-resize;
  background-repeat: no-repeat;
  background-position: top left;
  background-size: 12px 12px;
}
${root} .schemanix-resize-nw:hover,
${root} .schemanix-resize-nw.resizing {
  background-image: linear-gradient(315deg, transparent 0%, transparent 45%, rgba(88, 166, 255, 0.9) 45%, rgba(88, 166, 255, 0.9) 58%, transparent 58%, transparent 75%, rgba(88, 166, 255, 0.9) 75%, rgba(88, 166, 255, 0.9) 88%, transparent 88%);
}
${root} .schemanix-resize-ne {
  top: 0;
  right: 0;
  width: 10px;
  height: 10px;
  cursor: nesw-resize;
  background-repeat: no-repeat;
  background-position: top right;
  background-size: 10px 10px;
}
${root} .schemanix-resize-ne:hover,
${root} .schemanix-resize-ne.resizing {
  background-image: linear-gradient(45deg, transparent 0%, transparent 45%, rgba(88, 166, 255, 0.9) 45%, rgba(88, 166, 255, 0.9) 58%, transparent 58%, transparent 75%, rgba(88, 166, 255, 0.9) 75%, rgba(88, 166, 255, 0.9) 88%, transparent 88%);
}
${root} .schemanix-resize-sw {
  bottom: 0;
  left: 0;
  width: 12px;
  height: 12px;
  cursor: nesw-resize;
  background-repeat: no-repeat;
  background-position: bottom left;
  background-size: 12px 12px;
}
${root} .schemanix-resize-sw:hover,
${root} .schemanix-resize-sw.resizing {
  background-image: linear-gradient(225deg, transparent 0%, transparent 45%, rgba(88, 166, 255, 0.9) 45%, rgba(88, 166, 255, 0.9) 58%, transparent 58%, transparent 75%, rgba(88, 166, 255, 0.9) 75%, rgba(88, 166, 255, 0.9) 88%, transparent 88%);
}
${root} .schemanix-resize-se {
  right: 0;
  bottom: 0;
  width: 14px;
  height: 14px;
  cursor: nwse-resize;
  background-repeat: no-repeat;
  background-position: bottom right;
  background-size: 12px 12px;
  background-image: linear-gradient(135deg, transparent 0%, transparent 45%, #484f58 45%, #484f58 58%, transparent 58%, transparent 75%, #6e7681 75%, #6e7681 88%, transparent 88%);
}
${root} .schemanix-resize-se:hover,
${root} .schemanix-resize-se.resizing {
  background-image: linear-gradient(135deg, transparent 0%, transparent 45%, rgba(88, 166, 255, 0.9) 45%, rgba(88, 166, 255, 0.9) 58%, transparent 58%, transparent 75%, rgba(88, 166, 255, 0.9) 75%, rgba(88, 166, 255, 0.9) 88%, transparent 88%);
}

${root} .schemanix-editor-overlay {
  position: absolute;
  inset: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  background: #0d1117;
  border-top: 1px solid #30363d;
}

${root} .schemanix-editor-overlay.schemanix-hidden {
  display: none !important;
}

${root} .schemanix-editor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  background: #161b22;
  border-bottom: 1px solid #262c36;
  font-size: 12px;
  color: #d2a8ff;
}

${root} .schemanix-editor-status {
  padding: 4px 10px;
  background: rgba(248, 81, 73, 0.14);
  border-bottom: 1px solid rgba(248, 81, 73, 0.45);
  color: #ffa198;
  font-size: 11px;
}

${root} .schemanix-editor-status.schemanix-hidden {
  display: none !important;
}

${root} .schemanix-editor-textarea {
  flex: 1 1 auto;
  width: 100%;
  border: 0;
  outline: none;
  resize: none;
  padding: 10px 12px;
  background: #0d1117;
  color: #e6edf3;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
}

${root} .schemanix-editor-textarea.schemanix-hidden,
${root} .schemanix-editor-diff.schemanix-hidden {
  display: none !important;
}

${root} .schemanix-editor-diff {
  flex: 1 1 auto;
  margin: 0;
  padding: 10px 12px;
  overflow: auto;
  outline: none;
  background: #0d1117;
  color: #e6edf3;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}

${root} .schemanix-diff-hdr {
  color: #8b949e;
  font-weight: 700;
}

${root} .schemanix-diff-hunk {
  color: #79c0ff;
}

${root} .schemanix-diff-add {
  background: rgba(46, 160, 67, 0.16);
  color: #7ee787;
}

${root} .schemanix-diff-del {
  background: rgba(248, 81, 73, 0.16);
  color: #ffa198;
}

${root} .schemanix-diff-ctx {
  color: #c9d1d9;
}

${root} .schemanix-diff-empty {
  color: #8b949e;
  font-style: italic;
}

/* Scoped @xterm/xterm base CSS */
${root} .xterm {
  cursor: text;
  position: relative;
  user-select: none;
  -ms-user-select: none;
  -webkit-user-select: none;
}

${root} .xterm.focus,
${root} .xterm:focus {
  outline: none;
}

${root} .xterm .xterm-helpers {
  position: absolute;
  top: 0;
  z-index: 5;
}

${root} .xterm .xterm-helper-textarea {
  padding: 0;
  border: 0;
  margin: 0;
  position: absolute;
  opacity: 0;
  left: -9999em;
  top: 0;
  width: 0;
  height: 0;
  z-index: -5;
  white-space: nowrap;
  overflow: hidden;
  resize: none;
}

${root} .xterm .composition-view {
  background: #000;
  color: #FFF;
  display: none;
  position: absolute;
  white-space: nowrap;
  z-index: 1;
}

${root} .xterm .composition-view.active {
  display: block;
}

${root} .xterm .xterm-viewport {
  background-color: #0d1117;
  overflow-y: scroll;
  cursor: default;
  position: absolute;
  right: 0;
  left: 0;
  top: 0;
  bottom: 0;
}

${root} .xterm .xterm-screen {
  position: relative;
}

${root} .xterm .xterm-screen canvas {
  position: absolute;
  left: 0;
  top: 0;
}

${root} .xterm .xterm-scroll-area {
  visibility: hidden;
}

${root} .xterm-char-measure-element {
  display: inline-block;
  visibility: hidden;
  position: absolute;
  top: 0;
  left: -9999em;
  line-height: normal;
}

${root} .xterm.enable-mouse-events {
  cursor: default;
}

${root} .xterm.xterm-cursor-pointer,
${root} .xterm .xterm-cursor-pointer {
  cursor: pointer;
}

${root} .xterm.column-select.focus {
  cursor: crosshair;
}

${root} .xterm .xterm-accessibility:not(.debug),
${root} .xterm .xterm-message {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  right: 0;
  z-index: 10;
  color: transparent;
  pointer-events: none;
}

${root} .xterm .xterm-accessibility-tree:not(.debug) *::selection {
  color: transparent;
}

${root} .xterm .xterm-accessibility-tree {
  user-select: text;
  white-space: pre;
}

${root} .xterm .live-region {
  position: absolute;
  left: -9999px;
  width: 1px;
  height: 1px;
  overflow: hidden;
}

${root} .xterm-dim {
  opacity: 1 !important;
}

${root} .xterm-underline-1 { text-decoration: underline; }
${root} .xterm-underline-2 { text-decoration: double underline; }
${root} .xterm-underline-3 { text-decoration: wavy underline; }
${root} .xterm-underline-4 { text-decoration: dotted underline; }
${root} .xterm-underline-5 { text-decoration: dashed underline; }
${root} .xterm-overline { text-decoration: overline; }
${root} .xterm-overline.xterm-underline-1 { text-decoration: overline underline; }
${root} .xterm-overline.xterm-underline-2 { text-decoration: overline double underline; }
${root} .xterm-overline.xterm-underline-3 { text-decoration: overline wavy underline; }
${root} .xterm-overline.xterm-underline-4 { text-decoration: overline dotted underline; }
${root} .xterm-overline.xterm-underline-5 { text-decoration: overline dashed underline; }
${root} .xterm-strikethrough { text-decoration: line-through; }

${root} .xterm-screen .xterm-decoration-container .xterm-decoration {
  z-index: 6;
  position: absolute;
}

${root} .xterm-screen .xterm-decoration-container .xterm-decoration.xterm-decoration-top-layer {
  z-index: 7;
}

${root} .xterm-decoration-overview-ruler {
  z-index: 8;
  position: absolute;
  top: 0;
  right: 0;
  pointer-events: none;
}

${root} .xterm-decoration-top {
  z-index: 2;
  position: relative;
}
`.trim();
}
