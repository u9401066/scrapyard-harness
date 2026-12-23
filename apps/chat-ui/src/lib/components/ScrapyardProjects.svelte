<!-- Scrapyard project manager, Apache-2.0. -->
<script lang="ts">
	import ProjectSources, { type ProjectAccess } from "./ProjectSources.svelte";
	import { sources, type SourceTarget, type ProviderFilter } from "./ProjectEditor.svelte";
	import Search from "~icons/lucide/search";
	import Back from "~icons/lucide/arrow-left";
	import Upload from "~icons/lucide/cloud-upload";
	import { onMount } from "svelte";
	import type {
		EnvironmentCheck,
		ProjectCatalog,
		ProjectGroup,
		ProjectStatus,
		ProjectSyncResult,
		WorkspaceSession,
	} from "@scrapyard/protocol";
	import Folder from "~icons/lucide/folder-git-2";
	import Close from "~icons/lucide/x";
	import Refresh from "~icons/lucide/refresh-cw";
	import Branch from "~icons/lucide/git-branch";
	import Down from "~icons/lucide/arrow-down-to-line";
	import Arrow from "~icons/lucide/arrow-right";
	import Copy from "~icons/lucide/copy";
	import Plus from "~icons/lucide/plus";
	import Check from "~icons/lucide/check";
	import Server from "~icons/lucide/server";
	import Save from "~icons/lucide/bookmark";
	import Trash from "~icons/lucide/trash-2";
	let {
		api,
		sessions,
		sid,
		initial,
		target = "all",
		onadded,
		onscan,
		onvisit,
		onclose,
	}: {
		api: <T>(path: string, body?: object) => Promise<T>;
		sessions: WorkspaceSession[];
		sid: string;
		initial: string;
		target?: SourceTarget;
		onadded?: (repoId: string) => void;
		onscan: (ids: string[]) => void;
		onvisit: (id: string, instructions?: string) => Promise<void>;
		onclose: () => void;
	} = $props();
	const root = "workspace/projects";
	let dialog: HTMLDialogElement;
	let catalog = $state<ProjectCatalog>();
	let selected = $state<string[]>([]);
	let query = $state("");
	let tab = $state<"repos" | "environment" | "add">("repos");
	let group = $state("");
	let groupName = $state("");
	let lockVersions = $state(false);
	let base = $state<ProjectGroup["base"]>("head");
	let busy = $state("");
	let error = $state("");
	let notice = $state("");
	let confirm = $state<"sync" | "save" | "remove" | "verify" | "">("");
	let downloads = $state(false);
	const stages: Record<EnvironmentCheck["stage"], string> = {
		snapshot: "無法建立快照，請檢查檔案大小、符號連結或子模組",
		recipe: "需要 npm 鎖檔、公開套件與 build、test 腳本",
		cache: "缺少套件或雜湊不符，請檢查下載權限與鎖檔",
		runtime: "容器無法啟動，請檢查 Docker 和固定映像",
		install: "安裝失敗，請核對 package.json 與鎖檔",
		build: "建置失敗，請檢查 npm run build",
		test: "測試失敗，請檢查 npm test",
		timeout: "容器執行逾時",
		passed: "安裝、建置與測試通過",
	};
	async function verify(p: ProjectStatus) {
		const sha = revision(p);
		if (!sha || drift(p)) return;
		const pinned = currentGroup?.pins?.some((pin) => pin.repoId === p.repoId)
			? { id: currentGroup.id, version: currentGroup.version }
			: undefined;
		await run("正在建立隔離環境並執行測試…", async () => {
			const receipt = await api<EnvironmentCheck>(root + "/verify", {
				repoId: p.repoId,
				base,
				sha,
				approved: true,
				downloads,
				template: pinned,
			});
			p.checks = [receipt, ...(p.checks ?? [])].slice(0, 4);
			if (receipt.stage === "passed") notice = stages.passed;
			else error = stages[receipt.stage];
		});
	}
	let failuresByRepo = $state<ProjectSyncResult[]>([]);
	let retrySync = $state(false);
	let focus = $state("");
	let exporting = $state<ProjectStatus>();
	let access = $state<ProjectAccess>({ github: { page: 1 }, gitlab: { page: 1 } });
	let provider = $state<ProviderFilter>("all");
	const origin = (p: ProjectStatus) => p.provider ?? "local";
	let profile = $state("");
	let rounds = $state(2);
	let comparison = $state<"sequential" | "parallel">("sequential");
	let k = $state(1);
	let manifest = $derived(
		[
			"routing:",
			"  execution_profile: " + profile,
			"  coder:",
			"    max_repair_rounds: " + rounds,
			"meta_harness:",
			"  harness2:",
			"    mode: " + comparison,
			"    k: " + k,
		].join("\n")
	);
	let opened = $state<{ repoId: string; id: string }[]>([]);
	let awaitingScan = $state("");
	let attached = $derived(sessions.find((s) => s.id === sid)?.repoId);
	let projects = $derived(catalog?.projects ?? []);
	let rows = $derived(
		projects.filter(
			(p) =>
				(provider === "all" || provider === origin(p)) &&
				[p.repoId, p.source, p.branch, p.upstream].some((value) =>
					value?.toLowerCase().includes(query.trim().toLowerCase())
				)
		)
	);
	let hiddenCount = $derived(selected.filter((id) => !rows.some((p) => p.repoId === id)).length);
	let currentGroup = $derived(catalog?.groups.find((g) => g.id === group));
	let choices = $derived(
		selected
			.map((id) => projects.find((p) => p.repoId === id))
			.filter((p): p is ProjectStatus => !!p)
	);
	let missing = $derived(selected.filter((id) => !projects.some((p) => p.repoId === id)));
	let trackable = $derived(choices.filter((p) => p.branch && p.upstream));
	let failedSelection = $derived(trackable.filter((p) => failed(p)));
	let syncing = $derived(retrySync ? failedSelection : trackable);
	let project = $derived(projects.find((p) => p.repoId === focus) ?? choices[0] ?? projects[0]);
	let all = $derived(rows.filter((p) => p.head).map((p) => p.repoId));
	let allChecked = $derived(all.length > 0 && all.every((id) => selected.includes(id)));
	let canPin = $derived(
		selected.length > 0 && !missing.length && choices.every((p) => revision(p))
	);
	function drift(p: ProjectStatus) {
		const saved = currentGroup;
		if (!saved?.pins) return false;
		return (
			saved.base !== base || saved.pins.find((pin) => pin.repoId === p.repoId)?.sha !== revision(p)
		);
	}
	let changed = $derived(choices.some(drift));
	let canOpen = $derived(canPin && !changed);
	const bootstrap = [
		"npm ci",
		"npm run build",
		"mkdir -p repos data",
		'export SCRAPYARD_REPOSITORY_ROOT="$PWD/repos"',
		'export SCRAPYARD_DATA_DIR="$PWD/data"',
		"export SCRAPYARD_MODEL_PROVIDER=openai",
		"export SCRAPYARD_MODEL_BASE_URL=http://127.0.0.1:8001/v1",
		"export SCRAPYARD_MODEL_NAME=agent",
		"npm start",
	].join("\n");
	function failed(p: ProjectStatus) {
		return (
			failuresByRepo.find((r) => r.repoId === p.repoId) ??
			(p.lastSync?.ok === false ? p.lastSync : null)
		);
	}
	function revision(p: ProjectStatus) {
		return base === "head" ? p.head : failed(p) ? null : p.remoteHead;
	}
	function recipe(p: ProjectStatus) {
		return base === "head" ? p.setup : p.remoteSetup;
	}
	function projectState(p: ProjectStatus) {
		if (p.error) return p.error;
		if (failed(p)) return "抓取失敗";
		if (!p.upstream) return p.branch ? "未追蹤上游" : "分離 HEAD";
		if (!p.remoteHead) return "待抓取";
		if (p.ahead && p.behind) return "分歧 ↑" + p.ahead + " ↓" + p.behind;
		if (p.behind) return "落後 " + p.behind;
		if (p.ahead) return "領先 " + p.ahead;
		return "已同步";
	}
	async function run(label: string, task: () => Promise<void>) {
		if (busy) return;
		busy = label;
		error = "";
		notice = "";
		confirm = "";
		try {
			await task();
		} catch (e) {
			error = e instanceof Error ? e.message : "操作失敗，請重新掃描";
		} finally {
			busy = "";
		}
	}
	function chooseGroup(id: string) {
		const saved = catalog?.groups.find((g) => g.id === id);
		group = saved?.id ?? "";
		focus = "";
		profile = "";
		selected = saved ? [...saved.repoIds] : [];
		base = saved?.base ?? "head";
		query = "";
		provider = "all";
		retrySync = false;
		notice = "";
		error = "";
		confirm = "";
	}
	function toggle(id: string) {
		selected = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
	}
	async function scan(first = false) {
		const data: ProjectCatalog = await api(root);
		const previous = currentGroup;
		catalog = data;
		if (previous && previous.version !== data.groups.find((g) => g.id === previous.id)?.version) {
			group = "";
			error = "群組已在其他裝置變更。保留本次選取，請重新選擇群組以載入最新設定。";
		}
		onscan(data.projects.filter((p) => p.head).map((p) => p.repoId));
		if (first) {
			selected = data.projects.some((p) => p.repoId === initial && p.head) ? [initial] : [];
			if (target !== "all" || !data.projects.length) tab = "add";
		} else if (group && !data.groups.some((g) => g.id === group)) group = "";
	}
	async function added(id: string) {
		// A failed refresh must never turn into a second clone or upload.
		awaitingScan = id;
		group = "";
		query = "";
		provider = "all";
		profile = "";
		base = "head";
		selected = [id];
		await scan();
		finishAdd(id);
	}
	function finishAdd(id: string) {
		if (!projects.some((p) => p.repoId === id && p.head)) {
			throw Error("儲存庫已建立，但尚未掃描到可用版本。請重新掃描。");
		}
		awaitingScan = "";
		if (onadded) {
			onadded(id);
			return;
		}
		show("repos");
		notice = "已加入 " + id + "，選擇開啟即可開始新對話。";
	}
	function refresh() {
		void run("正在掃描", async () => {
			await scan();
			if (awaitingScan) return finishAdd(awaitingScan);
			notice = "已重新掃描 " + projects.length + " 個儲存庫";
			if (tab === "add" && projects.length) tab = "repos";
		});
	}
	function save(remove = false) {
		void run("正在儲存", async () => {
			const key = currentGroup ? { id: currentGroup.id, version: currentGroup.version } : {};
			const saved = await api<{ id: string }>(
				root + "/groups",
				remove
					? { ...key, remove: true }
					: {
							...key,
							name: groupName.trim(),
							repoIds: selected,
							base,
							...(lockVersions
								? { pins: choices.map((p) => ({ repoId: p.repoId, sha: revision(p) })) }
								: {}),
						}
			);
			group = "";
			await scan();
			chooseGroup(remove ? "" : saved.id);
			notice = remove ? "已移除群組，儲存庫與對話均保留" : "群組已儲存，其他裝置重新掃描後即可使用";
		});
	}
	function sync() {
		void run("正在抓取上游", async () => {
			const batch = syncing.map(({ repoId, branch, upstream }) => ({ repoId, branch, upstream }));
			const retained = failuresByRepo.filter(
				(prev) => !batch.some((p) => p.repoId === prev.repoId)
			);
			failuresByRepo = [
				...retained,
				...batch.map(({ repoId }) => ({ repoId, ok: false, message: "同步結果未確認" })),
			];
			const results: ProjectSyncResult[] = await api(root + "/sync", {
				approved: true,
				projects: batch,
			});
			await scan();
			failuresByRepo = [...retained, ...results.filter((r) => !r.ok)];
			const passed = results.filter((r) => r.ok).length;
			notice =
				"已抓取 " +
				passed +
				" / " +
				results.length +
				" 個儲存庫" +
				(!retrySync && selected.length > results.length
					? "，略過 " + (selected.length - results.length) + " 個未追蹤項目"
					: "");
			if (passed < results.length)
				error = results
					.filter((r) => !r.ok)
					.map((r) => r.repoId + " · " + r.message)
					.join("、");
		});
	}
	async function open(items: ProjectStatus[], setup = false) {
		await run("正在建立隔離工作樹", async () => {
			const failures: string[] = [];
			const created: { id: string; repoId: string }[] = [];
			for (const [i, p] of items.entries()) {
				try {
					const response = await api<{ id: string }>(root + "/open", {
						repoId: p.repoId,
						base,
						sha: revision(p),
						...(currentGroup?.pins
							? { template: { id: currentGroup.id, version: currentGroup.version } }
							: {}),
						...(i === 0 && sid && !attached && !opened.length ? { sessionId: sid } : {}),
					});
					created.push({ repoId: p.repoId, id: response.id });
				} catch (e) {
					failures.push(p.repoId + " · " + (e instanceof Error ? e.message : "開啟失敗"));
				}
			}
			opened = [...opened, ...created];
			if (failures.length) {
				error = failures.join("、");
				selected = items.map((p) => p.repoId).filter((id) => !created.some((c) => c.repoId === id));
				return;
			}
			const primary = created[0];
			if (primary) {
				const steps = recipe(items[0]);
				const instructions = setup
					? [
							"請先檢查專案文件、工具版本與依賴，提出隔離工作樹的環境建置與驗證計畫。安裝套件或執行腳本前，請列出網路及權限需求，等我核准。",
							...(steps.length ? ["參考步驟", ...steps] : []),
							...(profile
								? [
										"請提出以下 scrapyard.manifest.yaml 設定的合併方案，保留現有欄位與 hooks。",
										manifest,
									]
								: []),
						].join("\n")
					: "";
				await onvisit(primary.id, instructions);
			}
		});
	}
	async function copy(text: string) {
		await run("正在複製", async () => {
			await navigator.clipboard.writeText(text);
			notice = "已複製指令";
		});
	}
	function show(view: typeof tab) {
		exporting = undefined;
		tab = view;
		notice = "";
		error = "";
		confirm = "";
	}
	onMount(() => {
		dialog.showModal();
		void run("正在檢查環境", () => scan(true));
	});
</script>

<dialog
	bind:this={dialog}
	aria-labelledby="manager-title"
	class="manager"
	{onclose}
	oncancel={(e) => {
		if (busy || confirm) {
			e.preventDefault();
			confirm = "";
		}
	}}
>
	<header>
		{#if target !== "all" || onadded}
			<button type="button" class="back subtle" disabled={!!busy} onclick={() => dialog.close()}>
				<Back />返回專案編輯
			</button>
		{/if}
		<h2 id="manager-title"><Folder /> 儲存庫管理</h2>
		<button
			type="button"
			aria-label="關閉儲存庫管理"
			class="icon"
			disabled={!!busy}
			onclick={() => dialog.close()}><Close /></button
		>
	</header>
	<nav aria-label="儲存庫管理分頁" inert={!!busy || !!awaitingScan}>
		<button aria-pressed={tab === "repos"} onclick={() => show("repos")}
			><Branch />儲存庫 <span>{projects.length}</span></button
		>
		<button aria-pressed={tab === "environment"} onclick={() => show("environment")}
			><Server />環境建置</button
		>
		{#if exporting}<button aria-pressed="true" disabled><Upload />匯出專案</button>{:else}<button
				aria-pressed={tab === "add"}
				onclick={() => show("add")}><Plus />新增儲存庫</button
			>{/if}
	</nav>
	<div class="body scrollbar-custom" inert={!!busy || !!confirm}>
		{#if !catalog}
			<p>{busy || "無法載入專案。請確認 Harness 版本與連線。"}</p>
		{:else if awaitingScan}
			<p>已建立 {awaitingScan}。重新掃描後即可選取，不需要再次建立。</p>
		{:else if tab === "repos"}
			<div class="tools">
				<label class="search">
					<Search /><input
						type="search"
						aria-label="搜尋儲存庫"
						placeholder="搜尋儲存庫"
						bind:value={query}
					/>
				</label>
				<select aria-label="儲存庫來源" bind:value={provider}>
					<option value="all">全部來源</option>
					{#each sources as source}<option value={source.id}>{source.label}</option>{/each}
				</select>
				<button class="subtle" disabled={!!busy} onclick={refresh}><Refresh />重新掃描</button>
			</div>
			<div class="bar">
				<label
					><input
						type="checkbox"
						aria-label="全選顯示的儲存庫"
						checked={allChecked}
						disabled={!all.length || (!allChecked && new Set([...selected, ...all]).size > 20)}
						onchange={() =>
							(selected = allChecked
								? selected.filter((id) => !all.includes(id))
								: [...new Set([...selected, ...all])])}
					/>已選 {selected.length} / 20</label
				>
				<select
					aria-label="儲存庫群組"
					value={group}
					onchange={(e) => chooseGroup(e.currentTarget.value)}
				>
					<option value="">自訂選取</option>
					{#each catalog.groups as g (g.id)}<option value={g.id}
							>{g.name} · {g.repoIds.length}{g.pins ? " · 已固定" : ""}</option
						>{/each}
				</select>
				<button
					class="subtle"
					disabled={!selected.length || !!missing.length}
					onclick={() => {
						groupName = currentGroup?.name ?? "";
						lockVersions = !!currentGroup?.pins;
						confirm = "save";
					}}><Save />{currentGroup ? "編輯群組" : "儲存群組"}</button
				>
				{#if currentGroup}<button
						class="icon"
						aria-label="移除群組"
						onclick={() => (confirm = "remove")}><Trash /></button
					>{/if}
			</div>
			{#if hiddenCount && (query || provider !== "all")}
				<button
					class="subtle hidden-selection"
					onclick={() => {
						query = "";
						provider = "all";
					}}
				>
					另有 {hiddenCount} 個已選項目未顯示，清除篩選
				</button>
			{/if}
			{#if currentGroup?.pins}
				<p class="hint" class:warning={changed}>
					{changed
						? "版本組合與目前版本不同。請核對差異，再編輯群組重新固定。"
						: "已固定版本組合 · 第 " + currentGroup.version + " 版"}
				</p>
			{/if}
			{#each missing as id}<button class="warning" onclick={() => toggle(id)}
					>找不到 {id}，從選取移除 <Close /></button
				>{/each}
			<div class="list">
				{#each rows as p (p.repoId)}
					{@const last = sessions.find((s) => s.repoId === p.repoId)}
					{@const source = sources.find((s) => s.id === origin(p))!}
					<article class:chosen={selected.includes(p.repoId)}>
						<label class="repo">
							<input
								type="checkbox"
								aria-label={"選取 " + p.repoId}
								checked={selected.includes(p.repoId)}
								disabled={!selected.includes(p.repoId) && (!p.head || selected.length >= 20)}
								onchange={() => toggle(p.repoId)}
							/>
							<span class="provider"><source.icon /></span>
							<span class="name">
								<strong>{p.repoId}</strong>
								<small>{source.label}{p.source ? " · " + p.source : ""}</small>
								<small
									><Branch />{p.branch ?? "HEAD"}
									{#if p.upstream}<Arrow />{p.upstream}{/if}</small
								>
							</span>
						</label>
						<div
							class="status"
							title={p.lastSync
								? p.lastSync.message + " · " + new Date(p.lastSync.at).toLocaleString("zh-TW")
								: undefined}
						>
							<span
								class="state"
								class:good={!failed(p) && !p.error && !!p.remoteHead && p.remoteHead === p.head}
								class:warning={!!failed(p) || !!p.error || p.behind > 0}>{projectState(p)}</span
							>
							{#if selected.includes(p.repoId) && drift(p)}<small class="warning"
									>{currentGroup?.pins?.find((pin) => pin.repoId === p.repoId)?.sha.slice(0, 8) ??
										"未固定"} → {revision(p)?.slice(0, 8) ?? "無版本"}</small
								>{/if}
							{#if p.dirty}<small class="warning">有未提交修改</small>{:else if p.head}<small
									>{revision(p)?.slice(0, 8) ?? "無上游版本"}</small
								>{/if}
						</div>
						<div class="row-actions">
							<button
								disabled={!p.head}
								class="subtle"
								aria-label={p.repoId + " 匯出至 GitHub 或 GitLab"}
								title="匯出至 GitHub 或 GitLab"
								onclick={() => {
									show("add");
									exporting = p;
								}}><Upload />匯出</button
							>
							{#if last && last.id !== sid}<button
									class="subtle"
									aria-label={"繼續 " + p.repoId + " 的對話"}
									onclick={() => run("正在開啟", () => onvisit(last.id))}>繼續對話</button
								>{/if}
							<button
								class="subtle"
								aria-label={p.repoId + " 建置設定"}
								onclick={() => {
									if (project?.repoId !== p.repoId) profile = "";
									focus = p.repoId;
									show("environment");
								}}>建置設定 <Arrow /></button
							>
						</div>
					</article>
				{:else}
					<div class="empty">
						{#if projects.length}找不到符合的儲存庫。{:else}尚未加入儲存庫。<button
								class="subtle"
								onclick={() => show("add")}>查看新增步驟</button
							>{/if}
					</div>
				{/each}
			</div>
			<p class="hint">狀態依上次抓取的版本計算。同步只更新追蹤分支，保留本機修改與既有對話。</p>

			{#if opened.length}<div class="links">
					已建立 {#each opened as item}<button
							class="subtle"
							onclick={() => run("正在開啟", () => onvisit(item.id))}
							>{item.repoId} <Arrow /></button
						>{/each}
				</div>{/if}
		{:else if tab === "environment"}
			{@const env = catalog.environment}
			<h3>Harness 伺服器</h3>
			<div class="checks">
				{#each [["Node.js", env.node], ["npm", env.npm], ["Git", env.git], ["專案根目錄", env.root ? "可讀" : null], ["資料目錄", env.data ? "可寫" : null], ["執行模式", env.profile], ["隔離驗證", env.runtime.available ? "Node.js 24 · 斷網容器" : null]] as check}
					<div>
						<small>{check[0]}</small><b class:warning={!check[1]}
							>{check[1] ?? "請檢查"}{#if check[1]}<Check />{/if}</b
						>
					</div>
				{/each}
			</div>
			<p class="hint">
				模型設定 {env.provider} · {env.workers
					? "背景工作上限 " + env.workers + " 個對話"
					: "背景工作已停用"}。此檢查不呼叫模型。
			</p>
			{#if !env.runtime.available}
				<p class="warning">請在伺服器確認 Docker 權限並預載固定映像，然後重新掃描。</p>
				{@render snippetCode("docker pull " + env.runtime.image)}
			{/if}
			{#if project}
				<div class="section">
					<h3>專案建置</h3>
					<select
						aria-label="建置專案"
						disabled={confirm === "verify" || !!busy}
						value={project.repoId}
						onchange={(e) => {
							profile = "";
							focus = e.currentTarget.value;
						}}
					>
						{#each projects as p}<option value={p.repoId}>{p.repoId}</option>{/each}
					</select>
				</div>
				<p class="hint">
					{base === "head" ? "本機 HEAD" : "已抓取上游"} · {revision(project)?.slice(0, 8) ??
						"無可用版本"} · {(base === "head" ? project.manifest : project.remoteManifest)
						? "已偵測 scrapyard.manifest.yaml"
						: "沿用伺服器預設設定"}
				</p>
				{#if recipe(project).length}
					{@render snippetCode(recipe(project).join("\n"))}
				{:else}<p>無法從根目錄判斷安裝步驟。請查閱專案 README 與開發文件。</p>{/if}
				<p class="hint">
					依已提交的檔案列出建議。先檢閱套件和腳本，「帶入建置計畫」只把需求加入草稿，等待你送出與核准。
				</p>
				<div class="section">
					<h3>隔離驗證</h3>
					<button
						class="subtle"
						disabled={!env.runtime.available ||
							!revision(project) ||
							drift(project) ||
							!recipe(project).includes("npm ci") ||
							!recipe(project).includes("npm run build") ||
							!recipe(project).includes("npm run test")}
						onclick={() => {
							downloads = false;
							confirm = "verify";
						}}>驗證此版本</button
					>
				</div>
				<p class="hint">
					使用固定的 Node.js 24 映像。專案需要 package-lock.json、build 和 test
					腳本。僅驗證已提交版本。
				</p>
				{#each (project.checks ?? [])
					.filter((c) => c.sha === revision(project))
					.slice(0, 2) as check}
					<p class="hint" class:warning={check.stage !== "passed"}>
						{stages[check.stage]} · {(check.ms / 1000).toFixed(1)} 秒 · {new Date(
							check.at
						).toLocaleString()}<br />鎖檔 {check.lockHash?.slice(0, 10) ?? "—"} · 映像 {check.image
							.split(":")
							.at(-1)
							?.slice(0, 10)} · {check.downloads ? "允許下載" : "離線"}
					</p>
				{/each}
				<details>
					<summary>專案設定 · scrapyard.manifest.yaml</summary>
					<p class="hint">
						選擇執行模式後可複製
						YAML，或一併帶入建置計畫。請將設定合併到專案根目錄的檔案，保留已有的 hooks。
					</p>
					<div class="fields">
						<label
							>一般執行模式<select bind:value={profile}>
								<option value="">保留原設定</option>
								<option value="adaptive">自適應 adaptive</option><option value="fast"
									>快速 fast</option
								><option value="thorough">完整 thorough</option>
							</select></label
						>
						{#if profile}<label
								>最多修復次數<select bind:value={rounds}
									>{#each [0, 1, 2, 3, 4, 5] as n}<option value={n}>{n}</option>{/each}</select
								></label
							>{/if}
					</div>
					{#if profile}
						<div class="fields">
							<label
								>Harness² 比較模式<select bind:value={comparison}
									><option value="sequential">循序</option><option value="parallel">平行</option
									></select
								></label
							>
							<label
								>每個任務的執行次數<select bind:value={k}
									>{#each [1, 2, 3] as n}<option value={n}>{4 * n} 次 · k={n}</option
										>{/each}</select
								></label
							>
						</div>
						<p class="hint">比較設定僅在選用 Harness² 時生效。面板不會直接改寫檔案。</p>
						{@render snippetCode(manifest)}
					{/if}
				</details>
			{/if}
			<details>
				<summary>從零建置 Harness</summary>
				<p>
					使用 Node.js 24 或 22.17 以上、npm 11 和 Git。在 Harness
					原始碼目錄執行，將模型網址和名稱換成實際設定。
				</p>
				{@render snippetCode(bootstrap)}
				<p>
					在同一目錄另開終端機執行 <code>npm run start:web</code>，瀏覽器開啟
					<code>http://127.0.0.1:3080/workspaces</code>。變更根目錄後請重啟 Harness。
				</p>
			</details>
		{:else}
			{#key exporting?.repoId}
				<ProjectSources
					{api}
					{run}
					{sessions}
					{target}
					connectors={catalog.connectors}
					project={exporting}
					bind:access
					{added}
				/>
			{/key}
		{/if}
	</div>
	<footer>
		<div class="feedback">
			<div>
				{#if error}<p role="alert" class="warning">{error}</p>{/if}
				{#if busy || notice}<p role="status">{busy || notice}</p>{/if}
			</div>
			{#if tab === "repos" && failedSelection.length && !busy && !confirm}
				<button
					onclick={() => {
						retrySync = true;
						confirm = "sync";
					}}><Refresh />重試失敗項目</button
				>
			{/if}
		</div>
		{#if confirm === "save"}
			<label class="lock"><input type="checkbox" bind:checked={lockVersions} />固定版本組合</label>
			{#if lockVersions}
				<small class="summary"
					>{canPin
						? choices.map((p) => p.repoId + " · " + revision(p)?.slice(0, 8)).join("、")
						: "所有儲存庫都需要可用版本。"}</small
				>
				<p>使用時會核對各庫的 commit，並列出對應的建置與驗證步驟。</p>
			{/if}
			<div class="actions">
				<input
					aria-label="群組名稱"
					placeholder="群組名稱"
					maxlength="60"
					bind:value={groupName}
				/><button onclick={() => (confirm = "")}>取消</button><button
					class="primary"
					disabled={!groupName.trim() ||
						!selected.length ||
						!!missing.length ||
						(lockVersions && !canPin)}
					onclick={() => save()}>確認儲存</button
				>
			</div>
		{:else if confirm === "remove"}
			<p>只會移除群組「{currentGroup?.name}」，儲存庫及對話都會保留。</p>
			<div class="actions">
				<button onclick={() => (confirm = "")}>取消</button><button
					class="primary"
					onclick={() => save(true)}>確認移除</button
				>
			</div>
		{:else if confirm === "verify" && project}
			<p>確認執行 {project.repoId} · {revision(project)?.slice(0, 8)} 的建置與測試腳本？</p>
			<small class="summary"
				>斷網容器執行 npm ci --ignore-scripts、npm run build、npm
				test。結束後刪除容器，不會改寫來源專案。</small
			>
			<label class="lock"
				><input type="checkbox" bind:checked={downloads} />允許伺服器從 npm 公開站下載鎖檔缺少的套件</label
			>
			<div class="actions">
				<button onclick={() => (confirm = "")}>取消</button><button
					class="primary"
					onclick={() => verify(project)}>確認驗證</button
				>
			</div>
		{:else if confirm === "sync"}
			<p>允許伺服器連線並抓取 {syncing.length} 個上游？不會合併或推送。</p>
			<small class="summary">{syncing.map((p) => p.repoId + " → " + p.upstream).join("、")}</small>
			<div class="actions">
				<button onclick={() => (confirm = "")}>取消</button><button
					class="primary"
					disabled={!syncing.length}
					onclick={sync}>確認抓取</button
				>
			</div>
		{:else if exporting}
			<button disabled={!!busy} onclick={() => show("repos")}>返回儲存庫</button>
		{:else if !catalog || tab === "add"}
			<button class="primary" disabled={!!busy} onclick={refresh}><Refresh />重新掃描</button>
		{:else}
			<div class="actions">
				<select
					aria-label="開工版本"
					bind:value={base}
					disabled={!!busy}
					onchange={() => {
						profile = "";
					}}
				>
					<option value="head">本機 HEAD</option>
					<option value="upstream">已抓取上游</option>
				</select>
				{#if tab === "repos"}
					<button
						disabled={!!busy || !trackable.length}
						onclick={() => {
							retrySync = false;
							confirm = "sync";
						}}><Down />同步上游{trackable.length ? " · " + trackable.length : ""}</button
					>
					<button class="primary" disabled={!!busy || !canOpen} onclick={() => open(choices)}
						>開啟{selected.length ? " " + selected.length + " 個" : ""}儲存庫<Arrow /></button
					>
				{:else if project}
					<button
						class="primary"
						disabled={!!busy || !revision(project) || drift(project)}
						onclick={() => open([project], true)}>帶入建置計畫<Arrow /></button
					>
				{/if}
			</div>
			{#if tab === "repos" && choices.length}
				<small class="footnote"
					>{changed
						? "版本組合已變更，請先核對版本。"
						: !canOpen
							? "部分專案沒有可用版本，請重新掃描、抓取上游或改選本機版本。"
							: attached || opened.length
								? "每個儲存庫將開啟獨立的新對話。"
								: "「" + choices[0].repoId + "」沿用目前對話，其餘各開新對話。"}</small
				>
			{/if}
		{/if}
	</footer>
</dialog>

{#snippet snippetCode(text: string)}
	<div class="code">
		<pre>{text}</pre>
		<button class="icon" aria-label="複製指令" disabled={!!busy} onclick={() => copy(text)}
			><Copy /></button
		>
	</div>
{/snippet}

<style>
	.manager {
		--line: #e4e4e7;
		--quiet: #626269;
		--sub: #f6f6f7;
		--ink: #191a1d;
		--paper: white;
		--ok: #14745d;
		--warn: #a04717;
		--tint: #f1f9f6;
		color: var(--ink);
		background: var(--paper);
		border: 1px solid var(--line);
		width: min(860px, calc(100vw - 28px));
		margin: auto;
		max-width: none;
		max-height: none;
		height: min(730px, 92dvh);
		padding: 0;
		border-radius: 14px;
		box-shadow: 0 25px 80px #0003;
		font-size: 14px;
		line-height: 1.5;
		overflow: hidden;
	}
	.manager[open] {
		display: flex;
		flex-direction: column;
	}
	.manager::backdrop {
		background: #0b0e145e;
		backdrop-filter: blur(3px);
	}
	:global(.dark) .manager {
		--line: #354542;
		--quiet: #b2c2bc;
		--sub: #1a2623;
		--paper: #101715;
		--ink: #f4f8f6;
		--ok: #91e6c1;
		--warn: #ffb77a;
		--tint: #1d352e;
		color-scheme: dark;
	}
	header,
	nav,
	.actions,
	.bar,
	.tools,
	.section,
	.links,
	.row-actions {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	header,
	.section {
		justify-content: space-between;
	}
	header {
		padding: 18px 22px 8px;
	}
	.back {
		color: var(--ok);
	}
	.back + h2 {
		margin-right: auto;
		padding-left: 14px;
		border-left: 1px solid var(--line);
	}
	h2,
	h3,
	strong,
	b {
		font-weight: 600;
	}
	h2,
	button,
	.repo small,
	b,
	label,
	h3 {
		display: flex;
		align-items: center;
		gap: 7px;
	}
	h2 {
		font-size: 18px;
	}
	h2 :global(svg) {
		width: 21px;
		height: 21px;
		color: var(--ok);
	}
	h3 {
		font-size: 15px;
		margin: 18px 0 8px;
	}
	h3:first-child,
	.section h3 {
		margin-top: 0;
	}
	.section h3 {
		margin-bottom: 0;
	}
	.section {
		margin-top: 18px;
	}
	nav {
		border-bottom: 1px solid var(--line);
		padding: 0 24px;
		gap: 22px;
	}
	nav button,
	button.subtle,
	.icon {
		border-color: transparent;
		padding: 5px;
		background: transparent;
	}
	nav button {
		font-weight: 500;
		border: 0;
		border-bottom: 2px solid transparent;
		border-radius: 0;
		color: var(--quiet);
		padding: 12px 1px;
	}
	nav button[aria-pressed="true"] {
		border-color: var(--ok);
		color: var(--ink);
	}
	nav span {
		background: var(--sub);
		font-size: 11px;
		padding: 0 6px;
		border-radius: 6px;
	}
	button,
	select,
	input:not([type="checkbox"]) {
		border: 1px solid var(--line);
		padding: 8px 12px;
		border-radius: 9px;
		font-size: 13px;
		min-width: 0;
		max-width: 100%;
		background: var(--paper);
		color: inherit;
	}
	button,
	select,
	summary,
	input[type="checkbox"] {
		cursor: pointer;
	}
	button {
		justify-content: center;
		white-space: nowrap;
		font-weight: 500;
	}
	.icon {
		width: 32px;
		height: 32px;
		border-radius: 50%;
	}
	button:hover:not(:disabled) {
		background: var(--sub);
	}
	button.primary {
		background: var(--ok);
		color: var(--paper);
		border-color: var(--ok);
	}
	button.primary:hover:not(:disabled) {
		background: var(--ok);
		opacity: 0.87;
	}
	button:disabled {
		opacity: 0.48;
		cursor: default;
	}
	:is(input, button, select, summary):focus-visible {
		outline: 2px solid var(--ok);
		outline-offset: 2px;
	}

	.manager :global(svg) {
		width: 16px;
		height: 16px;
		flex-shrink: 0;
	}
	.body {
		flex: 1;
		min-height: 0;
		overflow: auto;
		padding: 20px 24px;
		overscroll-behavior: contain;
	}
	.search,
	.actions input,
	.fields label {
		flex: 1;
		min-width: 0;
	}
	.search {
		position: relative;
	}
	.search :global(svg) {
		position: absolute;
		left: 11px;
		color: var(--quiet);
		pointer-events: none;
	}
	.search input[type="search"] {
		width: 100%;
		padding-left: 36px;
	}
	.tools select {
		width: 25%;
		min-width: 98px;
	}
	.bar select {
		max-width: 34%;
		padding: 5px 8px;
	}
	.hidden-selection {
		color: var(--ok);
		margin-bottom: 5px;
	}
	.bar {
		margin: 14px 0 8px;
		padding: 0 9px;
		color: var(--quiet);
		font-size: 13px;
	}
	.bar label {
		margin-right: auto;
	}
	input[type="checkbox"] {
		width: 16px;
		height: 16px;
		accent-color: var(--ok);
		flex-shrink: 0;
	}
	.list {
		border: 1px solid var(--line);
		border-radius: 10px;
		overflow: hidden;
	}
	article {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 109px auto;
		gap: 10px;
		align-items: center;
		padding: 12px 14px;
	}
	article + article {
		border-top: 1px solid var(--line);
	}
	article.chosen {
		background: var(--tint);
		box-shadow: inset 3px 0 var(--ok);
	}
	.provider {
		display: inline-flex;
		align-items: center;
	}
	.provider :global(svg) {
		width: 19px;
		height: 19px;
	}
	.state {
		display: inline-flex;
		gap: 6px;
		align-items: center;
		color: var(--quiet);
	}
	.state::before {
		content: "";
		border-radius: 50%;
		background: currentColor;
		width: 7px;
		height: 7px;
		flex: none;
	}
	.repo {
		min-width: 0;
		cursor: pointer;
		gap: 12px;
	}
	.name,
	.status {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.status {
		font-size: 13px;
	}
	.status .state.good {
		color: var(--ok);
	}
	.status .state.warning {
		color: var(--warn);
	}
	.name small {
		flex-wrap: wrap;
		gap: 5px;
	}
	.name small :global(svg) {
		width: 13px;
		height: 13px;
	}
	.row-actions {
		flex-wrap: wrap;
		gap: 3px;
	}
	small,
	.hint,
	.footnote {
		color: var(--quiet);
		font-size: 12px;
	}
	.hint {
		margin: 12px 0;
		line-height: 1.7;
	}
	.warning {
		color: var(--warn);
	}
	.good,
	b :global(svg) {
		color: var(--ok);
	}
	.empty {
		padding: 36px 12px;
		text-align: center;
		color: var(--quiet);
	}
	.empty button {
		margin: auto;
	}
	.lock {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 38px;
	}
	footer {
		padding: 15px 24px 18px;
		border-top: 1px solid var(--line);
		overflow: auto;
		max-height: 42%;
		flex-shrink: 0;
	}
	.feedback {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.feedback div {
		min-width: 0;
		max-height: 90px;
		overflow: auto;
	}
	.feedback button {
		flex-shrink: 0;
		margin-bottom: 8px;
	}
	.actions {
		justify-content: flex-end;
	}
	.actions select {
		margin-right: auto;
	}
	footer > button {
		margin-left: auto;
	}
	.summary,
	.footnote {
		display: block;
		overflow-wrap: anywhere;
	}
	.summary {
		max-height: 75px;
		overflow: auto;
		margin-bottom: 10px;
	}
	.footnote {
		margin-top: 8px;
	}
	footer p {
		margin: 0 0 8px;
		font-size: 13px;
		overflow-wrap: anywhere;
	}
	.checks {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 1px;
		background: var(--line);
		border: 1px solid var(--line);
		border-radius: 12px;
		overflow: hidden;
	}
	.checks div {
		background: var(--paper);
		padding: 10px 14px;
	}
	.checks div:last-child {
		grid-column: 1 / -1;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}
	.checks b {
		font-size: 14px;
		margin-top: 3px;
	}
	.section select {
		max-width: 62%;
	}
	.fields {
		display: flex;
		gap: 12px;
		margin: 14px 0;
	}
	.fields label {
		flex-direction: column;
		align-items: stretch;
		font-size: 13px;
	}
	.code {
		display: flex;
		align-items: flex-start;
		gap: 5px;
		background: var(--sub);
		padding: 10px 12px;
		border-radius: 10px;
		margin: 10px 0;
	}
	pre,
	code {
		font-size: 12px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-family: ui-monospace, monospace;
	}
	pre {
		flex: 1;
		min-width: 0;
		padding-top: 4px;
		line-height: 1.8;
	}
	p {
		line-height: 1.7;
		overflow-wrap: anywhere;
	}
	summary {
		font-size: 14px;
		font-weight: 500;
		padding: 10px 0;
	}
	details {
		border-top: 1px solid var(--line);
		margin-top: 14px;
	}
	@media (max-width: 580px) {
		.manager {
			width: calc(100vw - 12px);
			height: 96dvh;
			border-radius: 16px;
		}
		header {
			padding: 12px 14px 4px;
			gap: 5px;
		}
		.back + h2 {
			font-size: 15px;
			padding-left: 8px;
		}
		.body,
		footer {
			padding: 14px;
		}
		nav {
			padding: 0 12px;
			gap: 12px;
			justify-content: space-between;
		}
		nav button,
		button,
		select,
		input:not([type="checkbox"]) {
			font-size: 12px;
			gap: 4px;
			padding: 8px;
		}
		nav button {
			padding: 10px 0;
		}
		.tools,
		.bar,
		.actions {
			gap: 6px;
			flex-wrap: wrap;
		}
		.bar {
			padding-inline: 0;
		}
		.bar select {
			max-width: 32%;
			padding-inline: 4px;
		}
		.search input[type="search"] {
			padding-right: 4px;
			padding-left: 30px;
		}
		.search :global(svg) {
			left: 8px;
		}
		.tools select {
			min-width: 88px;
			padding-inline: 4px;
		}
		.tools button {
			padding: 4px 0;
		}
		article {
			grid-template-columns: minmax(0, 1fr) auto;
			gap: 6px;
			padding: 12px;
		}
		.repo {
			gap: 8px;
		}
		.provider {
			border-right: 1px solid var(--line);
			padding-right: 8px;
		}
		.row-actions {
			grid-column: 1/-1;
			justify-content: flex-end;
		}
		.status {
			align-items: flex-end;
			max-width: 100px;
		}
		.name {
			font-size: 13px;
		}
		.checks {
			grid-template-columns: repeat(2, 1fr);
		}
		.fields {
			flex-direction: column;
		}
		.actions select {
			flex: 1;
			min-width: 100px;
		}
		.actions button {
			flex: auto;
		}
		.footnote {
			font-size: 11px;
		}
	}
</style>
