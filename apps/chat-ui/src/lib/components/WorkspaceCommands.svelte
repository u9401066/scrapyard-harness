<!-- Keyboard and touch access to existing workspace destinations. Apache-2.0. -->
<script module lang="ts">
	import Search from "~icons/lucide/search";
	export type WorkspaceCommand = {
		id: string;
		label: string;
		group: string;
		icon: typeof Search;
		keywords?: string;
		run: () => void;
	};
</script>

<script lang="ts">
	import { onMount, tick } from "svelte";
	import Enter from "~icons/lucide/corner-down-left";
	import Close from "~icons/lucide/x";
	let { commands, dismiss }: { commands: WorkspaceCommand[]; dismiss: () => void } = $props();
	let dialog: HTMLDialogElement;
	let search: HTMLInputElement;
	let query = $state(""),
		index = $state(0);
	const uid = $props.id();
	const words = $derived(query.trim().toLowerCase().split(/\s+/));
	const choices = $derived(
		commands.filter((c) =>
			words.every((word) =>
				[c.label, c.group, c.keywords, c.id].join(" ").toLowerCase().includes(word)
			)
		)
	);
	const cursor = $derived(Math.min(index, choices.length - 1));
	onMount(() => {
		dialog.showModal();
		search.focus({ preventScroll: true });
		return () => dialog.close();
	});
	function choose(entry?: WorkspaceCommand) {
		if (!entry) return;
		dialog.close();
		dismiss();
		entry.run();
	}
	function keys(event: KeyboardEvent) {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === "Enter") {
			event.preventDefault();
			choose(choices[cursor]);
		} else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && choices.length) {
			event.preventDefault();
			index = (cursor + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
			void tick().then(() =>
				document.getElementById(uid + "-" + cursor)?.scrollIntoView({ block: "nearest" })
			);
		}
	}
</script>

<dialog data-sy-shell bind:this={dialog} aria-label="快速操作" onclose={dismiss} closedby="any">
	<div class="picker">
		<div class="search">
			<Search />
			<input
				bind:this={search}
				role="combobox"
				aria-expanded="true"
				aria-controls={uid}
				aria-activedescendant={cursor < 0 ? undefined : uid + "-" + cursor}
				aria-label="搜尋快速操作"
				placeholder="搜尋工具、設定或流程節點…"
				autocomplete="off"
				spellcheck="false"
				bind:value={query}
				oninput={() => (index = 0)}
				onkeydown={keys}
			/>
			<button aria-label="關閉快速操作" onclick={dismiss}><Close /></button>
		</div>
		<div id={uid} class="list scrollbar-custom" role="listbox" aria-label="可用操作">
			{#each choices as item, i (item.id)}
				{#if i === 0 || choices[i - 1]?.group !== item.group}<p role="presentation">
						{item.group}
					</p>{/if}
				<button
					id={uid + "-" + i}
					role="option"
					aria-selected={i === cursor}
					tabindex="-1"
					onclick={() => choose(item)}
					onpointermove={(e) => {
						if (e.pointerType === "mouse") index = i;
					}}
				>
					<item.icon /><span>{item.label}</span>{#if i === cursor}<Enter />{/if}
				</button>
			{:else}
				<div class="empty">找不到符合的操作</div>
			{/each}
		</div>
		<div class="legend">
			<span>{choices.length} 項操作</span><span>↑ ↓ 選擇　Enter 開啟　Esc 關閉</span>
		</div>
	</div>
</dialog>

<style>
	dialog {
		--line: color-mix(in srgb, var(--sy-border) 60%, transparent);
		--active: color-mix(in srgb, var(--sy-accent) 11%, var(--sy-canvas));
		margin: clamp(1rem, 12dvh, 7rem) auto auto;
		width: min(35rem, calc(100vw - 1.5rem));
		padding: 0;
		border: 1px solid var(--line);
		border-radius: 16px;
		background: var(--sy-canvas);
		color: var(--sy-text);
		box-shadow: 0 24px 80px #001b1733;
		overflow: hidden;
	}
	dialog::backdrop {
		background: rgba(9, 23, 20, 0.34);
	}
	.picker {
		display: flex;
		flex-direction: column;
		max-height: min(68dvh, 36rem);
	}
	.search,
	.legend,
	button {
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.search,
	.legend {
		padding: 12px 18px;
		border-bottom: 1px solid var(--line);
		flex: none;
	}
	.search {
		color: var(--sy-muted);
	}
	.search input:focus-visible {
		outline: none;
	}
	.search:focus-within {
		border-color: var(--sy-accent);
	}
	input {
		flex: 1;
		min-width: 0;
		font-size: 16px;
		outline: none;
		background: transparent;
		color: var(--sy-text);
	}
	.search button {
		padding: 8px;
		border-radius: 7px;
	}
	.list {
		padding: 4px 8px 10px;
		min-height: 0;
		overflow: auto;
		overscroll-behavior: contain;
	}
	.list button {
		width: 100%;
		min-height: 41px;
		padding: 8px 12px;
		text-align: left;
		border-radius: 8px;
		font-size: 14px;
	}
	button span {
		flex: 1;
		overflow-wrap: anywhere;
	}
	button[aria-selected="true"],
	.search button:hover {
		background: var(--active);
		color: var(--sy-accent);
	}
	.picker :global(svg) {
		width: 17px;
		height: 17px;
		flex: none;
	}
	p,
	.legend,
	.empty {
		color: var(--sy-muted);
		font-size: 12px;
	}
	p {
		padding: 12px 12px 6px;
		font-weight: 600;
	}
	.legend {
		justify-content: space-between;
		border-top: 1px solid var(--line);
		border-bottom: 0;
	}
	.empty {
		padding: 2rem;
		text-align: center;
		font-size: 14px;
	}
	@media (max-width: 767px) {
		dialog {
			margin-top: 12px;
		}
		.legend span + span {
			display: none;
		}
		.picker {
			max-height: 55dvh;
		}
		.list button {
			min-height: 45px;
		}
	}
</style>
