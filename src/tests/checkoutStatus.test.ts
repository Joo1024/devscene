import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkoutStatus } from "../integrations/checkoutStatus";
import { git } from "../integrations/discovery";

async function fixture(t: TestContext) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "workscene-status-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const repo = path.join(base, "project");
  await git(base, ["init", "-b", "main", repo]);
  await git(repo, ["config", "user.name", "Test"]);
  await git(repo, ["config", "user.email", "test@example.invalid"]);
  await git(repo, ["config", "commit.gpgSign", "false"]);
  return { base, repo };
}

test("checkout status counts renames once and uses the selected worktree's index and HEAD", async (t) => {
  const { base, repo } = await fixture(t);
  assert.deepEqual(await checkoutStatus(repo), { changed: 0 });
  await fs.writeFile(path.join(repo, "old\nname"), "hello");
  await git(repo, ["add", "."]);
  assert.deepEqual(await checkoutStatus(repo), { changed: 1 });
  await git(repo, ["commit", "-m", "initial"]);
  const lastCommit =
    Number(await git(repo, ["log", "-1", "--format=%ct"])) * 1000;
  const linked = path.join(base, "external");
  await git(repo, ["worktree", "add", "--detach", linked]);
  await git(repo, ["mv", "old\nname", "new name"]);
  await fs.appendFile(path.join(repo, "new name"), " world");
  const folder = path.join(repo, "untracked");
  await fs.mkdir(folder);
  for (const name of ["a", "b"])
    await fs.writeFile(path.join(folder, name), "");
  const index = path.join(repo, ".git", "index");
  const before = await fs.readFile(index);
  assert.deepEqual(await checkoutStatus(repo), { changed: 2, lastCommit });
  assert.deepEqual(await fs.readFile(index), before);
  assert.deepEqual(await checkoutStatus(linked), { changed: 0, lastCommit });
  await assert.rejects(
    checkoutStatus(folder),
    "must not report the parent status",
  );
});

test("checkout status ignores dirty submodule contents", async (t) => {
  const { base, repo } = await fixture(t);
  await fs.writeFile(path.join(repo, "tracked"), "hello");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "initial"]);
  const child = path.join(base, "child");
  await git(base, ["clone", repo, child]);
  await git(repo, [
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    child,
    "module",
  ]);
  await git(repo, ["commit", "-m", "add submodule"]);
  const moduleDir = path.join(repo, "module");
  await fs.appendFile(path.join(moduleDir, "tracked"), " world");
  assert.equal((await checkoutStatus(repo)).changed, 0);
  assert.equal((await checkoutStatus(moduleDir)).changed, 1);
});
