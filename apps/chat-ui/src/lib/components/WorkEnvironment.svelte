<!-- Scrapyard isolated project verification. Apache-2.0. -->
<script lang="ts">
	import type { WorkItem, WorkRequest } from "@scrapyard/protocol";
	let {
		id,
		member,
		busy,
		send,
	}: {
		id: string;
		member: WorkItem["members"][number];
		busy: boolean;
		send: (r: WorkRequest) => Promise<void>;
	} = $props();
	let recipe = $state<"test" | "build-test">("build-test"),
		seconds = $state<30 | 60 | 90>(90),
		downloads = $state(false);
	let profiles = $derived(member.environments ?? []);
	function check(version: number) {
		if (
			confirm(
				"在斷網容器執行 " +
					member.repoId +
					" 的第 " +
					version +
					" 版設定？會執行儲存庫腳本。" +
					(downloads ? "主機會先下載缺少的 npm 套件。" : "不允許下載。")
			)
		)
			void send({
				action: "verify",
				id,
				repoId: member.repoId,
				version,
				approved: true,
				downloads,
			});
	}
</script>

<details>
	<summary>驗證環境 · {profiles.length ? "第 " + profiles[0].version + " 版" : "尚未設定"}</summary>
	<fieldset disabled={busy}>
		<small
			>固定 Node.js 24 映像 · 唯讀輸入 · 斷網 · 2 CPU · 1536 MiB。使用已提交版本和
			package-lock.json，結束後刪除容器。</small
		>
		<div>
			<select aria-label="驗證方式" bind:value={recipe}
				><option value="build-test">安裝、建置與測試</option><option value="test">安裝與測試</option
				></select
			>
			<select aria-label="時間上限" bind:value={seconds}
				>{#each [30, 60, 90] as n}<option value={n}>{n} 秒</option>{/each}</select
			>
			<button
				onclick={() =>
					send({
						action: "environment",
						id,
						repoId: member.repoId,
						version: profiles[0]?.version ?? 0,
						recipe,
						seconds,
					})}>儲存環境版本</button
			>
		</div>
		{#if profiles.length}<label
				><input type="checkbox" bind:checked={downloads} /> 允許主機補齊已鎖定的 npm 快取</label
			>{/if}
		{#each profiles as p}
			<div>
				<b>v{p.version}</b><span
					>{p.recipe === "test" ? "測試" : "建置與測試"} · {p.seconds} 秒</span
				>
				<code title={p.image}>{p.image.split(":").at(-1)?.slice(0, 10)}</code>
				<button onclick={() => check(p.version)}>隔離驗證</button>
			</div>
			{#if p.receipt}<p>
					{p.receipt.stage === "passed" ? "驗證通過" : "停止於 " + p.receipt.stage} · {p.receipt.ms} ms
					· {p.receipt.sha.slice(0, 8)} · 鎖檔 {p.receipt.lockHash?.slice(0, 10) ?? "—"} · {new Date(
						p.receipt.at
					).toLocaleString("zh-TW")}
				</p>{/if}
		{/each}
	</fieldset>
</details>

<style>
	details {
		flex-basis: 100%;
		font-size: 13px;
	}
	summary {
		cursor: pointer;
		color: var(--sy-accent);
	}
	fieldset {
		min-width: 0;
		background: var(--tint);
		border-radius: 10px;
		padding: 10px;
		margin-top: 8px;
	}
	div {
		display: flex;
		align-items: center;
		gap: 7px;
		flex-wrap: wrap;
		margin: 8px 0;
	}
	select {
		padding: 7px;
		border: 1px solid var(--line);
		border-radius: 7px;
		background: var(--sy-canvas);
		color: var(--sy-text);
	}
	small {
		line-height: 1.6;
	}
	button {
		background: var(--sy-canvas);
		border: 1px solid var(--line);
	}
</style>
