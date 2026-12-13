import { git } from "./discovery";

export async function recentCommits(
  directory: string,
): Promise<{ id: string; subject: string; time: number }[]> {
  const records = await git(directory, [
    // Accept a linked worktree's .git file, but never discover an ancestor.
    "--git-dir=.git",
    "--no-lazy-fetch",
    "log",
    "--ignore-missing", // An unborn HEAD has no history yet.
    "--max-count=5",
    "--no-patch",
    "--no-show-signature",
    "--no-notes",
    "--no-color",
    "--format=%H%x00%ct%x00%s",
    "-z",
    "HEAD",
    "--",
  ]);
  const fields = records.split("\0");
  const commits = [];
  for (let i = 0; i < fields.length - 1; i += 3) {
    const id = fields[i];
    const time = Number(fields[i + 1]) * 1000;
    if (
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id) ||
      !Number.isSafeInteger(time)
    )
      throw new Error("无法读取提交记录");
    const subject = fields[i + 2]
      .replace(/[\s\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, " ")
      .trim();
    commits.push({ id, time, subject });
  }
  return commits;
}
