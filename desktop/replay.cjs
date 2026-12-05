const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

// Windows 샌드박스 빌드 f667bfb88e434db0b79ef53478beb944
const expected = "cd8d9f43c4faa91255af064639618acae281c29daf7bacba957ae62dcfd7b2a7";
async function fingerprint(dir) {
  const result = createHash("sha256");
  let entries = 0, bytes = 0;
  async function walk(rel) {
    const full = path.join(dir, rel);
    const stat = await fs.promises.lstat(full);
    if (++entries > 300 || stat.isSymbolicLink()) throw Error("invalid preview tree");
    if (stat.isDirectory()) {
      for (const name of (await fs.promises.readdir(full)).sort()) await walk(rel ? rel+"/"+name : name);
    } else {
      if (!stat.isFile() || (bytes += stat.size) > 90000000) throw Error("invalid preview file");
      const fileHash = createHash("sha256");
      for await (const chunk of fs.createReadStream(full)) fileHash.update(chunk);
      result.update(JSON.stringify([rel,fileHash.digest("hex")]));
    }
  }
  await walk("");
  return result.digest("hex");
}
async function verify(root) {
  if (path.basename(root) !== "VisionEngineArtRetouchLab" ||
      fs.realpathSync.native(root).toLowerCase() !== path.resolve(root).toLowerCase()) throw Error("invalid sandbox");
  for (const name of ["Assets/Resources/VisionEngine/BattleBalance.json","ProjectSettings/ProjectVersion.txt"]) {
    const file = path.join(root,name);
    if (!fs.statSync(file).isFile() || fs.realpathSync.native(file).toLowerCase() !== file.toLowerCase())
      throw Error("invalid sandbox file");
  }
  const dir = path.join(root,"LivePreview");
  if (await fingerprint(dir) !== expected) throw Error("preview build mismatch");
  return path.join(dir,"Preview.exe");
}
module.exports = {fingerprint,verify};
