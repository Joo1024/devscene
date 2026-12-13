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
  git("-C", linked, "commit", "--allow-empty", "-m", "linked checkout");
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
  const repositories = page.locator(".sidebar [data-repo]");
  const active = page.locator(".sidebar [data-repo].active");
  const rows = page.locator(".location-list [data-location]");
  const current = page.locator(".location-list [data-location].current");
  const detail = page.locator(".detail h2");
  const latest = page.locator("#history li").first();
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
    await expect(repositories).toHaveCount(1);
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
  await repositories.click();
  await expect(active).toContainText("project");
  await expect(primary).toBeVisible();
  await expect(external).toBeVisible();
  await external.click();
  await expect(current).toContainText(branch);
  await expect(detail).toHaveText(branch);
  await expect(page.locator("#git-status")).toContainText("工作区干净");
  await expect(latest).toContainText("linked checkout");
  await page.keyboard.press("ArrowUp");
  await expect(current).toContainText("main");
  await expect(detail).toHaveText("main");
  await expect(latest).toContainText("fixture");
  await page.keyboard.press("ArrowDown");
  await expect(current).toContainText(branch);
  await expect(detail).toHaveText(branch);
  await expect(latest).toContainText("linked checkout");
  console.log(
    "PASS Mouse and arrow selection update the inspector and checkout history",
  );

  await search.fill("no-such-branch");
  await expect(repositories).toHaveCount(0);
  await expect(rows).toHaveCount(0);
  await expect(detail).toBeHidden();
  await search.fill(branch);
  await expect(external).toBeVisible();
  await expect(primary).toBeHidden();
  await expect(detail).toHaveText(branch);
  await search.clear();
  await expect(rows).toHaveCount(2);
  await page.locator('nav [data-view="worktrees"]').click();
  await expect(external).toBeVisible();
  await expect(primary).toBeHidden();
  await page.locator('nav [data-view="locations"]').click();
  console.log(
    "PASS Search, recover from no results and switch to the worktree view",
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
  await expect(primary).toContainText("renamed");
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
  await expect(detail).toHaveText(branch);
  console.log(
    "PASS Adding a worktree selects the branch in its existing repository",
  );

  await page.setViewportSize({ width: 1000, height: 700 });
  const checkShell = async (view) => {
    await expect(page.locator(".commandbar")).toBeInViewport({ ratio: 1 });
    await expect(page.locator("footer")).toBeInViewport({ ratio: 1 });
    if (view === "locations") {
      await expect(page.locator("#toolbar")).toBeInViewport({ ratio: 1 });
      const [sidebar, list, inspector] = await Promise.all(
        [".sidebar", ".location-list", ".detail"].map((s) =>
          page.locator(s).boundingBox(),
        ),
      );
      assert.ok(sidebar.x + sidebar.width <= list.x);
      assert.ok(list.x + list.width <= inspector.x);
    }
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          "html, body, .commandbar, #toolbar, .sidebar, #content, .location-list, .detail, footer",
        ),
      ]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.id || el.className || el.tagName),
    );
    assert.deepEqual(overflow, [], `Horizontal overflow in ${view}`);
  };
  await checkShell("locations");
  for (const [view, target] of [
    ["sessions", '#content [data-view="setup"]'],
    ["environments", "[data-edit-env]"],
    ["setup", "[data-diagnostics]"],
    ["locations", ".location-list [data-location].current"],
  ]) {
    await page.locator(`.sidebar [data-view="${view}"]`).click();
    await expect(page.locator(target)).toBeVisible();
    await checkShell(view);
  }
  await page.locator("#new-workset").click();
  await page.locator("#ws-name").fill("Cancelled workset");
  await page.locator("#cancel-dialog").click();
  await expect(page.locator("#editor")).toBeHidden();
  assert.deepEqual((await snapshot()).worksets, []);
  const environment = page.locator("#environment-filter");
  const session = page.locator("#session-filter");
  await environment.selectOption(local.id);
  await expect(environment).toHaveValue(local.id);
  await session.selectOption("connected");
  await expect(repositories).toHaveCount(0);
  await session.selectOption("unknown");
  await expect(repositories).toHaveCount(1);
  await session.selectOption("");
  await environment.selectOption("");
  console.log(
    "PASS 1000×700 pane layout, navigation, cancelling a workset and filtering",
  );

  const second = path.join(work, "library");
  git("init", "-b", "stable", second);
  await page.locator("#add-location").click();
  await page.locator("#loc-path").fill(second);
  await expect(preview).toContainText("0 个 Worktree");
  await page.locator("#editor-form [type=submit]").click();
  await expect(page.locator("#editor")).toBeHidden();
  await expect(repositories).toHaveCount(2);
  await expect(active).toContainText("library");
  await expect(rows).toHaveCount(1);
  await expect(current).toContainText("stable");
  await expect(detail).toHaveText("stable");
  await expect(latest).toBeHidden();
  await repositories.filter({ hasText: "project" }).click();
  await expect(active).toContainText("project");
  await expect(rows).toHaveCount(2);
  await external.click();
  await expect(detail).toHaveText(branch);
  await expect(latest).toContainText("linked checkout");
  console.log(
    "PASS Sidebar selection changes the branch list and the inspector together",
  );
  await page.locator("#sidebar-toggle").click();
  await expect(page.locator(".sidebar")).toBeHidden();
  await expect(detail).toHaveText(branch);
  await page.locator("#sidebar-toggle").click();
  await page.locator("[data-organize]").click();
  await page.locator("#ws-name").fill("Review");
  await page.locator("#editor-form [type=submit]").click();
  await page.locator("[data-ws]").click();
  await expect(rows).toHaveCount(1);
  await expect(external).toBeVisible();
  await expect(page.locator("#edit-workset")).toBeVisible();
  await page.reload();
  await expect(active).toContainText("project");
  await expect(detail).toHaveText(branch);
  await expect(rows).toHaveCount(2);
  await expect(latest).toContainText("linked checkout");
  console.log(
    "PASS Sidebar toggle, workset membership and selection after reload",
  );
  assert.deepEqual(errors, []);
} finally {
  await desktop?.close();
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
