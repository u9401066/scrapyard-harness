<!-- SPDX-License-Identifier: Apache-2.0. Original Scrapyard multi-repository project editor. -->
<script module lang="ts">
	import type { ProjectStatus, WorkBoard, WorkRequest } from "@scrapyard/protocol";
	import { projectProviderLabel } from "@scrapyard/client/presentation";
	import Local from "~icons/lucide/server";
	import Github from "~icons/bi/github";
	import Gitlab from "~icons/lucide/gitlab";
	import Remote from "~icons/lucide/globe";
	const icons = { local: Local, github: Github, gitlab: Gitlab, other: Remote };
	const providers = ["local", "github", "gitlab", "other"] as const;
	export const sources = providers.map((id) => ({
		id,
		icon: icons[id],
		label: projectProviderLabel({ provider: id }),
	}));
	export type ProviderFilter = "all" | (typeof providers)[number];
	export type SourceTarget = Exclude<ProviderFilter, "other"> | "demo";
	function repositoryStatus(repo: ProjectStatus) {
		if (repo.error || !repo.head) return { label: "無法讀取", tone: "error" };
		if (repo.lastSync?.ok === false) return { label: "抓取失敗", tone: "error" };
		if (repo.dirty) return { label: "本機修改", tone: "attention" };
		if (!repo.upstream) return { label: repo.branch ? "未追蹤上游" : "分離 HEAD", tone: "muted" };
		if (!repo.remoteHead) return { label: "待抓取", tone: "muted" };
		if (repo.ahead && repo.behind) return { label: "分歧", tone: "attention" };
		if (repo.behind) return { label: "落後 " + repo.behind, tone: "attention" };
		if (repo.ahead) return { label: "領先 " + repo.ahead, tone: "active" };
		return { label: "已同步", tone: "success" };
	}
</script>

<script lang="ts">
	import { onMount, untrack } from "svelte";
	import Search from "~icons/lucide/search";
	import Branch from "~icons/lucide/git-branch";
	import Lock from "~icons/lucide/lock-keyhole";
	let {
		editing,
		repositories,
		used,
		stale,
		busy,
		added,
		filter = $bindable("all"),
		send,
		cancel,
		onprojects,
	}: {
		editing: "new" | WorkBoard["projects"][number];
		repositories: ProjectStatus[];
		used: Set<string>;
		stale: boolean;
		busy: boolean;
		added?: { id: string };
		filter: ProviderFilter;
		send: (request: WorkRequest) => Promise<void>;
		cancel: () => void;
		onprojects: (target?: SourceTarget) => void;
	} = $props();
	const initial = untrack(() => (editing === "new" ? undefined : editing));
	const draftId = initial?.id ?? crypto.randomUUID();
	const limit = 20;
	let input: HTMLInputElement;
	let name = $state(initial?.name ?? "");
	let selected = $state([...(initial?.repoIds ?? [])]);
	let search = $state("");
	let notice = $state("");
	let saving = $state(false);
	const locked = $derived(initial ? used : new Set<string>());
	const chosen = $derived(new Set(selected));
	const byId = $derived(new Map(repositories.map((repo) => [repo.repoId, repo])));
	const missing = $derived(selected.filter((id) => !byId.has(id)));
	const visible = $derived.by(() => {
		const term = search.trim().toLowerCase();
		return repositories.filter(
			(repo) =>
				(filter === "all" || (repo.provider ?? "local") === filter) &&
				[repo.repoId, repo.branch, repo.source, projectProviderLabel(repo)].some((s) =>
					s?.toLowerCase().includes(term)
				)
		);
	});
	const options = $derived(visible.filter((repo) => repo.head && !locked.has(repo.repoId)));
	const checked = $derived(options.filter((repo) => chosen.has(repo.repoId)).length);
	const all = $derived(options.length > 0 && checked === options.length);
	const full = $derived(selected.length >= limit);
	const needsMember = $derived([...locked].some((id) => !chosen.has(id)));
	const unchanged = $derived(
		initial &&
			initial.name === name.trim() &&
			initial.repoIds.length === selected.length &&
			initial.repoIds.every((repo) => chosen.has(repo))
	);
	const invalid = $derived(
		stale ||
			!name.trim() ||
			!selected.length ||
			needsMember ||
			unchanged ||
			selected.some((id) => !byId.get(id)?.head && !initial?.repoIds.includes(id))
	);
	export function focusName() {
		input?.focus({ preventScroll: true });
	}
	onMount(() => {
		if (matchMedia("(min-width: 801px)").matches) focusName();
	});
	function choose(id: string, include: boolean) {
		notice = "";
		if (!include) {
			if (!locked.has(id)) selected = selected.filter((value) => value !== id);
		} else if (!full && !chosen.has(id) && byId.get(id)?.head) {
			selected = [...selected, id];
		}
	}
	function toggleVisible(control: HTMLInputElement) {
		notice = "";
		const ids = new Set(options.map((repo) => repo.repoId));
		if (all) {
			selected = selected.filter((id) => !ids.has(id));
			return;
		}
		const next = new Set([...selected, ...ids]);
		if (next.size > limit) {
			control.checked = false;
			control.indeterminate = checked > 0;
			notice = "每個專案最多 20 個儲存庫，請縮小搜尋範圍再全選。";
		} else selected = [...next];
	}
	// A source confirmation belongs to one catalog refresh. Neither normal
	// reloads nor discoveries by another client should change this draft.
	let consumed = untrack(() => added);
	$effect(() => {
		if (!added || added === consumed) return;
		consumed = added;
		const { id } = added;
		untrack(() => {
			if (!byId.get(id)?.head) notice = id + " 目前沒有可讀取的版本，請重新整理。";
			else if (chosen.has(id)) notice = id + " 已在選取清單中。";
			else if (full) notice = "已加入 " + id + "。每個專案最多 20 個儲存庫，請先取消其他選取。";
			else {
				choose(id, true);
				notice = "已選取新加入的 " + id + "。";
			}
		});
	});
	async function save() {
		if (busy || invalid || saving) return;
		const values = { id: draftId, name: name.trim(), repoIds: [...selected] };
		saving = true;
		try {
			await send(
				initial
					? {
							action: "updateProject",
							...values,
							expected: { name: initial.name, repoIds: [...initial.repoIds] },
						}
					: { action: "project", ...values }
			);
		} finally {
			saving = false;
		}
	}
</script>

<div class="editor scrollbar-custom" inert={saving}>
	<label class="name"
		>專案名稱
		<input
			bind:this={input}
			bind:value={name}
			type="text"
			placeholder="例如 商店平台"
			maxlength="60"
		/>
	</label>
	<div class="selection">
		<h4>選擇儲存庫</h4>
		<span>已選 {selected.length} / {limit}</span>
	</div>
	<div class="filters">
		<label class="search"
			><Search /><input
				type="search"
				placeholder="搜尋儲存庫"
				aria-label="搜尋儲存庫"
				bind:value={search}
			/></label
		>
		<select aria-label="篩選儲存庫來源" bind:value={filter}>
			<option value="all">全部來源</option>
			{#each sources as source}<option value={source.id}>{source.label}</option>{/each}
		</select>
	</div>
	{#if locked.size}<p class="hint"><Lock />已有工作的儲存庫必須保留。</p>{/if}
	{#if stale}<p role="alert">其他人已更新專案。草稿仍保留，取消編輯後可查看最新資料。</p>{/if}
	{#if needsMember}<p role="alert">其他工作已使用取消選取的儲存庫，請將其勾回。</p>{/if}
	{#if notice}<p role="status">{notice}</p>{:else if full}<p role="status">
			已達每個專案 20 個儲存庫的上限。
		</p>{/if}
	{#each missing as id}
		<label class="missing"
			><input
				type="checkbox"
				aria-label={id}
				checked
				disabled={locked.has(id)}
				onchange={() => choose(id, false)}
			/>
			{id}（目前無法讀取）</label
		>
	{/each}
	{#if repositories.length}
		<div class="legend grid">
			<input
				type="checkbox"
				aria-label="全選搜尋結果"
				checked={all}
				indeterminate={!!checked && !all}
				disabled={!options.length || (full && !all)}
				onchange={(e) => toggleVisible(e.currentTarget)}
			/>
			<span>儲存庫名稱</span><span>分支</span><span>來源</span><span>狀態</span>
		</div>
		{#each visible as repo (repo.repoId)}
			{@const Icon = icons[repo.provider ?? "local"]}
			{@const status = repositoryStatus(repo)}
			{@const marked = chosen.has(repo.repoId)}
			{@const fixed = locked.has(repo.repoId)}
			<label class="repository grid" data-project-repo={repo.repoId} class:marked>
				<input
					type="checkbox"
					aria-label={repo.repoId}
					checked={marked}
					disabled={marked ? fixed : full || !repo.head}
					onchange={(e) => choose(repo.repoId, e.currentTarget.checked)}
				/>
				<span class="repo">
					<Icon /><span
						><strong>{repo.repoId}</strong>
						{#if repo.source && repo.source !== repo.repoId}<small>{repo.source}</small>{/if}
						<span class="compact"
							><Branch />{repo.branch ?? "HEAD"} · {projectProviderLabel(repo)}</span
						></span
					>
					{#if fixed}<Lock aria-label="已有工作，無法移除" />{/if}
				</span>
				<span class="branch"><Branch /><code>{repo.branch ?? "HEAD"}</code></span>
				<span class="origin"><Icon />{projectProviderLabel(repo)}</span>
				<span class="sy-state" data-tone={status.tone} title="依上次抓取的版本計算"
					>{status.label}</span
				>
			</label>
		{:else}
			<div class="empty">
				沒有符合條件的儲存庫。<button
					onclick={() => {
						filter = "all";
						search = "";
					}}>清除篩選</button
				>
			</div>
		{/each}
	{:else}
		<div class="empty">
			請先加入儲存庫，或用範例試建專案。
			<button disabled={busy} onclick={() => onprojects("demo")}>使用範例儲存庫</button>
		</div>
	{/if}
</div>
<footer>
	<span>已選 {selected.length} 個<span class="wide">儲存庫</span></span>
	<button class="cancel" disabled={busy} onclick={cancel}>取消</button>
	<button class="primary" disabled={busy || invalid} onclick={save}
		>{initial ? "儲存變更" : "建立專案"}</button
	>
</footer>

<style>
	:global(.dark) .editor {
		color-scheme: dark;
	}
	.editor {
		flex: 1;
		min-height: 0;
		overflow: auto;
		overscroll-behavior: contain;
		scrollbar-gutter: stable;
		padding: 0.25rem var(--pad) 1rem;
	}
	.name {
		display: grid;
		gap: 0.55rem;
		font-weight: 600;
		font-size: 0.98rem;
	}
	.name input,
	.search,
	.filters select {
		min-width: 0;
		width: 100%;
		background: transparent;
		color: var(--sy-text);
		font-weight: 400;
		border: 1px solid var(--sy-border);
		border-radius: 0.45rem;
		min-height: 2.65rem;
		padding: 0.5rem 0.85rem;
	}
	.name input:focus-visible,
	.search:focus-within {
		border-color: var(--sy-accent);
		outline: 1px solid var(--sy-accent);
		outline-offset: 0;
	}
	.search input:focus-visible {
		outline: none;
	}
	.search input {
		width: 100%;
		min-width: 0;
		color: var(--sy-text);
	}
	.selection,
	.search,
	.repo,
	.branch,
	.origin,
	.hint,
	footer,
	.missing {
		display: flex;
		align-items: center;
		gap: 0.55rem;
	}
	.selection {
		justify-content: space-between;
		margin: 1.6rem 0 0.7rem;
	}
	h4 {
		font-size: 1.1rem;
		font-weight: 650;
	}
	.selection span,
	.search,
	.hint,
	small,
	.legend,
	.compact {
		color: var(--sy-muted);
	}
	.filters {
		display: grid;
		grid-template-columns: 1fr minmax(9rem, 28%);
		gap: 1rem;
		margin-bottom: 0.85rem;
	}
	.hint,
	.missing,
	[role="status"],
	[role="alert"] {
		font-size: 0.855rem;
		margin: 0.55rem 0;
	}
	[role="status"],
	.empty button {
		color: var(--sy-accent);
	}
	[role="alert"] {
		color: var(--sy-error);
	}
	.grid {
		display: grid;
		grid-template-columns: 1.2rem minmax(0, 1.5fr) minmax(0, 1.1fr) minmax(5.6rem, 0.85fr) minmax(
				6.3rem,
				0.75fr
			);
		align-items: center;
		gap: 0.75rem;
		padding: 0.75rem 0.9rem;
		border-bottom: 1px solid var(--line);
	}
	.legend {
		font-size: 0.86rem;
		padding-block: 0.68rem;
	}
	.repository {
		min-height: 3.48rem;
		cursor: pointer;
	}
	.repository:hover,
	.marked {
		background: var(--tint);
	}
	.marked {
		background: color-mix(in srgb, var(--sy-accent) 14%, transparent);
	}
	.repo strong {
		display: block;
		font-weight: 600;
	}
	.repo small {
		font-size: 0.77rem;
	}
	.repo :global(svg),
	.origin :global(svg) {
		width: 1.1rem;
		height: 1.1rem;
	}
	.branch code {
		font-size: 0.79rem;
	}
	.branch :global(svg) {
		color: var(--sy-muted);
	}
	.compact {
		display: none;
	}
	.sy-state {
		font-size: 0.855rem;
		line-height: 1.35;
	}
	input[type="checkbox"] {
		width: 1.08rem;
		height: 1.08rem;
		flex: none;
		accent-color: var(--sy-accent);
		cursor: pointer;
	}
	.repository:has(input:disabled),
	input:disabled {
		cursor: default;
	}
	.repository:has(input:disabled:not(:checked)) {
		opacity: 0.65;
	}
	.empty {
		text-align: center;
		padding: 1rem;
		color: var(--sy-muted);
	}
	footer {
		flex: none;
		padding: 1rem var(--pad);
		border-top: 1px solid var(--line);
		gap: 0.75rem;
	}
	footer > span {
		margin-right: auto;
	}
	footer button {
		padding-inline: 1.1rem;
		min-height: 2.6rem;
	}
	footer button.primary,
	footer button.cancel {
		padding-inline: 1.2rem;
		min-height: 2.65rem;
	}
	.cancel {
		border: 1px solid var(--sy-border);
	}
	@media (max-width: 940px) {
		.grid {
			grid-template-columns: 1.2rem minmax(0, 1fr) auto;
			gap: 0.65rem;
			padding: 0.75rem 0.45rem;
		}
		.branch,
		.origin,
		.legend span:nth-last-child(2),
		.legend span:nth-last-child(3) {
			display: none;
		}
		.compact {
			display: flex;
			align-items: center;
			gap: 0.3rem;
			font-size: 0.8rem;
		}
		.compact :global(svg) {
			width: 0.85rem;
			height: 0.85rem;
		}
		.repo {
			gap: 0.65rem;
		}
		.repo > span {
			border-left: 1px solid var(--line);
			padding-left: 0.7rem;
		}
		.sy-state {
			font-size: 0.81rem;
		}
	}
	@media (max-width: 800px) {
		.name input,
		.search input,
		.filters select {
			font-size: 1rem;
		}
		.editor {
			scrollbar-gutter: auto;
		}
	}
	@media (max-width: 560px) {
		.selection {
			margin-top: 1.1rem;
		}
		.selection span,
		.legend,
		.wide {
			display: none;
		}
		.filters {
			grid-template-columns: minmax(0, 1fr) 7rem;
			gap: 0.55rem;
		}
		.search,
		.filters select {
			padding-inline: 0.55rem;
		}
		.repository {
			border-top: 1px solid var(--line);
			border-bottom: 0;
			min-height: 3.9rem;
		}
		.repository:last-child {
			border-bottom: 1px solid var(--line);
		}
		.repo {
			gap: 0.5rem;
		}
		.repo > span {
			padding-left: 0.55rem;
		}
		.repo small {
			display: none;
		}
		footer {
			gap: 0.55rem;
			padding-block: 0.85rem;
		}
	}
	@media (max-width: 365px) {
		.repo > :global(svg:first-child) {
			display: none;
		}
		.repo > span {
			padding: 0;
			border: 0;
		}
		.grid {
			gap: 0.35rem;
			padding-inline: 0.2rem;
		}
		.search :global(svg) {
			display: none;
		}
		footer button.primary,
		footer button.cancel {
			padding-inline: 0.8rem;
		}
	}
</style>
