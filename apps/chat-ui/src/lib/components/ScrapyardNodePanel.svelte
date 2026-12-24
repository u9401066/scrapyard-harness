<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import {
		ideCheckRequestSchema,
		ideCheckResultSchema,
		type IdeCheckResult,
		type IdeLanguage,
		type IdePresence,
	} from "@scrapyard/protocol";
	import { uuid } from "zod";
	import NodeTarget, { nodeLabel, toolNames, unavailable } from "./ScrapyardNodeTarget.svelte";

	let {
		id,
		expanded,
		session,
		ide,
		api,
	}: {
		id: string;
		expanded: boolean;
		session: string;
		ide?: IdePresence;
		api?: (path: string, body: object) => Promise<unknown>;
	} = $props();

	const outcomes = { succeeded: "成功", failed: "失敗", unknown: "結果未知" };
	const nodes = $derived(ide?.pool ?? []);
	const diagnostics = $derived(nodes.filter((node) => node.tools.includes("diagnostics")));
	const languages = $derived(
		Array.from(new Set(diagnostics.flatMap((node) => node.languages))).sort()
	);
	let target = $state("");
	let language = $state<IdeLanguage | "">("");
	let pending = $state.raw<Set<string>>();
	let result = $state.raw<IdeCheckResult>();
	let problem = $state("");
	const issue = $derived(unavailable(ide, target, "diagnostics", language));
	const ready = $derived(!!api && uuid().safeParse(session).success && !issue && !pending);
	// A stale response must never appear as a result from a replacement node.
	$effect(() => {
		if (!ide) problem = "";
		if (result && !nodes.some((node) => node.key === result?.key)) result = undefined;
		if (pending && !nodes.some((node) => pending?.has(node.key))) pending = undefined;
	});

	async function check() {
		if (!api || !ready) return;
		const candidates = new Set(
			diagnostics
				.filter(
					(node) =>
						(!target || node.key === target) &&
						!node.active &&
						node.last?.outcome !== "unknown" &&
						(!language || node.languages.includes(language))
				)
				.map((node) => node.key)
		);
		const request = ideCheckRequestSchema.parse({
			...(target && { target }),
			...(language && { language }),
		});
		pending = candidates;
		result = undefined;
		problem = "";
		try {
			const data = await api("sessions/" + session + "/node/check", request);
			if (pending !== candidates) return;
			const response = ideCheckResultSchema.safeParse(data);
			if (
				!response.success ||
				!candidates.has(response.data.key) ||
				!nodes.some((node) => node.key === response.data.key)
			) {
				problem = "無法確認診斷結果的節點，請重新檢查。";
				return;
			}
			result = response.data;
		} catch {
			if (pending === candidates) problem = "診斷未完成，請確認節點與語言服務後再試。";
		} finally {
			if (pending === candidates) pending = undefined;
		}
	}
</script>

<section {id} hidden={!expanded} aria-label="IDE 節點與診斷">
	<div class="panel">
		<div class="controls">
			<NodeTarget {ide} bind:target label="診斷節點" disabled={!!pending} />
			<label
				>語言
				<select bind:value={language} disabled={!!pending || !nodes.length}>
					<option value="">不限語言</option>
					{#if language && !languages.includes(language)}<option disabled value={language}
							>請重選語言</option
						>{/if}
					{#each languages as name (name)}<option value={name}>{name}</option>{/each}
				</select>
			</label>
			<button type="button" disabled={!ready} onclick={check}>
				{pending ? "診斷中…" : "執行診斷"}
			</button>
		</div>
		{#if issue && !pending}<p class="hint">{issue}</p>{/if}
		{#if problem}<p role="alert">{problem}</p>{/if}
		{#if result}
			<p role="status">
				診斷摘要 · {result.key.slice(0, 6)} · {result.files} 個檔案 · {result.errors} 個錯誤 · {result.warnings}
				個警告 · {result.ms} ms
			</p>
		{/if}
		{#if nodes.length}
			<ul aria-label="工作樹節點">
				{#each nodes as node, index (node.key)}
					<li>
						<div class="title">
							<strong>{nodeLabel(node, index)}</strong>
							<span class:busy={!!node.active}
								>{node.active ? toolNames[node.active] + "中" : "閒置"}</span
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
				{/each}
			</ul>
			<p>
				自動選擇優先使用延遲較低的閒置節點。語言清單只提供線索，診斷統計無法確認語言服務是否正常。
			</p>
		{/if}
	</div>
</section>

<style>
	section {
		flex: none;
		overflow: auto;
		overscroll-behavior: contain;
		max-height: min(52dvh, 26rem);
		border-bottom: 1px solid var(--sy-border);
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
	}
	.panel {
		display: grid;
		gap: 10px;
		padding: 12px clamp(10px, 2vw, 24px);
		max-width: 68rem;
		margin-inline: auto;
		overflow-wrap: anywhere;
	}
	.controls {
		display: grid;
		grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr) auto;
		align-items: end;
		gap: 8px;
	}
	label {
		min-width: 0;
		display: grid;
		gap: 5px;
	}
	select,
	button {
		font: inherit;
		color: inherit;
		min-width: 0;
		min-height: 40px;
		border: 1px solid var(--sy-border);
		border-radius: 8px;
		background: var(--sy-canvas, Canvas);
		padding-inline: 8px;
	}
	button {
		color: var(--sy-accent);
		background: color-mix(in srgb, var(--sy-accent) 9%, var(--sy-canvas));
		font-weight: 600;
		padding-inline: 16px;
		cursor: pointer;
	}
	button:disabled {
		color: var(--sy-muted);
		background: transparent;
		cursor: not-allowed;
	}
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
	.hint,
	.busy,
	[role="status"] {
		color: var(--sy-accent);
	}
	[role="alert"] {
		color: var(--sy-error);
	}
	@media (max-width: 520px) {
		.controls {
			grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
		}
		button {
			grid-column: 1 / -1;
		}
	}
</style>
