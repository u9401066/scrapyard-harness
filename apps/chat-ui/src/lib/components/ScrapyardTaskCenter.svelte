<!-- Scrapyard cross-project tasks, Apache-2.0. -->
<script lang="ts">
	import ImprovementProgress from "./ImprovementProgress.svelte";
	import { onMount, untrack } from "svelte";
	import { chatLabels, workflowState } from "@scrapyard/client/presentation";
	import type { TaskCenter, WorkspaceTask } from "@scrapyard/protocol";
	import type { WorkspaceView } from "#lib/orca-mobile/MobileHomeTabBar.svelte";
	import Tasks from "~icons/lucide/list-checks";
	import Folder from "~icons/lucide/folder";
	import Inbox from "~icons/lucide/inbox";
	import Close from "~icons/lucide/x";
	import Plus from "~icons/lucide/plus";
	import Refresh from "~icons/lucide/refresh-cw";
	import Search from "~icons/lucide/search";
	import Repo from "~icons/lucide/folder-git-2";
	import Chat from "~icons/lucide/message-square";
	import Board from "~icons/lucide/columns-3";
	import Diff from "~icons/lucide/git-compare-arrows";
	import WorkBoard from "./ScrapyardWorkBoard.svelte";
	import type { SourceTarget } from "./ProjectEditor.svelte";
	let portfolio = $state(false),
		workId = $state(""),
		includeArchive = $state(false);
	function showWork(id = "") {
		workId = id;
		portfolio = true;
		onprojectroute?.("");
	}
	import TaskForm from "./ScrapyardTaskForm.svelte";
	let {
		initialProjects = false,
		initialImprovement = false,
		catalogRevision = 0,
		addedRepo,
		selectedProject,
		onprojectroute,
		api,
		revision,
		sid,
		live,
		onclose,
		onvisit,
		onprojects,
	}: {
		initialProjects?: boolean;
		initialImprovement?: boolean;
		catalogRevision?: number;
		addedRepo?: string;
		selectedProject?: string;
		onprojectroute?: (id?: string) => void;
		api: <T>(path: string, body?: object) => Promise<T>;
		revision: number;
		sid: string;
		live: string;
		onclose: () => void;
		onvisit: (id: string, next: WorkspaceView) => Promise<void>;
		onprojects: (target?: SourceTarget) => void;
	} = $props();
	let dialog: HTMLDialogElement;
	let showingImprovement = $state(untrack(() => initialImprovement));
	let data = $state<TaskCenter>(),
		loading = $state(false),
		busy = $state(false),
		creating = $state(false);
	let error = $state(""),
		notice = $state(""),
		search = $state(""),
		scope = $state(""),
		filter = $state("all");
	let again = false;
	async function refresh() {
		if (loading) {
			again = true;
			return;
		}
		loading = true;
		do {
			again = false;
			try {
				data = await api<TaskCenter>("workspace/tasks");
				error = "";
				if (scope.startsWith("g:") && !data.groups.some((g) => "g:" + g.id === scope)) scope = "";
			} catch (e) {
				error = "讀取任務失敗，請重新整理。" + String(e);
			}
		} while (again);
		loading = false;
	}
	onMount(() => {
		portfolio = initialProjects;
		dialog.showModal();
	});
	$effect(() => {
		void revision;
		untrack(() => void refresh());
	});
	const tasks = $derived(data?.tasks ?? []);
	const repos = $derived([...new Set(tasks.map((t) => t.repoId))].sort());
	const group = $derived(data?.groups.find((g) => "g:" + g.id === scope));
	const selected = $derived(
		tasks.filter(
			(t) =>
				(!t.archived ||
					includeArchive ||
					t.attention ||
					["IN_PROGRESS", "PLANNING"].includes(t.state)) &&
				(!scope || group?.repoIds.includes(t.repoId) || "r:" + t.repoId === scope) &&
				[t.title, t.projectName, t.repoId, t.step, t.id, workflowState(t.state).label].some((s) =>
					s?.toLowerCase().includes(search.trim().toLowerCase())
				)
		)
	);
	function matches(t: WorkspaceTask, key: string) {
		if (key === "attention") return t.attention;
		if (key === "active") return ["IN_PROGRESS", "PLANNING"].includes(t.state);
		if (key === "done") return t.state === "COMPLETED" || t.state === "STEPS_DONE";
		return true;
	}
	const filters = [
		["all", "全部"],
		["attention", "待處理"],
		["active", "進行中"],
		["done", "已完成"],
	] as const;
	const visible = $derived(selected.filter((t) => matches(t, filter)));
	const date = new Intl.DateTimeFormat("zh-TW", {
		month: "numeric",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	});
	async function visit(id: string, next: WorkspaceView) {
		if (busy) return;
		busy = true;
		try {
			await onvisit(id, next);
		} catch (e) {
			error = "開啟失敗。" + String(e);
		} finally {
			busy = false;
		}
	}
	function back(count: number) {
		creating = false;
		if (count) {
			notice = "已送出 " + count + " 筆規劃，請分別檢視並核准。";
			search = scope = "";
			filter = "all";
			void refresh();
		}
	}
</script>

<dialog
	bind:this={dialog}
	class:inspecting={showingImprovement}
	class:portfolio
	data-sy-shell
	aria-labelledby="task-center"
	{onclose}
	oncancel={(e) => {
		if (busy) e.preventDefault();
	}}
>
	<header>
		<h2 id="task-center">
			{#if portfolio}<Folder />專案管理{:else}<Tasks />{creating
					? "快速規劃"
					: chatLabels.taskCenter}{/if}
		</h2>
		{#if portfolio}<button
				class="inbox"
				aria-label="收件匣"
				disabled={busy}
				onclick={() => {
					portfolio = false;
					onprojectroute?.();
				}}><Inbox /><span>收件匣</span></button
			>{:else if showingImprovement}
			<span class="sync">{live}</span>
			<button class="worktab" onclick={() => (showingImprovement = false)}>回到任務</button>
			<button
				class="icon"
				aria-label="重新整理進度"
				aria-disabled={loading}
				onclick={() => {
					if (!loading) void refresh();
				}}><Refresh /></button
			>
		{:else if !creating}
			<span class="sync">{live}</span><button
				class="worktab"
				disabled={busy}
				onclick={() => showWork()}>專案工作</button
			>
			<button
				class="primary"
				onclick={() => {
					creating = true;
					notice = "";
				}}><Plus />快速規劃</button
			>
		{/if}
		<button
			class="icon"
			aria-label={portfolio ? "關閉專案工作" : creating ? "關閉快速規劃" : "關閉收件匣"}
			disabled={busy}
			onclick={() => dialog.close()}><Close /></button
		>
	</header>
	{#if portfolio}
		<WorkBoard
			{catalogRevision}
			{addedRepo}
			{selectedProject}
			{onprojectroute}
			{onprojects}
			oncancel={() => dialog.close()}
			{workId}
			{revision}
			{api}
			{visit}
			{tasks}
			bind:busy
			{refresh}
		/>
	{:else if creating}
		<TaskForm {api} initial={scope} bind:busy onback={back} onprojects={() => onprojects()} />
	{:else}
		{#if !showingImprovement}
			<div class="controls">
				<label
					><Search /><input
						type="search"
						aria-label="搜尋任務"
						placeholder="搜尋任務、專案或步驟"
						bind:value={search}
					/></label
				>
				<select aria-label="篩選儲存庫或群組" bind:value={scope}>
					<option value="">所有儲存庫</option>
					{#if data?.groups.length}<optgroup label="儲存庫群組"
							>{#each data.groups as g}<option value={"g:" + g.id}>{g.name}</option
								>{/each}</optgroup
						>{/if}
					<optgroup label="儲存庫"
						>{#each repos as id}<option value={"r:" + id}>{id}</option>{/each}</optgroup
					>
				</select>
				<button class="icon" aria-label="重新整理任務" disabled={loading} onclick={refresh}
					><Refresh /></button
				>
			</div>
			<nav aria-label="任務狀態">
				{#each filters as [key, label]}
					<button aria-pressed={filter === key} onclick={() => (filter = key)}
						>{label}<span>{selected.filter((t) => matches(t, key)).length}</span></button
					>
				{/each}
			</nav>
		{/if}
		{#if error}<p role="alert">{error}</p>{/if}
		{#if notice}<p role="status">{notice}</p>{/if}
		<div class="list scrollbar-custom" aria-busy={loading}>
			{#if data?.improvement}<ImprovementProgress
					progress={data.improvement}
					bind:expanded={showingImprovement}
				/>{:else if showingImprovement && !error}<p role="status">
					{data ? "此服務沒有設定 Glimmer 自主改進進度。" : "正在讀取 Glimmer 進度…"}
				</p>{/if}
			{#if !showingImprovement}
				{#each visible as t (t.id)}
					{@const state = workflowState(t.state)}
					<article>
						<div class="summary">
							<div class="meta">
								<Repo /><b>{t.projectName ? t.projectName + " / " : ""}{t.repoId}</b><span>·</span
								><code>{t.id.slice(0, 8)}</code>{#if t.archived}<em>{chatLabels.archived}</em
									>{/if}{#if t.id === sid}<em>目前</em>{/if}<time>{date.format(t.updatedAt)}</time>
							</div>
							<h3>
								<button disabled={busy} onclick={() => visit(t.id, "chat")}>{t.title}</button>
							</h3>
							{#if t.step}<small>{t.step}</small>{/if}
						</div>
						<div class="progress">
							<div class="sy-state" data-tone={state.tone}>
								{state.label}{t.decisions > 1 ? " × " + t.decisions : ""}
							</div>
							{#if t.total}<div class="steps">
									<progress value={t.done} max={t.total} aria-label="已完成的步驟"
									></progress>{t.done}/{t.total} 步
								</div>{/if}
						</div>
						<div class="actions">
							{#if t.workId}<button disabled={busy} onclick={() => showWork(t.workId)}
									>所屬工作</button
								>{/if}
							<button disabled={busy} onclick={() => visit(t.id, "chat")}
								><Chat />{t.decisions ? "檢視核准" : "對話"}</button
							>
							<button disabled={busy} onclick={() => visit(t.id, "board")}><Board />看板</button>
							{#if t.checkpoints}<button disabled={busy} onclick={() => visit(t.id, "changes")}
									><Diff />變更</button
								>{/if}
						</div>
					</article>
				{:else}
					<div class="empty">
						{#if !data}{error
								? "無法取得任務清單"
								: "正在讀取任務…"}{:else if tasks.length}沒有符合條件的任務{:else}還沒有專案任務。選擇「快速規劃」開始規劃。{/if}
					</div>
				{/each}
			{/if}
		</div>
		{#if !showingImprovement}
			<footer>
				{#if tasks.some((t) => t.archived)}<button
						aria-pressed={includeArchive}
						onclick={() => (includeArchive = !includeArchive)}
						>{includeArchive ? "隱藏已封存" : "包含已封存"}</button
					>{/if}
				<button onclick={() => onprojects()}><Repo />儲存庫管理</button><span
					>{visible.length} 個工作階段</span
				>
			</footer>
		{/if}
	{/if}
</dialog>

<style>
	@media (max-width: 560px) {
		header .inbox span {
			display: none;
		}
		header {
			flex-wrap: wrap;
		}
	}
	dialog {
		margin: auto;
		width: min(950px, 94vw);
		height: min(750px, 91dvh);
		max-height: 100dvh;
		max-width: 100vw;
		background: var(--sy-canvas);
		color: var(--sy-text);
		border: 1px solid color-mix(in srgb, var(--sy-border) 60%, transparent);
		border-radius: 18px;
		font-size: 14px;
		padding: 0;
		box-shadow: 0 20px 80px #0003;
		overflow: hidden;
		--line: color-mix(in srgb, var(--sy-border) 47%, transparent);
		--tint: color-mix(in srgb, var(--sy-accent) 8%, transparent);
	}
	@media (min-width: 801px) {
		dialog.portfolio {
			width: min(1120px, 95vw);
			height: min(760px, 92dvh);
			border-radius: 14px;
		}
		dialog.portfolio header {
			padding-block: 13px;
		}
		dialog.portfolio .inbox {
			margin-right: 5px;
		}
		dialog.portfolio .icon {
			margin-left: 4px;
		}
		dialog.portfolio .inbox::after {
			content: "";
			position: absolute;
			right: -0.85rem;
			top: 20%;
			bottom: 20%;
			border-right: 1px solid var(--line);
		}
		dialog.portfolio .inbox {
			position: relative;
		}
		dialog.inspecting {
			width: min(1180px, 95vw);
			height: min(850px, 93dvh);
		}
		dialog.inspecting header {
			padding-block: 0.85rem;
		}
		dialog.inspecting .sync {
			display: inline-flex;
			align-items: center;
			gap: 0.5rem;
		}
	}
	dialog[open] {
		display: flex;
		flex-direction: column;
	}
	dialog.portfolio h2 :global(svg) {
		display: block;
	}
	dialog.portfolio header :global(button svg) {
		width: 20px;
		height: 20px;
	}
	dialog.portfolio header {
		flex: none;
	}
	.worktab,
	footer button[aria-pressed="true"] {
		background: var(--tint);
		color: var(--sy-accent);
	}
	footer,
	.actions {
		flex-wrap: wrap;
	}
	dialog::backdrop {
		background: #090e13a1;
		backdrop-filter: blur(3px);
	}
	dialog :global(svg) {
		width: 17px;
		height: 17px;
		flex: none;
	}
	dialog :global(button) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-height: 36px;
		padding: 6px 10px;
		border-radius: 8px;
		cursor: pointer;
		font-weight: 500;
		line-height: 1.4;
	}
	dialog :global(button:hover) {
		background: var(--tint);
	}
	dialog :global(button:disabled) {
		cursor: default;
		opacity: 0.55;
	}
	dialog :global(button.primary) {
		background: var(--sy-accent);
		color: var(--sy-canvas);
		padding-inline: 14px;
		white-space: nowrap;
	}
	dialog :global(.primary:hover) {
		filter: brightness(1.1);
	}
	header,
	nav,
	.controls,
	footer,
	h2,
	.meta,
	.actions,
	.steps,
	label {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	header,
	.controls,
	nav,
	footer,
	article {
		padding-inline: 24px;
	}
	header {
		padding-block: 18px;
		border-bottom: 1px solid var(--line);
	}
	h2 {
		font-weight: 650;
		font-size: 19px;
		margin-right: auto;
	}
	h2 :global(svg) {
		width: 22px;
		height: 22px;
		color: var(--sy-accent);
	}
	.sync,
	footer,
	.meta,
	small,
	.steps {
		font-size: 13px;
		color: var(--sy-muted);
	}
	.sync {
		margin-right: 7px;
	}
	.icon {
		padding: 8px;
		min-width: 36px;
		color: var(--sy-muted);
	}
	.controls {
		padding-block: 18px 8px;
	}
	label,
	dialog :global(select),
	dialog :global(textarea) {
		border: 1px solid var(--sy-border);
		border-radius: 9px;
		padding: 9px 12px;
		background: var(--sy-canvas);
		min-width: 0;
		max-width: 100%;
		color: var(--sy-text);
	}
	label {
		flex: 1;
		color: var(--sy-muted);
	}
	input {
		width: 100%;
		min-width: 0;
		color: var(--sy-text);
		outline: none;
	}
	label:focus-within {
		border-color: var(--sy-accent);
	}
	select {
		width: 30%;
	}
	nav {
		border-bottom: 1px solid var(--line);
		gap: 20px;
	}
	nav button {
		padding: 10px 2px 12px;
		color: var(--sy-muted);
		border-bottom: 2px solid transparent;
		border-radius: 0;
		white-space: nowrap;
	}
	nav button[aria-pressed="true"] {
		border-color: var(--sy-accent);
		color: var(--sy-accent);
		font-weight: 650;
	}
	nav span,
	em {
		background: var(--tint);
		border-radius: 5px;
		padding: 1px 6px;
		font-size: 12px;
		font-style: normal;
	}
	.list {
		flex: 1;
		overflow: auto;
		overscroll-behavior: contain;
	}
	article {
		display: grid;
		align-items: center;
		grid-template-columns: minmax(0, 1fr) 135px 224px;
		gap: 18px;
		padding-block: 19px;
		border-bottom: 1px solid var(--line);
	}
	.meta {
		gap: 7px;
		font-size: 12px;
	}
	.meta b,
	small {
		display: block;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	time,
	code,
	em {
		flex: none;
	}
	.meta :global(svg) {
		width: 15px;
		height: 15px;
	}
	h3 button {
		padding: 3px 0;
		text-align: left;
		overflow-wrap: anywhere;
		font-weight: 600;
		font-size: 16px;
	}
	h3 button:hover {
		color: var(--sy-accent);
		background: transparent;
	}
	.steps {
		margin-top: 5px;
		gap: 7px;
	}
	progress {
		width: 65px;
		height: 6px;
		border-radius: 5px;
		overflow: hidden;
		accent-color: var(--sy-success);
		background: var(--line);
	}
	progress::-webkit-progress-bar {
		background: var(--line);
	}
	progress::-webkit-progress-value {
		background: var(--sy-success);
	}
	.actions {
		gap: 4px;
		justify-content: flex-end;
	}
	.actions button {
		font-size: 13px;
		padding-inline: 7px;
		border: 1px solid var(--line);
	}
	.actions :global(svg) {
		width: 15px;
	}
	.empty {
		padding: 65px 20px;
		text-align: center;
		color: var(--sy-muted);
	}
	footer {
		border-top: 1px solid var(--line);
		justify-content: space-between;
		padding-block: 9px;
	}
	footer button {
		padding-left: 0;
	}
	p {
		padding: 8px 24px;
		overflow-wrap: anywhere;
		background: var(--tint);
		color: var(--sy-accent);
	}
	p[role="alert"] {
		color: var(--sy-error);
	}
	@media (max-width: 800px) {
		dialog {
			width: 100vw;
			height: 100dvh;
			border-radius: 0;
			border: none;
			padding-top: env(safe-area-inset-top);
			padding-bottom: env(safe-area-inset-bottom);
		}
		header,
		.controls,
		nav,
		footer,
		article {
			padding-inline: 16px;
		}
		header {
			padding-block: 12px;
		}
		.sync {
			display: none;
		}
		.controls {
			display: grid;
			grid-template-columns: minmax(0, 1fr) 42px;
			padding-block: 12px 2px;
			gap: 8px;
		}
		label {
			grid-column: 1/-1;
		}
		select {
			width: 100%;
		}
		input,
		dialog :global(select),
		dialog :global(textarea) {
			font-size: 16px;
		}
		nav {
			gap: 4px;
			justify-content: space-between;
			font-size: 13px;
		}
		nav button {
			gap: 3px;
			padding-inline: 0;
		}
		nav span {
			padding-inline: 4px;
		}
		dialog :global(button) {
			min-height: 42px;
		}
		article {
			grid-template-columns: minmax(0, 1fr);
			gap: 9px;
			padding-block: 15px;
		}
		.progress,
		.actions {
			display: flex;
			align-items: center;
			gap: 8px;
			justify-content: space-between;
		}
		.steps {
			margin: 0;
		}
		.actions button {
			flex: 1;
		}
		h3 button {
			min-height: 34px;
		}
		time {
			margin-left: auto;
		}
	}
	@media (max-width: 480px) {
		header {
			gap: 4px;
		}
		h2 {
			font-size: 16px;
		}
		header h2 :global(svg) {
			display: none;
		}
		header :global(button.primary),
		header button.worktab {
			padding-inline: 7px;
		}
		footer span {
			display: none;
		}
	}
	@media (max-width: 360px) {
		nav {
			font-size: 12px;
			overflow-x: auto;
		}
		.meta {
			gap: 4px;
		}
		.meta span,
		.meta code {
			display: none;
		}
		header {
			gap: 5px;
		}
		h2 {
			font-size: 17px;
		}
	}
</style>
