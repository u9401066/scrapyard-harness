<!-- Scrapyard read-only verification evidence, Apache-2.0. -->
<script lang="ts">
	import { onMount } from "svelte";
	import type { TaskRoute, WorkBoard } from "@scrapyard/protocol";
	import { workflowState } from "@scrapyard/client/presentation";
	import Refresh from "~icons/lucide/refresh-cw";
	let {
		sid,
		repo,
		route,
		checkpoint,
		api,
		changes,
	}: {
		sid: string;
		repo: string;
		route: TaskRoute;
		checkpoint: string | undefined;
		api: <T>(path: string, body?: object) => Promise<T>;
		changes: () => void;
	} = $props();
	let item = $state<WorkBoard["items"][number]>(),
		loading = $state(false),
		failed = $state(false);
	const member = $derived(item?.members.find((m) => m.sessionId === sid && m.repoId === repo));
	async function read() {
		if (loading) return;
		loading = true;
		failed = false;
		item = undefined;
		try {
			const board = await api<WorkBoard>("workspace/projects/work", { action: "read" });
			item = board.items.find((w) =>
				w.members.some((m) => m.sessionId === sid && m.repoId === repo)
			);
		} catch {
			failed = true;
		} finally {
			loading = false;
		}
	}
	onMount(() => {
		void read();
	});
</script>

<section class="evidence" aria-label="驗證證據">
	<header>
		<h3>計畫驗證條件</h3>
		<span
			>{route.steps.filter((s) => s.status === "DONE").length} / {route.steps.length} 步完成</span
		>
	</header>
	<p>步驟完成只代表執行狀態。測試是否通過，請核對對應版本的紀錄。</p>
	{#each route.steps as s (s.id)}
		<article>
			<span class="sy-state" data-tone={workflowState(s.status).tone}
				>{workflowState(s.status).label}</span
			><strong>{s.title}</strong>
			<p>{s.verification || "這一步未指定驗證條件。"}</p>
		</article>
	{:else}<p>目前沒有計畫步驟。</p>{/each}
	<header>
		<h3>工作樹變更</h3>
		{#if checkpoint}<button onclick={changes}>查看變更</button>{/if}
	</header>
	<p>
		{checkpoint
			? "最新檢查點 " + checkpoint.slice(0, 8) + " 可在「變更」檢視。"
			: "尚未產生檢查點。"}
	</p>
	<header>
		<h3>基準版本的環境驗證</h3>
		<button aria-label="重新讀取驗證紀錄" disabled={loading} onclick={read}><Refresh /></button>
	</header>
	{#if loading}<p role="status">正在讀取驗證紀錄…</p>
	{:else if failed}<p role="alert">無法讀取驗證紀錄，請確認連線後重試。</p>
	{:else if item && member}
		<p>{item.objective} · {repo} @ {member.sha.slice(0, 8)}</p>
		<p>驗收條件 · {item.acceptance}</p>
		<p>以下結果只適用於各自的基準版本，沒有驗證 Agent 後續修改。</p>
		{#each member.environments as profile (profile.version)}
			<article>
				<strong
					>v{profile.version} · {profile.recipe === "test" ? "測試" : "建置與測試"} · {profile.seconds}
					秒</strong
				>
				{#if profile.receipt}
					{@const receipt = profile.receipt}
					<p>
						<span class="sy-state" data-tone={receipt.stage === "passed" ? "success" : "error"}
							>{receipt.stage === "passed" ? "基準驗證通過" : "停止於 " + receipt.stage}</span
						>
						· {receipt.sha.slice(0, 8)} · {receipt.ms} ms
					</p>
					<p>
						鎖檔 {receipt.lockHash?.slice(0, 10) ?? "—"} · {new Date(receipt.at).toLocaleString()}
					</p>
					{#if receipt.sha !== member.sha}<p>這筆紀錄與工作基準不同。</p>{/if}
				{:else}<p>尚無執行紀錄</p>{/if}
			</article>
		{:else}<p>還沒有環境版本。可在「專案」的工作項目中設定。</p>{/each}
	{:else}<p>此對話沒有連結專案工作，沒有可核對的基準紀錄。</p>{/if}
</section>

<style>
	.evidence {
		font-size: 14px;
		overflow-wrap: anywhere;
		line-height: 1.65;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-top: 24px;
		flex-wrap: wrap;
	}
	header:first-child {
		margin-top: 0;
	}
	h3 {
		font-size: 16px;
		font-weight: 650;
	}
	p,
	header span {
		font-size: 13px;
		color: var(--sy-muted);
		margin: 5px 0;
	}
	article {
		border-bottom: 1px solid var(--sy-border);
		padding: 12px 0;
	}
	article > span {
		margin-right: 8px;
		font-size: 12px;
	}
	button {
		color: var(--sy-accent);
		border-radius: 8px;
		padding: 6px 9px;
		background: var(--soft);
	}
	button :global(svg) {
		width: 16px;
		height: 16px;
	}
</style>
