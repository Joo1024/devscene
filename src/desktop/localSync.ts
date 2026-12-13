import { watch, FSWatcher } from "node:fs";
import path from "node:path";
import { Application } from "../core/application";

// Watch directory entries, never entire source trees. Git creates/removes
// the worktrees directory itself on the first add and the last remove.
export class LocalSync {
  private watchers: FSWatcher[] = [];
  private timer?: NodeJS.Timeout;
  private pending = new Set<string>();
  private stopped = false;

  constructor(private readonly service: Application) {}

  private local() {
    return this.service.environments().find((e) => e.kind === "local")!;
  }
  private observe(dir: string, onChange: (name: string | null) => void) {
    try {
      const watcher = watch(dir, { persistent: false }, (event, name) => {
        if (event === "rename") onChange(name);
      });
      watcher.on("error", () => watcher.close());
      this.watchers.push(watcher);
    } catch {
      // Not created yet, or OS watcher limit. Focus and manual scans still work.
    }
  }
  reset() {
    this.stop();
    this.stopped = false;
    const env = this.local();
    const locations = this.service.store.cache[env.id]?.locations ?? [];
    const watched = new Set<string>();
    for (const l of locations) {
      if (!l.checkout || !l.discoveryRoots?.length) continue;
      const { commonDir } = l.checkout;
      if (watched.has(commonDir)) continue;
      watched.add(commonDir);
      this.observe(commonDir, (name) => {
        if (!name || name === "worktrees") this.schedule(l.id);
      });
      this.observe(path.join(commonDir, "worktrees"), () =>
        this.schedule(l.id),
      );
    }
    for (const dir of env.directories ?? []) {
      if (!locations.some((l) => l.path === dir && l.checkout)) {
        this.observe(dir, () => this.schedule());
      }
    }
  }
  schedule(id = "") {
    if (this.stopped || !this.local().directories?.length) return;
    this.pending.add(id);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 900);
  }
  private async flush() {
    const e = this.local();
    if (this.service.isScanning(e.id)) return this.schedule();
    const [id] = this.pending;
    const single = id && this.pending.size === 1;
    this.pending.clear();
    try {
      if (single) await this.service.refreshRepository(id);
      else await this.service.scan(e.id);
    } catch (error) {
      console.warn("本机刷新失败", error);
    } finally {
      if (!this.stopped) {
        const again = this.pending.size > 0;
        this.reset();
        if (again) this.schedule();
      }
    }
  }
  focus() {
    const e = this.local();
    if (
      !this.service.isScanning(e.id) &&
      Date.now() - (this.service.store.cache[e.id]?.lastSuccess ?? 0) > 30000
    )
      this.schedule();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.pending.clear();
    for (const watcher of this.watchers) watcher.close();
    this.watchers = [];
  }
}
