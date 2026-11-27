import type { PagerAction, ShellSession } from "@schemanix/shell";

export interface TerminalLike {
  readonly cols?: number;
  readonly rows?: number;
  write(data: string): void;
  clear?(): void;
  focus?(): void;
  onData(listener: (data: string) => unknown): { dispose(): void } | void;
}

export interface XtermReadlineOptions {
  session: ShellSession;
  terminal?: TerminalLike;
  greeting?: string;
  onExitRequest?: () => void;
}

export function toTerminalText(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

function longestCommonPrefix(values: ReadonlyArray<string>): string {
  if (values.length === 0) return "";
  let prefix = values[0];
  for (let i = 1; i < values.length; i++) {
    const candidate = values[i];
    let j = 0;
    while (j < prefix.length && j < candidate.length && prefix[j] === candidate[j]) {
      j++;
    }
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  return prefix;
}

/**
 * Interactive async Readline controller connecting an Xterm.js terminal instance
 * (or lightweight `TerminalLike` mock) to a `ShellSession`.
 */
export class XtermReadlineController {
  readonly session: ShellSession;
  private terminal?: TerminalLike;
  private dataSubscription?: { dispose(): void };
  private readonly onExitRequest?: () => void;
  private readonly greeting?: string;

  private lineBuffer = "";
  private cursor = 0;
  private historyIndex: number | null = null;
  private savedDraft = "";
  private killRing = "";
  private lastSearchQuery = "";
  private searchState: {
    direction: "reverse" | "forward";
    query: string;
    matchIndex: number | null;
    originalLine: string;
    originalCursor: number;
  } | null = null;
  private running = false;
  private activeAbortController: AbortController | null = null;
  private pendingConfirm: {
    resolve: (accepted: boolean) => void;
    buffer: string;
  } | null = null;
  private pendingPager: ((action: PagerAction) => void) | null = null;
  private pendingPagerSearch: { query: string; promptText: string } | null = null;
  private lastPagerPromptText = "";
  private tabInFlight = false;
  private promptShown = false;

  constructor(options: XtermReadlineOptions) {
    this.session = options.session;
    this.terminal = options.terminal;
    this.greeting = options.greeting;
    this.onExitRequest = options.onExitRequest;
  }

  get buffer(): string {
    return this.lineBuffer;
  }

  get cursorPosition(): number {
    return this.cursor;
  }

  get isBusy(): boolean {
    return this.running;
  }

  attachTerminal(terminal: TerminalLike, writeGreeting = true): void {
    this.dispose();
    this.terminal = terminal;
    const sub = terminal.onData((chunk) => {
      void this.handleInput(chunk);
    });
    if (sub && typeof (sub as { dispose?: unknown }).dispose === "function") {
      this.dataSubscription = sub as { dispose(): void };
    }
    if (writeGreeting && this.greeting) {
      terminal.write(toTerminalText(this.greeting.endsWith("\n") ? this.greeting : `${this.greeting}\n`));
    }
    this.writePrompt();
  }

  dispose(): void {
    this.dataSubscription?.dispose();
    this.dataSubscription = undefined;
  }

  formatPrompt(): string {
    const user = this.session.env.USER || "schemanix";
    const displayPath = this.session.formatPromptPath();
    return `\x1b[1;32m${user}@schemanix\x1b[0m:\x1b[1;34m${displayPath}\x1b[0m$ `;
  }

  getDimensions(): { cols: number; rows: number } {
    return {
      cols: this.terminal?.cols ?? 100,
      rows: this.terminal?.rows ?? 28
    };
  }

  readPagerKey(promptText: string, signal?: AbortSignal): Promise<PagerAction> {
    if (!this.terminal || signal?.aborted) {
      return Promise.resolve("quit");
    }

    return new Promise<PagerAction>((resolve) => {
      let onAbort: (() => void) | undefined;
      const finish = (action: PagerAction): void => {
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
          onAbort = undefined;
        }
        this.pendingPager = null;
        this.pendingPagerSearch = null;
        this.terminal?.write("\r\x1b[2K");
        resolve(action);
      };

      if (signal) {
        onAbort = () => finish("quit");
        signal.addEventListener("abort", onAbort, { once: true });
      }

      this.pendingPager = finish;
      this.pendingPagerSearch = null;
      this.lastPagerPromptText = promptText;
      this.terminal!.write(`\x1b[7m${promptText}\x1b[0m`);
    });
  }

  writePrompt(): void {
    if (!this.terminal) return;
    this.terminal.write(this.formatPrompt());
    this.promptShown = true;
  }

  writeOutput(text: string): void {
    if (!this.terminal || !text) return;
    this.terminal.write(toTerminalText(text));
  }

  writeNotice(message: string): void {
    if (!this.terminal) return;
    if (this.promptShown && !this.running) {
      this.terminal.write(`\r\x1b[2K${toTerminalText(message)}\r\n`);
      this.redrawCurrentLine();
      return;
    }
    this.terminal.write(`${toTerminalText(message)}\r\n`);
  }

  clearScreen(): void {
    this.terminal?.clear?.();
    if (!this.terminal?.clear) {
      this.terminal?.write("\x1b[2J\x1b[H");
    }
  }

  abortActive(): void {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
  }

  confirmPrompt(promptText: string, signal?: AbortSignal): Promise<boolean> {
    if (!this.terminal) {
      return Promise.resolve(false);
    }
    if (signal?.aborted) {
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      let onAbort: (() => void) | undefined;
      const finish = (accepted: boolean): void => {
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
          onAbort = undefined;
        }
        this.pendingConfirm = null;
        resolve(accepted);
      };

      if (signal) {
        onAbort = () => {
          this.terminal?.write("^C\r\n");
          finish(false);
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }

      this.pendingConfirm = {
        buffer: "",
        resolve: finish
      };
      this.terminal!.write(toTerminalText(promptText));
    });
  }

  private redrawCurrentLine(): void {
    if (!this.terminal) return;
    const prompt = this.formatPrompt();
    const tailOffset = this.lineBuffer.length - this.cursor;
    const moveLeft = tailOffset > 0 ? `\x1b[${tailOffset}D` : "";
    this.terminal.write(`\r\x1b[2K${prompt}${this.lineBuffer}${moveLeft}`);
    this.promptShown = true;
  }

  private setLine(nextLine: string, nextCursor = nextLine.length): void {
    this.lineBuffer = nextLine;
    this.cursor = Math.max(0, Math.min(nextLine.length, nextCursor));
    this.redrawCurrentLine();
  }

  private insertText(text: string): void {
    const clean = text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
    if (!clean) return;
    if (this.cursor === this.lineBuffer.length) {
      this.lineBuffer += clean;
      this.cursor += clean.length;
      this.terminal?.write(clean);
    } else {
      const next =
        this.lineBuffer.slice(0, this.cursor) + clean + this.lineBuffer.slice(this.cursor);
      this.setLine(next, this.cursor + clean.length);
    }
  }

  private handleConfirmInput(data: string): void {
    if (!this.pendingConfirm) return;
    for (let i = 0; i < data.length; i++) {
      const ch = data[i];
      if (!this.pendingConfirm) break;
      if (ch === "\x03") {
        this.terminal?.write("^C\r\n");
        this.pendingConfirm.resolve(false);
        break;
      }
      if (ch === "\r" || ch === "\n") {
        this.terminal?.write("\r\n");
        const accepted = /^y(es)?$/i.test(this.pendingConfirm.buffer.trim());
        this.pendingConfirm.resolve(accepted);
        break;
      }
      if (ch === "\x7f" || ch === "\b") {
        if (this.pendingConfirm.buffer.length > 0) {
          this.pendingConfirm.buffer = this.pendingConfirm.buffer.slice(0, -1);
          this.terminal?.write("\b \b");
        }
        continue;
      }
      if (ch >= " ") {
        this.pendingConfirm.buffer += ch;
        this.terminal?.write(ch);
      }
    }
  }

  private findPrevWordStart(line: string, cursor: number): number {
    let idx = Math.max(0, Math.min(line.length, cursor));
    while (idx > 0 && !/[A-Za-z0-9_]/.test(line[idx - 1])) {
      idx--;
    }
    while (idx > 0 && /[A-Za-z0-9_]/.test(line[idx - 1])) {
      idx--;
    }
    return idx;
  }

  private findNextWordEnd(line: string, cursor: number): number {
    let idx = Math.max(0, Math.min(line.length, cursor));
    while (idx < line.length && !/[A-Za-z0-9_]/.test(line[idx])) {
      idx++;
    }
    while (idx < line.length && /[A-Za-z0-9_]/.test(line[idx])) {
      idx++;
    }
    return idx;
  }

  private pushKillRing(killed: string): void {
    if (killed) {
      this.killRing = killed;
    }
  }

  private findHistoryMatch(
    query: string,
    direction: "reverse" | "forward",
    startIndex: number
  ): number | null {
    const history = this.session.history;
    if (history.length === 0 || !query) return null;

    if (direction === "reverse") {
      for (let idx = Math.min(history.length - 1, startIndex); idx >= 0; idx--) {
        if (history[idx].includes(query)) return idx;
      }
      return null;
    }

    for (let idx = Math.max(0, startIndex); idx < history.length; idx++) {
      if (history[idx].includes(query)) return idx;
    }
    return null;
  }

  private renderSearchPrompt(): void {
    if (!this.terminal || !this.searchState) return;
    const label = this.searchState.direction === "reverse" ? "reverse-i-search" : "i-search";
    const failed = this.searchState.query && this.searchState.matchIndex === null ? "failed " : "";
    const matchedLine =
      this.searchState.matchIndex !== null
        ? this.session.history[this.searchState.matchIndex]
        : this.searchState.originalLine;
    this.terminal.write(
      `\r\x1b[2K(${failed}${label})\`${this.searchState.query}': ${matchedLine}`
    );
  }

  private beginHistorySearch(direction: "reverse" | "forward"): void {
    this.searchState = {
      direction,
      query: "",
      matchIndex: null,
      originalLine: this.lineBuffer,
      originalCursor: this.cursor
    };
    this.renderSearchPrompt();
  }

  private acceptSearchBuffer(): void {
    if (!this.searchState) return;
    const accepted =
      this.searchState.matchIndex !== null
        ? this.session.history[this.searchState.matchIndex]
        : this.searchState.originalLine;
    if (this.searchState.matchIndex !== null) {
      this.historyIndex = this.searchState.matchIndex;
    }
    this.searchState = null;
    this.setLine(accepted, accepted.length);
  }

  async handleInput(data: string): Promise<void> {
    if (!data) return;

    if (this.pendingPager) {
      let chunk = data;
      if (!this.pendingPagerSearch && chunk.startsWith("/")) {
        this.pendingPagerSearch = { query: "", promptText: this.lastPagerPromptText };
        this.terminal?.write("\r\x1b[2K/");
        chunk = chunk.slice(1);
        if (!chunk) return;
      }

      if (this.pendingPagerSearch) {
        for (let idx = 0; idx < chunk.length; idx++) {
          if (!this.pendingPager || !this.pendingPagerSearch) break;
          const ch = chunk[idx];
          if (ch === "\r" || ch === "\n") {
            const pattern = this.pendingPagerSearch.query;
            this.pendingPagerSearch = null;
            this.pendingPager({ type: "search", pattern });
            break;
          }
          if (ch === "\x03") {
            this.pendingPagerSearch = null;
            this.pendingPager("quit");
            break;
          }
          if (ch === "\x07" || (ch === "\x1b" && idx === chunk.length - 1)) {
            const origPrompt = this.pendingPagerSearch.promptText;
            this.pendingPagerSearch = null;
            this.terminal?.write(`\r\x1b[2K\x1b[7m${origPrompt}\x1b[0m`);
            break;
          }
          if (ch === "\x7f" || ch === "\b") {
            if (this.pendingPagerSearch.query.length > 0) {
              this.pendingPagerSearch.query = this.pendingPagerSearch.query.slice(0, -1);
              this.terminal?.write(`\r\x1b[2K/${this.pendingPagerSearch.query}`);
            } else {
              const origPrompt = this.pendingPagerSearch.promptText;
              this.pendingPagerSearch = null;
              this.terminal?.write(`\r\x1b[2K\x1b[7m${origPrompt}\x1b[0m`);
            }
            continue;
          }
          if (ch >= " " && ch !== "\x7f") {
            this.pendingPagerSearch.query += ch;
            this.terminal?.write(`\r\x1b[2K/${this.pendingPagerSearch.query}`);
          }
        }
        return;
      }

      if (chunk === "n") {
        this.pendingPager("next-match");
      } else if (chunk === "N") {
        this.pendingPager("prev-match");
      } else if (chunk === "\r" || chunk === "\n" || chunk === "j" || chunk === "J" || chunk === "\x0e" || chunk.startsWith("\x1b[B")) {
        this.pendingPager("line");
      } else if (chunk === " " || chunk === "f" || chunk === "F" || chunk === "\x16" || chunk.startsWith("\x1b[6~")) {
        this.pendingPager("page");
      } else if (
        chunk === "b" ||
        chunk === "B" ||
        chunk === "k" ||
        chunk === "K" ||
        chunk === "\x10" ||
        chunk === "\x1bv" ||
        chunk.startsWith("\x1b[5~") ||
        chunk.startsWith("\x1b[A")
      ) {
        this.pendingPager("back");
      } else if (chunk === "y" || chunk === "Y") {
        this.pendingPager("toggle-yaml");
      } else if (chunk === "q" || chunk === "Q" || chunk.includes("\x03") || chunk.includes("\x07")) {
        this.pendingPager("quit");
      }
      return;
    }

    if (this.pendingConfirm) {
      this.handleConfirmInput(data);
      return;
    }

    if (this.running) {
      if (data.includes("\x03")) {
        this.terminal?.write("^C\r\n");
        this.activeAbortController?.abort();
      }
      return;
    }

    let i = 0;
    while (i < data.length) {
      if (this.running || this.pendingConfirm) return;

      if (this.searchState) {
        const ch = data[i];
        if (ch === "\x12") {
          // Ctrl+R again -> older reverse match (or recall lastSearchQuery if empty)
          this.searchState.direction = "reverse";
          if (!this.searchState.query && this.lastSearchQuery) {
            this.searchState.query = this.lastSearchQuery;
            this.searchState.matchIndex = this.findHistoryMatch(
              this.searchState.query,
              "reverse",
              this.session.history.length - 1
            );
          } else if (this.searchState.query) {
            const nextStart =
              this.searchState.matchIndex !== null
                ? this.searchState.matchIndex - 1
                : this.session.history.length - 1;
            const found = this.findHistoryMatch(this.searchState.query, "reverse", nextStart);
            if (found !== null || this.searchState.matchIndex === null) {
              this.searchState.matchIndex = found;
            }
          }
          this.renderSearchPrompt();
          i++;
          continue;
        }
        if (ch === "\x13") {
          // Ctrl+S -> forward match
          this.searchState.direction = "forward";
          if (!this.searchState.query && this.lastSearchQuery) {
            this.searchState.query = this.lastSearchQuery;
            this.searchState.matchIndex = this.findHistoryMatch(this.searchState.query, "forward", 0);
          } else if (this.searchState.query) {
            const nextStart =
              this.searchState.matchIndex !== null ? this.searchState.matchIndex + 1 : 0;
            const found = this.findHistoryMatch(this.searchState.query, "forward", nextStart);
            if (found !== null || this.searchState.matchIndex === null) {
              this.searchState.matchIndex = found;
            }
          }
          this.renderSearchPrompt();
          i++;
          continue;
        }
        if (ch === "\x07") {
          // Ctrl+G cancels search and restores original line
          const { originalLine, originalCursor } = this.searchState;
          this.searchState = null;
          this.setLine(originalLine, originalCursor);
          i++;
          continue;
        }
        if (ch === "\x03") {
          // Ctrl+C aborts search and resets prompt
          this.searchState = null;
          this.terminal?.write("^C\r\n");
          this.lineBuffer = "";
          this.cursor = 0;
          this.historyIndex = null;
          this.writePrompt();
          i++;
          continue;
        }
        if (ch === "\x7f" || ch === "\b") {
          if (this.searchState.query.length > 0) {
            this.searchState.query = this.searchState.query.slice(0, -1);
            this.searchState.matchIndex = this.searchState.query
              ? this.findHistoryMatch(
                  this.searchState.query,
                  this.searchState.direction,
                  this.searchState.direction === "reverse" ? this.session.history.length - 1 : 0
                )
              : null;
          }
          this.renderSearchPrompt();
          i++;
          continue;
        }
        if (ch === "\r" || ch === "\n") {
          if (ch === "\r" && data[i + 1] === "\n") i++;
          this.acceptSearchBuffer();
          this.terminal?.write("\r\n");
          this.promptShown = false;
          const cmd = this.lineBuffer;
          this.lineBuffer = "";
          this.cursor = 0;
          this.historyIndex = null;
          this.savedDraft = "";
          await this.executeLine(cmd);
          i++;
          continue;
        }
        if (ch >= " " && ch !== "\x7f") {
          this.searchState.query += ch;
          this.lastSearchQuery = this.searchState.query;
          const startIdx =
            this.searchState.matchIndex !== null
              ? this.searchState.matchIndex
              : this.searchState.direction === "reverse"
                ? this.session.history.length - 1
                : 0;
          this.searchState.matchIndex = this.findHistoryMatch(
            this.searchState.query,
            this.searchState.direction,
            startIdx
          );
          this.renderSearchPrompt();
          i++;
          continue;
        }
        // Any other control char / Escape exits search and accepts the matched command
        const isBareEscape = ch === "\x1b" && i === data.length - 1;
        this.acceptSearchBuffer();
        if (isBareEscape) {
          i++;
        }
        continue;
      }

      // ANSI / Meta (Alt) Escape sequences
      if (data[i] === "\x1b") {
        const rest = data.slice(i);
        if (rest.startsWith("\x1b[A")) {
          this.navigateHistory(-1);
          i += 3;
          continue;
        }
        if (rest.startsWith("\x1b[B")) {
          this.navigateHistory(1);
          i += 3;
          continue;
        }
        if (rest.startsWith("\x1b[D")) {
          if (this.cursor > 0) {
            this.cursor--;
            this.terminal?.write("\x1b[D");
          }
          i += 3;
          continue;
        }
        if (rest.startsWith("\x1b[C")) {
          if (this.cursor < this.lineBuffer.length) {
            this.cursor++;
            this.terminal?.write("\x1b[C");
          }
          i += 3;
          continue;
        }
        if (rest.startsWith("\x1b[1;5D") || rest.startsWith("\x1b[1;3D")) {
          this.setLine(this.lineBuffer, this.findPrevWordStart(this.lineBuffer, this.cursor));
          i += 6;
          continue;
        }
        if (rest.startsWith("\x1b[1;5C") || rest.startsWith("\x1b[1;3C")) {
          this.setLine(this.lineBuffer, this.findNextWordEnd(this.lineBuffer, this.cursor));
          i += 6;
          continue;
        }
        if (rest.startsWith("\x1b[H")) {
          this.setLine(this.lineBuffer, 0);
          i += 3;
          continue;
        }
        if (rest.startsWith("\x1b[F")) {
          this.setLine(this.lineBuffer, this.lineBuffer.length);
          i += 3;
          continue;
        }
        if (rest.startsWith("\x1b[1~")) {
          this.setLine(this.lineBuffer, 0);
          i += 4;
          continue;
        }
        if (rest.startsWith("\x1b[4~")) {
          this.setLine(this.lineBuffer, this.lineBuffer.length);
          i += 4;
          continue;
        }
        if (rest.startsWith("\x1b[3~")) {
          if (this.cursor < this.lineBuffer.length) {
            const next =
              this.lineBuffer.slice(0, this.cursor) + this.lineBuffer.slice(this.cursor + 1);
            this.setLine(next, this.cursor);
          }
          i += 4;
          continue;
        }
        if (rest.startsWith("\x1bb") || rest.startsWith("\x1bB")) {
          // Alt+B -> backward-word
          this.setLine(this.lineBuffer, this.findPrevWordStart(this.lineBuffer, this.cursor));
          i += 2;
          continue;
        }
        if (rest.startsWith("\x1bf") || rest.startsWith("\x1bF")) {
          // Alt+F -> forward-word
          this.setLine(this.lineBuffer, this.findNextWordEnd(this.lineBuffer, this.cursor));
          i += 2;
          continue;
        }
        if (rest.startsWith("\x1bd") || rest.startsWith("\x1bD")) {
          // Alt+D -> kill-word
          const wordEnd = this.findNextWordEnd(this.lineBuffer, this.cursor);
          if (wordEnd > this.cursor) {
            this.pushKillRing(this.lineBuffer.slice(this.cursor, wordEnd));
            const next = this.lineBuffer.slice(0, this.cursor) + this.lineBuffer.slice(wordEnd);
            this.setLine(next, this.cursor);
          }
          i += 2;
          continue;
        }
        if (rest.startsWith("\x1b\x7f") || rest.startsWith("\x1b\b")) {
          // Alt+Backspace -> backward-kill-word
          const wordStart = this.findPrevWordStart(this.lineBuffer, this.cursor);
          if (wordStart < this.cursor) {
            this.pushKillRing(this.lineBuffer.slice(wordStart, this.cursor));
            const next = this.lineBuffer.slice(0, wordStart) + this.lineBuffer.slice(this.cursor);
            this.setLine(next, wordStart);
          }
          i += 2;
          continue;
        }
        if (rest.startsWith("\x1b<")) {
          // Alt+< -> beginning-of-history
          if (this.session.history.length > 0) {
            if (this.historyIndex === null) this.savedDraft = this.lineBuffer;
            this.historyIndex = 0;
            this.setLine(this.session.history[0]);
          }
          i += 2;
          continue;
        }
        if (rest.startsWith("\x1b>")) {
          // Alt+> -> end-of-history
          if (this.historyIndex !== null) {
            this.historyIndex = null;
            this.setLine(this.savedDraft);
          }
          i += 2;
          continue;
        }
        // Skip unhandled CSI escape sequence cleanly
        const csiMatch = rest.match(/^\x1b\[[0-9;?]*[A-Za-z~]/);
        if (csiMatch) {
          i += csiMatch[0].length;
          continue;
        }
        i++;
        continue;
      }

      const ch = data[i];

      if (ch === "\x03") {
        // Ctrl+C while idle
        this.terminal?.write("^C\r\n");
        this.lineBuffer = "";
        this.cursor = 0;
        this.historyIndex = null;
        this.writePrompt();
        i++;
        continue;
      }

      if (ch === "\x10") {
        // Ctrl+P -> previous-history
        this.navigateHistory(-1);
        i++;
        continue;
      }

      if (ch === "\x0e") {
        // Ctrl+N -> next-history
        this.navigateHistory(1);
        i++;
        continue;
      }

      if (ch === "\x12") {
        // Ctrl+R -> reverse-search-history
        this.beginHistorySearch("reverse");
        i++;
        continue;
      }

      if (ch === "\x13") {
        // Ctrl+S -> forward-search-history
        this.beginHistorySearch("forward");
        i++;
        continue;
      }

      if (ch === "\x02") {
        // Ctrl+B -> backward-char
        if (this.cursor > 0) {
          this.cursor--;
          this.terminal?.write("\x1b[D");
        }
        i++;
        continue;
      }

      if (ch === "\x06") {
        // Ctrl+F -> forward-char
        if (this.cursor < this.lineBuffer.length) {
          this.cursor++;
          this.terminal?.write("\x1b[C");
        }
        i++;
        continue;
      }

      if (ch === "\x04") {
        // Ctrl+D -> delete-char or exit on empty line
        if (this.lineBuffer.length === 0) {
          this.onExitRequest?.();
        } else if (this.cursor < this.lineBuffer.length) {
          const next =
            this.lineBuffer.slice(0, this.cursor) + this.lineBuffer.slice(this.cursor + 1);
          this.setLine(next, this.cursor);
        }
        i++;
        continue;
      }

      if (ch === "\x14") {
        // Ctrl+T -> transpose-chars
        if (this.lineBuffer.length >= 2 && this.cursor > 0) {
          const swapPos = this.cursor === this.lineBuffer.length ? this.cursor - 1 : this.cursor;
          const next =
            this.lineBuffer.slice(0, swapPos - 1) +
            this.lineBuffer[swapPos] +
            this.lineBuffer[swapPos - 1] +
            this.lineBuffer.slice(swapPos + 1);
          const nextCursor = Math.min(this.lineBuffer.length, swapPos + 1);
          this.setLine(next, nextCursor);
        }
        i++;
        continue;
      }

      if (ch === "\x19") {
        // Ctrl+Y -> yank kill-ring
        if (this.killRing) {
          this.insertText(this.killRing);
        }
        i++;
        continue;
      }

      if (ch === "\x01") {
        // Ctrl+A -> Home
        this.setLine(this.lineBuffer, 0);
        i++;
        continue;
      }

      if (ch === "\x05") {
        // Ctrl+E -> End
        this.setLine(this.lineBuffer, this.lineBuffer.length);
        i++;
        continue;
      }

      if (ch === "\x15") {
        // Ctrl+U -> unix-line-discard
        this.pushKillRing(this.lineBuffer.slice(0, this.cursor));
        this.setLine(this.lineBuffer.slice(this.cursor), 0);
        i++;
        continue;
      }

      if (ch === "\x0b") {
        // Ctrl+K -> kill-line
        this.pushKillRing(this.lineBuffer.slice(this.cursor));
        this.setLine(this.lineBuffer.slice(0, this.cursor), this.cursor);
        i++;
        continue;
      }

      if (ch === "\x17") {
        // Ctrl+W -> unix-word-rubout
        const before = this.lineBuffer.slice(0, this.cursor).replace(/\S+\s*$/, "");
        this.pushKillRing(this.lineBuffer.slice(before.length, this.cursor));
        const after = this.lineBuffer.slice(this.cursor);
        this.setLine(before + after, before.length);
        i++;
        continue;
      }

      if (ch === "\x0c") {
        // Ctrl+L -> clear screen and keep line
        this.clearScreen();
        this.redrawCurrentLine();
        i++;
        continue;
      }

      if (ch === "\x7f" || ch === "\b") {
        if (this.cursor > 0) {
          if (this.cursor === this.lineBuffer.length) {
            this.lineBuffer = this.lineBuffer.slice(0, -1);
            this.cursor--;
            this.terminal?.write("\b \b");
          } else {
            const next =
              this.lineBuffer.slice(0, this.cursor - 1) + this.lineBuffer.slice(this.cursor);
            this.setLine(next, this.cursor - 1);
          }
        }
        i++;
        continue;
      }

      if (ch === "\t") {
        await this.handleTabComplete();
        i++;
        continue;
      }

      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && data[i + 1] === "\n") {
          i++;
        }
        this.terminal?.write("\r\n");
        this.promptShown = false;
        const cmd = this.lineBuffer;
        this.lineBuffer = "";
        this.cursor = 0;
        this.historyIndex = null;
        this.savedDraft = "";
        await this.executeLine(cmd);
        i++;
        continue;
      }

      // Batch consecutive printable characters for responsive typing & paste
      let end = i + 1;
      while (
        end < data.length &&
        data[end] >= " " &&
        data[end] !== "\x7f" &&
        data[end] !== "\x1b"
      ) {
        end++;
      }
      this.insertText(data.slice(i, end));
      i = end;
    }
  }

  private navigateHistory(delta: -1 | 1): void {
    const history = this.session.history;
    if (history.length === 0) return;

    if (delta === -1) {
      if (this.historyIndex === null) {
        this.savedDraft = this.lineBuffer;
        this.historyIndex = history.length - 1;
      } else if (this.historyIndex > 0) {
        this.historyIndex--;
      }
      this.setLine(history[this.historyIndex]);
      return;
    }

    if (this.historyIndex === null) return;
    if (this.historyIndex < history.length - 1) {
      this.historyIndex++;
      this.setLine(history[this.historyIndex]);
    } else {
      this.historyIndex = null;
      this.setLine(this.savedDraft);
    }
  }

  private async handleTabComplete(): Promise<void> {
    if (this.tabInFlight) return;
    this.tabInFlight = true;
    try {
      const prefix = this.lineBuffer.slice(0, this.cursor);
      const { completions, token } = await this.session.complete(prefix);
      if (completions.length === 0) return;

      const tokenStart = this.cursor - token.length;
      const beforeToken = this.lineBuffer.slice(0, tokenStart);
      const afterCursor = this.lineBuffer.slice(this.cursor);

      if (completions.length === 1) {
        const chosen = completions[0];
        const suffix = chosen.endsWith("/") ? "" : " ";
        const nextLine = `${beforeToken}${chosen}${suffix}${afterCursor}`;
        this.setLine(nextLine, beforeToken.length + chosen.length + suffix.length);
        return;
      }

      const common = longestCommonPrefix(completions);
      if (common.length > token.length) {
        const nextLine = `${beforeToken}${common}${afterCursor}`;
        this.setLine(nextLine, beforeToken.length + common.length);
        return;
      }

      this.terminal?.write(`\r\n${completions.join("  ")}\r\n`);
      this.redrawCurrentLine();
    } finally {
      this.tabInFlight = false;
    }
  }

  async executeLine(rawCommand: string): Promise<void> {
    const trimmed = rawCommand.trim();
    if (!trimmed) {
      this.writePrompt();
      return;
    }

    if (trimmed === "exit" || trimmed === "quit") {
      this.onExitRequest?.();
      this.writePrompt();
      return;
    }

    this.running = true;
    const controller = new AbortController();
    this.activeAbortController = controller;
    try {
      await this.session.execute(trimmed, {
        signal: controller.signal,
        onStdout: (chunk) => this.writeOutput(chunk),
        onStderr: (chunk) => this.writeOutput(`\x1b[31m${chunk}\x1b[0m`)
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.writeOutput(`\x1b[31mschemanix: ${msg}\n\x1b[0m`);
    } finally {
      this.activeAbortController = null;
      this.running = false;
      this.writePrompt();
    }
  }
}
