// Reclaim disk after a build or release.
//   pnpm clean
// Deletes regenerable output only. Keys and sessions stay in
// ~/Library/Application Support/com.nexus.app.
// Restore dependencies with pnpm install.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const HOME = os.homedir();

const PATHS = [
  ["node_modules", path.join(ROOT, "node_modules")],
  ["dist", path.join(ROOT, "dist")],
  ["dist-ssr", path.join(ROOT, "dist-ssr")],
  ["release", path.join(ROOT, "release")],
  ["src-tauri/target", path.join(ROOT, "src-tauri/target")],
  ["src-tauri/gen", path.join(ROOT, "src-tauri/gen")],
  [".pnpm-store", path.join(ROOT, ".pnpm-store")],
  ["app cache", path.join(HOME, "Library/Caches/com.nexus.app")],
  ["app logs", path.join(HOME, "Library/Logs/com.nexus.app")],
  ["pnpm cache", path.join(HOME, "Library/Caches/pnpm")],
  ["Tauri cache", path.join(HOME, "Library/Caches/tauri")],
  ["update download", path.join(os.tmpdir(), "nexus-update")],
  ["version.txt copy", path.join(os.tmpdir(), "nexus-version.txt")],
  ["Downloads DMG", path.join(HOME, "Downloads/Nexus-macos-aarch64.dmg")],
];

function log(message) {
  fs.writeSync(1, `${message}\n`);
}

function bytesOf(target) {
  let total = 0;
  const stack = [target];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      total += stat.size;
      continue;
    }
    if (stat.isDirectory()) {
      let names = [];
      try {
        names = fs.readdirSync(current);
      } catch {
        continue;
      }
      for (const name of names) stack.push(path.join(current, name));
      continue;
    }
    total += stat.size;
  }
  return total;
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${bytes} B`;
}

function removePath(label, target) {
  if (!fs.existsSync(target)) return 0;
  const size = bytesOf(target);
  fs.rmSync(target, { recursive: true, force: true });
  log(`${label.padEnd(22)} ${formatBytes(size)}`);
  return size;
}

function storeDirs() {
  const found = [path.join(HOME, "Library/pnpm/store/v10")];
  try {
    const reported = execFileSync("pnpm", ["store", "path"], { cwd: ROOT, encoding: "utf8" }).trim();
    if (reported) found.unshift(reported);
  } catch {
    // pnpm is optional here; the directories above are still removed
  }
  return [...new Set(found)].filter((dir) => fs.existsSync(dir));
}

function pruneStore(dir) {
  const before = bytesOf(dir);
  try {
    execFileSync("pnpm", ["store", "prune", "--store-dir", dir], {
      cwd: ROOT,
      stdio: ["ignore", "ignore", "inherit"],
    });
  } catch (error) {
    log(`pnpm store prune failed for ${dir}: ${error.message}`);
    return 0;
  }
  const after = fs.existsSync(dir) ? bytesOf(dir) : 0;
  const freed = Math.max(0, before - after);
  if (freed > 0) log(`${"pnpm store".padEnd(22)} ${formatBytes(freed)}`);
  return freed;
}

let freed = 0;
for (const [label, target] of PATHS) freed += removePath(label, target);

for (const name of fs.existsSync(ROOT) ? fs.readdirSync(ROOT) : []) {
  if (name.endsWith(".tsbuildinfo")) freed += removePath(name, path.join(ROOT, name));
}

for (const dir of storeDirs()) freed += pruneStore(dir);

if (freed === 0) log("Nothing to reclaim.");
else log(`Reclaimed ${formatBytes(freed)}.`);
log("Keys and sessions in ~/Library/Application Support/com.nexus.app were left in place.");
log("pnpm install restores dependencies.");
