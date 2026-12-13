import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Application } from "../core/application";
import { Store } from "../core/persistence";
import { initialData, location, validateData } from "../core/domain";

const exec = promisify(execFile);
test("direct folders survive restart, deduplicate with old pins and retain worksets on removal", async (t) => {
  const base = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ws-directories-")),
  );
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const folder = path.join(base, "CODE");
  const project = path.join(folder, "project");
  const other = path.join(folder, "other");
  const profile = path.join(base, "profile");
  for (const p of [project, other])
    await exec("git", ["init", "-q", "-b", "main", p]);
  let app = new Application(new Store(profile));
  const e = app.environments()[0];
  const manual = location(e, project, "manual");
  app.addLocation(manual);
  app.saveWorkset("Retained", [manual.id]);
  assert.equal(app.locations()[0].checkout, undefined);
  await app.addDirectory(location(e, folder, "manual"));
  await app.addDirectory(manual);
  await app.addDirectory(manual);
  app = new Application(new Store(profile));
  assert.deepEqual(app.store.warnings, []);
  assert.deepEqual(app.environments()[0].directories, [folder, project]);
  assert.equal(app.locations().length, 3);
  assert.deepEqual(
    app.locations().find((l) => l.id === manual.id)?.discoveryRoots,
    [folder, project],
  );
  assert.equal(app.locations().filter((l) => l.checkout).length, 2);
  await app.removeDirectory(folder);
  assert.deepEqual(
    app.locations().map((l) => l.id),
    [manual.id],
  );
  assert.deepEqual(app.locations()[0].discoveryRoots, [project]);
  await app.removeDirectory(project);
  assert.equal(app.locations()[0].checkout, undefined);
  assert.deepEqual(app.store.data.worksets[0].locationIds, [manual.id]);
  assert.ok((await fs.stat(project)).isDirectory());
});
test("single repository refresh preserves unrelated locations, scope attribution and the last full scan timestamp", async (t) => {
  const base = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ws-refresh-")),
  );
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, "projects");
  const repo = path.join(root, "a"),
    other = path.join(root, "b"),
    linked = path.join(base, "linked");
  for (const p of [repo, other])
    await exec("git", ["init", "-q", "-b", "main", p]);
  await exec("git", [
    "-C",
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "init",
  ]);
  let now = 500;
  const app = new Application(new Store(path.join(base, "config")), () => now);
  const e = app.environments()[0];
  await app.addDirectory(location(e, root, "manual"));
  const id = location(e, repo, "manual").id;
  now = 1000;
  await exec("git", ["-C", other, "branch", "-m", "changed"]);
  await exec("git", ["-C", repo, "worktree", "add", "-b", "topic", linked]);
  await app.refreshRepository(id);
  assert.equal(app.store.cache[e.id].lastSuccess, 500);
  assert.equal(
    app.locations().find((l) => l.path === other)?.checkout?.branch,
    "main",
  );
  const tree = app.locations().find((l) => l.path === linked)!;
  assert.deepEqual(tree.discoveryRoots, [root]);
  assert.equal(tree.checkout?.branch, "topic");
  await exec("git", ["-C", repo, "worktree", "remove", linked]);
  await app.refreshRepository(tree.id);
  assert.ok(!app.locations().some((l) => l.path === linked));
  await app.scan(e.id);
  assert.equal(
    app.locations().find((l) => l.path === other)?.checkout?.branch,
    "changed",
  );
});

test("invalid or duplicate added folders cannot be imported", () => {
  const appData = initialData();
  appData.environments[0].caseSensitive = false;
  appData.environments[0].directories = ["/CODE", "/code/"];
  assert.throws(() => validateData(appData));
  appData.environments[0].directories = ["relative"];
  assert.throws(() => validateData(appData));
});

test("stopping sync removes a source even when a different directory is unavailable", async (t) => {
  const base = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ws-stop-")),
  );
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const first = path.join(base, "first"),
    second = path.join(base, "second");
  for (const dir of [first, second]) await exec("git", ["init", "-q", dir]);
  const app = new Application(new Store(path.join(base, "store")));
  const env = app.environments()[0];
  await app.addDirectory(location(env, first, "manual"));
  await app.addDirectory(location(env, second, "manual"));
  await fs.rename(second, second + "-offline");
  await app.removeDirectory(first);
  assert.equal(app.store.cache[env.id].status, "error");
  assert.deepEqual(
    app.locations().map((l) => l.path),
    [second],
  );
});
