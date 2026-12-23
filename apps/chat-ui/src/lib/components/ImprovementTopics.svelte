<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import type { presentImprovement } from "@scrapyard/client/presentation";
	import { tick } from "svelte";
	import Compass from "~icons/lucide/compass";
	import Monitor from "~icons/lucide/monitor";
	import Search from "~icons/lucide/search";
	import Brain from "~icons/lucide/brain";
	import Code from "~icons/lucide/code-xml";
	import Shield from "~icons/lucide/shield-check";
	import Checklist from "~icons/lucide/list-checks";
	import Chevron from "~icons/lucide/chevron-right";
	import Check from "~icons/lucide/check";
	import Sliders from "~icons/lucide/list-filter";
	import ArrowLeft from "~icons/lucide/arrow-left";
	import Layers from "~icons/lucide/layers";
	type View = ReturnType<typeof presentImprovement>;
	type Thread = View["threads"][number];
	let { view }: { view: View } = $props();
	const tabs = ["全部", "待審", "需處理"] as const;
	let filter = $state<(typeof tabs)[number]>("全部");
	let picked = $state<string>();
	let browsing = $state(false);
	let story = $state<HTMLElement>();
	let index: HTMLElement;
	const counts = $derived([
		view.threads.length,
		view.threads.filter((t) => t.pending).length,
		view.threads.filter((t) => t.attention).length,
	]);
	const visible = $derived(
		view.threads.filter((t) => filter === "全部" || (filter === "待審" ? t.pending : t.attention))
	);
	const topic = $derived(visible.find((t) => t.id === picked) ?? visible[0]);
	const format = new Intl.DateTimeFormat("zh-TW", {
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	});
	const date = new Intl.DateTimeFormat("zh-TW", {
		month: "numeric",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	});
	const phases = ["提案", "試作", "驗證", "採用"];
	const icons: Record<string, typeof Monitor> = {
		程式搜尋: Search,
		記憶與上下文: Brain,
		程式編輯: Code,
		用戶端: Monitor,
		任務規劃: Checklist,
	};
	function initial(node: HTMLDetailsElement, first: boolean) {
		node.open = first;
	}
	async function choose(t: Thread) {
		picked = t.id;
		browsing = false;
		await tick();
		if (story) {
			story.scrollTop = 0;
			story.querySelector("h3")?.focus({ preventScroll: true });
		}
	}
	async function showIndex() {
		browsing = true;
		await tick();
		index?.querySelector<HTMLButtonElement>("button[aria-current=true]")?.focus();
	}
	function remember() {
		if (topic) picked = topic.id;
	}
	function jump(id: number) {
		remember();
		const run = story?.querySelector<HTMLDetailsElement>('[data-run="' + id + '"]');
		if (!run) return;
		run.open = true;
		run.querySelector("summary")?.focus({ preventScroll: true });
		run.scrollIntoView({ block: "start" });
	}
	let expanded = $state(false);
	function toggleAll() {
		if (!story) return;
		remember();
		expanded = !expanded;
		for (const el of story.querySelectorAll<HTMLDetailsElement>("details")) el.open = expanded;
	}
</script>

<div class="board" class:browsing>
	<nav bind:this={index} aria-label="改進主題">
		<div class="tabs">
			{#each tabs as tab, i}
				<button
					aria-pressed={filter === tab}
					onclick={() => {
						filter = tab;
						picked = undefined;
						expanded = false;
						if (story) story.scrollTop = 0;
					}}>{tab} <span>{counts[i]}</span></button
				>
			{/each}
		</div>
		<div class="queue scrollbar-custom">
			{#each visible as item (item.id)}
				<button
					data-thread={item.id}
					aria-current={item.id === topic?.id ? "true" : undefined}
					onclick={() => {
						expanded = false;
						void choose(item);
					}}
				>
					<span class="info"
						>{item.area}<time title={item.runs[0]!.time}>{date.format(item.runs[0]!.id)}</time
						></span
					>
					<strong
						>{item.target
							? item.title
							: item.runs[0]!.action +
								" · " +
								(item.runs[0]!.changes || item.runs[0]!.status)}</strong
					>
					<span class="info line"
						><span class="sy-state" data-tone={item.tone}
							>{item.status}{item.signal ? " · " + item.signal : ""}</span
						><span>{item.models}</span>{#if item.runs.length > 1}<span class="total"
								>{item.runs.length} 輪</span
							>{/if}</span
					>
				</button>
			{:else}
				<p class="empty">這個篩選條件下沒有主題。</p>
			{/each}
		</div>
		<div class="window">最近 {view.details.length} 輪<span>{view.checked}</span></div>
	</nav>
	{#key topic?.id}
		<section class="story scrollbar-custom" aria-label="改進內容" bind:this={story}>
			<div class="sticky">
				<button class="select" onclick={showIndex}
					><ArrowLeft />選擇主題 <span>{visible.length}</span></button
				>

				{#if topic}
					{@const Icon = icons[topic.area] ?? Layers}
					<div class="category">
						<span><Icon />{topic.area}</span><span class="sy-state" data-tone={topic.tone}
							>{topic.status}</span
						>
					</div>
				{/if}
			</div>
			{#if view.missing}<p role="status" class="warning">{view.missing}</p>{/if}
			{#if topic}<h3 tabindex="-1">{topic.title}</h3>
				<p class="goal">{topic.summary}</p>
				{#if topic.target}
					<div class="target">
						<code>{topic.target}</code>{#if topic.versions > 1}<span>{topic.versions} 種修改</span
							>{/if}
					</div>
				{/if}
				{#if topic.runs[0]?.kind !== "control" && (topic.proposed || topic.target)}
					<ol class="steps" aria-label="採用進度">
						{#each topic.closedWithoutAdoption ? phases.slice(0, 3) : phases as phase, i}
							{@const done = i < topic.stage && (i !== 0 || topic.proposed)}
							<li
								class:done
								class:here={i === topic.stage}
								aria-current={i === topic.stage ? "step" : undefined}
							>
								<span class="marker"
									>{#if done}<Check />{/if}</span
								>
								<span>{phase}</span><span class="sr-only"
									>{done ? "完成" : i === topic.stage ? "目前步驟" : "尚無確認"}</span
								>
							</li>
						{/each}
					</ol>
				{/if}
				<div class="next"><Chevron /><b>下一步</b><span>{topic.next}</span></div>
				{#if topic.runs.filter((r) => r.kind === "draft").length > 1}
					<div class="jump" role="group" aria-label="比較各次試作">
						{#each topic.runs.filter((r) => r.kind === "draft").reverse() as draft, i (draft.id)}
							<button data-jump={draft.id} onclick={() => jump(draft.id)}>
								<b>第 {i + 1} 稿 · {draft.model}</b>
								<span>{draft.changes || draft.status}</span>
							</button>
						{/each}
					</div>
				{/if}
				<div class="section-title">
					<h4>執行歷程 <span>({topic.runs.length})</span></h4>
					<button onclick={toggleAll}><Sliders />{expanded ? "收合全部" : "展開全部"}</button>
				</div>
				<div class="timeline">
					{#each topic.runs as row, i (row.id)}
						{@const Step =
							row.kind === "discovery" ? Compass : row.kind === "draft" ? Code : Shield}
						<details class="trial" data-run={row.id} use:initial={i === 0 || expanded}>
							<summary onclick={remember}>
								<span class="node" data-tone={row.tone}><Step /></span>
								<span class="who"
									><strong>{row.action} · {row.model}</strong>
									<time title={row.time}>{format.format(row.id)}</time><Chevron /></span
								>
								<span class="outcome">{row.reason}</span>
								{#if row.changes}<span class="changes">{row.changes}</span>{/if}
							</summary>
							<div class="detail">
								{#if row.events.length}
									<ol class="events" aria-label="操作歷程，最新在前">
										{#each [...row.events].reverse() as event}
											<li>
												<div>
													<b>{event.title}</b>{#if event.usage}<span>{event.usage}</span>{/if}
												</div>
												{#if event.tools}<div>
														<code>{event.tools}</code>{#if event.description}<span
																>{event.description}</span
															>{/if}
													</div>{/if}
											</li>
										{/each}
									</ol>
								{:else}
									<p>這一輪沒有留下逐步操作紀錄。</p>
								{/if}
								<div class="checks">
									{#each row.checks as c}<span class="sy-state" data-tone={c.tone}>{c.label}</span
										>{/each}
								</div>
								{#if row.inspection}<p>{row.inspection}</p>{/if}
								<details class="proof" onfocusin={remember} use:initial={expanded}>
									<summary><Chevron />判定依據與用量</summary>
									{#each row.trace as note}<p>{note}</p>{/each}
									<p>{row.status} · {row.stage}</p>
									<p>{row.usage.join(" · ")}</p>
									<p class:warning={row.hasWarnings}>{row.diagnostics}</p>
									<p>依據本輪登記的工具、檢查與審查結果整理。未記錄的步驟無法還原。</p>
								</details>
							</div>
						</details>
					{/each}
				</div>
				<footer>
					<span>{topic.requests} 次請求</span><span
						>{topic.tokens.toLocaleString("en-US")} tokens</span
					><span>僅供檢視</span>
				</footer>
			{:else}
				<div class="empty">
					<Layers /><strong>{view.state}</strong>
					<p>{view.details.length ? "沒有符合條件的主題。" : "尚無可顯示的執行紀錄。"}</p>
					{#if view.note}<p>{view.note}</p>{/if}
				</div>
			{/if}
		</section>
	{/key}
</div>

<style>
	.board {
		display: grid;
		grid-template-columns: minmax(16.5rem, 33%) minmax(0, 1fr);
		height: 100%;
		font-size: 0.9rem;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	nav,
	.story,
	.queue {
		min-width: 0;
		min-height: 0;
	}
	nav {
		display: flex;
		flex-direction: column;
		border-right: 1px solid var(--line);
	}
	.queue,
	.story {
		overflow: auto;
		overscroll-behavior: contain;
		scrollbar-gutter: stable;
	}
	.queue {
		flex: 1;
		scrollbar-gutter: auto;
	}
	.tabs,
	.info,
	.category,
	.category > span,
	.who,
	.events li > div,
	.section-title,
	.next,
	.target,
	.checks,
	footer,
	.window,
	.proof summary {
		display: flex;
		align-items: center;
		gap: 0.56rem;
	}
	.tabs {
		padding-inline: 0.8rem;
		gap: 0.25rem;
		border-bottom: 1px solid var(--line);
	}
	.board .tabs button {
		padding: 0.87rem 0.8rem;
		border-radius: 0;
		border-bottom: 3px solid transparent;
		color: var(--sy-muted);
		font-weight: 600;
	}
	.board .tabs button[aria-pressed="true"] {
		color: var(--sy-accent);
		border-color: var(--sy-accent);
	}
	.tabs span,
	.section-title h4 span {
		font-size: 0.85em;
		font-weight: 400;
		color: var(--sy-muted);
		font-variant-numeric: tabular-nums;
	}
	.board button[data-thread] {
		display: grid;
		justify-content: normal;
		align-items: start;
		text-align: left;
		gap: 0.45rem;
		width: 100%;
		border: 0;
		border-bottom: 1px solid var(--line);
		border-left: 4px solid transparent;
		border-radius: 0;
		padding: 1rem 1.15rem;
	}
	.board button[aria-current="true"] {
		background: color-mix(in srgb, var(--sy-accent) 13%, transparent);
		border-left-color: var(--sy-accent);
	}
	.info,
	.window,
	time,
	.goal,
	.target,
	.section-title button,
	.events li span,
	.detail p,
	footer,
	.proof {
		color: var(--sy-muted);
	}
	.info,
	.window,
	time,
	.target,
	.next,
	footer,
	.events li span,
	.checks,
	.proof {
		font-size: 0.8rem;
	}
	.line,
	.target,
	.checks,
	footer {
		flex-wrap: wrap;
	}
	.line > span + span {
		padding-left: 0.58rem;
		border-left: 1px solid var(--line);
	}
	.line .total,
	time,
	.section-title button,
	footer span:last-child,
	.window span {
		margin-left: auto;
	}
	.info time,
	.who time {
		font-weight: 400;
		white-space: nowrap;
	}
	.board strong {
		font-weight: 640;
		font-size: 0.98rem;
	}
	.window {
		border-top: 1px solid var(--line);
		font-size: 0.74rem;
		padding: 0.8rem 1.2rem;
		flex-wrap: wrap;
	}
	.story {
		padding: 1rem clamp(1.15rem, 2.35vw, 2.1rem) 1.4rem;
	}
	.story .select {
		display: none;
	}
	.category {
		justify-content: space-between;
		padding-bottom: 0.6rem;
		margin-bottom: 0.75rem;
		border-bottom: 1px solid var(--line);
		font-weight: 600;
	}
	.category > span:first-child,
	.next :global(svg),
	.node {
		color: var(--sy-accent);
	}
	h3 {
		font-weight: 690;
		font-size: clamp(1.16rem, 1.95vw, 1.52rem);
		line-height: 1.4;
		outline: none;
	}
	.goal {
		margin-top: 0.35rem;
	}
	.target {
		margin-top: 0.5rem;
		gap: 0.9rem;
	}
	code,
	.changes {
		font-family: ui-monospace, Consolas, monospace;
	}
	.target code {
		color: var(--sy-text);
		background: var(--tint);
		padding: 0.08rem 0.43rem;
		border-radius: 4px;
	}
	.steps {
		display: flex;
		list-style: none;
		margin: 1.25rem 0 0.9rem;
		padding: 0;
	}
	.steps li {
		flex: 1;
		display: grid;
		justify-items: center;
		gap: 0.3rem;
		position: relative;
		font-size: 0.83rem;
		color: var(--sy-muted);
	}
	.marker {
		height: 1.4rem;
		width: 1.4rem;
		display: grid;
		place-items: center;
		border-radius: 50%;
		border: 2px solid currentColor;
		background: var(--sy-canvas);
		z-index: 1;
	}
	.steps li:not(:first-child)::before {
		content: "";
		position: absolute;
		top: 0.66rem;
		left: -50%;
		width: 100%;
		height: 2px;
		background: var(--sy-border);
	}
	.steps li.done,
	.category .sy-state[data-tone="success"] {
		color: var(--sy-success);
	}
	.steps li.here,
	.warning {
		color: var(--sy-attention);
	}
	.steps li.done::before {
		background: var(--sy-success);
	}
	.steps li.done .marker {
		background: var(--sy-success);
		border-color: var(--sy-success);
		color: var(--sy-canvas);
	}
	.marker :global(svg) {
		stroke-width: 3;
	}
	.next {
		padding: 0.3rem 0 0.75rem;
		border-bottom: 1px solid var(--line);
		align-items: baseline;
	}
	.next :global(svg) {
		align-self: center;
	}
	.next b {
		white-space: nowrap;
		font-weight: 600;
	}
	.section-title {
		margin: 0.56rem 0 0;
	}
	.jump {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(10rem, 100%), 1fr));
		gap: 0.5rem;
		margin: 0.75rem 0 0.25rem;
	}
	.board .jump button {
		display: grid;
		gap: 0.1rem;
		justify-content: start;
		text-align: left;
		padding: 0.5rem 0.7rem;
		border: 1px solid var(--line);
		border-radius: 7px;
		font-size: 0.82rem;
	}
	.jump button:hover {
		border-color: var(--sy-accent);
	}
	.jump button span {
		color: var(--sy-muted);
		font-size: 0.76rem;
	}
	.jump button b {
		color: var(--sy-accent);
		font-weight: 600;
	}
	@media (max-width: 560px) {
		.jump {
			display: flex;
			flex-wrap: wrap;
			gap: 0.35rem;
		}
		.board .jump button {
			flex: 1;
			min-width: 7.4rem;
			padding: 0.4rem;
		}
		.jump button span {
			line-height: 1.45;
		}
	}
	h4 {
		font-size: 1rem;
		font-weight: 650;
	}
	.section-title button {
		font-size: 0.8rem;
	}
	.timeline {
		margin-left: 1rem;
	}
	.trial {
		padding-left: 1.85rem;
		border-left: 1.5px solid var(--line);
		margin-bottom: 0;
	}
	.trial:last-child {
		border-color: transparent;
	}
	.trial:has(> summary:focus) {
		border-color: var(--sy-accent);
		background: color-mix(in srgb, var(--sy-accent) 7%, transparent);
	}
	.trial > summary {
		position: relative;
		padding-block: 0.68rem;
		list-style: none;
		cursor: pointer;
	}
	.trial + .trial > summary {
		border-top: 1px solid var(--line);
	}
	summary::-webkit-details-marker {
		display: none;
	}
	.node {
		position: absolute;
		left: -2.88rem;
		top: 0.63rem;
		display: grid;
		place-items: center;
		background: var(--sy-canvas);
		border-radius: 50%;
		border: 1.5px solid currentColor;
		width: 2rem;
		height: 2rem;
	}
	.who {
		min-height: 2rem;
	}
	.who :global(svg),
	.proof :global(svg) {
		color: var(--sy-muted);
	}
	.trial[open] .who :global(svg),
	.proof[open] :global(svg) {
		transform: rotate(90deg);
	}
	.outcome,
	.changes {
		display: block;
		margin-top: 0.1rem;
	}
	.changes {
		color: var(--sy-accent);
		font-size: 0.82rem;
	}
	.detail {
		padding: 0 0 0.72rem;
	}
	.detail p {
		font-size: 0.82rem;
		margin-top: 0.3rem;
	}
	.events {
		list-style: none;
		display: grid;
		gap: 0.35rem;
		padding: 0;
		margin: 0;
	}
	.events li {
		padding: 0.48rem 0.7rem;
		border: 1px solid var(--line);
		background: color-mix(in srgb, var(--sy-muted) 5%, transparent);
		border-radius: 6px;
		font-size: 0.8rem;
	}
	.events li > div {
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 0.25rem 0.7rem;
	}
	.events li b {
		font-weight: 560;
	}
	.events code {
		color: var(--sy-accent);
	}
	.checks {
		gap: 0.2rem 0.85rem;
		margin-top: 0.5rem;
	}
	.proof summary {
		cursor: pointer;
		margin-top: 0.46rem;
		width: fit-content;
		list-style: none;
	}
	footer {
		margin-top: 1rem;
		padding-top: 0.7rem;
		border-top: 1px solid var(--line);
	}
	.empty {
		padding: 2rem 1rem;
		text-align: center;
		color: var(--sy-muted);
	}
	.empty :global(svg) {
		margin: 0 auto 1rem;
	}
	.board :focus-visible {
		outline: 2px solid var(--sy-accent);
		outline-offset: -2px;
	}
	@media (max-width: 950px) {
		.board .tabs button {
			padding: 0.74rem 0.4rem;
		}
		.tabs {
			gap: 0;
		}
		.board button[data-thread] {
			padding-inline: 0.8rem;
		}
	}
	@media (max-width: 800px) {
		.sticky {
			position: sticky;
			top: -0.2rem;
			z-index: 3;
			display: flex;
			align-items: center;
			justify-content: space-between;
			background: var(--sy-canvas);
			gap: 0.25rem;
			flex-wrap: wrap;
		}
		.story {
			scroll-padding-top: 3rem;
		}

		.board {
			display: block;
		}
		.board nav,
		.story {
			height: 100%;
			border-right: 0;
		}
		.board:not(.browsing) nav,
		.board.browsing .story {
			display: none;
		}
		.story {
			padding: 0.2rem 1rem 1.2rem;
			scrollbar-gutter: auto;
		}
		.story .select {
			display: inline-flex;
			color: var(--sy-accent);
			padding-inline: 0;
		}
		.category {
			float: right;
			border: 0;
			margin: 0;
			padding: 0;
			min-height: 42px;
			font-size: 0.8rem;
		}
		h3 {
			clear: both;
		}
		.board .tabs button {
			padding-inline: 0.86rem;
		}
		.trial {
			padding-left: 1.35rem;
		}
		.node {
			left: -2.21rem;
			width: 1.65rem;
			height: 1.65rem;
		}
		.who {
			min-height: 1.65rem;
		}
		.timeline {
			margin-left: 0.8rem;
		}
		.steps {
			margin: 0.85rem 0 0.55rem;
		}
		.detail {
			font-size: 0.85rem;
		}
		.events li {
			padding: 0.32rem 0.48rem;
		}
		.events li span {
			font-size: 0.75rem;
		}
	}
	@media (max-height: 670px) and (max-width: 800px) {
		.story {
			padding-inline: 0.75rem;
		}
		.board {
			font-size: 0.83rem;
		}
		.goal {
			margin-top: 0.15rem;
		}
		h3 {
			font-size: 1.05rem;
		}
		.steps {
			margin: 0.6rem 0 0.25rem;
		}
		.steps li {
			font-size: 0.75rem;
			gap: 0.15rem;
		}
		.next {
			padding: 0.26rem 0 0.3rem;
		}
		.section-title {
			margin: 0.12rem 0 0;
		}
		.trial > summary {
			padding-block: 0.28rem;
		}
		.node {
			top: 0.28rem;
		}
		.events li > div {
			gap: 0.04rem 0.4rem;
		}
	}
</style>
