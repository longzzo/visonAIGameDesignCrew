import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { identity } from "./build-identity.mjs";

test("같은 버전에서도 내용과 포함 자료를 구별한다", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ve-stamp-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  for (const name of ["templates/unity/Emberkeeper", "webapp/dist/office-village", "webapp/dist-server"])
    fs.mkdirSync(path.join(root, name), { recursive: true });
  const read = () => identity(root, "1.0.0", name => name);
  const initial = read();
  assert.equal(initial.game, false);
  fs.writeFileSync(path.join(root, "webapp/dist-server/runtime.mjs.map"), "ignored");
  assert.deepEqual(read(), initial);
  fs.writeFileSync(path.join(root, "webapp/dist/office-village/memorial.glb"), "example");
  assert.notEqual(read().id, initial.id);
  assert.equal(read().memorial, true);
  fs.writeFileSync(path.join(root, "templates/unity/Emberkeeper/EmberkeeperBuild.cs"), "sample");
  assert.equal(read().game, true);
  assert.notEqual(read().id, identity(root, "1.0.0", name => name + "changed").id);
});
