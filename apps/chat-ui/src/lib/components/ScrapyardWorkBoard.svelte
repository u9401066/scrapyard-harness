<!-- Scrapyard longitudinal work across independent repositories. Apache-2.0. -->
<script lang="ts">
	import { onMount } from "svelte";
	import type { WorkBoard, WorkRequest, WorkspaceTask, ProjectCatalog } from "@scrapyard/protocol";
	import { workflowState } from "@scrapyard/client/presentation";
	import WorkAgent from "./WorkAgent.svelte";
	import WorkGitHub from "./WorkGitHub.svelte";
	import WorkEnvironment from "./WorkEnvironment.svelte";
	import Folder from "~icons/lucide/folder-kanban";
	import Branch from "~icons/lucide/git-branch";
	import Refresh from "~icons/lucide/refresh-cw";
	let {
		api,
		visit,
		tasks,
		busy = $bindable(false),
		refresh,
	}: {
		api: <T>(path: string, body?: object) => Promise<T>;
		visit: (id: string, view: "chat" | "board" | "changes") => Promise<void>;
		tasks: WorkspaceTask[];
		busy: boolean;
		refresh: () => Promise<void>;
	} = $props();
	let data = $state<WorkBoard>(),
		catalog = $state<ProjectCatalog>(),
		error = $state(""),
		name = $state(""),
		projectId = $state(""),
		objective = $state(""),
		acceptance = $state(""),
		editing = $state(false),
		adding = $state(false),
		lead = $state(""),
		notes = $state<Record<string, string>>({}),
		refs = $state<string[]>([]),
		selected = $state<string[]>([]);
	const writable = $derived(selected.filter((id) => !refs.includes(id)));
	let draftId = crypto.randomUUID();
	let project = $derived(data?.projects.find((p) => p.id === projectId));
	let items = $derived(data?.items.filter((w) => w.projectId === projectId) ?? []);
	function reset() {
		editing = false;
		adding = false;
		objective = acceptance = name = "";
		selected = [];
		refs = [];
		lead = "";
		draftId = crypto.randomUUID();
	}
	function head(repoId: string) {
		return catalog?.projects.find((p) => p.repoId === repoId)?.head;
	}
	async function send(request: WorkRequest) {
		if (busy) return;
		busy = true;
		error = "";
		try {
			if (request.action === "read") catalog = await api<ProjectCatalog>("workspace/projects");
			data = await api<WorkBoard>("workspace/projects/work", request);
			if (request.action === "project") projectId = request.id;
			if (!data.projects.some((p) => p.id === projectId)) projectId = data.projects[0]?.id ?? "";
			if (request.action === "project" || request.action === "create") reset();
			if (!projectId) editing = true;
			if (request.action === "start" || request.action === "read") await refresh();
		} catch (e) {
			error = String(e);
		} finally {
			busy = false;
		}
	}
	onMount(() => void send({ action: "read" }));
</script>

<section class="portfolio">
	<div class="toolbar">
		<Folder />
		<select
			aria-label="目前專案"
			bind:value={projectId}
			disabled={busy || adding || editing}
			onchange={reset}
			>{#each data?.projects ?? [] as p}<option value={p.id}>{p.name}</option>{:else}<option
					value="">建立第一個專案</option
				>{/each}</select
		>
		<button
			disabled={busy || editing || adding}
			onclick={() => {
				reset();
				editing = true;
			}}>新增專案</button
		>
		<button aria-label="重新讀取專案工作" disabled={busy} onclick={() => send({ action: "read" })}
			><Refresh /></button
		>
	</div>
	{#if error}<p role="alert">{error}</p>{/if}
	{#if editing || adding}
		<fieldset disabled={busy}>
			{#if editing}<label
					>專案名稱<input placeholder="例如 商店平台" bind:value={name} maxlength="60" /></label
				>
			{:else}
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
			{/if}
			<b>{editing ? "選擇專案包含的儲存庫" : "選擇本次參與的儲存庫"}</b>
			{#each (editing ? catalog?.projects.map((p) => p.repoId) : project?.repoIds) ?? [] as repo}
				<label class="member"
					><input
						type="checkbox"
						value={repo}
						bind:group={selected}
						disabled={!head(repo) || (selected.length >= 20 && !selected.includes(repo))}
					/><span>{repo}</span><code>{head(repo)?.slice(0, 8) ?? "無版本"}</code></label
				>
				{#if !editing && selected.includes(repo)}<label class="role"
						><input
							type="checkbox"
							aria-label={repo + " 僅供比對"}
							bind:group={refs}
							value={repo}
						/> 僅供比對，不執行</label
					>{/if}
			{:else}<small>請先在專案管理加入儲存庫。</small>{/each}
			{#if adding && writable.length > 1}<label
					>交付順序<select aria-label="交付順序" bind:value={lead}
						><option value="">各庫獨立規劃</option>{#each writable as repo}<option value={repo}
								>{repo} 先交付</option
							>{/each}</select
					></label
				>{/if}
			<small>儲存時不呼叫模型。每個儲存庫都需分別送出規劃和核准。</small>
			<div class="row">
				<button
					class="primary"
					disabled={!selected.length ||
						selected.some((id) => !head(id)) ||
						(editing
							? !name.trim()
							: !objective.trim() || !acceptance.trim() || selected.every((s) => refs.includes(s)))}
					onclick={() =>
						send(
							editing
								? { action: "project", name, id: draftId, repoIds: selected }
								: {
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
									}
						)}>{editing ? "建立專案" : "儲存工作"}</button
				>
				{#if project}<button onclick={reset}>取消</button>{/if}
			</div>
		</fieldset>
	{:else if project}
		<div class="row">
			<small>{project.repoIds.length} 個儲存庫 · {items.length} 項工作</small><button
				disabled={busy}
				class="primary"
				onclick={() => {
					adding = true;
					selected = project?.repoIds.filter((id) => head(id)) ?? [];
				}}>新增工作項目</button
			>
		</div>
		{#each items as item (item.id)}
			{@const first = item.members.find((m) => m.repoId === item.leadRepoId)}
			<article>
				<h3>{item.objective}</h3>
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
						{#if head(member.repoId) !== member.sha}<small>來源已變動或無法讀取</small>{/if}
						{#if member.referenceOnly}<small>僅供比對</small>{:else if member.sessionId}
							{#if task}<small
									>{workflowState(task.state).label} · {task.done}/{task.total} 步</small
								>{/if}
							<button disabled={busy} onclick={() => visit(member.sessionId!, "chat")}
								>開啟對話</button
							>
							<button disabled={busy} onclick={() => visit(member.sessionId!, "board")}>流程</button
							>
							<button disabled={busy} onclick={() => visit(member.sessionId!, "changes")}
								>差異</button
							>
						{:else}<button
								disabled={busy ||
									head(member.repoId) !== member.sha ||
									!!(first && first.repoId !== member.repoId && !first.review?.note)}
								onclick={() =>
									send({ action: "start", id: item.id, repoId: member.repoId, approved: true })}
								>送出規劃</button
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
						{#if !member.referenceOnly}<WorkEnvironment id={item.id} {member} {busy} {send} />{/if}
					</div>
				{/each}
				{#if item.accepted}<b>已人工驗收</b>{:else if item.revision}<button
						class="primary"
						disabled={busy}
						onclick={() =>
							send({ action: "accept", id: item.id, revision: item.revision!, approved: true })}
						>確認整體驗收</button
					>{/if}
			</article>
		{:else}<p>新增一項工作，記錄共同目標、驗收條件與儲存庫版本。</p>{/each}
	{:else if busy}<p>正在取得工作資料…</p>{/if}
</section>

<style>
	.delivery {
		flex-basis: 100%;
	}
	.portfolio {
		overflow: auto;
		flex: 1;
		padding: 20px 24px;
		overflow-wrap: anywhere;
	}
	.toolbar,
	.row,
	.member {
		display: flex;
		gap: 10px;
		align-items: center;
		flex-wrap: wrap;
	}
	.toolbar {
		margin-bottom: 22px;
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
	@media (max-width: 560px) {
		.portfolio {
			padding: 12px;
		}
		.member {
			gap: 6px;
		}
		.member small {
			flex-basis: 100%;
		}
		.toolbar {
			gap: 4px;
		}
		fieldset,
		article {
			padding: 12px;
		}
	}
</style>
