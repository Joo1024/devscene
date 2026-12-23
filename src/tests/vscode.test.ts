import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vscodeEnvironment } from "../integrations/vscode";

test("VS Code inherits user settings but not command-scoped Git configuration", () => {
  const settings = {
    PATH: "/bin",
    HOME: "/home/test",
    SSH_AUTH_SOCK: "/tmp/agent",
    GIT_CONFIG_GLOBAL: "/home/test/.gitconfig",
    GIT_CONFIG_SYSTEM: "/etc/gitconfig",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const overrides = {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "test.empty",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "test.option",
    GIT_CONFIG_VALUE_1: "temporary",
    GIT_CONFIG_PARAMETERS: "'test.other=local'",
  };
  const source = Object.freeze({ ...settings, ...overrides });
  assert.deepEqual(vscodeEnvironment(source), settings);
  assert.deepEqual(vscodeEnvironment(settings), settings);
});

test("Git in VS Code can discover a repository when an empty config value goes missing", (t) => {
  const repo = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "workscene-code-")),
  );
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const base = {
    PATH: process.env.PATH,
    HOME: repo,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(repo, "gitconfig"),
  };
  const git = (env: NodeJS.ProcessEnv, ...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  git(base, "init", "-q");
  const incomplete = {
    ...base,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "test.empty",
  };
  const env = vscodeEnvironment(incomplete);
  assert.deepEqual(env, base);
  assert.equal(git(env, "rev-parse", "--show-toplevel"), repo);
});
