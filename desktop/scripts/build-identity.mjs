import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), "../..");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

export function identity(folder, version, readShell) {
  const items = new Map();
  function walk(dir) {
    for (const file of fs.readdirSync(path.join(folder, dir), { withFileTypes: true })) {
      const key = dir + "/" + file.name;
      if (file.isDirectory()) walk(key);
      else if (file.isFile() && !file.name.endsWith(".map")) items.set(key, hash(fs.readFileSync(path.join(folder, key))));
    }
  }
  for (const dir of ["webapp/dist", "webapp/dist-server", "templates"]) walk(dir);
  for (const file of ["main.cjs", "preload.cjs", "replay.cjs", "update-backup.cjs", "settings.html"]) {
    items.set(file, hash(readShell(file)));
  }
  const rows = [...items.keys()].sort().map(key => [key, items.get(key)]);
  return { version, id: hash(JSON.stringify([1, version, rows])),
    game: items.has("templates/unity/Emberkeeper/EmberkeeperBuild.cs"),
    memorial: items.has("webapp/dist/office-village/memorial.glb") };
}

function source() {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, timeout: 15000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    if (git("rev-parse", "--show-prefix")) return null;
    return { commit: git("rev-parse", "HEAD"), dirty: !!git("status", "--porcelain", "--untracked-files=normal") };
  } catch { return null; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  const readShell = name => fs.readFileSync(path.join(root, "desktop", name));
  const version = JSON.parse(readShell("package.json")).version;
  fs.writeFileSync(path.join(root, "desktop/build-identity.json"),
    JSON.stringify({ ...identity(root, version, readShell), source: source() }));
}
