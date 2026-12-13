import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { identity, initialData, location } from "../core/domain";

// Exercise the same compiled script that the renderer loads without Node globals.
const { build }: typeof WorkSceneGroups = vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, "../presentation/groups.js"), "utf8") +
    "\nWorkSceneGroups",
);

function fixture() {
  const env = initialData().environments[0];
  const root = { ...location(env, "/CODE", "scan"), discoveryRoots: ["/CODE"] };
  const commonDir = "/CODE/project/.git";
  const checkout = (
    dir: string,
    branch: string,
    kind: "main" | "worktree",
  ) => ({
    ...location(env, dir, "scan"),
    discoveryRoots: [root.path, "/CODE/project"],
    checkout: {
      repositoryId: identity(env, commonDir),
      commonDir,
      branch,
      kind,
      root: dir,
      head: "abc",
      remote: "repo.git",
    },
  });
  const main = checkout("/CODE/project", "main", "main");
  const a = checkout("/outside/a/project", "codex/a", "worktree");
  const b = checkout("/outside/b/other", "codex/b", "worktree");
  const data: Parameters<typeof build>[0] = {
    locations: [root, a, b, main],
    environments: [env],
    sessions: [],
    worksets: [],
  };
  return { env, root, main, a, b, data };
}
const ids = (rows: WorkSceneGroups.Group["rows"]) =>
  Array.from(rows, (l) => l.id);

test("groups by repository identity across overlapping roots and keeps ordinary folders", () => {
  const { env, root, main, a, b, data } = fixture();
  const pinned = location(env, main.path, "manual", null);
  const empty = location(env, "/empty", "scan");
  const plain = location(env, "/ordinary", "manual", null);
  const session = location(env, "/CODE/project/child", "session", null);
  data.locations.push(pinned, a, empty, plain, session);
  const all = build(data);
  assert.equal(all.length, 4);
  assert.ok(!all.some((g) => g.rows.includes(root)));
  assert.deepEqual(ids(all.find((g) => g.main === main)!.all), [
    main.id,
    a.id,
    b.id,
  ]);
  for (const scope of [root.path, main.path]) {
    const groups = build(data, { root: scope });
    assert.equal(groups.length, 1);
    assert.deepEqual(ids(groups[0].rows), [main.id, a.id, b.id]);
  }
  data.worksets.push({
    id: "dirs",
    name: "Directories",
    locationIds: [root.id],
  });
  assert.equal(build(data, { worksetId: "dirs" })[0].rows[0], root);
});

test("same names and matching remotes do not combine independent repos or environments", () => {
  const { env, main, data } = fixture();
  const remote = { ...env, id: "ssh", name: "Build" };
  const commonDir = "/other/project/.git";
  const other = {
    ...location(env, "/other/project", "scan"),
    checkout: {
      ...main.checkout,
      root: "/other/project",
      commonDir,
      repositoryId: identity(env, commonDir),
    },
  };
  const ssh = {
    ...location(remote, main.path, "scan"),
    checkout: {
      ...main.checkout,
      repositoryId: identity(remote, main.checkout.commonDir),
    },
  };
  data.locations.push(other, ssh);
  data.environments.push(remote);
  assert.equal(build(data).length, 3);
  assert.equal(build(data, { environmentId: remote.id })[0].main, ssh);
  assert.equal(build(data, { query: "build" })[0].main, ssh);
  assert.equal(build(data, { root: "/CODE", environmentId: env.id }).length, 1);
});

test("deduplication preserves membership in both a collection and a separately added checkout", () => {
  const { main, root, data } = fixture();
  const direct = { ...main, discoveryRoots: [main.path] };
  const child = { ...main, discoveryRoots: [root.path] };
  data.locations = [root, child, direct];
  for (const scope of [root.path, main.path]) {
    const groups = build(data, { root: scope });
    assert.equal(groups.length, 1);
    assert.deepEqual(ids(groups[0].rows), [main.id]);
  }
  assert.deepEqual(direct.discoveryRoots, [main.path]);
  assert.deepEqual(child.discoveryRoots, [root.path]);
});

test("branch search expands only matching members without losing their repository", () => {
  const { main, a, b, data } = fixture();
  const [group] = build(data, { query: "  CODEX/b " });
  assert.equal(group.main, main);
  assert.equal(group.autoExpand, true);
  assert.deepEqual(ids(group.all), [main.id, a.id, b.id]);
  assert.deepEqual(ids(group.rows), [b.id]);
  const [byName] = build(data, { query: "project" });
  assert.deepEqual(ids(byName.rows), [main.id, a.id, b.id]);
  assert.equal(byName.autoExpand, false);
  assert.equal(byName.id, group.id);
  assert.equal(build(data, { query: "/outside/a" })[0].rows[0], a);
  assert.equal(build(data, { query: "nomatch" }).length, 0);
});

test("worktree-only and workset views never make filtered-out members actionable", () => {
  const { main, a, b, data } = fixture();
  data.worksets.push({ id: "one", name: "Focus", locationIds: [b.id] });
  const [trees] = build(data, { worktreesOnly: true });
  assert.equal(trees.main, main);
  assert.deepEqual(ids(trees.rows), [a.id, b.id]);
  assert.equal(trees.autoExpand, true);
  assert.deepEqual(ids(build(data, { worksetId: "one" })[0].rows), [b.id]);
  assert.deepEqual(ids(build(data, { query: "focus" })[0].rows), [b.id]);
  data.locations = [b];
  const [standalone] = build(data);
  assert.equal(standalone.main, undefined);
  assert.deepEqual(ids(standalone.rows), [b.id]);
  assert.equal(standalone.autoExpand, true);
  assert.equal(standalone.id, trees.id);
});

test("connected groups and worktrees sort first, counting a multi-root window once", () => {
  const { env, main, a, b, data } = fixture();
  const plain = location(env, "/A", "manual");
  data.locations.push(plain);
  assert.equal(build(data)[0].rows[0], plain);
  data.sessions.push({ instanceId: "win", locationIds: [b.id, main.id] });
  const [group] = build(data);
  assert.equal(group.connected, 1);
  assert.deepEqual(ids(group.rows), [main.id, b.id, a.id]);
  assert.deepEqual(ids(build(data, { state: "connected" })[0].rows), [
    main.id,
    b.id,
  ]);
  const [filtered] = build(data, { state: "unknown", worktreesOnly: true });
  assert.equal(filtered.connected, 0);
  assert.deepEqual(ids(filtered.rows), [a.id]);
});
