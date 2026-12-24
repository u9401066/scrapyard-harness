<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import { onMount } from "svelte";
	import { conversationHeading, workflowState } from "@scrapyard/client/presentation";
	import {
		ideFleetSchema,
		type IdeFleet,
		type IdeNode,
		type WorkspaceSession,
	} from "@scrapyard/protocol";
	import Network from "~icons/lucide/network";
	import Refresh from "~icons/lucide/refresh-cw";
	import Close from "~icons/lucide/x";
	import Arrow from "~icons/lucide/arrow-right";
	import Search from "~icons/lucide/search";
	import NodeList from "./ScrapyardNodeList.svelte";
	import { toolNames } from "./ScrapyardNodeTarget.svelte";

	let {
		sessions,
		sid,
		load,
		onvisit,
		onclose,
	}: {
		sessions: WorkspaceSession[];
		sid: string;
		load: (signal: AbortSignal) => Promise<unknown>;
		onvisit: (id: string) => Promise<void>;
		onclose: () => void;
	} = $props();
	let dialog: HTMLDialogElement;
	let fleet = $state.raw<IdeFleet>();
	let failed = $state(false);
	let loading = $state(false);
	let visiting = $state(false);
	let visitFailed = $state(false);
	let search = $state("");
	let filter = $state("all");
	let active: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout>;

	function pause() {
		clearTimeout(timer);
		active?.abort();
		active = undefined;
		loading = false;
		fleet = undefined;
	}
	async function refresh() {
		if (active || !dialog.open || document.hidden) return;
		clearTimeout(timer);
		const request = new AbortController();
		active = request;
		const timeout = setTimeout(() => request.abort(), 10000);
		loading = true;
		try {
			const data = await load(request.signal);
			if (active !== request) return;
			request.signal.throwIfAborted();
			fleet = ideFleetSchema.parse(data);
			failed = false;
		} catch {
			if (active === request) {
				fleet = undefined;
				failed = true;
			}
		} finally {
			clearTimeout(timeout);
			if (active === request) {
				active = undefined;
				loading = false;
				timer = setTimeout(refresh, 15000);
			}
		}
	}
	onMount(() => {
		dialog.showModal();
		void refresh();
		const visibility = () => (document.hidden ? pause() : void refresh());
		const offline = () => {
			pause();
			failed = true;
		};
		document.addEventListener("visibilitychange", visibility);
		window.addEventListener("offline", offline);
		window.addEventListener("online", refresh);
		return () => {
			pause();
			document.removeEventListener("visibilitychange", visibility);
			window.removeEventListener("offline", offline);
			window.removeEventListener("online", refresh);
		};
	});

	const catalog = $derived(new Map(sessions.map((item) => [item.id, item])));
	const rows = $derived(
		(fleet?.sessions ?? []).flatMap(({ sessionId, presence }) => {
			const item = catalog.get(sessionId);
			if (!item) return [];
			const title = conversationHeading(
				item.title || item.plan?.objective || item.repoId || "新對話"
			);
			const status = workflowState(item.status || "IDLE");
			return [{ item, title, status, presence, nodes: presence.pool ?? [] }];
		})
	);
	const busy = $derived(
		rows.reduce((n, row) => n + row.nodes.filter((node) => node.active).length, 0)
	);
	const bound = $derived(
		rows.reduce((n, row) => n + (row.nodes.length || Number(!!row.presence.node)), 0)
	);
	const terms = $derived(search.toLowerCase().trim().split(/\s+/).filter(Boolean));
	function matches(text: string) {
		const value = text.toLowerCase();
		return terms.every((term) => value.includes(term));
	}
	function includes(node: IdeNode) {
		if (filter === "busy") return !!node.active;
		if (filter === "idle") return !node.active && node.last?.outcome !== "unknown";
		if (filter === "attention") return !!node.last && node.last.outcome !== "succeeded";
		if (filter === "remote" || filter === "local") return node.location === filter;
		return filter !== "watch";
	}
	const visible = $derived(
		rows.flatMap((row) => {
			const { item, presence, nodes } = row;
			const text = [row.title, item.repoId, row.status.label].join(" ");
			if (!nodes.length) {
				const scope =
					presence.node === "local" ? "本機" : presence.node === "remote" ? "遠端" : "僅檢視對話";
				const allowed = filter === "all" || filter === (presence.node ?? "watch");
				return allowed && matches(text + " " + scope) ? [{ ...row, keys: new Set<string>() }] : [];
			}
			const keys = new Set(
				nodes
					.filter(
						(node) =>
							includes(node) &&
							matches(
								[
									text,
									node.key.slice(0, 6),
									node.location === "local" ? "本機" : "遠端",
									...node.languages,
									...node.tools,
									...node.tools.map((tool) => toolNames[tool]),
								].join(" ")
							)
					)
					.map((node) => node.key)
			);
			return keys.size ? [{ ...row, keys }] : [];
		})
	);
	async function visit(id: string) {
		if (visiting || !visible.some(({ item }) => item.id === id)) return;
		visiting = true;
		visitFailed = false;
		try {
			await onvisit(id);
			dialog.close();
		} catch {
			visitFailed = true;
		} finally {
			visiting = false;
		}
	}
</script>

<dialog
	bind:this={dialog}
	data-sy-shell
	aria-label="IDE 節點中心"
	{onclose}
	oncancel={(event) => {
		if (visiting) event.preventDefault();
	}}
>
	<header>
		<h2><Network />IDE 節點中心</h2>
		<button
			type="button"
			aria-label="重新整理節點"
			title="重新整理節點"
			disabled={loading || visiting}
			onclick={refresh}><Refresh /></button
		>
		<button
			type="button"
			aria-label="關閉節點中心"
			title="關閉節點中心"
			disabled={visiting}
			onclick={() => dialog.close()}><Close /></button
		>
	</header>
	<div class="filters">
		<label>
			<Search />
			<input
				type="search"
				aria-label="搜尋對話、儲存庫、語言或工具"
				placeholder="搜尋對話或節點"
				bind:value={search}
			/>
		</label>
		<select aria-label="節點狀態" bind:value={filter}>
			<option value="all">全部狀態</option>
			<option value="idle">閒置</option>
			<option value="busy">忙碌</option>
			<option value="attention">失敗或待確認</option>
			<option value="local">本機</option>
			<option value="remote">遠端</option>
			<option value="watch">僅檢視對話</option>
		</select>
	</div>
	{#if visitFailed}<p role="alert">無法切換對話，請確認目前的操作已結束再試。</p>{/if}
	{#if fleet}
		<p class="summary" role="status">
			{rows.length} 個對話 · {bound} 個工作樹節點 · {busy} 個忙碌
			<span>{loading ? "更新中…" : "每 15 秒更新"}</span>
		</p>
		<div class="results">
			{#each visible as row (row.item.id)}
				<article>
					<div class="heading">
						<div>
							<h3>{row.title}</h3>
							<div class="meta">
								{#if row.item.id === sid}<b>目前對話</b>{/if}
								{#if row.item.archived}<span>已封存</span>{/if}
								{#if row.item.repoId}<span>{row.item.repoId}</span>{/if}
								<span class="sy-state" data-tone={row.status.tone}>{row.status.label}</span>
								<span>{row.presence.viewers} 個連線</span>
							</div>
						</div>
						<button
							type="button"
							class="open"
							aria-label={"開啟對話 · " + row.title}
							disabled={visiting}
							onclick={() => visit(row.item.id)}>開啟對話<Arrow /></button
						>
					</div>
					{#if row.nodes.length}
						<NodeList nodes={row.nodes} visible={row.keys} />
					{:else if row.presence.node}
						<p>
							{row.presence.node === "local" ? "本機" : "遠端"}工作樹已連接。這個 IDE
							未提供工具清單。
						</p>
					{:else}
						<p>僅檢視對話，尚未連接工作樹。</p>
					{/if}
				</article>
			{:else}
				<p class="empty">
					{rows.length
						? "找不到符合條件的節點或對話。"
						: "目前沒有 IDE 連線。請在 VS Code 開啟對話或連接工作樹。"}
				</p>
			{/each}
		</div>
	{:else if failed}
		<p role="alert">無法更新 IDE 節點，已清除上次資料。請重新整理或等候重試。</p>
	{:else}
		<p role="status">正在讀取 IDE 節點…</p>
	{/if}
</dialog>

<style>
	dialog {
		width: min(860px, 95vw);
		height: min(720px, 88dvh);
		max-width: none;
		max-height: none;
		padding: 0;
		margin: auto;
		color: var(--sy-text);
		background: var(--sy-canvas);
		overflow: hidden;
		font-size: 14px;
		border: 1px solid var(--sy-border);
		border-radius: 18px;
	}
	dialog[open] {
		display: flex;
		flex-direction: column;
	}
	dialog::backdrop {
		background: #06101280;
	}
	header,
	h2,
	.heading,
	.meta,
	.summary,
	label,
	button {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	header {
		padding: 12px 18px;
		border-bottom: 1px solid var(--sy-border);
	}
	h2 {
		font-size: 18px;
		font-weight: 650;
		margin-right: auto;
	}
	button {
		background: none;
		border: 0;
		color: inherit;
		justify-content: center;
		min-width: 38px;
		min-height: 40px;
		border-radius: 8px;
		cursor: pointer;
	}
	button:hover {
		background: color-mix(in srgb, var(--sy-accent) 10%, transparent);
	}
	button:disabled {
		opacity: 0.55;
		cursor: wait;
	}
	h2 :global(svg),
	.open,
	b {
		color: var(--sy-accent);
	}
	header :global(svg) {
		width: 19px;
		height: 19px;
	}
	.filters {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(100px, auto);
		gap: 10px;
		padding: 16px 22px 0;
	}
	label,
	select {
		min-width: 0;
		min-height: 42px;
		border: 1px solid var(--sy-border);
		border-radius: 9px;
		padding-inline: 10px;
		background: var(--sy-canvas);
		color: inherit;
	}
	label:focus-within {
		outline: 2px solid var(--sy-accent);
	}
	input {
		background: transparent;
		width: 100%;
		min-width: 0;
		border: 0;
		padding: 0;
	}
	label :global(svg) {
		flex: none;
		color: var(--sy-muted);
	}
	.summary {
		flex-wrap: wrap;
		font-size: 13px;
		font-variant-numeric: tabular-nums;
	}
	.summary span {
		margin-left: auto;
	}
	p {
		color: var(--sy-muted);
		margin: 0;
	}
	dialog > p {
		padding: 12px 22px;
	}
	.results {
		padding: 0 22px 16px;
		min-height: 0;
		overflow: auto;
		overscroll-behavior: contain;
	}
	article {
		padding-block: 15px;
		border-top: 1px solid var(--sy-border);
		font-size: 13px;
	}
	.heading {
		justify-content: space-between;
		margin-bottom: 10px;
	}
	.heading > div {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	h3 {
		font-weight: 650;
		font-size: 16px;
		margin-bottom: 4px;
	}
	.meta {
		flex-wrap: wrap;
		gap: 4px 10px;
		color: var(--sy-muted);
	}
	.open {
		flex: none;
		padding: 0 8px;
		font-weight: 550;
	}
	[role="alert"] {
		color: var(--sy-error);
	}
	.empty {
		text-align: center;
		padding: 32px 0;
	}
	@media (max-width: 520px) {
		dialog {
			width: 100vw;
			height: 100dvh;
			border: none;
			border-radius: 0;
		}
		header {
			padding: max(10px, env(safe-area-inset-top)) 12px 8px;
		}
		.filters {
			padding: 12px 12px 0;
			gap: 6px;
			grid-template-columns: minmax(0, 1fr) 108px;
		}
		select {
			padding-inline: 4px;
			font-size: 13px;
		}
		input {
			font-size: 16px;
		}
		.summary {
			font-size: 12px;
			gap: 3px;
		}
		dialog > p {
			padding: 10px 12px;
		}
		.results {
			padding: 0 12px max(16px, env(safe-area-inset-bottom));
		}
		.open {
			padding: 0 4px;
			gap: 4px;
		}
	}
</style>
