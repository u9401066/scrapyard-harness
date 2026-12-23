<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import type { ImprovementProgress } from "@scrapyard/protocol";
	import { untrack } from "svelte";
	import { presentImprovement } from "@scrapyard/client/presentation";
	import Activity from "~icons/lucide/activity";
	let { progress, expanded = false }: { progress: ImprovementProgress; expanded?: boolean } =
		$props();
	let open = $state(untrack(() => expanded));
	const view = $derived(presentImprovement(progress));
</script>

<details class="improvement" bind:open>
	<summary aria-label="Glimmer 自主改進進度">
		<span class="heading"
			><Activity /><b>Glimmer</b><span
				class:warning={[
					"unavailable",
					"stale",
					"worker-error",
					"service-or-version-unavailable",
					"safety-stop",
					"disk-low",
				].includes(progress.state)}
				class="state">{view.state}</span
			></span
		>
		<span class="caption">{view.summary}　{view.checked}</span>
	</summary>
	{#if view.directions.length}
		<details class="areas">
			<summary>各方向的提案與審查</summary>
			{#each view.directions as direction}<p>{direction}</p>{/each}
		</details>
	{/if}
	{#if view.details.length}
		<h3>最近 {view.details.length} 輪</h3>
		<p>執行結束仍需通過行為測試與審查。此處只顯示進度，不會合併變更。</p>
		{#each view.details as row (row.id)}
			<details class="trial">
				<summary
					><span class="name">{row.title}</span><span class="result">{row.status}</span><time
						>{row.time}</time
					></summary
				>
				{#each row.lines as line}<p>{line}</p>{/each}
			</details>
		{/each}
	{/if}
</details>

<style>
	.improvement {
		margin: 0.65rem 1rem 0.8rem;
		border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
		border-radius: 12px;
		background: color-mix(in srgb, #62ae97 6%, transparent);
		font-size: 0.86rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	summary {
		cursor: pointer;
		padding: 0.85rem 1rem;
		line-height: 1.5;
	}
	summary::marker {
		color: #6c9f90;
	}
	summary:hover {
		background: color-mix(in srgb, currentColor 4%, transparent);
	}
	.heading {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 0.55rem;
		align-items: center;
		vertical-align: middle;
	}
	.heading :global(svg) {
		color: #559e87;
	}
	.heading b {
		font-size: 0.95rem;
	}
	.state {
		border-radius: 6px;
		background: color-mix(in srgb, #68b69c 18%, transparent);
		padding: 0.12rem 0.45rem;
		font-weight: 600;
	}
	.state.warning {
		background: color-mix(in srgb, #da9e3e 22%, transparent);
	}
	.caption,
	time {
		display: block;
		font-variant-numeric: tabular-nums;
		opacity: 0.79;
		font-size: 0.78rem;
		margin: 0.3rem 0 0 1.1rem;
	}
	.areas,
	.trial {
		border-top: 1px solid color-mix(in srgb, currentColor 13%, transparent);
	}
	p {
		font-size: 0.8rem;
		line-height: 1.55;
		margin: 0 1rem 0.65rem;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	h3 {
		font-weight: 600;
		margin: 0.35rem 1rem;
	}
	.name {
		font-weight: 600;
	}
	.result {
		margin-left: 0.75rem;
		opacity: 0.85;
	}
	@media (max-width: 540px) {
		.improvement {
			margin: 0.4rem;
		}
		.caption {
			margin-left: 0;
		}
		.heading {
			gap: 0.4rem;
		}
		summary {
			padding: 0.7rem;
		}
		.state {
			font-size: 0.78rem;
		}
		.heading :global(svg) {
			display: none;
		}
	}
</style>
