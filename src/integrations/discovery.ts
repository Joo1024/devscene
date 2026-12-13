import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Environment, identity, Location, location } from "../core/domain";

const exec = promisify(execFile);
const ignored = new Set([
  ".git",
  "node_modules",
  ".venv",
  "vendor",
  "Library",
  ".Trash",
]);
export type Discovery = { locations: Location[]; errors: string[] };
export async function git(directory: string, args: string[]): Promise<string> {
  return (
    await exec("git", ["-C", directory, ...args], {
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
      },
    })
  ).stdout.trimEnd();
}
export function scanLocal(environment: Environment): Promise<Discovery> {
  return discoverLocal(environment, environment.roots, "configured");
}

// Adding a folder has deliberately different boundaries from an advanced scan.
// A checkout is a leaf, and a collection only contributes direct children.
export function scanLocalRoots(
  environment: Environment,
  roots: string[],
): Promise<Discovery> {
  return discoverLocal(environment, roots, "added");
}

async function hasGitMarker(directory: string): Promise<boolean> {
  const marker = await fs.lstat(path.join(directory, ".git")).catch((err) => {
    if (err.code !== "ENOENT") throw err;
  });
  return !!marker && (marker.isDirectory() || marker.isFile());
}

async function discoverLocal(
  environment: Environment,
  roots: string[],
  mode: "configured" | "added",
): Promise<Discovery> {
  const found = new Map<string, Location>();
  const errors: string[] = [];
  const visited = new Map<string, number>();
  const repositories = new Map<string, Location[]>();
  let budget = 15000;
  async function readCheckout(directory: string): Promise<Location> {
    const canonical = await fs.realpath(directory).catch(() => directory);
    const l = location(environment, canonical, "scan");
    const existing = found.get(l.id);
    if (existing) return existing;
    try {
      const gitDir = async (flag: string) =>
        fs.realpath(
          path.resolve(canonical, await git(canonical, ["rev-parse", flag])),
        );
      const [common, own, branch, head, remote] = await Promise.all([
        gitDir("--git-common-dir"),
        gitDir("--git-dir"),
        git(canonical, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(
          () => "(detached HEAD)",
        ),
        git(canonical, ["rev-parse", "--verify", "HEAD"]).catch(
          () => "(unborn)",
        ),
        git(canonical, ["remote", "get-url", "origin"]).catch(() => undefined),
      ]);
      l.checkout = {
        repositoryId: identity(environment, common),
        commonDir: common,
        root: canonical,
        kind: common === own ? "main" : "worktree",
        branch,
        head,
        remote,
      };
    } catch (err) {
      errors.push(`Git 信息不可读取 ${canonical}: ${String(err)}`);
    }
    return l;
  }

  // Git lists every checkout even when the selected folder is a linked
  // worktree. Expand once per common Git directory, independently of depth.
  async function checkout(directory: string, root?: string): Promise<void> {
    const first = await readCheckout(directory);
    found.set(first.id, first);
    if (!first.checkout) {
      if (root) first.discoveryRoots = [root];
      return;
    }
    const id = first.checkout.repositoryId;
    let members = repositories.get(id);
    if (!members) {
      members = [first];
      repositories.set(id, members);
      const entries = (
        await git(directory, ["worktree", "list", "--porcelain", "-z"]).catch(
          (err) => {
            errors.push(`Git 信息不可读取 ${directory}: ${String(err)}`);
            return "";
          },
        )
      ).split("\0");
      for (const entry of entries)
        if (entry.startsWith("worktree ")) {
          let target = entry.slice(9);
          // Git can list the main checkout of a submodule by its metadata
          // directory (.git/modules/...) instead of its actual working tree.
          if (target === first.checkout.commonDir) {
            if (first.checkout.kind === "main") continue;
            target = await git(target, ["rev-parse", "--show-toplevel"]).catch(
              () => "",
            );
          }
          if (!target || target === first.path) continue;
          try {
            const stat = await fs.lstat(target);
            // A stale registration can now point at a plain subdirectory,
            // a symlink, or even a completely different repository.
            if (!stat.isDirectory() || !(await hasGitMarker(target))) {
              errors.push(`Git 登记路径不再是工作树：${target}`);
              continue;
            }
            const linked = await readCheckout(target);
            if (linked.checkout?.repositoryId !== id) {
              errors.push(`Git 登记路径与所属仓库不符：${target}`);
              continue;
            }
            found.set(linked.id, linked);
            if (linked !== first) members.push(linked);
          } catch {
            const missing = location(environment, target, "scan", false);
            found.set(missing.id, missing);
            members.push(missing);
            errors.push(`Git 登记路径缺失：${target}`);
          }
        }
    }
    if (root)
      for (const member of members) {
        const origins = (member.discoveryRoots ??= []);
        if (!origins.includes(root)) origins.push(root);
      }
  }

  async function walk(
    directory: string,
    depth: number,
    root?: string,
  ): Promise<void> {
    const canonical = await fs.realpath(directory);
    if (!root) {
      if ((visited.get(canonical) ?? -1) >= depth) return;
      visited.set(canonical, depth);
    }
    if (--budget < 0) throw new Error("超过 15000 个目录扫描上限，请缩小范围");
    if (root) {
      // Probe only the marker before running Git. Otherwise Git may return
      // a parent repository for a plain directory inside a working tree.
      if (await hasGitMarker(canonical)) {
        if (
          depth === 0 &&
          (await git(canonical, [
            "rev-parse",
            "--show-superproject-working-tree",
          ]))
        )
          return;
        return checkout(canonical, root);
      }
      if (depth === 0) return;
    }
    const children = await fs.readdir(canonical, { withFileTypes: true });
    if (root) {
      const folder = location(environment, canonical, "scan");
      folder.discoveryRoots = [root];
      found.set(folder.id, folder);
    } else if (children.some((c) => c.name === ".git"))
      await checkout(canonical);
    if (depth <= 0) return;
    for (const child of children)
      if (
        child.isDirectory() &&
        !ignored.has(child.name) &&
        !child.name.startsWith(".")
      ) {
        try {
          await walk(path.join(canonical, child.name), depth - 1, root);
        } catch (err) {
          errors.push(`${path.join(canonical, child.name)}: ${String(err)}`);
          if (budget < 0) return;
        }
      }
  }
  for (const root of new Set(roots)) {
    try {
      if (mode === "added") await walk(root, 1, root);
      else await walk(root, environment.depth);
    } catch (err) {
      errors.push(`${root}: ${String(err)}`);
    }
  }
  return { locations: [...found.values()], errors };
}
export async function scanSSH(environment: Environment): Promise<Discovery> {
  // The only remote command is a bundled read-only scanner, passed over stdin.
  const script = await fs.readFile(
    path.join(__dirname, "remote_scan.py"),
    "utf8",
  );
  const config = Buffer.from(
    JSON.stringify({ roots: environment.roots, depth: environment.depth }),
  ).toString("base64");
  const child = execFile(
    "ssh",
    [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=8",
      "-o",
      "StrictHostKeyChecking=yes",
      "--",
      environment.target!,
      `python3 - ${config}`,
    ],
    { timeout: 60000, maxBuffer: 8 * 1024 * 1024 },
  );
  const result = new Promise<string>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (data) => {
      stdout += data;
    });
    child.stderr?.on("data", (data) => {
      stderr += data;
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(stdout)
        : reject(new Error(stderr || `SSH 退出 ${code}`)),
    );
  });
  child.stdin?.on("error", () => {});
  child.stdin?.end(script);
  const report = JSON.parse(await result) as {
    locations: {
      path: string;
      exists: boolean;
      checkout?: {
        commonDir: string;
        root: string;
        kind: "main" | "worktree";
        branch: string;
        head: string;
        remote?: string;
      };
    }[];
    errors: string[];
  };
  if (!Array.isArray(report.locations) || !Array.isArray(report.errors))
    throw new Error("SSH 返回格式无效");
  return {
    locations: report.locations.map((raw) => ({
      ...location(environment, raw.path, "scan", raw.exists),
      checkout: raw.checkout
        ? {
            ...raw.checkout,
            repositoryId: identity(environment, raw.checkout.commonDir),
          }
        : undefined,
    })),
    errors: report.errors,
  };
}
