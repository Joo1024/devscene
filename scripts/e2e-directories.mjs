// Real Electron and Git. Keep the running desktop and its profile untouched.
import {
  _electron as electron,
  expect as playwrightExpect,
} from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const expect = playwrightExpect.configure({ timeout: 15000 });
const work = await realpath(
  await mkdtemp(path.join(tmpdir(), "workscene-folders-")),
);
const collection = path.join(work, "CODE");
const repo = path.join(collection, "project");
const linked = path.join(work, "outside", "project");
const another = path.join(work, "sibling", "project");
const branch = "feature/linked";
const appData = path.join(work, "appData");
const profile = path.join(appData, "WorkScene");
const entry = path.join(work, "launch.cjs");
const main = path.resolve(import.meta.dirname, "../dist/desktop/main.js");
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  ),
  GIT_CONFIG_GLOBAL: path.join(work, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  XDG_CONFIG_HOME: appData,
};
const git = (...args) =>
  execFileSync("git", args, { cwd: work, env, stdio: "pipe" });

let desktop;
try {
  git("init", "-b", "main", repo);
  git("-C", repo, "config", "user.name", "Test");
  git("-C", repo, "config", "user.email", "test@example.invalid");
  git("-C", repo, "commit", "--allow-empty", "-m", "fixture");
  git("-C", repo, "worktree", "add", "-b", branch, linked);
  git("init", path.join(repo, "nested"));
  git("init", path.join(collection, "other", "too-deep"));

  // The desktop derives userData and its singleton lock from appData before ready.
  await mkdir(profile, { recursive: true });
  await writeFile(
    entry,
    [
      'const { app } = require("electron");',
      `app.setPath("appData", ${JSON.stringify(appData)});`,
      `app.setPath("userData", ${JSON.stringify(profile)});`,
      `app.setPath("sessionData", ${JSON.stringify(profile)});`,
      `require(${JSON.stringify(main)});`,
    ].join("\n"),
  );
  desktop = await electron.launch({ args: [entry], env, timeout: 30000 });
  const page = await desktop.firstWindow({ timeout: 15000 });
  assert.equal(
    await desktop.evaluate(({ app }) => app.getPath("userData")),
    profile,
  );
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.locator("#content > :first-child").waitFor();
  const snapshot = () => page.evaluate(() => window.workscene.call("snapshot"));
  const checkouts = async () =>
    (await snapshot()).locations.filter((l) => l.checkout);
  const checkoutPaths = async () =>
    (await checkouts()).map((l) => l.path).sort();
  const header = page.locator("[data-repo]");
  const count = page.locator("#worktree-count");
  const search = page.locator("#search");
  const preview = page.locator("#loc-preview");
  const addDirectory = async (directory) => {
    if (directory === collection) {
      await page.locator("[data-discover]").click();
      await expect(page.locator("#loc-path")).toHaveValue(collection);
    } else {
      await page.locator("#add-location").click();
      await page.locator("#loc-path").fill(directory);
    }
    await expect(preview).toContainText("1 个仓库");
    await expect(preview).toContainText("1 个 Worktree");
    await page.locator("#editor-form [type=submit]").click();
    await expect(page.locator("#editor")).toBeHidden();
    await expect(page.locator("#location-count")).toHaveText("1");
    await expect(count).toHaveText("1");
    await expect(header).toHaveCount(1);
    assert.deepEqual(await checkoutPaths(), [repo, linked].sort());
  };
  assert.deepEqual((await snapshot()).locations, []);
  // Manual pins follow the same path as existing pre-discovery profiles.
  await page.locator("#add-location").click();
  await page.locator("#loc-sync").uncheck();
  await page.locator("#loc-path").fill(collection);
  await page.locator("#editor-form [type=submit]").click();
  await expect(page.locator("[data-discover]")).toBeVisible();
  assert.deepEqual(await checkoutPaths(), []);
  await addDirectory(collection);
  console.log(
    "PASS Preview and add detect direct repositories and external worktrees only",
  );

  const members = await checkouts();
  const row = (directory) => {
    const { id } = members.find((l) => l.path === directory);
    return page.locator(`.location-list [data-location="${id}"]`);
  };
  const primary = row(repo);
  const external = row(linked);
  if (await external.isVisible()) await header.click();
  await expect(external).toBeHidden();
  await header.click();
  await expect(primary).toBeVisible();
  await external.click();
  await expect(page.locator(".detail h2")).toHaveText(branch);
  await expect(page.locator("#git-status")).toContainText("工作区干净");
  await header.click();
  await expect(external).toBeHidden();
  await search.fill("no-such-branch");
  await expect(header).toHaveCount(0);
  await search.fill(branch);
  await expect(external).toBeVisible();
  await search.clear();
  await page.locator('nav [data-view="worktrees"]').click();
  await expect(external).toBeVisible();
  await expect(primary).toBeHidden();
  await page.locator('nav [data-view="locations"]').click();
  console.log(
    "PASS Expand, select, search by branch, switch to the worktree view",
  );

  await addDirectory(repo);
  await addDirectory(repo);
  const local = (await snapshot()).environments.find((e) => e.kind === "local");
  assert.equal(local.directories.filter((d) => d === repo).length, 1);
  git("-C", repo, "branch", "-m", "renamed");
  await page.locator("[data-refresh-repo]").first().click();
  await expect
    .poll(
      async () =>
        (await checkouts()).find((l) => l.path === repo)?.checkout.branch,
    )
    .toBe("renamed");
  console.log(
    "PASS Repeated additions stay unique and per-repository refresh updates the branch",
  );

  git("-C", repo, "worktree", "add", "-b", "feature/another", another);
  await expect.poll(checkoutPaths).toEqual([repo, linked, another].sort());
  await expect(count).toHaveText("2");
  git("-C", repo, "worktree", "remove", another);
  await expect.poll(checkoutPaths).toEqual([repo, linked].sort());
  await expect(count).toHaveText("1");
  // Git may remove .git/worktrees itself when the last checkout is removed.
  git("-C", repo, "worktree", "remove", linked);
  await expect.poll(checkoutPaths).toEqual([repo]);
  await expect(count).toHaveText("0");
  git("-C", repo, "worktree", "add", linked, branch);
  await expect.poll(checkoutPaths).toEqual([repo, linked].sort());
  await expect(count).toHaveText("1");
  console.log(
    "PASS Background sync follows additions and removals of external worktrees",
  );
  await addDirectory(linked);
  await expect(page.locator(".detail h2")).toHaveText(branch);
  console.log(
    "PASS Adding a worktree selects the branch in its existing repository",
  );

  assert.deepEqual(errors, []);
} finally {
  await desktop?.close();
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
