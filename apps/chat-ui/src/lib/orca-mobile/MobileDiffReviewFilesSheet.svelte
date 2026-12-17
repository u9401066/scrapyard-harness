<!-- Orca MobileDiffReviewFilesSheet adapted for Harness checkpoints. Copyright (c) 2026 Lovecast Inc. MIT, see LICENSE. -->
<script lang="ts">
	import ChevronDown from "~icons/lucide/chevron-down";
	import Search from "~icons/lucide/search";
	import Check from "~icons/lucide/check";
	import Folder from "~icons/lucide/folder";
	import File from "~icons/lucide/file-code-2";
	import BottomDrawer from "./BottomDrawer.svelte";
	import {
		buildSourceControlTree,
		compactSourceControlTree,
		flattenSourceControlTree,
	} from "./source-control-tree";
	import { includesComposedSearchText, toComposedSearchQuery } from "./quick-open-path-search";

	let {
		files,
		current,
		inset,
		onselect,
		onclose,
	}: {
		files: string[];
		current: string;
		inset: number;
		onselect: (path: string) => void;
		onclose: () => void;
	} = $props();
	let query = $state("");
	let collapsed = $state<ReadonlySet<string>>(new Set());
	const composedQuery = $derived(toComposedSearchQuery(query.trim()));
	const tree = $derived.by(() => {
		const entries = files
			.map((path, index) => ({ path, index }))
			.filter(
				(item) =>
					!composedQuery.lower || includesComposedSearchText(item.path.toLowerCase(), composedQuery)
			);
		return compactSourceControlTree(
			buildSourceControlTree("files", entries, (a, b) => a.index - b.index)
		);
	});
	const rows = $derived(
		flattenSourceControlTree(tree, composedQuery.lower ? new Set() : collapsed)
	);
	function toggleFolder(key: string) {
		const next = new Set(collapsed);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		collapsed = next;
	}
</script>

<BottomDrawer title="變更檔案" subtitle={`共 ${files.length} 個檔案`} {inset} {onclose}>
	<label class="search"
		><Search /><input
			type="search"
			placeholder="搜尋檔名或路徑"
			aria-label="搜尋檔名或路徑"
			bind:value={query}
		/></label
	>
	<div class="files">
		{#each rows as row (row.key)}
			{#if row.type === "directory"}
				<button
					type="button"
					class="folder"
					style:--depth={row.depth}
					aria-expanded={!!composedQuery.lower || !collapsed.has(row.key)}
					disabled={!!composedQuery.lower}
					onclick={() => toggleFolder(row.key)}
				>
					<ChevronDown /><Folder /><span>{row.name}</span><small>{row.fileCount}</small>
				</button>
			{:else}
				<button
					type="button"
					class="file"
					style:--depth={row.depth}
					aria-label={row.entry.path}
					aria-current={row.entry.path === current ? "true" : undefined}
					onclick={() => onselect(row.entry.path)}
				>
					<File /><span>{row.name}</span>{#if row.entry.path === current}<Check />{/if}
				</button>
			{/if}
		{:else}
			<p>沒有符合的檔案</p>
		{/each}
	</div>
</BottomDrawer>

<style>
	.search {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 12px;
		border-radius: 12px;
		margin-bottom: 10px;
		background: color-mix(in srgb, var(--sy-muted) 9%, transparent);
		color: var(--sy-muted);
	}
	.search:focus-within {
		outline: 2px solid var(--sy-accent);
		outline-offset: -2px;
	}
	input {
		min-width: 0;
		flex: 1;
		outline: 0;
		font-size: 16px;
		color: var(--sy-text);
	}
	.files {
		overflow: auto;
		overscroll-behavior: contain;
		min-height: 0;
		height: min(48dvh, 420px);
	}
	button {
		width: 100%;
		min-height: 46px;
		display: flex;
		align-items: center;
		gap: 9px;
		text-align: left;
		font-size: 0.875rem;
		padding: 8px 8px 8px calc(6px + min(20%, var(--depth) * 16px));
		border-radius: 10px;
	}
	button span {
		flex: 1;
		overflow-wrap: anywhere;
	}
	button[aria-current="true"] {
		font-weight: 600;
		color: var(--sy-accent);
		background: color-mix(in srgb, var(--sy-accent) 10%, transparent);
	}
	.folder {
		font-weight: 600;
	}
	.folder :global(svg:first-child) {
		width: 14px;
	}
	.folder[aria-expanded="false"] :global(svg:first-child) {
		transform: rotate(-90deg);
	}
	.file :global(svg:first-child) {
		margin-left: 23px;
	}
	.files :global(svg),
	.search :global(svg) {
		width: 18px;
		height: 18px;
		flex: none;
	}
	small,
	p {
		color: var(--sy-muted);
	}
	p {
		text-align: center;
		padding: 1.5rem;
	}
</style>
