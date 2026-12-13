// Loaded as a classic script before renderer.js in the sandboxed desktop window.
namespace WorkSceneGroups {
  type Location = import("../core/domain").Location;
  type Data = {
    locations: Location[];
    environments: Pick<import("../core/domain").Environment, "id" | "name">[];
    worksets: import("../core/domain").Workset[];
    sessions: Pick<
      import("../core/domain").Session,
      "instanceId" | "locationIds"
    >[];
  };
  export type Filters = {
    environmentId?: string;
    root?: string;
    query?: string;
    state?: string;
    worksetId?: string;
    worktreesOnly?: boolean;
  };
  export type Group = {
    id: string;
    main?: Location;
    all: Location[];
    // Only these members match the current filters and can be selected.
    rows: Location[];
    connected: number;
    autoExpand: boolean;
  };

  export function build(data: Data, filters: Filters = {}): Group[] {
    const query = filters.query?.trim().toLocaleLowerCase() ?? "";
    const root = filters.root;
    const environments = new Map(data.environments.map((e) => [e.id, e.name]));
    const worksets = new Map<string, string[]>();
    const included = new Set<string>();
    for (const ws of data.worksets) {
      for (const id of ws.locationIds) {
        if (ws.id === filters.worksetId) included.add(id);
        if (!worksets.has(id)) worksets.set(id, []);
        worksets.get(id)!.push(ws.name);
      }
    }
    const windows = new Map<string, Set<string>>();
    for (const s of data.sessions) {
      for (const id of s.locationIds) {
        if (!windows.has(id)) windows.set(id, new Set());
        windows.get(id)!.add(s.instanceId);
      }
    }

    // A location can be pinned as well as discovered through several roots.
    // Keep the checkout metadata when reconciling these references.
    const unique = new Map<string, Location>();
    const containers = new Set<string>();
    for (const l of data.locations) {
      if (filters.environmentId && l.environmentId !== filters.environmentId)
        continue;
      if (l.checkout) {
        for (const root of l.discoveryRoots ?? [])
          containers.add(l.environmentId + ":" + root);
      }
      const previous = unique.get(l.id);
      if (previous && !l.checkout) continue;
      if (
        l.checkout &&
        previous?.checkout?.repositoryId === l.checkout.repositoryId &&
        previous !== l
      ) {
        unique.set(l.id, {
          ...l,
          discoveryRoots: [
            ...new Set([
              ...(previous.discoveryRoots ?? []),
              ...(l.discoveryRoots ?? []),
            ]),
          ],
        });
      } else unique.set(l.id, l);
    }
    const members = new Map<string, Location[]>();
    for (const l of unique.values()) {
      if (
        !l.checkout &&
        l.source === "scan" &&
        containers.has(l.environmentId + ":" + l.path) &&
        !worksets.has(l.id)
      )
        continue;
      const id = l.checkout
        ? l.environmentId + ":" + l.checkout.repositoryId
        : "dir:" + l.id;
      if (!members.has(id)) members.set(id, []);
      members.get(id)!.push(l);
    }
    const groups: Group[] = [];
    const count = (l: Location) => windows.get(l.id)?.size ?? 0;
    for (const [id, all] of members) {
      if (
        root &&
        !all.some((l) => l.discoveryRoots?.includes(root) || l.path === root)
      )
        continue;
      const main = all.find((l) => l.checkout?.kind === "main");
      all.sort(
        (a, b) =>
          Number(b === main) - Number(a === main) ||
          count(b) - count(a) ||
          (a.checkout?.branch ?? a.name).localeCompare(
            b.checkout?.branch ?? b.name,
          ) ||
          a.path.localeCompare(b.path),
      );
      const rows = all.filter((l) => {
        if (filters.worktreesOnly && l.checkout?.kind !== "worktree")
          return false;
        if (filters.worksetId && !included.has(l.id)) return false;
        if (filters.state === "connected" && !count(l)) return false;
        if (filters.state === "unknown" && count(l)) return false;
        return (
          !query ||
          [
            main?.name,
            l.name,
            l.path,
            l.checkout?.branch,
            environments.get(l.environmentId),
            ...(worksets.get(l.id) ?? []),
          ].some((value) => value?.toLocaleLowerCase().includes(query))
        );
      });
      if (!rows.length) continue;
      const connected = new Set(
        rows.flatMap((l) => [...(windows.get(l.id) ?? [])]),
      ).size;
      const autoExpand =
        rows[0].checkout?.kind === "worktree" ||
        (!!query &&
          rows.some(
            (l) =>
              l.checkout?.kind === "worktree" &&
              l.checkout.branch.toLocaleLowerCase().includes(query),
          ));
      groups.push({ id, main, all, rows, connected, autoExpand });
    }
    return groups.sort(
      (a, b) =>
        b.connected - a.connected ||
        (a.main ?? a.rows[0]).name.localeCompare((b.main ?? b.rows[0]).name) ||
        (a.main ?? a.rows[0]).path.localeCompare((b.main ?? b.rows[0]).path),
    );
  }
}
