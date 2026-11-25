/**
 * Pure POSIX-style path utilities with zero Node dependencies.
 */

export function normalizePath(input: string): string {
  if (!input || input === "/") return "/";
  const isAbs = input.startsWith("/");
  const parts = input.split("/");
  const stack: string[] = [];

  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0) {
        stack.pop();
      }
      continue;
    }
    stack.push(seg);
  }

  const joined = stack.join("/");
  return isAbs || joined.length === 0 ? `/${joined}` : `/${joined}`;
}

export function joinPath(...parts: string[]): string {
  const nonEmpty = parts.filter((p) => p.length > 0);
  if (nonEmpty.length === 0) return "/";
  return normalizePath(nonEmpty.join("/"));
}

export function resolvePath(cwd: string, target: string, homeDir = "/"): string {
  const normHome = normalizePath(homeDir);
  if (!target || target === ".") {
    return normalizePath(cwd || "/");
  }
  if (target === "~") {
    return normHome;
  }
  if (target.startsWith("~/")) {
    return joinPath(normHome, target.slice(2));
  }
  const userTilde = target.match(/^~([A-Za-z0-9_.-]+)(\/.*)?$/);
  if (userTilde) {
    return joinPath("/home", userTilde[1], userTilde[2] ?? "");
  }
  if (target.startsWith("/")) {
    return normalizePath(target);
  }
  return joinPath(normalizePath(cwd || "/"), target);
}

export function dirname(path: string): string {
  const norm = normalizePath(path);
  if (norm === "/") return "/";
  const idx = norm.lastIndexOf("/");
  return idx <= 0 ? "/" : norm.slice(0, idx);
}

export function basename(path: string): string {
  const norm = normalizePath(path);
  if (norm === "/") return "/";
  const idx = norm.lastIndexOf("/");
  return norm.slice(idx + 1);
}

export function splitPath(path: string): string[] {
  const norm = normalizePath(path);
  if (norm === "/") return [];
  return norm.slice(1).split("/");
}
