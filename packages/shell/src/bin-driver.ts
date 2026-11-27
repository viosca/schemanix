import {
  VFSError,
  type DriverCapabilities,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";

export const COMMAND_MANUALS: Record<string, string> = {
  pwd: "NAME\n  pwd - print current working directory\n\nSYNOPSIS\n  pwd\n",
  cd:
    "NAME\n  cd - change current working directory\n\nSYNOPSIS\n  cd [-o | --owner] [dir | - | ~ | ~user]\n\nOPTIONS\n" +
    "  -o, --owner   jump to /home/<owner> of [dir] (or current directory if omitted)\n\nEXAMPLES\n" +
    "  cd -o Cyber_Sprawl\n  cd -o\n  cd ~Random_Variable/scenarios\n",
  ls:
    "NAME\n  ls - list directory contents\n\nSYNOPSIS\n  ls [-la1hitSrTvNUd] [-O cols] [-s field] [-w expr] [path...]\n\nOPTIONS\n" +
    "  -l  long listing (tag, id, owner, size/metric, date with year, name)\n" +
    "  -T, --full-time  long listing with YYYY-MM-DD-HH:MM:SS.TZ timestamps\n" +
    "  -O, --stats <c>  include stat columns (plays,actions,votes,saves,comments,rating,flags,tags,owner,all)\n" +
    "  -v, --verbose    long listing showing all available stat columns + header\n" +
    "  -s, --sort <f>   sort by field (name,time,size,owner,mode,type,plays,actions,votes,saves,comments,rating; prefix -/+)\n" +
    "  -w, --where <e>  filter by attribute expression (e.g. -w 'plays>=1k' -w 'scripts && !prv' -w tags~noir -w json)\n" +
    "  -U  unsorted (preserve underlying array/entry order)\n" +
    "  -N  literal unquoted names (disable TTY shell quoting)\n" +
    "  -d  list directories and j:* JSON nodes themselves rather than their contents\n" +
    "  -a  include dotfiles and . / ..\n  -i  show shortId/id in grid mode\n" +
    "  -1  one entry per line\n  -h  human-readable byte sizes and counts\n" +
    "  -t  sort by modified time descending\n  -S  sort by size/metric descending\n" +
    "  -r  reverse sort order\n",
  cat: "NAME\n  cat - concatenate and print files\n\nSYNOPSIS\n  cat [-n] [file...]\n",
  json:
    "NAME\n  json - format, query, project, filter, or atomically update JSON nodes/files\n\nSYNOPSIS\n" +
    "  json [-r | --raw] [-c | --compact] [.path | query] [file...]\n" +
    "  json [-i | --in-place] [-s .path=val ...] [file...]\n\nEXAMPLES\n" +
    "  json -r .keys storyCards/Molly\n  json '.[].title' ..\n  json 'select(.isPinned)' storyCards\n  json -i -s .isPinned=true -s .keys='a, b' .\n",
  patch:
    "NAME\n  patch - merge JSON object updates into target JSON node(s) in a single writeFile\n\nSYNOPSIS\n" +
    "  echo '{\"k\":\"v\"}' | patch [target...]\n  patch [-f patch.json] [-n | --dry-run] [-c] [target...] ['{\"k\":\"v\"}']\n",
  yaml:
    "NAME\n  yaml - convert between JSON and YAML\n\nSYNOPSIS\n  yaml [-j | --json] [file...]\n\nOPTIONS\n" +
    "  -j, --json  convert YAML input to pretty JSON\n",
  pushd:
    "NAME\n  pushd - push current directory onto stack and cd to directory (or swap top 2)\n\nSYNOPSIS\n  pushd [dir]\n",
  popd:
    "NAME\n  popd - pop directory from stack and cd into it\n\nSYNOPSIS\n  popd\n",
  dirs:
    "NAME\n  dirs - display directory stack\n\nSYNOPSIS\n  dirs [-cpv]\n",
  grep:
    "NAME\n  grep - search lines matching a pattern\n\nSYNOPSIS\n  grep [-inrRvlc] <pattern> [path...]\n",
  head: "NAME\n  head - output the first lines of files\n\nSYNOPSIS\n  head [-n count] [file...]\n",
  tail:
    "NAME\n  tail - output the last lines of files (or follow updates with -f)\n\nSYNOPSIS\n" +
    "  tail [-n count] [-f] [-s seconds] [file...]\n",
  watch:
    "NAME\n  watch - execute a command periodically, invalidating target VFS path cache per tick\n\nSYNOPSIS\n" +
    "  watch [-n seconds] [-t] [-d] [-p path] <command...>\n\nOPTIONS\n" +
    "  -n, --interval <sec>  polling interval in seconds (default: 3)\n" +
    "  -t, --no-title        omit header line\n" +
    "  -d, --differences     highlight changed lines between ticks\n" +
    "  -p, --path <path>     explicit VFS path to invalidate each tick\n",
  wc: "NAME\n  wc - print newline, word, and byte counts\n\nSYNOPSIS\n  wc [-lwc] [file...]\n",
  diff:
    "NAME\n  diff - compare files, directories, or j:* trees line by line\n\nSYNOPSIS\n  diff [-urq] <path1> <path2>\n",
  sed:
    "NAME\n  sed - stream editor with rate-limited in-place edits\n\nSYNOPSIS\n" +
    "  sed [-inE] [-e script]... [script] [file...]\n",
  xargs:
    "NAME\n  xargs - build and execute commands from standard input\n\nSYNOPSIS\n" +
    "  xargs [-I replace] [-n max] [-d delim] [-0] [-P procs] [-t] [command [args...]]\n",
  zw:
    "NAME\n  zw - inspect or strip invisible Unicode, zero-width, and variation-selector carriers\n\nSYNOPSIS\n" +
    "  zw [-d | --dump] [-s | --strip] [-q | --check] [-x | --vs-bytes] [file...]\n",
  hexdump:
    "NAME\n  hexdump, hd - canonical hex + ASCII dump (with -u Unicode code-point mode)\n\nSYNOPSIS\n" +
    "  hexdump [-Cu] [-n length] [-s offset] [file...]\n\nEXAMPLES\n  hexdump -n 128 card\n  hd -u card/keys\n",
  hd: "NAME\n  hd - alias for hexdump\n\nSYNOPSIS\n  hd [-Cu] [-n length] [-s offset] [file...]\n",
  more:
    "NAME\n  more - paginate terminal output (Space/Enter/b, /regex, n/N, y=JSON/YAML, q=quit)\n\nSYNOPSIS\n  more [-yi] [file...]\n",
  less:
    "NAME\n  less - paginate terminal output (Space/Enter/b, /regex, n/N, y=JSON/YAML, q=quit)\n\nSYNOPSIS\n  less [-yi] [file...]\n",
  alias:
    "NAME\n  alias - define or display command aliases\n\nSYNOPSIS\n  alias [name[=value]...]\n",
  unalias:
    "NAME\n  unalias - remove alias definitions\n\nSYNOPSIS\n  unalias [-a] <name...>\n",
  source:
    "NAME\n  source, . - execute shell commands from a VFS file (e.g. ~/.bashrc)\n\nSYNOPSIS\n  source <file>\n",
  ".":
    "NAME\n  . - alias for source\n\nSYNOPSIS\n  . <file>\n",
  tree:
    "NAME\n  tree - display directory tree (does not follow symlinks)\n\nSYNOPSIS\n" +
    "  tree [-L level] [-d] [-a] [path...]\n",
  find:
    "NAME\n  find - search directory hierarchy for matching entries\n\nSYNOPSIS\n" +
    "  find [path...] [-maxdepth N] [-name glob] [-iname glob] [-type f|d|l]\n",
  stat: "NAME\n  stat - display detailed VFS and driver metadata for a node\n\nSYNOPSIS\n  stat <path...>\n",
  which: "NAME\n  which - locate builtin commands in $PATH (/bin)\n\nSYNOPSIS\n  which <command...>\n",
  man: "NAME\n  man - display command reference manual\n\nSYNOPSIS\n  man <command>\n",
  touch: "NAME\n  touch - create empty file(s) or Story Card(s)\n\nSYNOPSIS\n  touch <file...>\n",
  mkdir: "NAME\n  mkdir - create directories (for /local mounts)\n\nSYNOPSIS\n  mkdir [-p] <dir...>\n",
  rmdir: "NAME\n  rmdir - remove empty directories\n\nSYNOPSIS\n  rmdir <dir...>\n",
  cp: "NAME\n  cp - copy files/cards concurrently across mounts\n\nSYNOPSIS\n  cp [-rR] <src...> <dst>\n",
  scp: "NAME\n  scp - copy files between VFS paths and local:/path\n\nSYNOPSIS\n  scp [-rR] <src...> <dst>\n",
  mv: "NAME\n  mv - rename or move files atomically when on same mount\n\nSYNOPSIS\n  mv <src...> <dst>\n",
  rm: "NAME\n  rm - remove files or cards (prompts unless -f is passed)\n\nSYNOPSIS\n  rm [-fi] [-rR] <target...>\n",
  edit: "NAME\n  edit, nano - open interactive file editor (-y starts in YAML view; Alt+Y toggles JSON<->YAML)\n\nSYNOPSIS\n  edit [-y] <file>\n",
  nano: "NAME\n  nano - alias for edit\n\nSYNOPSIS\n  nano [-y] <file>\n",
  echo: "NAME\n  echo - write arguments to stdout\n\nSYNOPSIS\n  echo [-n] [text...]\n",
  export:
    "NAME\n  export - set environment variables or export JSON/dir backup\n\nSYNOPSIS\n" +
    "  export [KEY=VAL...]\n  export [-f json|dir] <src> [dest]\n",
  import: "NAME\n  import - import a JSON archive, directory, or file into VFS\n\nSYNOPSIS\n  import <src> [dest]\n",
  env: "NAME\n  env - print environment variables\n\nSYNOPSIS\n  env\n",
  history: "NAME\n  history - show shell command history\n\nSYNOPSIS\n  history\n",
  clear: "NAME\n  clear - clear terminal screen\n\nSYNOPSIS\n  clear\n",
  help: "NAME\n  help - list available shell commands\n\nSYNOPSIS\n  help\n",
  upload: "NAME\n  upload - stage local files into /local via file picker (web)\n\nSYNOPSIS\n  upload [dest]\n",
  "mount-local":
    "NAME\n  mount-local - attach a host folder at /local via browser picker (web)\n\nSYNOPSIS\n  mount-local\n"
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Read-only `/bin` virtual driver reflecting registered shell commands and manuals.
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

  private getManualText(cmdName: string): string {
    return (
      COMMAND_MANUALS[cmdName] ??
      `NAME\n  ${cmdName} - registered shell command\n\nSYNOPSIS\n  ${cmdName}\n`
    );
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
      const text = this.getManualText(name);
      return {
        type: "file",
        size: textEncoder.encode(text).length,
        mtime: new Date(0),
        modeTag: "f:ro",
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
    if (path !== "/" && path !== "") {
      const name = path.replace(/^\/+/, "");
      if (!name.includes("/") && this.getCommandNames().includes(name)) {
        throw VFSError.enotdir(path);
      }
      throw VFSError.enoent(path);
    }
    const names = [...this.getCommandNames()].sort((a, b) => a.localeCompare(b));
    return names.map((cmd) => {
      const text = this.getManualText(cmd);
      return {
        name: cmd,
        type: "file",
        size: textEncoder.encode(text).length,
        mtime: new Date(0),
        modeTag: "f:ro",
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
    const text = this.getManualText(name);
    if (encoding === "binary") {
      return textEncoder.encode(text);
    }
    return textDecoder.decode(textEncoder.encode(text));
  }

  async readlink(linkPath: string): Promise<string> {
    throw VFSError.einval(linkPath);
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

  async mkdir(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }

  async rmdir(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    throw VFSError.erofs(linkPath);
  }
}
