<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import type { ImprovementProgress } from "@scrapyard/protocol";
	import { presentImprovement } from "@scrapyard/client/presentation";
	import ImprovementTopics from "./ImprovementTopics.svelte";
	import History from "~icons/lucide/history";
	import Activity from "~icons/lucide/activity";
	import Chevron from "~icons/lucide/chevron-down";
	import Check from "~icons/lucide/check";
	import Alert from "~icons/lucide/alert-circle";
	let {
		progress,
		expanded = $bindable(false),
	}: { progress: ImprovementProgress; expanded?: boolean } = $props();
	const view = $derived(presentImprovement(progress));
	const mostTokens = $derived(Math.max(0, ...view.details.map((row) => row.tokens)));
	// A stable key retains focus on the directions summary when a new run arrives.
	const rows = $derived([
		...view.details.slice(0, 1),
		"directions" as const,
		...view.details.slice(1),
	]);

	let panel: HTMLDetailsElement;
	let archive = $state(false);
	let metrics = $state(false);
	function mode(target: "archive" | "metrics") {
		archive = target === "archive" && !archive;
		metrics = target === "metrics" && !metrics;
		if (panel.parentElement) panel.parentElement.scrollTop = 0;
	}
	function inspectRun(started: number) {
		const run = panel.querySelector<HTMLDetailsElement>('[data-run="' + started + '"]');
		if (!run) return;
		run.open = true;
		run.querySelector("summary")?.focus({ preventScroll: true });
		run.scrollIntoView({ block: "start" });
	}

	// Initialize each keyed disclosure once. A live receipt must not undo a manual toggle.
	function openLatest(node: HTMLDetailsElement, latest: boolean) {
		node.open = latest;
	}
</script>

<details
	class="improvement"
	class:workspace={expanded && !archive && !metrics}
	bind:this={panel}
	bind:open={expanded}
>
	<summary aria-label="Glimmer 自主改進進度" class="bar">
		<Activity /><b>{archive ? "逐輪紀錄" : metrics ? "模型狀態" : "自主改進"}</b>
		{#if view.workers.length}<span class="count">{view.workers.length} 個模型</span>{/if}
		{#if !expanded}<span class="sy-state" data-tone={view.tone}>{view.state}</span><Chevron />{/if}
	</summary>
	<div class="actions">
		{#if archive || metrics}
			<button onclick={() => mode(archive ? "archive" : "metrics")}>← 返回主題</button>
		{:else}
			<button aria-label="逐輪紀錄" title="逐輪紀錄" onclick={() => mode("archive")}
				><History /><span>逐輪紀錄</span></button
			>
			<button onclick={() => mode("metrics")}>模型狀態<Chevron /></button>
		{/if}
	</div>
	{#if !archive}
		<div class="topics" hidden={metrics}>
			<ImprovementTopics {view} />
		</div>
	{/if}
	{#if metrics || archive}
		<div class="meta">
			<span class="sy-state" data-tone={view.tone}>{view.state}</span>{view.summary}<time
				>{view.checked}</time
			>
		</div>
		{#if view.note}<p class="gap">{view.note}</p>{/if}
		{#if view.missing}
			<p class="gap" role="status">{view.missing}</p>
		{/if}
		{#if metrics && view.quality}
			<section class="quality" aria-label="近期產出">
				<strong>{view.quality.label}</strong>
				<dl>
					{#each view.quality.metrics as metric (metric.label)}
						<div>
							<dt>{metric.label}</dt>
							<dd>{metric.value}</dd>
						</div>
					{/each}
				</dl>
				<span>{view.quality.issues}</span>
				<small>依序按探索、試作與有明確測試結果的輪次計算，不含進行中工作。測試不計控制題。</small>
			</section>
		{/if}
		{#if view.workers.length}
			<div class="workers" role="group" aria-label="模型派工狀態">
				{#each view.workers as worker (worker.model)}
					<details class="worker">
						<summary>
							<strong>{worker.model}</strong>
							<span class="sy-state" data-tone={worker.tone}>{worker.state}</span>
							<span class="quota">{worker.quota}</span><Chevron />
						</summary>
						{#each worker.lines as line}<p>{line}</p>{/each}
					</details>
				{/each}
			</div>
		{/if}
		{#if metrics}
			<h3 class="directions">各方向的提案與審查</h3>
			{#each view.directions as direction}<p>{direction}</p>{:else}<p>尚無方向統計。</p>{/each}
		{:else}
			{#if view.pending.length}
				<details class="reviews">
					<summary>查看待審紀錄 · {view.pending.length} 輪<Chevron /></summary>
					{#each view.pending as row (row.id)}
						<button type="button" onclick={() => inspectRun(row.id)}
							>{row.model} · {row.title} · {row.time}</button
						>
					{/each}
				</details>
			{/if}
			{#if view.details.length > 1}
				<div class="overview">
					<h3>最近 {view.details.length} 輪</h3>
					{#if mostTokens}<span>用量條以最高 token 數為準</span>{/if}
				</div>
			{/if}
			{#each rows as row, i (row === "directions" ? row : row.id)}
				{#if row === "directions"}
					<p class="notice">
						{view.details.length
							? "執行結束仍需通過行為測試與審查。此處只顯示進度，不會合併變更。"
							: "尚無可顯示的執行紀錄。"}
					</p>
					{#if view.directions.length}
						<details class="areas">
							<summary>各方向的提案與審查<Chevron /></summary>
							{#each view.directions as direction}<p>{direction}</p>{/each}
						</details>
					{/if}
				{:else}
					<details class="trial" data-run={row.id} use:openLatest={i === 0}>
						<summary>
							<span class="heading">
								{#if i === 0}<span class="latest">最新</span>{/if}
								<b>{row.title}</b>
								<span class="sy-state" data-tone={row.tone}>{row.status}</span>
								<time><strong>{row.model}</strong> · {row.time}</time>
							</span>
							<span class="stage">{row.stage}</span>
							<span class="usage">
								{#each row.usage as metric, index}
									<span class:tokens={index === 1}>{metric}</span>
								{/each}
								{#if view.details.length > 1 && mostTokens}
									<span aria-hidden="true" class="scale"
										><span style:width={(100 * row.tokens) / mostTokens + "%"}></span></span
									>
								{/if}
							</span>
							<Chevron />
						</summary>
						<div class="body">
							<div class="checks">
								{#each row.checks as check}
									<span data-tone={check.tone}>
										{#if check.tone === "success"}<Check
											/>{:else if check.tone === "error" || check.tone === "attention"}<Alert
											/>{/if}
										{check.label}
									</span>
								{/each}
							</div>
							<div class="overview">
								<h4>{row.hasTurns ? "操作歷程 · 最新在前" : "角色與工具"}</h4>
								<span class:warn={row.hasWarnings}>{row.diagnostics}</span>
							</div>
							{#if row.events.length}
								<ol>
									{#each row.hasTurns ? row.events.slice().reverse() : row.events as event}
										<li>
											<strong>{event.title}</strong>
											{#if event.usage}<span>{event.usage}</span>{/if}
											{#if event.tools}<code>{event.tools}</code>{/if}
										</li>
									{/each}
								</ol>
							{:else}
								<p>尚無操作紀錄。</p>
							{/if}
						</div>
					</details>
				{/if}
			{/each}
		{/if}
	{/if}
</details>

<style>
	.quality {
		margin: 0 var(--inset) 1rem;
		padding: 0.85rem 0;
		border-block: 1px solid var(--line);
		font-size: 0.8rem;
		overflow-wrap: anywhere;
	}
	.quality dl {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		margin: 0.65rem 0;
		gap: 0.4rem;
	}
	.quality dl div {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
	}
	.quality dd {
		margin: 0;
		color: var(--sy-accent);
		font-size: 1.1rem;
		font-weight: 650;
	}
	.quality small {
		display: block;
		font-size: 0.75rem;
		margin-top: 0.45rem;
	}

	.improvement {
		position: relative;
		--bar: 3.1rem;
		--inset: 1.05rem;
		margin: 0.8rem 1.4rem;
		border: 1px solid var(--line);
		border-radius: 12px;
		font-size: 0.86rem;
		font-variant-numeric: tabular-nums;
		line-height: 1.5;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	summary {
		display: block;
		cursor: pointer;
		list-style: none;
		position: relative;
		padding: 0.8rem var(--inset);
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary > :global(svg) {
		position: absolute;
		right: var(--inset);
		top: 1rem;
		color: var(--sy-muted);
	}
	details[open] > summary > :global(svg) {
		transform: rotate(180deg);
	}
	.improvement > summary {
		background: var(--tint);
		border-radius: 11px;
	}
	.improvement[open] > summary {
		border-radius: 11px 11px 0 0;
	}
	summary:hover {
		background: color-mix(in srgb, var(--sy-accent) 11%, transparent);
	}
	.heading,
	.overview,
	.usage,
	.checks {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem 0.75rem;
		align-items: center;
	}
	.heading :global(svg),
	.tokens {
		color: var(--sy-accent);
	}
	.heading {
		padding-right: 1.4rem;
	}
	b {
		font-size: 0.94rem;
		font-weight: 650;
	}
	time,
	p,
	.overview,
	.usage,
	li span {
		color: var(--sy-muted);
		font-size: 0.8rem;
	}
	time {
		margin-left: auto;
	}
	.stage {
		display: block;
		margin-top: 0.25rem;
	}
	.overview {
		justify-content: space-between;
	}
	.improvement > .overview {
		padding: 0.65rem var(--inset);
	}
	h3,
	h4 {
		font-weight: 600;
		color: var(--sy-text);
	}
	.gap {
		margin: 0;
		padding: 0.5rem var(--inset);
		color: var(--sy-attention);
	}
	.workers {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(21rem, 100%), 1fr));
	}
	.worker,
	.reviews,
	.areas,
	.trial {
		border-top: 1px solid var(--line);
	}
	.worker summary,
	.reviews summary {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		padding: 0.48rem calc(var(--inset) + 1.35rem) 0.48rem var(--inset);
		min-height: 2.55rem;
		gap: 0.2rem 0.5rem;
		font-size: 0.8rem;
	}
	.worker summary > :global(svg),
	.reviews summary > :global(svg) {
		top: calc(50% - 0.52rem);
	}
	.quota {
		color: var(--sy-muted);
		margin-left: auto;
	}
	.worker p {
		margin-block: 0.2rem 0.45rem;
	}
	.reviews {
		color: var(--sy-accent);
	}
	.reviews button {
		display: block;
		width: 100%;
		text-align: left;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.latest,
	.checks span {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.18rem 0.45rem;
		font-size: 0.78rem;
		line-height: 1.4;
		border-radius: 5px;
		background: color-mix(in srgb, currentColor 9%, transparent);
		font-weight: 550;
	}
	.latest,
	[data-tone="active"] {
		color: var(--sy-accent);
	}
	[data-tone="success"] {
		color: var(--sy-success);
	}
	[data-tone="attention"],
	.warn {
		color: var(--sy-attention);
	}
	[data-tone="error"] {
		color: var(--sy-error);
	}
	[data-tone="muted"] {
		color: var(--sy-muted);
	}
	.usage {
		margin-top: 0.45rem;
	}
	.tokens {
		font-weight: 650;
	}
	.scale {
		width: 7rem;
		margin-left: auto;
		background: var(--line);
	}
	.scale,
	.scale span {
		height: 0.32rem;
		border-radius: 0.2rem;
	}
	.scale span {
		display: block;
		background: var(--sy-accent);
	}
	.body {
		padding-inline: var(--inset);
	}
	.checks {
		gap: 0.35rem;
		padding-bottom: 0.85rem;
	}
	.checks :global(svg) {
		width: 0.9rem;
		height: 0.9rem;
	}
	ol {
		list-style: none;
		margin: 0.75rem 0 0.4rem 0.3rem;
		padding: 0;
	}
	li {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		padding: 0 0 0.75rem 1.2rem;
	}
	li:not(:last-child)::before,
	li::after {
		content: "";
		position: absolute;
		left: 0;
		top: 0.6rem;
		width: 1px;
		height: 100%;
		background: var(--sy-border);
	}
	li::after {
		top: 0.35rem;
		left: -0.22rem;
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 50%;
	}
	li:first-child::after {
		background: var(--sy-accent);
		box-shadow: 0 0 0 4px var(--tint);
	}
	strong {
		font-weight: 550;
	}
	code {
		grid-column: 1 / -1;
		margin-top: 0.1rem;
		color: var(--sy-accent);
		font-size: 0.8rem;
	}
	p {
		margin: 0 var(--inset) 0.8rem;
	}
	.notice {
		padding-top: 0.1rem;
	}
	@media (max-width: 560px) {
		.improvement {
			--inset: 0.8rem;
			margin: 0.5rem;
		}
		.heading {
			gap: 0.2rem 0.45rem;
		}
		time {
			margin-left: 0;
			flex-basis: 100%;
		}
		.usage {
			gap: 0.25rem 0.7rem;
		}
		.scale {
			flex-basis: 100%;
		}
		li {
			display: flex;
			flex-wrap: wrap;
			column-gap: 0.45rem;
			justify-content: space-between;
		}
		code {
			flex-basis: 100%;
		}
	}
	/* Keep the latest tool visible on short screens. Open details use the full
	   width for waiting reasons and timestamps. */
	@media (max-width: 560px) and (max-height: 720px) {
		.workers:not(:has(.worker[open])) {
			grid-template-columns: repeat(auto-fit, minmax(min(6rem, 100%), 1fr));
		}
		.workers:not(:has(.worker[open])) .worker + .worker {
			border-inline-start: 1px solid var(--line);
		}
		.workers:not(:has(.worker[open])) .worker summary {
			display: grid;
			justify-items: start;
			align-content: start;
			gap: 0.1rem;
			padding: 0.35rem 0.4rem;
			height: 100%;
		}
		.workers:not(:has(.worker[open])) .quota {
			margin-left: 0;
		}
		.workers:not(:has(.worker[open])) .worker summary > :global(svg) {
			top: 0.45rem;
			right: 0.35rem;
			width: 0.85rem;
		}
		.improvement > summary {
			padding-block: 0.4rem;
		}
	}
	@media (max-width: 360px) {
		.improvement {
			--inset: 0.65rem;
		}
		summary {
			padding-block: 0.65rem;
		}
		.heading {
			gap: 0.2rem 0.35rem;
		}
		b {
			font-size: 0.87rem;
		}
		.sy-state {
			font-size: 0.78rem;
		}
		.checks span {
			padding-inline: 0.32rem;
		}
		.checks :global(svg) {
			display: none;
		}
		.usage {
			column-gap: 0.48rem;
		}
	}
	.improvement[open] {
		margin: 0;
		border: 0;
		border-radius: 0;
	}
	.improvement.workspace {
		height: 100%;
	}
	.improvement > summary.bar {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		padding: 0 1.35rem;
		height: var(--bar);
		background: var(--tint);
		border-bottom: 1px solid var(--line);
	}
	.improvement[open] > summary.bar {
		border-radius: 0;
	}
	.bar > :global(svg:first-child) {
		position: static;
		transform: none;
		color: var(--sy-accent);
		width: 1.25rem;
		height: 1.25rem;
	}
	.bar .count {
		border-left: 1px solid var(--line);
		padding-left: 0.85rem;
		color: var(--sy-muted);
	}
	.bar .sy-state {
		margin-left: auto;
		margin-right: 1.1rem;
	}
	.actions {
		position: absolute;
		top: 0;
		right: 1.05rem;
		height: var(--bar);
		display: flex;
		align-items: center;
		gap: 0.3rem;
	}
	.actions button {
		font-size: 0.84rem;
		color: var(--sy-muted);
	}
	.actions button:last-child :global(svg) {
		transform: rotate(-90deg);
	}
	.topics {
		position: absolute;
		inset: var(--bar) 0 0;
	}
	.meta {
		display: flex;
		align-items: center;
		gap: 0.8rem;
		flex-wrap: wrap;
		padding: 0.75rem var(--inset);
	}
	.directions {
		border-top: 1px solid var(--line);
		padding: 0.7rem var(--inset);
	}
	@media (max-width: 560px) {
		.improvement {
			--bar: 2.8rem;
		}
		.improvement > summary.bar {
			padding: 0 0.8rem;
			gap: 0.36rem;
		}
		.actions {
			right: 0.3rem;
		}
		.actions span,
		.improvement[open] .bar .count {
			display: none;
		}
	}
	@media (max-width: 420px) {
		.bar .count {
			display: none;
		}
	}
</style>
