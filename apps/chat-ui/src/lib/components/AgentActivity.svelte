<!-- SPDX-License-Identifier: Apache-2.0. Original Scrapyard conversation activity. -->
<script lang="ts">
	import type { AgentActivityGroup } from "@scrapyard/client/presentation";
	import ArrowLeft from "~icons/lucide/arrow-left";
	import Message from "~icons/lucide/message-square";
	import Chevron from "~icons/lucide/chevron-right";
	import Asterisk from "~icons/lucide/asterisk";
	import Flower from "~icons/lucide/flower";
	import Sparkle from "~icons/lucide/sparkle";
	import Orbit from "~icons/lucide/orbit";
	import Hexagon from "~icons/lucide/hexagon";
	import Sun from "~icons/lucide/sun";
	let { group, offset }: { group: AgentActivityGroup; offset: number } = $props();
	const glyphs = [Asterisk, Flower, Sparkle, Orbit, Hexagon, Sun];
	const id = $props.id();
	let expanded = $state(true);
	let selected = $state<string>();
	const index = $derived(group.runs.findIndex((run) => run.id === selected));
	const row = $derived(group.runs[index]);
	const parent = $derived(row?.parentId && group.runs.find((r) => r.id === row.parentId));
	let opener: HTMLButtonElement;
	function show(node: HTMLDialogElement) {
		node.showModal();
		return { destroy: () => node.close() };
	}
	function back() {
		selected = undefined;
		if (opener?.isConnected) opener.focus({ preventScroll: true });
	}
</script>

{#snippet badge(i: number)}
	{@const variant = (offset + i) % glyphs.length}
	{@const Glyph = glyphs[variant]}
	<span class="badge" data-variant={variant} aria-hidden="true"><Glyph /></span>
{/snippet}

<section data-agent-group={group.key} aria-label="子代理活動">
	<button
		type="button"
		data-agent-toggle
		class="toggle"
		aria-expanded={expanded}
		aria-controls={id}
		onclick={() => (expanded = !expanded)}
	>
		<span class="marks">
			{#each group.runs.slice(0, 3) as run, i (run.id)}{@render badge(i)}{/each}
		</span>
		<span
			>{group.label}{#if group.summary}
				· {group.summary}{/if}</span
		>
		<Chevron />
	</button>
	<div {id} hidden={!expanded} class="agents">
		{#if group.omitted}<p>另有 {group.omitted} 次較早的執行未列出。</p>{/if}
		{#each group.runs as run, i (run.id)}
			<button
				type="button"
				data-agent-open={run.id}
				class="run"
				aria-haspopup="dialog"
				onclick={(e) => {
					opener = e.currentTarget;
					selected = run.id;
				}}
			>
				{@render badge(i)}
				<span class="identity">{run.name}</span>
				<span class="sy-state" data-tone={run.tone}>{run.status}</span>
				<span class="task">{run.task || run.summary}</span>
				<Chevron />
			</button>
			{#each run.messages as message}
				<p data-agent-message={run.id} class="handoff"><Message aria-hidden="true" />{message}</p>
			{/each}
		{/each}
	</div>
</section>

{#if row}
	<dialog
		use:show
		data-agent-detail={row.id}
		aria-label={row.name + "的執行歷程"}
		closedby="any"
		onclose={back}
	>
		<header>
			<button
				type="button"
				data-agent-back
				onclick={(e) => e.currentTarget.closest("dialog")?.close()}
			>
				<ArrowLeft />返回主對話
			</button>
			<strong>{@render badge(index)}{row.name}</strong>
			<span class="sy-state" data-agent-status data-tone={row.tone} aria-live="polite"
				>{row.status}</span
			>
		</header>
		<div class="body scrollbar-custom">
			{#if parent}<p>上層代理　{parent.name}</p>{/if}
			<h2 data-agent-task>{row.task}</h2>
			{#if row.summary && row.summary !== row.task}<p>{row.summary}</p>{/if}
			{#if row.verdict}<p class="verdict" data-agent-verdict>{row.verdict}</p>{/if}
			{#if row.usage}<p class="usage" data-agent-usage>{row.usage}</p>{/if}
			<h3>執行歷程</h3>
			{#if row.omitted}<p>另有 {row.omitted} 筆較早的事件未列出。</p>{/if}
			<ol>
				{#each row.events as event (event.seq)}
					<li data-agent-event={event.seq}>
						<div>
							<span class="sy-state" data-tone={event.tone}>{event.label}</span><time
								>{event.at}</time
							>
						</div>
						{#if event.detail}<p>{event.detail}</p>{/if}
					</li>
				{:else}
					<li>這次執行尚無可顯示的步驟。</li>
				{/each}
			</ol>
		</div>
	</dialog>
{/if}

<style>
	section,
	dialog {
		--line: color-mix(in srgb, var(--sy-border) 60%, transparent);
		color: var(--sy-muted);
		font-size: 0.9rem;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	section {
		container-type: inline-size;
		min-width: 0;
	}
	button {
		cursor: pointer;
		min-height: 2.45rem;
		border-radius: 0.45rem;
		text-align: left;
	}
	button:hover {
		background: color-mix(in srgb, var(--sy-muted) 9%, transparent);
		color: var(--sy-text);
	}
	.toggle,
	.marks,
	.badge,
	header,
	header button,
	strong,
	li div {
		display: flex;
		align-items: center;
	}
	.toggle {
		gap: 0.5rem;
		max-width: 100%;
	}
	.toggle > :global(svg),
	.run > :global(svg),
	header :global(svg) {
		width: 1rem;
		height: 1rem;
		flex: none;
	}
	.toggle[aria-expanded="true"] > :global(svg) {
		transform: rotate(90deg);
	}
	.marks {
		gap: 0.12rem;
	}
	.badge {
		flex: none;
		justify-content: center;
	}
	:global(.dark) .badge {
		color-scheme: dark;
	}
	.badge :global(svg) {
		width: 1.15rem;
		height: 1.15rem;
		stroke-width: 2.4;
	}
	.badge[data-variant="0"] {
		color: light-dark(#8255c4, #bd9bfd);
	}
	.badge[data-variant="1"] {
		color: light-dark(#b94684, #f396c6);
	}
	.badge[data-variant="2"] {
		color: light-dark(#207b70, #80d4c6);
	}
	.badge[data-variant="3"] {
		color: light-dark(#416db1, #91bdff);
	}
	.badge[data-variant="4"] {
		color: light-dark(#94661d, #f8ba76);
	}
	.badge[data-variant="5"] {
		color: light-dark(#697b29, #c1d584);
	}
	.agents {
		margin: 0.15rem 0 0.2rem 0.55rem;
		padding-left: 0.8rem;
		border-left: 1px solid var(--line);
	}
	.run {
		display: grid;
		grid-template-columns: auto auto auto minmax(0, max-content) auto;
		justify-content: start;
		align-items: center;
		gap: 0.6rem;
		width: 100%;
		padding: 0.25rem 0.35rem;
	}
	.run > :global(svg) {
		opacity: 0.65;
	}
	.handoff {
		display: flex;
		align-items: baseline;
		gap: 0.65rem;
		padding: 0.15rem 0.45rem;
		font-size: 0.85rem;
	}
	.handoff :global(svg) {
		position: relative;
		top: 0.15rem;
		width: 1rem;
		height: 1rem;
		flex: none;
	}
	.identity,
	strong,
	h2,
	h3,
	.verdict {
		color: var(--sy-text);
	}
	.task {
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	.sy-state,
	.usage,
	time {
		font-size: 0.83rem;
		font-variant-numeric: tabular-nums;
	}
	@container (width < 32rem) {
		.run {
			grid-template-columns: auto 1fr auto auto;
			gap: 0.1rem 0.5rem;
			padding-block: 0.4rem;
		}
		.run > :global(svg) {
			grid-column: 4;
			grid-row: 1/3;
		}
		.task {
			grid-column: 2/4;
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 2;
			line-clamp: 2;
			white-space: normal;
			font-size: 0.83rem;
		}
		.agents {
			padding-left: 0.45rem;
		}
	}
	dialog {
		width: min(41rem, calc(100vw - 2rem));
		margin: auto;
		border: 1px solid var(--line);
		border-radius: 1rem;
		background: var(--sy-canvas);
		padding: 0;
		overflow: hidden;
		box-shadow: 0 20px 80px #001b1733;
	}
	dialog[open] {
		display: flex;
		flex-direction: column;
		max-height: min(82dvh, 48rem);
	}
	dialog::backdrop {
		background: rgb(6 14 12 / 44%);
	}
	header {
		gap: 0.75rem;
		flex: none;
		padding: 0.65rem 1rem;
		border-bottom: 1px solid var(--line);
		flex-wrap: wrap;
	}
	header button,
	strong {
		gap: 0.4rem;
	}
	header button {
		color: var(--sy-accent);
		padding-inline: 0.3rem;
	}
	header strong {
		margin-left: auto;
	}
	.body {
		padding: 1.3rem 1.6rem;
		overflow: auto;
		overscroll-behavior: contain;
	}
	h2 {
		font-size: 1.2rem;
		line-height: 1.45;
		font-weight: 650;
	}
	h3 {
		margin-top: 1.35rem;
		font-weight: 600;
		border-top: 1px solid var(--line);
		padding-top: 1rem;
	}
	p {
		margin-block: 0.4rem;
	}
	ol {
		margin-top: 0.7rem;
	}
	li {
		position: relative;
		padding-bottom: 0.85rem;
	}
	li:not(:last-child)::before {
		content: "";
		position: absolute;
		inset: 1.2rem auto 0 0.19rem;
		width: 1px;
		background: var(--line);
	}
	li div {
		justify-content: space-between;
		gap: 0.7rem;
	}
	li .sy-state {
		gap: 0.65rem;
		font-size: 0.92rem;
		font-weight: 550;
	}
	li p {
		margin: 0.15rem 0 0 1.13rem;
	}
	time {
		flex: none;
	}
	@media (max-width: 38rem) {
		dialog[open] {
			height: 100dvh;
			max-height: none;
			width: 100vw;
			max-width: none;
			border: 0;
			border-radius: 0;
		}
		header {
			padding: max(0.5rem, env(safe-area-inset-top)) 0.75rem 0.5rem;
			gap: 0.5rem;
		}
		header button,
		.toggle {
			min-height: 2.75rem;
		}
		.body {
			padding: 1.25rem 1rem max(1.25rem, env(safe-area-inset-bottom));
		}
	}
</style>
