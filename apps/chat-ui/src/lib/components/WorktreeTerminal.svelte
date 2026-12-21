<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import type { TaskRoute, WorktreeInspection, WorktreeProbe } from "@scrapyard/protocol";
	import ScrapyardDiagnostics from "./ScrapyardDiagnostics.svelte";
	import Close from "~icons/lucide/x";
	import Terminal from "~icons/lucide/square-terminal";
	let {
		sid,
		route,
		archived,
		api,
		close,
	}: {
		sid: string;
		route: TaskRoute | null;
		archived: boolean;
		api: (path: string, body: object) => Promise<WorktreeInspection>;
		close: () => void;
	} = $props();
	let checking = $state(false);
	let result = $state<WorktreeInspection>();
	let failed = $state(false);
	const enabled = $derived(
		!!route?.planSeq && route.workflowMode === "ACT" && !archived && route.status !== "FAILED"
	);
	async function inspect(probe: WorktreeProbe["probe"]) {
		if (checking || !enabled || !route?.planSeq) return;
		checking = true;
		failed = false;
		result = undefined;
		const planSeq = route.planSeq;
		try {
			const output = await api("sessions/" + sid + "/terminal/inspect", { probe, planSeq });
			if (output.sessionId !== sid || output.planSeq !== planSeq || output.probe !== probe)
				throw new Error("Stale inspection");
			result = output;
		} catch {
			failed = true;
		} finally {
			checking = false;
		}
	}
</script>

<section class="shrink-0 overflow-y-auto border-t px-4 py-2 text-sm" aria-label="工作樹終端">
	<div class="flex flex-wrap items-center gap-2">
		<Terminal /><b class="mr-auto">工作樹終端</b>
		<button disabled={!enabled || checking} onclick={() => inspect("runtime")}>Node 版本</button>
		<button disabled={!enabled || checking} onclick={() => inspect("workspace")}>檢查根目錄</button>
		<button aria-label="關閉工作樹終端" onclick={close}><Close /></button>
	</div>
	<div role="status" class="my-1 text-xs">
		{#if !enabled}核准遠端專案計畫後，可執行唯讀檢查。
		{:else if checking}檢查中…
		{:else if failed}檢查失敗，請確認工作樹、暫停狀態與 Smart Terminal 外掛。
		{:else if result}
			<code>Node {result.node} · {result.durationMs} ms</code>
			{#if result.workspace}
				<p>
					{result.workspace.files} 個檔案 · {result.workspace.directories} 個資料夾 · {result.workspace.manifests.join(
						"、"
					) || "未找到常見專案設定檔"}
				</p>
			{/if}
		{:else}僅檢查執行環境及目錄項目，不讀取檔案內容。{/if}
	</div>
	<ScrapyardDiagnostics id={sid} />
</section>

<style>
	section {
		border-color: var(--sy-border);
		max-height: 32dvh;
	}
	button {
		display: flex;
		align-items: center;
		padding: 0.35rem 0.5rem;
		border-radius: 0.4rem;
		font-size: 0.8rem;
		background: var(--soft);
	}
	button:disabled {
		opacity: 0.55;
	}
	button:enabled:hover {
		outline: 1px solid var(--sy-accent);
	}
</style>
