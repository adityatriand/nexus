// Bumps the app version in the places a release reads:
//   package.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml, Cargo.lock, README badge
// Run: node scripts/bump-version.mjs [patch|minor|major]
import fs from "node:fs";

const kind = process.argv[2] ?? "patch";
if (!["patch", "minor", "major"].includes(kind)) {
  console.error("usage: node scripts/bump-version.mjs [patch|minor|major]");
  process.exit(1);
}

const files = {
  pkg: "package.json",
  tauri: "src-tauri/tauri.conf.json",
  cargo: "src-tauri/Cargo.toml",
  lock: "src-tauri/Cargo.lock",
  readme: "README.md",
};

const pkg = JSON.parse(fs.readFileSync(files.pkg, "utf8"));
const tauri = JSON.parse(fs.readFileSync(files.tauri, "utf8"));
const cargo = fs.readFileSync(files.cargo, "utf8");
const cargoVersion = cargo.match(/^version = "([^"]+)"/m)?.[1];
if (pkg.version !== tauri.version || pkg.version !== cargoVersion) {
  throw new Error(`versions disagree: package.json ${pkg.version}, tauri.conf.json ${tauri.version}, Cargo.toml ${cargoVersion}`);
}

const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version);
if (!match) throw new Error(`version must be major.minor.patch, got ${pkg.version}`);
let major = Number(match[1]);
let minor = Number(match[2]);
let patch = Number(match[3]);
if (kind === "major") {
  major += 1;
  minor = 0;
  patch = 0;
} else if (kind === "minor") {
  minor += 1;
  patch = 0;
} else {
  patch += 1;
}
const next = `${major}.${minor}.${patch}`;

const from = pkg.version;
pkg.version = next;
fs.writeFileSync(files.pkg, JSON.stringify(pkg, null, 2) + "\n");

const tauriText = fs.readFileSync(files.tauri, "utf8");
const tauriField = `"version": "${from}"`;
if (!tauriText.includes(tauriField)) throw new Error(`${files.tauri} has no ${tauriField}`);
fs.writeFileSync(files.tauri, tauriText.replace(tauriField, `"version": "${next}"`));

for (const file of [files.cargo, files.lock]) {
  const text = fs.readFileSync(file, "utf8");
  const block = `name = "nexus"\nversion = "${from}"`;
  if (!text.includes(block)) throw new Error(`${file} has no nexus version ${from}`);
  fs.writeFileSync(file, text.replace(block, `name = "nexus"\nversion = "${next}"`));
}

const readme = fs.readFileSync(files.readme, "utf8");
const badge = `version-${from}-`;
if (!readme.includes(badge)) throw new Error(`${files.readme} has no version badge ${from}`);
fs.writeFileSync(files.readme, readme.replace(badge, `version-${next}-`));

console.log(`${from} → ${next} (${kind})`);
