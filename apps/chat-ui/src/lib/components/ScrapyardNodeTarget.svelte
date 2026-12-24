<!-- SPDX-License-Identifier: Apache-2.0 -->
<script module lang="ts">
	import type { IdeLanguage, IdeNode, IdePresence, IdeTool } from "@scrapyard/protocol";

	export const toolNames: Record<IdeTool, string> = {
		diagnostics: "診斷",
		navigation: "導覽",
		refactor: "重構",
		patch: "套用變更",
		command: "命令",
	};

	export function nodeLabel(node: IdeNode, index: number) {
		return `#${index + 1} ${node.location === "local" ? "本機" : "遠端"} · ${node.key.slice(0, 6)}`;
	}

	export function unavailable(
		ide: IdePresence | undefined,
		target: string,
		tool: "diagnostics" | "patch",
		language: IdeLanguage | "" = ""
	) {
		if (!ide) return "等待 IDE 重新連線並同步節點。";
		if (!target && ide.node && !ide.pool)
			return tool === "patch" ? "" : "這個節點尚未提供診斷能力清單，請更新 VS Code 擴充套件。";
		const pool = ide.pool ?? [];
		const choices = target ? pool.filter((node) => node.key === target) : pool;
		if (target && !choices.length) return "指定節點已離線，請重新選擇。";
		if (!choices.length) return "請先在 VS Code 連接這個對話的工作樹。";
		const capable = choices.filter((node) => node.tools.includes(tool));
		if (!capable.length) return `所選範圍不支援「${toolNames[tool]}」，請改選其他節點。`;
		const matches = language
			? capable.filter((node) => node.languages.includes(language))
			: capable;
		if (!matches.length) return "所選節點沒有這個語言的線索，請改選語言或節點。";
		const known = matches.filter((node) => node.last?.outcome !== "unknown");
		if (!known.length) return "上次結果未知，請先檢查工作樹並重新連接 IDE。";
		if (known.every((node) => node.active)) return "可用節點忙碌中，請稍候或改選節點。";
		return "";
	}
</script>

<script lang="ts">
	let {
		ide,
		target = $bindable(""),
		label,
		disabled = false,
	}: { ide?: IdePresence; target: string; label: string; disabled?: boolean } = $props();
	const nodes = $derived(ide?.pool ?? []);
	const missing = $derived(!!target && !nodes.some((node) => node.key === target));
	// Keep an explicit selection after disconnect. Even the same ticket must be reselected.
	$effect(() => {
		if (missing && target !== "offline") target = "offline";
	});
</script>

<label>
	{label}
	<select bind:value={target} disabled={disabled || !nodes.length}>
		<option value="">自動選擇</option>
		{#if missing}<option value={target} disabled>已離線，請重新選擇</option>{/if}
		{#each nodes as node, index (node.key)}
			<option value={node.key}>{nodeLabel(node, index)}{node.active ? "（忙碌）" : ""}</option>
		{/each}
	</select>
</label>

<style>
	label {
		display: grid;
		gap: 5px;
		min-width: 0;
		max-width: 100%;
	}
	select {
		width: 100%;
		min-width: 0;
		min-height: 40px;
		font: inherit;
		background: var(--sy-canvas, Canvas);
		color: inherit;
		border: 1px solid var(--sy-border);
		border-radius: 8px;
		padding-inline: 8px;
	}
</style>
