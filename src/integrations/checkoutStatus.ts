import { access } from "node:fs/promises";
import path from "node:path";
import { git } from "./discovery";

export async function checkoutStatus(
  directory: string,
): Promise<{ changed: number; lastCommit?: number }> {
  // A cached checkout may have disappeared inside another repository.
  await access(path.join(directory, ".git"));
  const records = (
    await git(directory, [
      "-c",
      "core.fsmonitor=false",
      "status",
      "--porcelain=v2",
      "-z",
      "--branch",
      "--no-ahead-behind",
      "--ignore-submodules=all",
      "--untracked-files=normal",
      "--renames",
    ])
  ).split("\0");
  let changed = 0;
  let head: string | undefined;
  const prefix = "# branch.oid ";
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.startsWith(prefix)) head = record.slice(prefix.length);
    if (!record || record.startsWith("#")) continue;
    changed++;
    // Type 2 has a second NUL-delimited field for the original path.
    if (record.startsWith("2 ")) i++;
  }
  if (head === "(initial)") return { changed };
  if (!head || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head))
    throw new Error("无法读取当前提交");
  const timestamp = await git(directory, [
    "show",
    "--no-patch",
    "--no-show-signature",
    "--format=%ct",
    head,
    "--",
  ]);
  if (!/^\d+$/.test(timestamp)) throw new Error("无法读取提交时间");
  return { changed, lastCommit: Number(timestamp) * 1000 };
}
