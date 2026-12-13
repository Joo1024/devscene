// Renderer deliberately has no Node access: every action goes through the application API.
interface Window {
  workscene: { call(action: string, payload?: unknown): Promise<any> };
}
type Snapshot = import("../core/application").Application extends {
  snapshot(): infer S;
}
  ? S
  : never;
type LocationView = import("../core/domain").Location;
type EnvView = import("../core/domain").Environment;
const $ = (id: string) => document.getElementById(id)!;
const escapeHTML = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const call = (action: string, payload?: unknown) =>
  window.workscene.call(action, payload);
const icon = SymbolsUI.icon;
const mac = navigator.platform.startsWith("Mac");
document.body.classList.toggle("mac", mac);
if (!mac) $("shortcut").textContent = "Ctrl K";
for (const el of document.querySelectorAll<HTMLElement>("[data-icon]")) {
  el.insertAdjacentHTML(
    "afterbegin",
    icon(el.dataset.icon as Parameters<typeof icon>[0]),
  );
}
$("sidebar-toggle").onclick = () => {
  const collapsed = document.body.classList.toggle("collapsed");
  $("sidebar").hidden = collapsed;
  $("sidebar-toggle").setAttribute("aria-expanded", String(!collapsed));
};
let data: Snapshot;
let view = "locations";
let worksetId = "";
let selected = localStorage.getItem("last-location") ?? "";
let directory = "";
let refreshing = false;
let submitEditor: (() => Promise<void>) | undefined;
const time = (n?: number) =>
  n ? new Date(n).toLocaleString("zh-CN", { hour12: false }) : "尚未成功扫描";

let noticeTimer: number | undefined;
function notice(message: string, error = false) {
  clearNotice();
  const el = $("footer-status");
  el.classList.toggle("error", error);
  el.textContent = el.title = message;
  noticeTimer = window.setTimeout(clearNotice, error ? 12000 : 5000);
}
function clearNotice() {
  window.clearTimeout(noticeTimer);
  noticeTimer = undefined;
  const el = $("footer-status");
  el.classList.remove("error");
  el.textContent = el.title = "";
}
async function run(action: () => Promise<void>) {
  try {
    await action();
    await refresh();
  } catch (err) {
    notice(
      String(err).replace(
        /^Error: Error invoking remote method 'workscene': Error: /,
        "",
      ),
      true,
    );
  }
}
function envName(id: string) {
  return data.environments.find((e) => e.id === id)?.name ?? "未知环境";
}
function sessions(id: string) {
  return data.sessions.filter((s) => s.locationIds.includes(id));
}
function badge(text: string, kind = "") {
  return `<span class="badge ${kind}">${escapeHTML(text)}</span>`;
}
function navigate(next: string, ws = "", root = "") {
  clearNotice();
  directory = root;
  ($("search") as HTMLInputElement).value = "";
  ($("environment-filter") as HTMLSelectElement).value = root
    ? localEnv().id
    : "";
  ($("session-filter") as HTMLSelectElement).value = "";
  $("content").scrollTop = 0;
  view = next;
  worksetId = ws;
  render();
}
function options() {
  const filter = $("environment-filter") as HTMLSelectElement;
  const previous = filter.value;
  filter.innerHTML =
    '<option value="">全部环境</option>' +
    data.environments
      .map(
        (e) =>
          `<option value="${escapeHTML(e.id)}">${escapeHTML(e.name)}</option>`,
      )
      .join("");
  filter.value = previous;
}
function render() {
  if (!data) return;
  const groups = WorkSceneGroups.build(data);
  const count = groups.filter((g) => g.rows[0].checkout).length;
  const trees = data.locations.filter(
    (l) => l.checkout?.kind === "worktree",
  ).length;
  renderDirectories(groups);
  $("location-count").textContent = String(count);
  $("worktree-count").textContent = String(trees);
  $("window-count").textContent = String(data.sessions.length);
  for (const el of document.querySelectorAll<HTMLElement>(
    ".sidebar [data-view]",
  )) {
    el.classList.toggle(
      "active",
      el.dataset.view === view && !worksetId && !directory,
    );
  }
  $("worksets").innerHTML = data.worksets
    .map(
      (w) =>
        `<button class="${worksetId === w.id ? "active" : ""}" data-ws="${escapeHTML(w.id)}" title="${escapeHTML(w.name)}">${icon("layers")}<span>${escapeHTML(w.name)}</span><i>${w.locationIds.length}</i></button>`,
    )
    .join("");
  const browsing = view === "locations" || view === "worktrees";
  document.body.classList.toggle("browsing", browsing);
  $("toolbar").hidden = !browsing;
  $("config-actions").hidden = view !== "setup";
  $("edit-workset").hidden = !worksetId;
  ($("rescan") as HTMLButtonElement).disabled = !!data.scanning.length;
  $("rescan").title = data.scanning.length ? "正在刷新…" : "刷新所选环境";
  if (browsing) renderLocations();
  else {
    const titles: Record<string, string> = {
      sessions: "已连接窗口",
      environments: "环境与扫描",
      setup: "接入与诊断",
    };
    $("title").textContent = $("title").title = titles[view];
    $("subtitle").textContent = "";
    $("context").textContent = $("context").title = "WorkScene";
    $("list-summary").textContent = `${count} 个仓库 · ${trees} 个 Worktree`;
    renderRepositories(groups);
    if (view === "sessions") renderSessions();
    else if (view === "environments") renderEnvironments();
    else renderSetup();
  }
  const latest = data.operations.at(-1);
  if (latest && !noticeTimer) {
    const labels: Record<string, string> = {
      pending: "等待接收",
      accepted: "已接收",
      executed:
        latest.kind === "openLocation"
          ? "已执行，等待会话上报"
          : "已执行，未确认激活",
      activated: "已确认激活",
      unsupported: "不支持",
      failed: "失败",
      timeout: "超时",
    };
    $("footer-status").title = $("footer-status").textContent =
      `${labels[latest.state]} · ${latest.message}`;
  }
}
function localEnv() {
  return data.environments.find((e) => e.kind === "local")!;
}
function renderDirectories(groups: WorkSceneGroups.Group[]) {
  const roots = localEnv().directories ?? [];
  const totals = new Map<string, number>();
  for (const g of groups) {
    const origins = new Set(
      g.all.flatMap((l) => (l.checkout ? (l.discoveryRoots ?? []) : [])),
    );
    for (const root of origins) totals.set(root, (totals.get(root) ?? 0) + 1);
  }
  if (directory && !roots.includes(directory)) directory = "";
  $("directories").innerHTML = roots
    .map(
      (path, i) =>
        `<button class="${directory === path ? "active" : ""}" data-directory="${i}" title="${escapeHTML(path)}">${icon("open")}<span>${escapeHTML(path.split("/").pop() || "/")}</span><i>${totals.get(path) ?? 0}</i></button>`,
    )
    .join("");
}
type Group = WorkSceneGroups.Group;
const treeCount = (g: Group) =>
  g.rows.filter((l) => l.checkout?.kind === "worktree").length;
const repoName = (g: Group) => (g.main ?? g.rows[0]).name;
function warningFor(item: LocationView) {
  if (item.exists === false) return "路径缺失";
  if (item.exists === null) return "存在状态待确认";
  switch (data.cache[item.environmentId]?.status) {
    case "offline":
      return "离线缓存";
    case "error":
      return "扫描有错误";
    case "unknown":
      return "等待刷新";
    default:
      return "";
  }
}
function renderRepositories(groups: Group[], current?: Group) {
  const list = $("repositories");
  const before = list.querySelector<HTMLElement>(".active")?.dataset.repo;
  const top = list.scrollTop;
  list.innerHTML = groups
    .map((g) => {
      const anchor = g.main ?? g.rows[0];
      const label = repoName(g);
      const number = treeCount(g);
      const remote = anchor.environmentId !== localEnv().id;
      const info = [
        envName(anchor.environmentId),
        anchor.path,
        warningFor(anchor),
        number ? number + " 个 Worktree" : "",
      ].filter(Boolean);
      return `<button data-repo="${escapeHTML(g.id)}" data-first="${g.rows[0].id}" class="${g === current ? "active" : ""}" aria-pressed="${g === current}" title="${escapeHTML(info.join(" · "))}">
        ${icon(g === current ? "open" : "folder")}<span>${escapeHTML(label)}</span>
        ${remote ? badge(envName(anchor.environmentId)) : ""}
        ${g.connected ? icon("window") : ""}
        ${number ? `<i>${number}</i>` : ""}
      </button>`;
    })
    .join("");
  list.scrollTop = top;
  if (before !== current?.id)
    list.querySelector(".active")?.scrollIntoView({ block: "nearest" });
}
function renderLocations() {
  const query = val("search");
  const ws = data.worksets.find((w) => w.id === worksetId);
  const envId = val("environment-filter");
  ($("environment-filter") as HTMLSelectElement).disabled = !!directory;
  const groups = WorkSceneGroups.build(data, {
    query,
    state: val("session-filter"),
    environmentId: envId,
    root: directory,
    worksetId: ws?.id,
    worktreesOnly: view === "worktrees",
  });
  // Preserve the specific checkout across scans. On a fresh profile prefer an
  // active window, then a repo with linked worktrees over a plain directory.
  const current =
    groups.find((g) => g.rows.some((l) => l.id === selected)) ??
    (groups[0]?.connected || query
      ? groups[0]
      : (groups.find((g) => treeCount(g)) ?? groups[0]));
  const item = current?.rows.find((l) => l.id === selected) ?? current?.rows[0];
  renderRepositories(groups, current);
  const repos = groups.filter((g) => g.rows[0].checkout).length;
  const folders = groups.length - repos;
  const trees = groups.reduce((n, g) => n + treeCount(g), 0);
  const summary = `${repos} 个仓库 · ${trees} 个 Worktree${folders ? " · " + folders + " 个目录" : ""}`;
  $("list-summary").textContent = data.scanning.length ? "正在刷新…" : summary;
  const context = item
    ? [
        envName(item.environmentId),
        ws?.name ??
          (directory.split("/").pop() ||
            item.discoveryRoots?.[0]?.split("/").pop()),
        repoName(current),
      ]
    : ["WorkScene"];
  $("context").textContent = $("context").title = context
    .filter((v, i) => v && v !== context[i - 1])
    .join("　/　");
  $("title").textContent = $("title").title = current
    ? repoName(current)
    : (ws?.name ?? (view === "worktrees" ? "全部 Worktree" : "全部仓库"));
  $("subtitle").textContent = item?.checkout
    ? treeCount(current) + " 个 Worktree"
    : "";
  if (!item) {
    const empty = !data.locations.length;
    $("content").innerHTML =
      `<div class="empty">${icon(empty ? "folder" : "search")}
      <h2>${empty ? "添加代码目录" : "没有匹配的工作区"}</h2>
      <p>${empty ? "选择一个仓库，或它的上级目录。只扫描下一级仓库，同时读取已登记的 Worktree。" : "换个搜索词，或回到全部仓库查看。"}</p>
      <button class="primary" ${empty ? 'data-action="add"' : 'data-view="locations"'}>${empty ? "添加目录" : "回到全部仓库"}</button></div>`;
    return;
  }
  const oldDetail = document.querySelector<HTMLElement>(".detail");
  const detailTop = oldDetail?.dataset.id === item.id ? oldDetail.scrollTop : 0;
  const oldList = document.querySelector<HTMLElement>(".location-list");
  const top = oldList?.dataset.group === current.id ? oldList.scrollTop : 0;
  const moved = oldDetail?.dataset.id !== item.id;
  selected = item.id;
  const heading = item.checkout ? "分支与工作区" : "目录";
  const history =
    item.checkout && item.environmentId === localEnv().id
      ? '<section id="history"></section>'
      : "";
  const single = current.all.length === 1;
  $("content").innerHTML = `<section class="branches" aria-label="${heading}">
      <div class="list-heading"><span>${heading}</span>${item.checkout ? "<span>HEAD</span>" : ""}</div>
      <div class="location-list" data-group="${escapeHTML(current.id)}">${current.rows.map(branchRow).join("")}</div>
      ${single ? history : ""}
    </section>${detail(item, current, single ? "" : history)}`;
  document.querySelector<HTMLElement>(".detail")!.scrollTop = detailTop;
  const list = document.querySelector<HTMLElement>(".location-list")!;
  list.scrollTop = top;
  if (moved)
    list.querySelector(".current")?.scrollIntoView({ block: "nearest" });
  if (item.checkout && item.environmentId === localEnv().id)
    void showStatus(item);
}
function shortHead(l: LocationView) {
  const head = l.checkout?.head;
  return head && head !== "(unborn)" ? head.slice(0, 7) : "—";
}
function branchRow(l: LocationView) {
  const c = l.checkout;
  const main = c?.kind === "main";
  const n = sessions(l.id).length;
  const name = c?.branch ?? l.name;
  return `<button class="branch ${selected === l.id ? "current" : ""}" data-location="${l.id}" aria-pressed="${selected === l.id}" title="${escapeHTML(name + " · " + l.path)}">
    ${icon(!c ? "folder" : main ? "fork" : "branch")}<span class="branch-name">${escapeHTML(name)}</span>
    ${main ? badge("主工作区") : ""}${n ? badge(n + " 窗口", "green") : ""}
    ${c ? `<span class="hash" title="${escapeHTML(c.head)}">${escapeHTML(shortHead(l))}</span>` : ""}
  </button>`;
}
type CheckoutInfo = Awaited<
  ReturnType<typeof import("../integrations/checkoutStatus").checkoutStatus>
> & {
  commits: Awaited<
    ReturnType<typeof import("../integrations/recentCommits").recentCommits>
  > | null;
};
let statusResult: { id: string; time: number; value: CheckoutInfo } | undefined;
function meta(name: string, value: string, cls = "") {
  return `<div class="meta"><span>${name}</span><span class="${cls}">${escapeHTML(value)}</span></div>`;
}
async function showStatus(item: LocationView) {
  const target = $("git-status");
  const key = item.id + item.checkout!.head;
  if (statusResult?.id !== key || Date.now() - statusResult.time > 15000) {
    try {
      const value: CheckoutInfo = await call("checkoutStatus", item.id);
      if (!target.isConnected) return;
      statusResult = { id: key, time: Date.now(), value };
    } catch {
      if (target.isConnected) {
        target.textContent = "无法读取 Git 状态";
        $("history").textContent = "";
      }
      return;
    }
  }
  const { changed, lastCommit, commits } = statusResult.value;
  target.innerHTML = meta(
    "本地变更",
    changed ? changed + " 项变更" : "工作区干净",
    changed ? "changed" : "clean",
  );
  const history = $("history");
  if (commits === null) {
    history.innerHTML = meta(
      "最近提交",
      lastCommit ? time(lastCommit) : "尚无提交",
    );
    return;
  }
  history.innerHTML =
    "<h3>最近提交</h3>" +
    (commits.length
      ? `<ol>${commits
          .map((commit) => {
            const subject = commit.subject || "（无标题）";
            return `<li title="${escapeHTML(subject + " · " + time(commit.time))}"><span>${escapeHTML(subject)}</span><small>${escapeHTML(commit.id.slice(0, 7))}<time>${new Date(commit.time).toLocaleDateString("zh-CN")}</time></small></li>`;
          })
          .join("")}</ol>`
      : '<p class="hint">尚无提交</p>');
}
function detail(l: LocationView, group: Group, history: string) {
  const c = l.checkout;
  const local = l.environmentId === localEnv().id;
  const connected = sessions(l.id);
  const canActivate =
    connected.length === 1 &&
    connected[0].capabilities.includes("activateSession");
  const kind = c?.kind === "main" ? "主工作区" : c ? "Worktree" : "普通目录";
  const warning = warningFor(l);
  const worksets = data.worksets.filter((w) => w.locationIds.includes(l.id));
  const reveal = mac ? "在 Finder 中显示" : "显示位置";
  return `<aside class="detail" data-id="${l.id}" aria-label="工作区详情">
      <div class="type">${icon(!c ? "folder" : c.kind === "main" ? "fork" : "branch")}${kind}
        ${local && c ? `<button class="icon-button" title="刷新仓库" aria-label="刷新仓库" data-refresh-repo="${l.id}" ${data.scanning.includes(l.environmentId) ? "disabled" : ""}>${icon("refresh")}</button>` : ""}
      </div>
      <h2>${escapeHTML(c?.branch ?? l.name)}</h2>
      <div class="path">${escapeHTML(l.path)}</div>
      ${warning ? `<p class="changed">${warning}</p>` : ""}
      <div class="actions">
        ${local && !c && !localEnv().directories?.includes(l.path) ? `<button data-discover="${l.id}">${icon("branch")}识别仓库与 Worktree</button>` : ""}
        ${canActivate ? `<button class="primary" data-activate="${escapeHTML(connected[0].instanceId)}" data-target-location="${l.id}">${icon("window")}切换到 VS Code 窗口</button>` : ""}
        <button class="${canActivate ? "" : "primary"}" data-open="${l.id}" title="用 VS Code 在新窗口打开">${icon("arrow")}${connected.length ? "在新窗口打开" : "用 VS Code 打开"}</button>
      </div>
      <div class="tools">
        ${local ? `<button data-reveal="${l.id}" title="${reveal}">${icon("folder")}${mac ? "Finder" : "显示位置"}</button>` : ""}
        <button data-copy="${l.id}">${icon("copy")}复制路径</button>
        <button data-organize="${l.id}" title="加入或创建工作集">${icon("layers")}工作集</button>
      </div>
      <div class="facts">
        ${c ? meta("仓库", repoName(group)) + meta("HEAD", shortHead(l), "hash") : meta("发现来源", l.source === "manual" ? "用户保留" : l.source === "scan" ? "目录扫描" : "扩展上报")}
        ${!local || !c ? meta("环境", envName(l.environmentId)) : ""}
        ${local && c ? '<div id="git-status">正在读取 Git 状态…</div>' : ""}
        ${worksets.length ? meta("工作集", worksets.map((w) => w.name).join("、")) : ""}
      </div>
      ${
        connected.length
          ? `<h3>已连接窗口 · ${connected.length}</h3>${connected
              .map(
                (x) => `<div class="session-item">
        <strong>${escapeHTML(x.workspaceName)}</strong>
        <p class="hint">${x.focused ? "已知焦点" : "后台或焦点未知"} · ${x.folders.length} 个目录 · ${escapeHTML(x.instanceId.slice(0, 8))}</p>
        ${canActivate ? "" : `<button data-activate="${escapeHTML(x.instanceId)}" data-target-location="${l.id}">${x.capabilities.includes("activateSession") ? "切换到此窗口" : "检查激活能力"}</button>`}
        </div>`,
              )
              .join("")}`
          : ""
      }
      ${history}
      ${!connected.length ? '<p class="hint no-session">尚未收到此位置的 VS Code 窗口上报</p>' : ""}
    </aside>`;
}
function renderSessions() {
  $("content").innerHTML =
    (data.sessions.length
      ? data.sessions
          .map(
            (s) =>
              `<section class="panel wide-session"><div><h3>${escapeHTML(s.workspaceName)} ${s.focused ? badge("已知焦点", "green") : ""}</h3><p>${s.folders.length} 个工作区目录 · 实例 ${escapeHTML(s.instanceId.slice(0, 8))} · VS Code ${escapeHTML(s.toolVersion)}</p>${s.folders.map((f) => `<div class="path">${escapeHTML(f.uri)}</div>`).join("")}${!s.folders.length ? '<p class="hint">空窗口 · 无目录关联</p>' : ""}${s.unresolved.length ? `<p class="error">${s.unresolved.length} 个 URI 尚未关联环境，请配置 SSH 别名；未识别的远端类型不会自动合并。</p>` : ""}</div><button data-activate="${escapeHTML(s.instanceId)}">切换到此窗口 ${icon("arrow")}</button></section>`,
          )
          .join("")
      : `<div class="empty">${icon("window")}<h2>暂无已连接窗口</h2><p>安装并加载 WorkScene 扩展后，已连接的 VS Code 稳定版窗口会出现在这里。缺少上报不代表没有打开的窗口。</p><button class="primary" data-view="setup">检查扩展接入</button></div>`) +
    (data.expiredSessions.length
      ? `<section class="panel"><h3>已过期的会话 · ${data.expiredSessions.length}</h3><p class="hint">这些实例已超过 35 秒未确认，不计入窗口总数，不支持跳转。窗口关闭或扩展重载后旧实例会自动淘汰，工作集保持不变。</p></section>`
      : "");
}
function renderEnvironments() {
  $("content").innerHTML =
    `<div class="list-heading"><span>环境身份与连接别名分开保存</span><button class="primary" data-new-env>${icon("plus")}添加 SSH 环境</button></div>` +
    data.environments
      .map((e) => {
        const c = data.cache[e.id];
        const states: Record<string, string> = {
          online: "扫描成功",
          offline: "离线 · 已保留缓存",
          error: "扫描错误 · 已保留缓存",
          unknown: "尚未扫描",
        };
        return `<section class="panel"><h2>${escapeHTML(e.name)} ${badge(e.kind === "local" ? "本机" : "SSH")} ${badge(states[c?.status ?? "unknown"], c?.status === "online" ? "green" : "amber")}</h2>${e.kind === "ssh" ? `<p>连接目标：${escapeHTML(e.target)} · 显式别名：${escapeHTML(e.aliases.join(", "))}</p>` : ""}<p class="hint">高级扫描深度 ${e.depth} · ${e.caseSensitive ? "区分" : "不区分"}路径大小写 · 最后成功：${time(c?.lastSuccess)}</p>${e.directories?.length ? "<h3>已添加的目录 · 仅直接子仓库及关联 Worktree</h3>" + e.directories.map((dir, i) => `<div class="linked"><span class="path">${escapeHTML(dir)}</span><button data-remove-directory="${i}">停止同步</button></div>`).join("") : ""}${e.roots.length ? "<h3>高级扫描范围</h3>" + e.roots.map((r) => `<div class="path">${escapeHTML(r)}</div>`).join("") : '<p class="hint">未配置额外的高级扫描范围。</p>'}${c?.errors.length ? `<pre class="error">${escapeHTML(c.errors.join("\n"))}</pre>` : ""}<div class="panel-actions"><button data-edit-env="${escapeHTML(e.id)}">编辑范围与别名</button><button data-scan="${escapeHTML(e.id)}" ${data.scanning.includes(e.id) ? "disabled" : ""}>${data.scanning.includes(e.id) ? "正在扫描…" : "扫描此环境"}</button></div></section>`;
      })
      .join("");
}
function renderSetup() {
  $("content").innerHTML =
    `<div class="grid"><section class="panel steps"><h2>第一次使用</h2><div class="step"><div><h3>选择你工作的地方</h3><p>添加本机仓库或它的上级目录，WorkScene 会读取关联 Worktree。需要递归扫描或 SSH 时，在这里单独配置。</p><button data-view="environments">配置环境</button></div></div><div class="step"><div><h3>连接真实的 VS Code 窗口</h3><p>将附带扩展安装到本机 VS Code 稳定版。Remote SSH 窗口同样使用本机 UI 扩展。安装后重新加载已有窗口。</p><div class="panel-actions"><button class="primary" data-install>安装扩展</button><button data-show-vsix>定位 VSIX 文件</button></div></div></div><div class="step"><div><h3>组织并返回</h3><p>检查扩展状态栏，搜索目录并加入工作集。多窗口时选择具体实例；也可以明确在新窗口打开。</p><button data-view="sessions">查看已连接窗口</button></div></div></section><section class="panel"><h2>接入状态与诊断</h2><p>${data.sessions.length ? `${data.sessions.length} 个已连接的 VS Code 窗口` : "尚未检测到有效会话"}</p><p class="hint">只有已加载扩展并持续上报的稳定版窗口会计入统计。SSH 使用系统配置、密钥与 known_hosts，应用不保存密码；远端需有 Git 和 Python 3。</p><div class="panel-actions"><button data-diagnostics>运行诊断</button></div><div id="diagnostics-result"></div><h3>配置与数据</h3><p class="hint">导出环境、手动保留位置与工作集，临时会话和接入令牌不导出。导入前自动备份。卸载应用默认保留用户数据，具体路径见诊断结果。</p></section></div>`;
}
function editor(title: string, body: string, submit: () => Promise<void>) {
  document.querySelector<HTMLButtonElement>(
    '#editor-form button[type="submit"]',
  )!.disabled = false;
  $("editor-title").textContent = title;
  $("editor-body").innerHTML = body;
  $("form-error").textContent = "";
  submitEditor = submit;
  ($("editor") as HTMLDialogElement).showModal();
}
function field(
  id: string,
  label: string,
  value = "",
  hint = "",
  type = "text",
) {
  return `<label class="field">${label}<input id="${id}" type="${type}" value="${escapeHTML(value)}" required>${hint ? `<small>${hint}</small>` : ""}</label>`;
}
function val(id: string) {
  return ($(id) as HTMLInputElement).value;
}
function environmentEditor(id?: string) {
  const existing = data.environments.find((e) => e.id === id);
  const e: EnvView = existing ?? {
    id: "",
    name: "",
    kind: "ssh",
    target: "",
    roots: [],
    aliases: [],
    depth: 3,
    caseSensitive: true,
  };
  editor(
    existing ? "编辑环境" : "添加 SSH 环境",
    field("env-name", "显示名称", e.name) +
      (e.kind === "ssh"
        ? field(
            "env-target",
            "系统 SSH 目标",
            e.target,
            "使用已有 ~/.ssh/config 别名或 user@host；不同账号请建立不同环境。",
          ) +
          field(
            "env-aliases",
            "VS Code Remote SSH 别名",
            e.aliases.join(", "),
            "多个别名用逗号分隔。仅在确认同一账号与文件系统后映射到此环境。",
          )
        : "") +
      `<label class="field">高级扫描根目录（每行一个绝对路径）<textarea id="env-roots">${escapeHTML(e.roots.join("\n"))}</textarea><small>只在指定深度内发现 Git；登记的关联 worktree 可超出根目录。</small></label>${e.kind === "local" ? '<button type="button" id="pick-root">选择本机根目录</button>' : ""}` +
      field(
        "env-depth",
        "最大扫描深度（0–8）",
        String(e.depth),
        "仅适用于高级扫描根目录。「添加目录」始终只查找直接子仓库。",
        "number",
      ) +
      `<label class="field">路径规则<select id="env-case" ${existing ? "disabled" : ""}><option value="true" ${e.caseSensitive ? "selected" : ""}>区分大小写（保守默认）</option><option value="false" ${!e.caseSensitive ? "selected" : ""}>不区分大小写（仅明确确认后）</option></select><small>现有环境的账号、目标与身份规则不可直接修改；连接别名可增补。</small></label>`,
    async () => {
      await call("saveEnvironment", {
        ...e,
        name: val("env-name"),
        target: e.kind === "ssh" ? val("env-target") : undefined,
        aliases:
          e.kind === "ssh"
            ? val("env-aliases")
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean)
            : [],
        roots: val("env-roots")
          .split("\n")
          .map((x) => x.trim())
          .filter(Boolean),
        depth: Number(val("env-depth")),
        caseSensitive: val("env-case") === "true",
      });
    },
  );
  if (existing && e.kind === "ssh")
    ($("env-target") as HTMLInputElement).disabled = true;
  if (e.kind === "local")
    $("pick-root").onclick = () =>
      void run(async () => {
        const p = await call("chooseDirectory");
        if (p)
          ($("env-roots") as HTMLTextAreaElement).value = [val("env-roots"), p]
            .filter(Boolean)
            .join("\n");
      });
}
function addLocation(initial = "") {
  let timer: number | undefined;
  let revision = 0;
  const save = document.querySelector<HTMLButtonElement>(
    '#editor-form button[type="submit"]',
  )!;
  editor(
    "添加目录",
    `<label class="field">所在环境<select id="loc-env">${data.environments.map((e) => `<option value="${escapeHTML(e.id)}" ${e.kind === "local" ? "selected" : ""}>${escapeHTML(e.name)}</option>`).join("")}</select></label>` +
      `<div class="picker"><label class="field">目录绝对路径<input id="loc-path" value="${escapeHTML(initial)}" required spellcheck="false"></label>
      <button type="button" id="pick-location">${icon("folder")}选择本机目录</button></div>` +
      '<div id="loc-options"><label class="check"><input type="checkbox" id="loc-sync" checked> 发现仓库并自动同步 Worktree</label><p class="hint">选择上级目录时只扫描下一级仓库，跳过子模块。已登记的 Worktree 也会加载，包括目录外的工作区。</p></div>' +
      '<div id="loc-preview" role="status"></div>',
    async () => {
      const environmentId = val("loc-env");
      const sync =
        environmentId === localEnv().id &&
        ($("loc-sync") as HTMLInputElement).checked;
      const result = await call("addLocation", {
        environmentId,
        path: val("loc-path"),
        manualOnly: !sync,
      });
      data = await call("snapshot");
      selected = result.id;
      const target = data.locations.find((l) => l.id === selected);
      if (target?.checkout || !sync)
        localStorage.setItem("last-location", selected);
      navigate("locations", "", sync && !target?.checkout ? result.path : "");
      const errors = sync ? data.cache[environmentId]?.errors.length : 0;
      notice(
        errors
          ? "有目录未能读取，请查看「环境与扫描」。"
          : sync
            ? "目录已同步，已按仓库合并重复位置。"
            : "已保留目录。",
        !!errors,
      );
    },
  );
  const preview = $("loc-preview");
  function update(delay = 0) {
    clearTimeout(timer);
    const current = ++revision;
    const path = val("loc-path");
    const environmentId = val("loc-env");
    const local = environmentId === localEnv().id;
    $("loc-options").hidden = !local;
    $("pick-location").hidden = !local;
    $("form-error").textContent = "";
    save.disabled = false;
    if (!local || !($("loc-sync") as HTMLInputElement).checked || !path) {
      preview.textContent = !local
        ? "仅保留远端目录。在「环境与扫描」中配置 SSH 扫描范围。"
        : path
          ? "仅保留此目录，不新增扫描范围。"
          : "";
      return;
    }
    save.disabled = true;
    if (!path.startsWith("/")) {
      preview.textContent = "请输入绝对路径，或点击「选择本机目录」。";
      return;
    }
    preview.textContent = "正在识别仓库和 Worktree…";
    timer = window.setTimeout(async () => {
      if (!preview.isConnected || !($("editor") as HTMLDialogElement).open)
        return;
      try {
        const info = await call("previewDirectory", { path, environmentId });
        if (current !== revision || !preview.isConnected) return;
        const name =
          info.kind === "main"
            ? "Git 仓库"
            : info.kind === "worktree"
              ? "关联 Worktree"
              : info.repositories
                ? "上级目录"
                : "普通目录";
        preview.textContent = `${name}${info.branch ? " · " + info.branch : ""}　${info.repositories} 个仓库 · ${info.worktrees} 个 Worktree${info.errors ? " · " + info.errors + " 项读取错误" : ""}`;
        save.disabled = false;
      } catch (err) {
        if (current === revision && preview.isConnected)
          preview.textContent = "无法读取目录，请确认路径和权限。";
      }
    }, delay);
  }
  $("loc-path").focus();
  $("loc-path").oninput = () => update(350);
  $("loc-sync").onchange = $("loc-env").onchange = () => update();
  $("pick-location").onclick = () =>
    void run(async () => {
      const p = await call("chooseDirectory");
      if (p && preview.isConnected) {
        ($("loc-env") as HTMLSelectElement).value = localEnv().id;
        ($("loc-path") as HTMLInputElement).value = p;
        update();
      }
    });
  update();
}
function worksetEditor(id?: string, include?: string) {
  const ws = data.worksets.find((w) => w.id === id);
  const ids = new Set([
    ...(ws?.locationIds ?? []),
    ...(include ? [include] : []),
  ]);
  editor(
    ws ? "编辑工作集" : "创建 / 加入工作集",
    (!ws && data.worksets.length
      ? `<label class="field">加入已有工作集，或新建<select id="ws-existing"><option value="">创建新工作集</option>${data.worksets.map((w) => `<option value="${escapeHTML(w.id)}">${escapeHTML(w.name)}</option>`).join("")}</select></label>`
      : "") +
      field("ws-name", "工作集名称", ws?.name ?? "") +
      `<div class="field">关联位置（同一位置可属于多个工作集）</div><div class="checklist">${data.locations.map((l) => `<label><input type="checkbox" name="ws-location" value="${l.id}" ${ids.has(l.id) ? "checked" : ""}><span>${escapeHTML(l.name)}${l.checkout ? " · " + escapeHTML(l.checkout.branch) : ""} · ${escapeHTML(envName(l.environmentId))}<span class="path">${escapeHTML(l.path)}</span></span></label>`).join("") || '<p class="hint">当前没有位置，可以先保存空工作集。</p>'}</div>${ws ? '<button class="danger" type="button" id="delete-workset">删除此工作集（保留目录）</button>' : ""}`,
    async () => {
      await call("saveWorkset", {
        id: ws?.id ?? (valOptional("ws-existing") || undefined),
        name: val("ws-name"),
        locationIds: [
          ...document.querySelectorAll<HTMLInputElement>(
            'input[name="ws-location"]:checked',
          ),
        ].map((el) => el.value),
      });
    },
  );
  if ($("ws-existing"))
    $("ws-existing").onchange = () => {
      const target = data.worksets.find((w) => w.id === val("ws-existing"));
      ($("ws-name") as HTMLInputElement).value = target?.name ?? "";
      document
        .querySelectorAll<HTMLInputElement>('input[name="ws-location"]')
        .forEach((el) => {
          el.checked =
            target?.locationIds.includes(el.value) || el.value === include;
        });
    };
  if (ws)
    $("delete-workset").onclick = () =>
      void run(async () => {
        await call("deleteWorkset", ws.id);
        worksetId = "";
        ($("editor") as HTMLDialogElement).close();
      });
}
function valOptional(id: string) {
  return $(id) ? val(id) : "";
}
async function refresh(background = false) {
  if (refreshing) return;
  refreshing = true;
  try {
    const next = await call("snapshot");
    if (background && JSON.stringify(data) === JSON.stringify(next)) {
      const item = data.locations.find((l) => l.id === selected);
      if (
        document.hasFocus() &&
        $("git-status") &&
        item?.checkout &&
        (!statusResult || Date.now() - statusResult.time > 15000)
      )
        void showStatus(item);
      return;
    }
    data = next;
    options();
    render();
  } finally {
    refreshing = false;
  }
}
document.addEventListener("click", (event) => {
  const b = (event.target as HTMLElement).closest<HTMLElement>("button");
  if (!b) return;
  const d = b.dataset;
  if (d.view) navigate(d.view);
  else if (d.ws) navigate("locations", d.ws);
  else if (d.directory !== undefined)
    navigate("locations", "", localEnv().directories?.[Number(d.directory)]);
  else if (d.repo && d.first) {
    selectLocation(d.first);
    if (event.detail === 0)
      document
        .querySelector<HTMLElement>("[data-repo].active")
        ?.focus({ preventScroll: true });
  } else if (d.discover)
    addLocation(data.locations.find((l) => l.id === d.discover)?.path);
  else if (d.removeDirectory !== undefined) {
    const dir = localEnv().directories?.[Number(d.removeDirectory)];
    if (
      dir &&
      confirm(`停止同步 ${dir}？不会删除磁盘上的文件、手动保留的目录或工作集。`)
    )
      void run(async () => {
        await call("removeDirectory", dir);
        notice("已停止同步此目录。");
      });
  } else if (d.reveal)
    void run(async () => {
      await call("reveal", d.reveal);
    });
  else if (d.copy)
    void run(async () => {
      await call("copyPath", d.copy);
      notice("已复制路径。");
    });
  else if (d.refreshRepo)
    void run(async () => {
      notice("正在刷新仓库…");
      const errors = await call("refreshRepository", d.refreshRepo);
      statusResult = undefined;
      notice(
        errors
          ? "仓库刷新时遇到错误，请查看「环境与扫描」。"
          : "仓库刷新完成。",
        !!errors,
      );
    });
  else if (d.location) selectLocation(d.location, event.detail === 0);
  else if (d.action === "add") addLocation();
  else if ("newEnv" in d) environmentEditor();
  else if (d.editEnv) environmentEditor(d.editEnv);
  else if (d.organize) worksetEditor(undefined, d.organize);
  else if (d.scan)
    void run(async () => {
      notice("正在执行只读扫描…");
      await call("scan", d.scan);
      notice("扫描已结束；结果与错误见环境状态。");
    });
  else if (d.open)
    void run(async () => notice((await call("open", d.open)).message));
  else if (d.activate)
    void run(async () => {
      const result = await call("activate", {
        sessionId: d.activate,
        locationId: d.targetLocation,
        requestId: crypto.randomUUID(),
      });
      notice(result.message);
    });
  else if ("install" in d)
    void run(async () => {
      notice("正在安装 VS Code 扩展…");
      notice((await call("installExtension")).message);
    });
  else if ("showVsix" in d)
    void run(async () => {
      await call("showExtension");
    });
  else if ("diagnostics" in d)
    void run(async () => {
      const result = await call("diagnostics");
      editor(
        "诊断结果",
        `<pre>${escapeHTML(JSON.stringify(result, null, 2))}</pre>`,
        async () => {},
      );
    });
});
function selectLocation(id: string, focusRow = false) {
  selected = id;
  localStorage.setItem("last-location", selected);
  if ($("toolbar").hidden) navigate("locations");
  else renderLocations();
  if (focusRow)
    document
      .querySelector<HTMLElement>(".branch.current")
      ?.focus({ preventScroll: true });
}
document.addEventListener("keydown", (event) => {
  if (($("editor") as HTMLDialogElement).open) return;
  if ((event.metaKey || event.ctrlKey) && event.key === "k") {
    event.preventDefault();
    if ($("toolbar").hidden) navigate("locations");
    ($("search") as HTMLInputElement).select();
    return;
  }
  if (
    $("toolbar").hidden ||
    event.target instanceof HTMLSelectElement ||
    !["ArrowUp", "ArrowDown"].includes(event.key)
  )
    return;
  const current = document.querySelector<HTMLElement>(".branch.current");
  const next =
    event.key === "ArrowUp"
      ? current?.previousElementSibling
      : current?.nextElementSibling;
  if (next instanceof HTMLElement && next.dataset.location) {
    event.preventDefault();
    selectLocation(next.dataset.location, event.target !== $("search"));
  }
});
$("edit-workset").onclick = () => worksetEditor(worksetId);
$("add-location").onclick = () => addLocation();
$("new-workset").onclick = () => worksetEditor();
$("search").oninput = renderLocations;
$("environment-filter").onchange = renderLocations;
$("session-filter").onchange = renderLocations;
$("close-dialog").onclick = $("cancel-dialog").onclick = () =>
  ($("editor") as HTMLDialogElement).close();
$("editor-form").onsubmit = (event) => {
  event.preventDefault();
  const button = document.querySelector<HTMLButtonElement>(
    '#editor-form button[type="submit"]',
  )!;
  button.disabled = true;
  void (async () => {
    try {
      await submitEditor?.();
      ($("editor") as HTMLDialogElement).close();
      await refresh();
    } catch (err) {
      $("form-error").textContent = String(err);
    } finally {
      button.disabled = false;
    }
  })();
};
$("rescan").onclick = () =>
  void run(async () => {
    const id = val("environment-filter");
    notice("正在执行只读扫描…");
    for (const e of data.environments.filter((e) => !id || e.id === id))
      await call("scan", e.id);
    statusResult = undefined;
    notice("刷新已结束，详细结果见「环境与扫描」。");
  });
$("export").onclick = () =>
  void run(async () => {
    const p = await call("export");
    if (p) notice(`已导出配置与组织数据：${p}`);
  });
$("import").onclick = () =>
  void run(async () => {
    if (await call("import")) {
      directory = "";
      worksetId = "";
      statusResult = undefined;
      notice("已导入并备份旧配置。请核对本机目录与 SSH 别名，确认后刷新。");
    }
  });
setInterval(() => {
  if (!($("editor") as HTMLDialogElement).open)
    void refresh(true).catch((err) => notice(String(err), true));
}, 2500);
void refresh().catch((err) => notice(String(err), true));
