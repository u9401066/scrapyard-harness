<!-- Scrapyard longitudinal work across independent repositories. Apache-2.0. -->
<script lang="ts">
	import { onMount, untrack, tick } from "svelte";
	import type { WorkBoard, WorkRequest, WorkspaceTask, ProjectCatalog } from "@scrapyard/protocol";
	import { workProjectSchema } from "@scrapyard/protocol";
	import { workflowState } from "@scrapyard/client/presentation";
	import WorkAgent from "./WorkAgent.svelte";
	import WorkGitHub from "./WorkGitHub.svelte";
	import WorkEnvironment from "./WorkEnvironment.svelte";
	import Search from "~icons/lucide/search";
	import Folder from "~icons/lucide/folder";
	import Plus from "~icons/lucide/plus";
	import Edit from "~icons/lucide/pencil";
	import Link from "~icons/lucide/link";
	import Settings from "~icons/lucide/settings-2";
	import ProjectEditor, {
		sources,
		type ProviderFilter,
		type SourceTarget,
	} from "./ProjectEditor.svelte";
	import Branch from "~icons/lucide/git-branch";
	import Refresh from "~icons/lucide/refresh-cw";
	let {
		catalogRevision = 0,
		addedRepo,
		selectedProject,
		onprojectroute,
		onprojects,
		oncancel,
		workId,
		revision,
		api,
		visit,
		tasks,
		busy = $bindable(false),
		refresh,
	}: {
		catalogRevision?: number;
		addedRepo?: string;
		selectedProject?: string;
		onprojectroute?: (id?: string) => void;
		onprojects: (target?: SourceTarget) => void;
		oncancel: () => void;
		workId: string;
		revision: number;
		api: <T>(path: string, body?: object) => Promise<T>;
		visit: (id: string, view: "chat" | "board" | "changes") => Promise<void>;
		tasks: WorkspaceTask[];
		busy: boolean;
		refresh: () => Promise<void>;
	} = $props();
	let data = $state<WorkBoard>(),
		catalog = $state<ProjectCatalog>(),
		error = $state(""),
		copied = $state(false),
		projectId = $state(untrack(() => selectedProject ?? "")),
		query = $state(""),
		focus = $state(""),
		show = $state("all"),
		objective = $state(""),
		acceptance = $state(""),
		editing = $state<"new" | WorkBoard["projects"][number]>(),
		editor = $state<ProjectEditor>(),
		filter = $state<ProviderFilter>("all"),
		added = $state<{ id: string }>(),
		adding = $state(false),
		lead = $state(""),
		notes = $state<Record<string, string>>({}),
		refs = $state<string[]>([]),
		selected = $state<string[]>([]);
	const writable = $derived(selected.filter((id) => !refs.includes(id)));
	let draftId = crypto.randomUUID();
	let project = $derived(data?.projects.find((p) => p.id === projectId));
	let items = $derived(data?.items.filter((w) => w.projectId === projectId) ?? []);
	const used = $derived(new Set(items.flatMap((w) => w.members.map((m) => m.repoId))));
	const stale = $derived(
		!!editing &&
			editing !== "new" &&
			(editing.id !== project?.id ||
				editing.name !== project.name ||
				editing.repoIds.length !== project.repoIds.length ||
				editing.repoIds.some((id, i) => id !== project?.repoIds[i]))
	);
	const blocked = $derived(busy || adding || !!editing);
	const repositories = $derived(catalog?.projects ?? []);
	const openItems = $derived(items.filter((i) => !i.accepted));
	const shown = $derived(
		items.filter(
			(i) =>
				(!focus || i.id === focus) &&
				(show === "all" || (show === "open" ? !i.accepted : i.accepted)) &&
				[i.objective, i.acceptance, ...i.members.map((m) => m.repoId)].some((s) =>
					s.toLowerCase().includes(query.trim().toLowerCase())
				)
		)
	);
	let panel = $state<HTMLElement>();
	let lastCatalog = untrack(() => catalogRevision);
	$effect(() => {
		if (lastCatalog !== catalogRevision) {
			lastCatalog = catalogRevision;
			untrack(() => void send({ action: "read" }, addedRepo));
		}
	});
	let pending = false;
	let pendingCatalog: { added?: string } | undefined;
	function clearFilter() {
		query = focus = "";
		show = "all";
	}
	function reset() {
		clearFilter();
		error = "";
		copied = false;
		editing = undefined;
		filter = "all";
		added = undefined;
		adding = false;
		objective = acceptance = "";
		selected = [];
		refs = [];
		lead = "";
		draftId = crypto.randomUUID();
	}
	function choose(id: string) {
		if (blocked || !data?.projects.some((p) => p.id === id)) return;
		reset();
		projectId = id;
		onprojectroute?.(id);
		if (panel) panel.scrollTop = 0;
	}
	function edit(existing = false) {
		if (editing === "new" && !existing) {
			editor?.focusName();
			return;
		}
		reset();
		// Keep the exact pre-edit snapshot through background changes for optimistic concurrency.
		editing = existing && project ? { ...project, repoIds: [...project.repoIds] } : "new";
		void tick().then(() => editor?.focusName());
	}
	function openSource(provider: ProviderFilter) {
		onprojects(provider === "other" || provider === "all" ? "local" : provider);
	}
	async function copyLink() {
		copied = false;
		const parsed = workProjectSchema.shape.id.safeParse(project?.id);
		if (!parsed.success) {
			error = "無法辨識這個專案，請重新整理。";
			return;
		}
		error = "";
		const link = new URL(location.pathname === "/orca" ? "/orca" : "/workspaces", location.origin);
		link.searchParams.set("view", "projects");
		link.searchParams.set("project", parsed.data);
		try {
			await navigator.clipboard.writeText(link.href);
			if (projectId === parsed.data) copied = true;
		} catch {
			if (projectId === parsed.data) error = "無法複製專案連結，請確認瀏覽器的剪貼簿權限。";
		}
	}
	function head(repoId: string) {
		return catalog?.projects.find((p) => p.repoId === repoId)?.head;
	}
	async function send(request: WorkRequest, addition?: string) {
		if (busy) {
			if (request.action === "read") pendingCatalog = { added: addition ?? pendingCatalog?.added };
			return;
		}
		busy = true;
		serial++;
		error = "";
		try {
			if (request.action === "read") catalog = await api<ProjectCatalog>("workspace/projects");
			data = await api<WorkBoard>("workspace/projects/work", request);
			if (request.action === "project" || request.action === "updateProject") {
				projectId = request.id;
				onprojectroute?.(request.id);
			}
			if (!data.projects.some((p) => p.id === projectId)) projectId = data.projects[0]?.id ?? "";
			if (
				request.action === "project" ||
				request.action === "updateProject" ||
				request.action === "create"
			) {
				reset();
				await tick();
				if (panel) panel.scrollTop = 0;
			}
			if (!projectId && !editing) editing = "new";
			if (editing && addition) added = { id: addition };
			if (request.action === "start" || request.action === "read") await refresh();
		} catch (e) {
			error = String(e);
		} finally {
			busy = false;
			if (pendingCatalog) {
				const queued = pendingCatalog;
				pendingCatalog = undefined;
				void send({ action: "read" }, queued.added);
			} else if (pending) {
				pending = false;
				void sync();
			}
		}
	}
	onMount(() => {
		void send({ action: "read" }).then(() => {
			const current = data?.items.find((i) => i.id === workId);
			if (current) {
				projectId = current.projectId;
				onprojectroute?.(projectId);
				focus = current.id;
			} else if (data && selectedProject && !data.projects.some((p) => p.id === selectedProject))
				error = "找不到連結中的專案，請核對專案清單。";
		});
	});
	let serial = 0;
	async function sync() {
		if (busy) {
			pending = true;
			return;
		}
		const tick = ++serial;
		try {
			const fresh = await api<WorkBoard>("workspace/projects/work", { action: "read" });
			if (tick === serial && !busy) data = fresh;
		} catch {
			if (tick === serial) error = "工作狀態未更新，請重新讀取。";
		}
	}
	$effect(() => {
		if (revision > 0) untrack(() => void sync());
	});
</script>

{#snippet heading(item: WorkBoard["items"][number])}
	{@const members = item.members.filter((m) => !m.referenceOnly)}
	{@const delivered = members.filter((m) => m.review?.note).length}
	<div class="heading">
		<h3>{item.objective}</h3>
		<span class="meter">
			<progress max={members.length} value={delivered} aria-label="儲存庫交付進度"
			></progress>{delivered} / {members.length} 已交付
		</span>
	</div>
{/snippet}
<section class="portfolio">
	<nav aria-label="專案與來源" class="sidebar scrollbar-custom">
		<div class="nav-head">
			<h3>我的專案</h3>
			{#if data?.projects.length}
				<select
					class="picker"
					aria-label="目前專案"
					value={editing === "new" ? "" : projectId}
					disabled={blocked}
					onchange={(e) => choose(e.currentTarget.value)}
				>
					{#if editing === "new"}<option value="">新增專案</option>{/if}
					{#each data.projects as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
				</select>
			{/if}
			<button
				type="button"
				aria-label="新增專案"
				title="新增專案"
				class:mobileEditing={!!data?.projects.length && (!!editing || adding)}
				disabled={busy || adding || (!!editing && editing !== "new")}
				onclick={() => edit()}
				><Plus />{#if !data?.projects.length}<span>新增專案</span>{/if}</button
			>
		</div>
		<div class="projects scrollbar-custom">
			{#each data?.projects ?? [] as p (p.id)}
				<button
					type="button"
					class="project"
					aria-current={editing !== "new" && projectId === p.id ? "page" : undefined}
					disabled={blocked}
					onclick={() => choose(p.id)}><Folder /><span>{p.name}</span></button
				>
			{:else}
				{#if data}<p>還沒有專案</p>{/if}
			{/each}
		</div>
		<div class="nav-head library">
			<h3>儲存庫</h3>
			<button
				type="button"
				aria-label="儲存庫管理"
				title="儲存庫管理"
				disabled={busy}
				onclick={() => onprojects("all")}><Settings /></button
			>
		</div>
		<div class="providers">
			{#each sources as source}
				{@const matches = repositories.filter(
					(repo) => (repo.provider ?? "local") === source.id
				).length}
				<button
					type="button"
					class="provider"
					disabled={busy}
					aria-pressed={editing ? filter === source.id : undefined}
					onclick={() => {
						if (editing) filter = filter === source.id ? "all" : source.id;
						else if (source.id === "other") onprojects("all");
						else openSource(source.id);
					}}
				>
					<source.icon />{source.label}<span>{matches}</span>
				</button>
			{/each}
		</div>
		<button class="import" type="button" disabled={busy} onclick={() => openSource(filter)}>
			<Plus />加入儲存庫
		</button>
	</nav>
	<div class="detail">
		<div class="top">
			<h3>
				{editing
					? editing === "new"
						? "建立專案"
						: "編輯專案"
					: adding
						? "新增工作項目"
						: (project?.name ?? "專案工作")}
			</h3>
			{#if project && !editing && !adding}
				<button aria-label="複製專案連結" title="複製專案連結" onclick={copyLink}><Link /></button>
				<button disabled={busy} onclick={() => edit(true)}><Edit />編輯專案</button>
			{/if}
			<button
				aria-label="重新讀取專案工作"
				title="重新讀取專案工作"
				aria-disabled={busy}
				onclick={() => {
					if (!busy) void send({ action: "read" });
				}}><Refresh /></button
			>
		</div>
		{#if error}<p role="alert">{error}</p>{/if}
		{#if copied}<p role="status">已複製專案連結。</p>{/if}
		{#if editing}
			<ProjectEditor
				bind:this={editor}
				{editing}
				{repositories}
				{used}
				{stale}
				{busy}
				{added}
				bind:filter
				{send}
				cancel={() => (project ? reset() : oncancel())}
				{onprojects}
			/>
		{:else}
			<div class="work scrollbar-custom" bind:this={panel}>
				{#if adding}
					<fieldset disabled={busy}>
						<label
							>工作目標<input
								maxlength="2000"
								bind:value={objective}
								placeholder="例如 修正登入逾時"
							/></label
						>
						<label
							>驗收條件<textarea
								maxlength="1200"
								rows="2"
								bind:value={acceptance}
								placeholder="怎樣才算完成？"
							></textarea></label
						>
						<b>選擇本次參與的儲存庫</b>
						{#each project?.repoIds ?? [] as repo}
							<label class="member">
								<input type="checkbox" value={repo} bind:group={selected} disabled={!head(repo)} />
								<span>{repo}</span><code>{head(repo)?.slice(0, 8) ?? "無版本"}</code>
							</label>
							{#if selected.includes(repo)}<label class="role">
									<input
										type="checkbox"
										aria-label={repo + " 僅供比對"}
										bind:group={refs}
										value={repo}
									/> 僅供比對，不執行</label
								>
							{/if}
						{/each}
						{#if writable.length > 1}<label
								>交付順序<select aria-label="交付順序" bind:value={lead}>
									<option value="">各庫獨立規劃</option>
									{#each writable as repo}<option value={repo}>{repo} 先交付</option>{/each}
								</select></label
							>{/if}
						<small>儲存時不呼叫模型。每個儲存庫都需分別送出規劃和核准。</small>
						<div class="row">
							<button type="button" onclick={reset}>取消</button>
							<button
								class="primary"
								disabled={!writable.length ||
									selected.some((id) => !head(id) || !project?.repoIds.includes(id)) ||
									!objective.trim() ||
									!acceptance.trim()}
								onclick={() =>
									send({
										action: "create",
										...(writable.length > 1 && writable.includes(lead) ? { leadRepoId: lead } : {}),
										id: draftId,
										projectId,
										objective,
										acceptance,
										members: selected.map((repoId) => ({
											repoId,
											referenceOnly: refs.includes(repoId),
											base: "head",
											sha: head(repoId)!,
										})),
									})}>儲存工作</button
							>
						</div>
					</fieldset>
				{:else if project}
					<div class="row">
						<small>{project.repoIds.length} 個儲存庫 · {items.length} 項工作</small>
						<button
							disabled={busy}
							class="primary"
							onclick={() => {
								adding = true;
								selected = project?.repoIds.filter((id) => head(id)) ?? [];
								if (panel) panel.scrollTop = 0;
							}}><Plus />新增工作項目</button
						>
					</div>
					{#if items.length}
						<div class="filters">
							{#if focus}<button onclick={clearFilter}>顯示整個專案</button>
							{:else}
								<label
									><Search /><input
										type="search"
										bind:value={query}
										placeholder="搜尋工作、驗收或儲存庫"
										aria-label="搜尋專案工作"
									/></label
								>
								<div class="states">
									<button aria-pressed={show === "all"} onclick={() => (show = "all")}
										>全部 {items.length}</button
									>
									<button aria-pressed={show === "open"} onclick={() => (show = "open")}
										>未驗收 {openItems.length}</button
									>
									<button aria-pressed={show === "done"} onclick={() => (show = "done")}
										>已驗收 {items.length - openItems.length}</button
									>
								</div>{/if}
						</div>{/if}
					{#each shown as item (item.id)}
						{@const first = item.members.find((m) => m.repoId === item.leadRepoId)}
						<article>
							{@render heading(item)}

							<p>驗收　{item.acceptance}</p>
							<WorkGitHub {api} {item} reload={() => send({ action: "read" })} />

							{#if first}<p>
									先交付 {first.repoId} → {first.review?.note ? "可規劃後續工作" : "等待確認交付"}
								</p>{/if}
							{#each item.members as member}
								{@const key = item.id + "/" + member.repoId}
								{@const task = tasks.find((t) => t.id === member.sessionId)}
								<div class="member">
									<Branch /><span>{member.repoId}</span><code>{member.sha.slice(0, 8)}</code>
									{#if task?.archived}<small>已封存</small>{/if}
									{#if member.environments?.[0]?.receipt}<small
											class:passed={member.environments[0].receipt.stage === "passed"}
											>{member.environments[0].receipt.stage === "passed"
												? "基準測試通過"
												: "基準驗證未通過"}</small
										>{/if}
									{#if head(member.repoId) !== member.sha}<small>來源已變動或無法讀取</small>{/if}
									{#if member.referenceOnly}<small>僅供比對</small>{:else if member.sessionId}
										{#if task}<small
												>{workflowState(task.state).label} · {task.done}/{task.total} 步</small
											>{/if}
										<button disabled={busy} onclick={() => visit(member.sessionId!, "chat")}
											>開啟對話</button
										>
										<button disabled={busy} onclick={() => visit(member.sessionId!, "board")}
											>流程</button
										>
										<button disabled={busy} onclick={() => visit(member.sessionId!, "changes")}
											>差異</button
										>
									{:else}<button
											disabled={busy ||
												head(member.repoId) !== member.sha ||
												!!(first && first.repoId !== member.repoId && !first.review?.note)}
											onclick={() =>
												send({
													action: "start",
													id: item.id,
													repoId: member.repoId,
													approved: true,
												})}>送出規劃</button
										>{/if}
									{#if member.sessionId && task?.state !== "COMPLETED"}<WorkAgent
											{api}
											sessionId={member.sessionId}
										/>{/if}
									{#if member.review}
										{@const review = member.review}
										<div class="delivery">
											{#if review.note}<p>已交付 · {review.note}</p>{:else}
												<label
													>交付摘要 · {review.checkpoint?.slice(0, 8) ?? "無 checkpoint"}<textarea
														bind:value={notes[key]}
														maxlength="500"
														placeholder="寫下介面、測試與風險，前置庫摘要會交給後續規劃"
													></textarea></label
												>
												<button
													disabled={busy || !notes[key]?.trim()}
													onclick={() =>
														send({
															action: "deliver",
															id: item.id,
															repoId: member.repoId,
															revision: review.revision,
															note: notes[key]!,
															approved: true,
														})}>確認交付</button
												>
											{/if}
										</div>{/if}
									{#if !member.referenceOnly}<WorkEnvironment
											id={item.id}
											{member}
											{busy}
											{send}
										/>{/if}
								</div>
							{/each}
							{#if item.accepted}<b>已人工驗收</b>{:else if item.revision}<button
									class="primary"
									disabled={busy}
									onclick={() =>
										send({
											action: "accept",
											id: item.id,
											revision: item.revision!,
											approved: true,
										})}>確認整體驗收</button
								>{/if}
						</article>
					{:else}<p>
							{items.length
								? "沒有符合條件的工作。"
								: "新增一項工作，記錄共同目標、驗收條件與儲存庫版本。"}
						</p>{/each}
				{:else if busy}<p>正在取得工作資料…</p>{/if}
			</div>
		{/if}
	</div>
</section>

<style>
	.filters,
	.filters label,
	.states,
	.heading,
	.meter {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.filters,
	.heading {
		justify-content: space-between;
		flex-wrap: wrap;
	}
	.heading h3 {
		flex: 1;
		min-width: 150px;
	}
	.filters {
		margin-bottom: 16px;
	}
	.filters label {
		margin: 0;
		flex: 1;
		min-width: 200px;
		border: 1px solid var(--line);
		padding: 0 12px;
		border-radius: 10px;
	}
	.filters label:focus-within {
		border-color: var(--sy-accent);
	}
	.filters input[type="search"] {
		padding: 9px 0;
		background: transparent;
		border: 0;
		outline: none;
	}
	.states {
		gap: 2px;
		background: var(--tint);
		padding: 3px;
		border-radius: 10px;
	}
	.states button[aria-pressed="true"] {
		background: var(--sy-canvas);
		box-shadow: 0 1px 4px #0002;
		color: var(--sy-accent);
	}
	.meter {
		font-size: 12px;
		color: var(--sy-muted);
	}
	.meter progress {
		max-width: 80px;
		height: 6px;
		accent-color: var(--sy-accent);
	}
	.member small.passed {
		color: var(--sy-accent);
	}
	@media (max-width: 560px) {
		.states {
			width: 100%;
		}
		.states button {
			flex: 1;
			white-space: nowrap;
			padding: 4px;
		}
		.filters input[type="search"] {
			font-size: 16px;
		}
		.meter {
			flex-basis: 100%;
		}
	}

	.delivery {
		flex-basis: 100%;
	}
	fieldset .row {
		position: sticky;
		bottom: 0;
		background: var(--sy-canvas);
		padding: 8px;
		border-radius: 12px;
		z-index: 1;
	}
	.portfolio {
		display: grid;
		grid-template-columns: clamp(12.25rem, 22%, 16.5rem) minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr);
		min-height: 0;
		--pad: clamp(1.2rem, 2.3vw, 2rem);
		flex: 1;
		overflow-wrap: anywhere;
	}
	.sidebar {
		min-width: 0;
		overflow: auto;
		overscroll-behavior: contain;
		padding: 1.1rem 0.75rem;
		border-right: 1px solid var(--line);
		background: color-mix(in srgb, var(--sy-muted) 3%, transparent);
	}
	.nav-head,
	.top {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	.nav-head h3 {
		margin-right: auto;
		padding-left: 0.6rem;
	}
	.nav-head button,
	.top button {
		color: var(--sy-muted);
	}
	.nav-head button span,
	.nav-head .picker {
		display: none;
	}
	.projects {
		max-height: 40%;
		overflow: auto;
		overscroll-behavior: contain;
		margin: 0.3rem 0 1rem;
	}
	.projects p {
		padding: 0.45rem 0.6rem;
		color: var(--sy-muted);
	}
	.library {
		padding-top: 1.1rem;
		border-top: 1px solid var(--line);
		margin: 0.5rem 0.45rem;
	}
	.library h3 {
		padding-left: 0.15rem;
	}
	.sidebar :is(.project, .provider, .import) {
		width: 100%;
		justify-content: flex-start;
		text-align: left;
		gap: 0.7rem;
		font-size: 0.95rem;
		padding: 0.65rem 0.7rem;
	}
	.sidebar .project span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sidebar .project[aria-current="page"],
	.sidebar .provider[aria-pressed="true"] {
		color: var(--sy-accent);
		background: var(--tint);
		box-shadow: inset 3px 0 0 var(--sy-accent);
	}
	.sidebar .project:disabled {
		opacity: 1;
	}
	.sidebar .provider span {
		margin-left: auto;
		font-size: 0.85rem;
		color: var(--sy-muted);
	}
	.sidebar .import {
		margin-top: 0.3rem;
		color: var(--sy-accent);
	}
	.detail {
		min-width: 0;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}
	.top {
		padding: 1.3rem var(--pad) 1rem;
	}
	.top h3 {
		margin-right: auto;
		font-size: 1.52rem;
		line-height: 1.35;
	}
	.top button {
		flex: none;
	}
	.detail > p {
		padding-inline: var(--pad);
	}
	.detail > p[role="status"] {
		color: var(--sy-accent);
	}
	.work {
		min-height: 0;
		overflow: auto;
		overscroll-behavior: contain;
		padding: 0 var(--pad) 1rem;
	}
	.row,
	.member {
		display: flex;
		gap: 10px;
		align-items: center;
		flex-wrap: wrap;
	}
	.row {
		justify-content: space-between;
		margin: 14px 0;
	}
	select,
	input:not([type="checkbox"]),
	textarea {
		background: var(--sy-canvas);
		border: 1px solid var(--line);
		padding: 10px;
		border-radius: 9px;
		font: inherit;
		color: inherit;
		width: 100%;
		min-width: 0;
	}
	select {
		flex: 1;
		max-width: 380px;
	}
	.role {
		display: flex;
		align-items: center;
		font-size: 13px;
		margin-left: 24px;
	}
	label {
		display: grid;
		gap: 6px;
		margin-bottom: 13px;
	}
	article,
	fieldset {
		min-width: 0;
		padding: 16px;
		border: 1px solid var(--line);
		border-radius: 13px;
		margin-bottom: 14px;
	}
	h3,
	b {
		font-weight: 650;
	}
	h3 {
		font-size: 16px;
	}
	p {
		margin: 6px 0 12px;
		white-space: pre-wrap;
		line-height: 1.55;
	}
	.member {
		padding: 10px 0;
		margin: 0;
		border-top: 1px solid var(--line);
	}
	.member span {
		flex: 1;
		min-width: 72px;
	}
	.member button {
		color: var(--sy-accent);
		background: var(--tint);
	}
	small,
	code {
		font-size: 12px;
		opacity: 0.82;
	}
	input {
		accent-color: var(--sy-accent);
	}
	[role="alert"] {
		color: var(--sy-danger, #d55c4f);
	}
	@media (max-width: 800px) {
		.portfolio {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: auto minmax(0, 1fr);
			--pad: 1rem;
		}
		.sidebar {
			display: flex;
			align-items: center;
			gap: 0.3rem;
			overflow: visible;
			border-right: 0;
			border-bottom: 1px solid var(--line);
			padding: 0.65rem var(--pad);
		}
		.nav-head {
			min-width: 0;
			gap: 0.2rem;
		}
		.nav-head:first-child {
			flex: 1;
		}
		.nav-head h3,
		.projects,
		.providers {
			display: none;
		}
		.nav-head button span {
			display: inline;
		}
		.nav-head button.mobileEditing {
			display: none;
		}
		.nav-head .picker {
			display: block;
			max-width: 15rem;
			padding: 0.5rem;
			font-size: 1rem;
		}
		.sidebar .import {
			width: auto;
			margin: 0;
			gap: 0.3rem;
			padding-inline: 0.4rem;
			font-size: 0.88rem;
		}
		.library {
			order: 3;
			margin: 0;
			padding: 0;
			border: none;
		}
		.top {
			padding: 0.85rem var(--pad) 0.6rem;
			gap: 0.2rem;
		}
		.top h3 {
			font-size: 1.3rem;
		}
		.top button,
		.nav-head button {
			padding-inline: 0.5rem;
		}
		.work input:not([type="checkbox"]),
		.work select,
		.work textarea {
			font-size: 1rem;
		}
	}
	@media (max-width: 560px) {
		.member {
			gap: 6px;
		}
		.member small {
			flex-basis: 100%;
		}
		fieldset,
		article {
			padding: 12px;
		}
	}
	@media (max-width: 360px) {
		.portfolio {
			--pad: 0.75rem;
		}
		.sidebar {
			gap: 0;
		}
		.sidebar .import,
		.nav-head button,
		.top button {
			padding-inline: 0.35rem;
		}
		.top h3 {
			font-size: 1.12rem;
		}
	}
</style>
