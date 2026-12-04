import {
  VFSError,
  type DriverCapabilities,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";

export interface CommandOptionSpec {
  flags: string;
  description: string;
}

export interface CommandManualSpec {
  name: string;
  summary: string;
  synopsis: string | string[];
  options?: CommandOptionSpec[];
  notes?: string[];
  examples?: string[];
}

export const COMMAND_SPECS: Record<string, CommandManualSpec> = {
  schemanix: {
    name: "schemanix",
    summary: "Schemanix Virtual Filesystem & POSIX Shell Overview",
    synopsis: [
      "cd /home/<user>/workspace",
      "ls -lH /bin",
      "<command> -h | --help [-y | --yaml]",
      "man [-y | -j] <command|topic>"
    ],
    notes: [
      "Paths are unified under one POSIX tree: /bin (JSON command specs), /etc (system config), /home/<user> (workspace, profile, settings), /search (public catalog), and /local (optional host directory).",
      "JSON nodes (mode j:ro / j:rw) act simultaneously as files (cat, json, patch, yaml, toon, gron) and traversable directories (cd, ls, grep).",
      "Command substitution $(...) and `...` defaults to newline splitting so entity names and usernames with spaces stay intact unquoted; tilde supports quoted names via ~'User Name'.",
      "Environment variables persist via `export -s KEY=VAL` to ~/settings (falling back to ~/.bashrc). Set `SNX_FORMAT=json|yaml|toon|gron` (check with `printenv SNX_FORMAT`) to control default unpiped stdout views while keeping pipes/redirects canonical JSON."
    ],
    examples: [
      "man ls",
      "ls --help -y",
      "cd $(ownerof item_42)",
      "cd ~'Ada Lovelace'/projects",
      "cat -y /bin/json",
      "export -s SNX_FORMAT=yaml"
    ]
  },
  pwd: {
    name: "pwd",
    summary: "print current working directory",
    synopsis: "pwd"
  },
  cd: {
    name: "cd",
    summary: "change current working directory",
    synopsis: "cd [-o | --owner] [dir | id | - | ~ | ~user | ~'User Name']",
    options: [
      { flags: "-o, --owner", description: "jump to /home/<owner> of [dir|id] (or current directory if omitted)" }
    ],
    examples: [
      "cd -o project_alpha",
      "cd -o item_42",
      "cd -o",
      "cd ~ada/projects",
      "cd ~'Ada Lovelace'/projects"
    ]
  },
  ls: {
    name: "ls",
    summary: "list directory contents",
    synopsis: "ls [-la1HitSrTvNUd] [-O cols] [-s field] [-w expr] [path...]",
    options: [
      { flags: "-l, --long", description: "long listing (tag, id, owner, size/metric, date with year, name)" },
      { flags: "-H, --human-readable", description: "human-readable byte sizes and counts" },
      { flags: "-T, --full-time", description: "long listing with YYYY-MM-DD-HH:MM:SS.TZ timestamps" },
      { flags: "-O, --stats <cols>", description: "include stat columns (owner,type,flags,tags,all, or driver columns)" },
      { flags: "-v, --verbose", description: "long listing showing all available stat columns + header" },
      { flags: "-s, --sort <field>", description: "sort by field (name,time,size,owner,mode,type, or metadata key; prefix -/+)" },
      { flags: "-w, --where <expr>", description: "filter by attribute expression (e.g. -w 'size>=1k' -w 'pin && !prv' -w tags~featured -w json)" },
      { flags: "-U, --unsorted", description: "preserve underlying array/entry order" },
      { flags: "-N, --literal", description: "literal unquoted names (disable TTY shell quoting)" },
      { flags: "-d, --directory", description: "list directories and j:* JSON nodes themselves rather than their contents" },
      { flags: "-a, --all", description: "include dotfiles and . / .." },
      { flags: "-i, --inode", description: "show shortId/id in grid mode" },
      { flags: "-1, --one", description: "one entry per line" },
      { flags: "-t, --time", description: "sort by modified time descending" },
      { flags: "-S, --size", description: "sort by size/metric descending" },
      { flags: "-r, --reverse", description: "reverse sort order" }
    ]
  },
  cat: {
    name: "cat",
    summary: "concatenate and print files (with optional JSON/YAML/TOON projection)",
    synopsis: "cat [-njyt] [file...]",
    options: [
      { flags: "-n, --number", description: "number all output lines" },
      { flags: "-j, --json", description: "force canonical JSON output (overriding SNX_FORMAT)" },
      { flags: "-y, --yaml", description: "convert JSON files to YAML when printing" },
      { flags: "-t, --toon", description: "convert JSON files to compact TOON when printing" }
    ]
  },
  json: {
    name: "json",
    summary: "format, query, project, filter, or atomically update JSON nodes/files",
    synopsis: [
      "json [-r | --raw] [-c | --compact] [-j | -y | -t] [.path | query] [file...]",
      "json [-i | --in-place] [-s .path=val ...] [file...]"
    ],
    options: [
      { flags: "-r, --raw", description: "output strings without quotes" },
      { flags: "-c, --compact", description: "compact single-line JSON output" },
      { flags: "-j, --json", description: "force JSON output (overriding SNX_FORMAT)" },
      { flags: "-y, --yaml", description: "render query result as YAML" },
      { flags: "-t, --toon", description: "render query result in compact TOON format" },
      { flags: "-i, --in-place", description: "write updated JSON back to file atomically" },
      { flags: "-s, --set <.path=val>", description: "assign a JSON path before printing or saving" }
    ],
    examples: [
      "json -r .title records/alpha",
      "json '.[].title' ..",
      "json -t 'select(.pinned)' records",
      "json -i -s .pinned=true -s .tags='[\"core\"]' ."
    ]
  },
  patch: {
    name: "patch",
    summary: "merge JSON object updates into target JSON node(s) in a single writeFile",
    synopsis: [
      "echo '{\"k\":\"v\"}' | patch [target...]",
      "patch [-f patch.json] [-n | --dry-run] [-c] [target...] ['{\"k\":\"v\"}']"
    ]
  },
  yaml: {
    name: "yaml",
    summary: "convert between JSON and YAML",
    synopsis: "yaml [-j | --json] [file...]",
    options: [
      { flags: "-j, --json", description: "convert YAML input to pretty JSON" }
    ]
  },
  toon: {
    name: "toon",
    summary: "render JSON/YAML in Token-Oriented Object Notation (TOON) for LLM token efficiency",
    synopsis: "toon [-T | --tab] [-d <,|tab|\\|> | --delimiter <delim>] [file...]",
    options: [
      { flags: "-T, --tab", description: "use tab delimiter instead of comma" },
      { flags: "-d, --delimiter <delim>", description: "field delimiter: ',' (default), 'tab', or '|'" }
    ],
    examples: [
      "toon storyCards",
      "toon -T records",
      "json -t 'select(.isPinned)' storyCards"
    ]
  },
  gron: {
    name: "gron",
    summary: "flatten JSON/YAML into greppable path=value lines (and reconstruct with -u)",
    synopsis: "gron [-u | --ungron] [-b | --bare] [-s | --sort] [-c | --compact] [file...]",
    options: [
      { flags: "-u, --ungron", description: "reconstruct JSON from gron assignment lines" },
      { flags: "-b, --bare", description: "omit 'json' prefix, trailing ';', and non-empty container lines" },
      { flags: "-s, --sort", description: "sort object keys alphabetically when flattening" },
      { flags: "-c, --compact", description: "output single-line compact JSON when using -u" }
    ],
    examples: [
      "gron records",
      "gron -b adventure.json",
      "gron records | grep -i molly",
      "gron records | grep -i molly | ungron"
    ]
  },
  ungron: {
    name: "ungron",
    summary: "reconstruct JSON from greppable gron path=value lines (alias for gron -u)",
    synopsis: "ungron [-c | --compact] [file...]",
    options: [
      { flags: "-c, --compact", description: "output single-line compact JSON" }
    ],
    examples: [
      "gron records | grep -i molly | ungron",
      "gron -b item.json | ungron -c"
    ]
  },
  pushd: {
    name: "pushd",
    summary: "push current directory onto stack and cd to directory (or swap top 2)",
    synopsis: "pushd [dir]"
  },
  popd: {
    name: "popd",
    summary: "pop directory from stack and cd into it",
    synopsis: "popd"
  },
  dirs: {
    name: "dirs",
    summary: "display directory stack",
    synopsis: "dirs [-cpv]"
  },
  grep: {
    name: "grep",
    summary: "search lines matching a pattern",
    synopsis: "grep [-inrRvlc] <pattern> [path...]",
    options: [
      { flags: "-i", description: "case-insensitive matching" },
      { flags: "-n", description: "prefix matching lines with line numbers" },
      { flags: "-r, -R", description: "search directories recursively" },
      { flags: "-v", description: "invert match sense" },
      { flags: "-l", description: "list only matching file paths" },
      { flags: "-c", description: "print only match counts per file" }
    ]
  },
  head: {
    name: "head",
    summary: "output the first lines of files",
    synopsis: "head [-n count] [file...]"
  },
  tail: {
    name: "tail",
    summary: "output the last lines of files (or follow updates with -f)",
    synopsis: "tail [-n count] [-f] [-s seconds] [file...]"
  },
  watch: {
    name: "watch",
    summary: "execute a command periodically, invalidating target VFS path cache per tick",
    synopsis: "watch [-n seconds] [-t] [-d] [-p path] <command...>",
    options: [
      { flags: "-n, --interval <sec>", description: "polling interval in seconds (default: 3)" },
      { flags: "-t, --no-title", description: "omit header line" },
      { flags: "-d, --differences", description: "highlight changed lines between ticks" },
      { flags: "-p, --path <path>", description: "explicit VFS path to invalidate each tick" }
    ]
  },
  wc: {
    name: "wc",
    summary: "print newline, word, and byte counts",
    synopsis: "wc [-lwc] [file...]"
  },
  diff: {
    name: "diff",
    summary: "compare files, directories, or j:* trees line by line",
    synopsis: "diff [-urq] <path1> <path2>"
  },
  sed: {
    name: "sed",
    summary: "stream editor with rate-limited in-place edits",
    synopsis: "sed [-inE] [-e script]... [script] [file...]"
  },
  xargs: {
    name: "xargs",
    summary: "build and execute commands from standard input",
    synopsis: "xargs [-I replace] [-n max] [-d delim] [-0] [-P procs] [-t] [command [args...]]"
  },
  zw: {
    name: "zw",
    summary: "inspect or strip invisible Unicode, zero-width, and variation-selector carriers",
    synopsis: "zw [-d | --dump] [-s | --strip] [-q | --check] [-x | --vs-bytes] [file...]"
  },
  hexdump: {
    name: "hexdump",
    summary: "canonical hex + ASCII dump (with -u Unicode code-point mode)",
    synopsis: "hexdump [-Cu] [-n length] [-s offset] [file...]",
    examples: [
      "hexdump -n 128 record",
      "hd -u record/title"
    ]
  },
  hd: {
    name: "hd",
    summary: "alias for hexdump",
    synopsis: "hd [-Cu] [-n length] [-s offset] [file...]"
  },
  more: {
    name: "more",
    summary: "paginate terminal output (Space/Enter/b, /regex, n/N, y=JSON/YAML, q=quit)",
    synopsis: "more [-yi] [file...]"
  },
  less: {
    name: "less",
    summary: "paginate terminal output (Space/Enter/b, /regex, n/N, y=JSON/YAML, q=quit)",
    synopsis: "less [-yi] [file...]"
  },
  alias: {
    name: "alias",
    summary: "define or display command aliases",
    synopsis: "alias [name[=value]...]"
  },
  unalias: {
    name: "unalias",
    summary: "remove alias definitions",
    synopsis: "unalias [-a] <name...>"
  },
  source: {
    name: "source",
    summary: "execute shell commands from a VFS file (e.g. ~/.bashrc)",
    synopsis: "source <file>"
  },
  ".": {
    name: ".",
    summary: "alias for source",
    synopsis: ". <file>"
  },
  tree: {
    name: "tree",
    summary: "display directory tree (does not follow symlinks)",
    synopsis: "tree [-L level] [-d] [-a] [path...]"
  },
  find: {
    name: "find",
    summary: "search directory hierarchy for matching entries",
    synopsis: "find [path...] [-maxdepth N] [-name glob] [-iname glob] [-type f|d|l]"
  },
  stat: {
    name: "stat",
    summary: "display detailed VFS and driver metadata for a node",
    synopsis: "stat <path...>"
  },
  ownerof: {
    name: "ownerof",
    summary: "resolve the owner home directory (/home/<owner>) or username for a path or entity ID",
    synopsis: "ownerof [-n | --name] [path|id...]",
    options: [
      { flags: "-n, --name", description: "print bare owner username instead of /home/<owner>" }
    ],
    examples: [
      "cd $(ownerof item_42)",
      "ls $(ownerof 'Project Alpha')/projects",
      "ownerof -n ."
    ]
  },
  pathof: {
    name: "pathof",
    summary: "resolve canonical VFS path from a path, symlink, or entity ID",
    synopsis: "pathof [path|id...]",
    examples: [
      "cd $(pathof item_42)",
      "pathof ~/workspace/active"
    ]
  },
  realpath: {
    name: "realpath",
    summary: "alias for pathof",
    synopsis: "realpath [path|id...]"
  },
  idof: {
    name: "idof",
    summary: "extract entity ID (shortId/id) from a VFS path or reference",
    synopsis: "idof [path|id...]",
    examples: [
      "idof ~/workspace/active",
      "idof 'Project Alpha'"
    ]
  },
  originof: {
    name: "originof",
    summary: "resolve the source template VFS path from an instance path or entity ID",
    synopsis: "originof [path|id...]",
    examples: [
      "cd $(originof ~/workspace/active)",
      "diff records $(originof)/records"
    ]
  },
  which: {
    name: "which",
    summary: "locate commands across $PATH (/bin:/local/bin)",
    synopsis: "which <command...>"
  },
  man: {
    name: "man",
    summary: "display command reference manual (human, YAML, or JSON)",
    synopsis: "man [-y | --yaml | -j | --json] <command|topic>",
    options: [
      { flags: "-y, --yaml", description: "render manual specification as YAML" },
      { flags: "-j, --json", description: "render manual specification as JSON" }
    ],
    examples: [
      "man ls",
      "man -y json",
      "man schemanix"
    ]
  },
  touch: {
    name: "touch",
    summary: "create empty file(s) or schema record(s)",
    synopsis: "touch <file...>"
  },
  mkdir: {
    name: "mkdir",
    summary: "create directories (for /local mounts)",
    synopsis: "mkdir [-p] <dir...>"
  },
  rmdir: {
    name: "rmdir",
    summary: "remove empty directories",
    synopsis: "rmdir <dir...>"
  },
  ln: {
    name: "ln",
    summary: "create symbolic links",
    synopsis: "ln -s [-f] <target>... [link_name | dir]",
    options: [
      { flags: "-s, --symbolic", description: "create a symbolic link (required)" },
      { flags: "-f, --force", description: "remove existing destination links/files first" }
    ],
    examples: [
      "ln -s /pages/Earth ~/watchlist/",
      "ln -s -f /pages/Alan\\ Turing ~/watchlist/Turing"
    ]
  },
  cp: {
    name: "cp",
    summary: "copy files or records concurrently across mounts",
    synopsis: "cp [-rR] <src...> <dst>"
  },
  scp: {
    name: "scp",
    summary: "copy files between VFS paths and local:/path",
    synopsis: "scp [-rR] <src...> <dst>"
  },
  mv: {
    name: "mv",
    summary: "rename or move files atomically when on same mount",
    synopsis: "mv <src...> <dst>"
  },
  rm: {
    name: "rm",
    summary: "remove files or records (prompts unless -f is passed)",
    synopsis: "rm [-fi] [-rR] <target...>"
  },
  edit: {
    name: "edit",
    summary: "open interactive file editor (-y starts in YAML view; Alt+Y toggles JSON<->YAML)",
    synopsis: "edit [-y] <file>"
  },
  nano: {
    name: "nano",
    summary: "alias for edit",
    synopsis: "nano [-y] <file>"
  },
  echo: {
    name: "echo",
    summary: "write arguments to stdout",
    synopsis: "echo [-n] [text...]"
  },
  export: {
    name: "export",
    summary: "set/persist environment variables or export JSON/dir backup",
    synopsis: [
      "export [-s | --save] [KEY=VAL...]",
      "export [-f json|dir] <src> [dest]"
    ],
    options: [
      { flags: "-s, --save", description: "persist KEY=VAL environment variable(s) into ~/settings (or ~/.bashrc fallback)" },
      { flags: "-f, --format <fmt>", description: "backup export format (json or dir)" }
    ],
    examples: [
      "export PATH=/bin:/local/bin",
      "export -s SNX_FORMAT=yaml",
      "export -s PATH=/bin:/local/bin FOO=bar",
      "export -f json ~/projects/demo /local/backup.json"
    ]
  },
  import: {
    name: "import",
    summary: "import a JSON archive, directory, or file into VFS",
    synopsis: "import <src> [dest]"
  },
  env: {
    name: "env",
    summary: "print environment variables",
    synopsis: "env"
  },
  printenv: {
    name: "printenv",
    summary: "print all or selected environment variable values",
    synopsis: "printenv [VAR...]",
    examples: [
      "printenv SNX_FORMAT",
      "printenv HOME USER"
    ]
  },
  history: {
    name: "history",
    summary: "show shell command history",
    synopsis: "history"
  },
  clear: {
    name: "clear",
    summary: "clear terminal screen",
    synopsis: "clear"
  },
  help: {
    name: "help",
    summary: "list available shell commands",
    synopsis: "help"
  },
  upload: {
    name: "upload",
    summary: "stage local files into /local via file picker (web)",
    synopsis: "upload [dest]"
  },
  "mount-local": {
    name: "mount-local",
    summary: "attach a host folder at /local via browser picker (web)",
    synopsis: "mount-local"
  },
  feedback: {
    name: "feedback",
    summary: "draft a deduplicated improvement proposal for human review (checks local equivalents first)",
    synopsis: [
      "feedback -t <flag|command|driver|perf|ergonomics> -s <summary> [-c <cmd>] [-b <details>] [-a <area>]",
      "feedback [-n | --dry-run] [-j | --json]"
    ],
    options: [
      { flags: "-t, --type <kind>", description: "category: flag | command | driver | perf | ergonomics" },
      { flags: "-s, --summary <text>", description: "concise summary (>= 8 characters)" },
      { flags: "-c, --cmd <command>", description: "attempted command (defaults to last failed command)" },
      { flags: "-b, --body <text>", description: "rationale or estimated token/turn savings (also reads stdin)" },
      { flags: "-a, --area <scope>", description: "area or driver id (auto-inferred when omitted)" },
      { flags: "-n, --dry-run", description: "do not write /local/feedback/<hash>.md" },
      { flags: "-j, --json", description: "emit structured JSON output" }
    ],
    notes: [
      "Resolves common external CLI requests (e.g. jq, yq, awk, curl, rg, vim) locally before generating any link.",
      "Never sends network telemetry or auto-posts; redacts tokens/emails and emits search-first GitHub Discussions links with a sig: deduplication fingerprint."
    ],
    examples: [
      "feedback -t flag -c \"stat -c %s /local/data.json\" -s \"Support stat -c format strings\"",
      "feedback -t ergonomics -s \"Compact diff -q output for scripts\" -b \"Reduces repeated stdout parsing\""
    ]
  }
};

export function getCommandSpec(
  cmdName: string,
  registeredNames?: string[]
): CommandManualSpec {
  const known = COMMAND_SPECS[cmdName];
  if (known) return known;
  if (registeredNames && !registeredNames.includes(cmdName)) {
    return {
      name: cmdName,
      summary: "shell command",
      synopsis: cmdName
    };
  }
  return {
    name: cmdName,
    summary: "registered shell command",
    synopsis: cmdName
  };
}

export function formatCommandManual(spec: CommandManualSpec): string {
  const lines: string[] = [
    "NAME",
    `  ${spec.name} - ${spec.summary}`,
    "",
    "SYNOPSIS"
  ];
  const synopses = Array.isArray(spec.synopsis) ? spec.synopsis : [spec.synopsis];
  for (const s of synopses) {
    lines.push(`  ${s}`);
  }
  if (spec.options && spec.options.length > 0) {
    lines.push("", "OPTIONS");
    const maxFlagWidth = Math.min(
      26,
      Math.max(12, ...spec.options.map((o) => o.flags.length))
    );
    for (const opt of spec.options) {
      const pad = opt.flags.length >= maxFlagWidth ? "  " : " ".repeat(maxFlagWidth - opt.flags.length + 2);
      lines.push(`  ${opt.flags}${pad}${opt.description}`);
    }
  }
  if (spec.notes && spec.notes.length > 0) {
    lines.push("", "NOTES");
    for (const note of spec.notes) {
      lines.push(`  ${note}`);
    }
  }
  if (spec.examples && spec.examples.length > 0) {
    lines.push("", "EXAMPLES");
    for (const ex of spec.examples) {
      lines.push(`  ${ex}`);
    }
  }
  return lines.join("\n") + "\n";
}

export const COMMAND_MANUALS: Record<string, string> = Object.fromEntries(
  Object.entries(COMMAND_SPECS).map(([name, spec]) => [name, formatCommandManual(spec)])
);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Read-only `/bin` virtual driver reflecting registered shell commands and self-describing JSON specs.
 */
export class ShellBinDriver implements SchemanixDriver {
  readonly id = "bin";
  readonly name = "Shell Builtin Executables Driver";
  readonly capabilities: DriverCapabilities = {
    readOnly: true,
    supportsRename: false,
    supportsSymlinks: false,
    supportsMkdir: false
  };

  private readonly getCommandNames: () => string[];

  constructor(getCommandNames: () => string[]) {
    this.getCommandNames = getCommandNames;
  }

  private getSpecJsonText(cmdName: string): string {
    const spec = getCommandSpec(cmdName, this.getCommandNames());
    return `${JSON.stringify(spec, null, 2)}\n`;
  }

  async stat(path: string): Promise<VFSStat> {
    if (path === "/" || path === "") {
      return {
        type: "directory",
        size: 0,
        mtime: new Date(0),
        modeTag: "d:dir",
        owner: "root"
      };
    }
    const name = path.replace(/^\/+/, "");
    if (!name.includes("/") && this.getCommandNames().includes(name)) {
      const text = this.getSpecJsonText(name);
      return {
        type: "file",
        size: textEncoder.encode(text).length,
        mtime: new Date(0),
        modeTag: "j:ro",
        owner: "root",
        entityId: name
      };
    }
    throw VFSError.enoent(path);
  }

  async lstat(path: string): Promise<VFSStat> {
    return this.stat(path);
  }

  async readdir(path: string): Promise<VFSDirEntry[]> {
    const clean = path.replace(/^\/+/, "");
    if (clean !== "") {
      if (this.getCommandNames().includes(clean)) {
        throw VFSError.enotdir(path);
      }
      throw VFSError.enoent(path);
    }

    const names = [...this.getCommandNames()].sort((a, b) => a.localeCompare(b));
    return names.map((cmd) => {
      const text = this.getSpecJsonText(cmd);
      return {
        name: cmd,
        type: "file",
        size: textEncoder.encode(text).length,
        mtime: new Date(0),
        modeTag: "j:ro",
        owner: "root",
        entityId: cmd
      };
    });
  }

  async readFile(path: string, encoding: VFSEncoding = "utf-8"): Promise<string | Uint8Array> {
    const name = path.replace(/^\/+/, "");
    if (!name) throw VFSError.eisdir(path);
    if (name.includes("/") || !this.getCommandNames().includes(name)) {
      throw VFSError.enoent(path);
    }
    const text = this.getSpecJsonText(name);
    if (encoding === "binary") {
      return textEncoder.encode(text);
    }
    return textDecoder.decode(textEncoder.encode(text));
  }

  async readlink(path: string): Promise<string> {
    throw VFSError.einval(path, "EINVAL: not a symbolic link");
  }

  async writeFile(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }

  async rename(oldPath: string): Promise<void> {
    throw VFSError.erofs(oldPath);
  }

  async unlink(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }

  async rmdir(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }

  async mkdir(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    throw VFSError.erofs(linkPath);
  }
}
