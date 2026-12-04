#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextVersion = process.argv[2];

if (!nextVersion || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
  console.error("Usage: node scripts/version-sync.mjs <semver>");
  process.exit(1);
}

const packageDirs = [
  ".",
  "packages/core",
  "packages/shell",
  "drivers/aid",
  "drivers/mediawiki",
  "packages/cli",
  "packages/mcp",
  "packages/web",
  "packages/schemanix"
];

const internalNames = new Set([
  "@schemanix/core",
  "@schemanix/shell",
  "@schemanix/driver-aid",
  "@schemanix/driver-mediawiki",
  "@schemanix/cli",
  "@schemanix/mcp",
  "@schemanix/web",
  "schemanix"
]);

for (const relDir of packageDirs) {
  const pkgPath = path.join(rootDir, relDir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  pkg.version = nextVersion;
  for (const field of ["dependencies", "peerDependencies", "devDependencies"]) {
    if (!pkg[field]) continue;
    for (const depName of Object.keys(pkg[field])) {
      if (internalNames.has(depName)) {
        pkg[field][depName] = `^${nextVersion}`;
      }
    }
  }
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
  console.log(`Updated ${relDir}/package.json -> ${nextVersion}`);
}

const constantUpdates = [
  {
    file: "packages/cli/src/index.ts",
    pattern: /(export const CLI_VERSION = )"[^"]+";/,
    replace: `$1"${nextVersion}";`
  },
  {
    file: "packages/mcp/src/server.ts",
    pattern: /(export const MCP_SERVER_VERSION = )"[^"]+";/,
    replace: `$1"${nextVersion}";`
  },
  {
    file: "packages/web/src/index.ts",
    pattern: /(export const SCHEMANIX_WEB_VERSION = )"[^"]+";/,
    replace: `$1"${nextVersion}";`
  },
  {
    file: "packages/web/tsup.config.ts",
    pattern: /(\/\/ @version\s+)[^\r\n]+/g,
    replace: `$1${nextVersion}`
  },
  {
    file: "README.md",
    pattern: /(badge\/version-v)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(-blue\.svg)/,
    replace: `$1${nextVersion}$2`
  },
  {
    file: "README.md",
    pattern: /(`@schemanix\/mcp` v)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g,
    replace: `$1${nextVersion}`
  },
  {
    file: "scripts/benchmark-tokens.mjs",
    pattern: /(name: "schemanix-token-benchmark", version: )"[^"]+"/,
    replace: `$1"${nextVersion}"`
  },
  {
    file: "packages/mcp/test/mcp.test.ts",
    pattern: /(expect\(MCP_SERVER_VERSION\)\.toBe\()"[^"]+"(\))/,
    replace: `$1"${nextVersion}"$2`
  },
  {
    file: "packages/web/test/web.test.ts",
    pattern: /(expect\((?:SCHEMANIX_WEB_VERSION|app\.version)\)\.toBe\()"[^"]+"(\))/g,
    replace: `$1"${nextVersion}"$2`
  }
];

for (const entry of constantUpdates) {
  const fullPath = path.join(rootDir, entry.file);
  const before = fs.readFileSync(fullPath, "utf8");
  const after = before.replace(entry.pattern, entry.replace);
  if (after === before) {
    console.warn(`No match updated in ${entry.file}`);
  } else {
    fs.writeFileSync(fullPath, after, "utf8");
    console.log(`Updated version constant in ${entry.file} -> ${nextVersion}`);
  }
}

const serverJsonPath = path.join(rootDir, "server.json");
if (fs.existsSync(serverJsonPath)) {
  const serverManifest = JSON.parse(fs.readFileSync(serverJsonPath, "utf8"));
  serverManifest.version = nextVersion;
  if (Array.isArray(serverManifest.packages)) {
    for (const pkgEntry of serverManifest.packages) {
      if (pkgEntry && typeof pkgEntry === "object" && "version" in pkgEntry) {
        pkgEntry.version = nextVersion;
      }
    }
  }
  fs.writeFileSync(serverJsonPath, JSON.stringify(serverManifest, null, 2) + "\n", "utf8");
  console.log(`Updated server.json -> ${nextVersion}`);
}
