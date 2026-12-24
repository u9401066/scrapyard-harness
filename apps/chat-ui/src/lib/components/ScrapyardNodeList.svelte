<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import type { IdeNode } from "@scrapyard/protocol";
	import { nodeLabel, toolNames } from "./ScrapyardNodeTarget.svelte";
	let { nodes, visible }: { nodes: IdeNode[]; visible?: Set<string> } = $props();
	const outcomes = { succeeded: "成功", failed: "失敗", unknown: "結果未知" };
</script>

<ul aria-label="工作樹節點">
	{#each nodes as node, index (node.key)}
		{#if !visible || visible.has(node.key)}
			<li>
				<div class="title">
					<strong>{nodeLabel(node, index)}</strong>
					<span class:busy={!!node.active} class:unknown={node.last?.outcome === "unknown"}
						>{node.active
							? toolNames[node.active] + "中"
							: node.last?.outcome === "unknown"
								? "待確認"
								: "閒置"}</span
					>
					<span>{node.latencyMs === null ? "延遲未知" : node.latencyMs + " ms"}</span>
				</div>
				<p>{node.tools.map((tool) => toolNames[tool]).join("、") || "尚未提供工具"}</p>
				<p>{node.languages.join("、") || "尚無語言線索"}</p>
				{#if node.last}
					<p>
						上次{toolNames[node.last.tool]} · {outcomes[node.last.outcome]} · {node.last.ms} ms
					</p>
				{/if}
			</li>
		{/if}
	{/each}
</ul>

<style>
	ul {
		display: grid;
		gap: 8px;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr));
		padding: 0;
		margin: 0;
		list-style: none;
	}
	li {
		border: 1px solid var(--sy-border);
		border-radius: 10px;
		padding: 10px 12px;
	}
	.title {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		margin-bottom: 4px;
	}
	strong {
		margin-right: auto;
	}
	p {
		color: var(--sy-muted);
		margin: 0;
	}

	.busy {
		color: var(--sy-accent);
	}
	.unknown {
		color: var(--sy-attention);
	}
</style>
