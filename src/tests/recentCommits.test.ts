import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { git } from "../integrations/discovery";
import { recentCommits } from "../integrations/recentCommits";

test("recent commits follow the selected HEAD, show five clean subjects and never fall back to a parent", async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "workscene-log-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const repo = path.join(base, "project");
  await git(base, ["init", "-b", "main", repo]);
  await git(repo, ["config", "user.name", "Test"]);
  await git(repo, ["config", "user.email", "test@example.invalid"]);
  await git(repo, ["config", "commit.gpgSign", "false"]);
  assert.deepEqual(await recentCommits(repo), []);

  const commit = (subject: string) =>
    git(repo, ["commit", "--allow-empty", "-m", subject]);
  await commit("first");
  const linked = path.join(base, "linked");
  await git(repo, ["worktree", "add", "--detach", linked]);
  for (const name of ["two", "three", "four", "five"]) await commit(name);
  await commit("six\t更新\u2028标题\u202e\n\nbody");
  const index = path.join(repo, ".git", "index");
  const before = await fs.readFile(index);
  const commits = await recentCommits(repo);
  assert.deepEqual(
    commits.map((c) => c.subject),
    ["six 更新 标题", "five", "four", "three", "two"],
  );
  assert.equal(commits[0].id, await git(repo, ["rev-parse", "HEAD"]));
  assert.equal(
    commits[0].time,
    Number(await git(repo, ["log", "-1", "--format=%ct"])) * 1000,
  );
  assert.deepEqual(await fs.readFile(index), before);
  assert.deepEqual(
    (await recentCommits(linked)).map((c) => c.subject),
    ["first"],
  );

  const stale = path.join(repo, "stale");
  await fs.mkdir(stale);
  await assert.rejects(recentCommits(stale));
});
