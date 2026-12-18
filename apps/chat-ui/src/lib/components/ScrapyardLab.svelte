<!-- Scrapyard • Apache-2.0 -->
<script lang="ts">
	import { onMount, untrack } from "svelte";
	import type { ContextPolicy, ContextReport, WorkspaceIntegrations } from "@scrapyard/protocol";
	import fixture from "./context-fixture.json";
	import Pin from "~icons/lucide/pin";
	import Chart from "~icons/lucide/chart-no-axes-column";
	import Sliders from "~icons/lucide/sliders-horizontal";
	let {
		data,
		api,
		onminimal,
		comparison,
		applied,
	}: {
		comparison?: { agent: string; name?: string };
		applied: string;
		data: WorkspaceIntegrations;
		api: <T>(path: string, body?: object) => Promise<T>;
		onminimal: () => void;
	} = $props();
	let selected = $state(untrack(() => comparison?.agent ?? "")),
		excluded = $state<string[]>(untrack(() => (comparison?.name ? [comparison.name] : [])));
	const agent = $derived(
		data.agents.find((a) => a.name === selected) ??
			data.agents.find((a) => a.role === "coder") ??
			data.agents[0]
	);
	const removed = $derived(
		new Set(
			data.pluginControls
				.filter((c) => c.enabled && excluded.includes(c.name))
				.flatMap((c) => c.tools)
		)
	);
	const lost = $derived(agent?.eligible.filter((name) => removed.has(name)) ?? []);
	const route = $derived(agent?.selected.filter((name) => removed.has(name)) ?? []);
	let report = $state<ContextReport>(),
		edit = $state<ContextPolicy>(),
		busy = $state(false),
		notice = $state(""),
		error = $state(false);
	let mounted = false;
	async function sync(change?: ContextPolicy) {
		const id = data.sessionId;
		if (!id || busy) return;
		busy = true;
		notice = "";
		error = false;
		try {
			const value = await api<ContextReport>(
				"sessions/" + id + (change ? "/context-policy" : "/context"),
				change ? { ...change, action: "set" } : undefined
			);
			if (!mounted || data.sessionId !== id) return;
			if (
				value.sessionId !== id ||
				!value.policy ||
				(change && value.policy.version !== change.version + 1)
			)
				throw Error("scope");
			const reroute = change && !!value.policy.minimal !== !!report?.policy?.minimal;
			report = value;
			edit = { ...value.policy };
			if (change) notice = "已儲存於這個對話。";
			if (reroute) onminimal();
		} catch {
			error = true;
			notice = "狀態可能已更新。請重新讀取後再試。";
		} finally {
			busy = false;
		}
	}
	onMount(() => {
		mounted = true;
		void sync();
		return () => {
			mounted = false;
		};
	});
	const pins = $derived(report?.policy?.pins ?? []);
	const dirty = $derived(
		!!edit &&
			!!report?.policy &&
			((edit.editor ?? "auto") !== (report.policy.editor ?? "auto") ||
				!!edit.minimal !== !!report.policy.minimal ||
				!!edit.recall !== !!report.policy.recall ||
				edit.strategy !== report.policy.strategy)
	);
	function pin(id: number) {
		if (!report?.policy || dirty) return;
		void sync({
			...report.policy,
			pins: pins.includes(id) ? pins.filter((n) => n !== id) : [...pins, id],
		});
	}
</script>

<div class="lab">
	{#if agent}
		<section>
			<header>
				<h4><Chart />外掛移除試驗</h4>
				<select
					aria-label="試驗角色"
					value={agent.name}
					onchange={(e) => (selected = e.currentTarget.value)}
					>{#each data.agents as a}<option value={a.name}>{a.name}</option>{/each}</select
				>
			</header>
			<p>勾選要暫時移除的外掛。只在瀏覽器試算，保留目前權限。</p>
			<div class="choices">
				{#each data.pluginControls as c}
					<label class:off={!c.enabled}
						><input
							type="checkbox"
							aria-label={"移除 " + c.name}
							value={c.name}
							bind:group={excluded}
							disabled={!c.enabled}
						/>{c.name.replace(/^scrapyard-/, "")}{c.enabled ? "" : " · 已停用"}</label
					>
				{:else}<p>目前沒有可調整的外掛。</p>{/each}
			</div>
			<div class="delta" aria-live="polite">
				<strong>少了 {lost.length} 項可用工具</strong>
				<span>角色可用 {agent.eligible.length} → {agent.eligible.length - lost.length}</span>
				<span
					>{applied ? "任務預覽" : "預設路由"}
					{agent.selected.length} → {agent.selected.length - route.length}</span
				>
			</div>
			{#if lost.length}<code>{lost.join(" · ")}</code>{/if}
		</section>
	{/if}
	{#if data.sessionId && data.assembly && agent}
		{@const assembly = data.assembly}
		{@const steps = assembly.strategies.filter((s) => s.role === agent.role)}
		<section>
			<h4>本對話的執行紀錄</h4>
			<p>全對話累計核心失敗 {assembly.failures} 次 · 過期租約回收 {assembly.recovered} 次</p>
			{#if steps.length}
				<table>
					<thead
						><tr><th>{agent.role} 角色</th><th>步數</th><th>有回報</th><th>快取 / 輸入</th></tr
						></thead
					>
					<tbody
						>{#each steps as s}<tr
								><td>{s.strategy}</td><td>{s.steps}</td><td>{s.measured}</td><td
									>{s.measured ? s.cached + " / " + s.input : "未回報"}</td
								></tr
							>{/each}</tbody
					>
				</table>
				<p>採用提供者回報的 token 數。同角色共用統計，不同任務的成本不能直接當成能力增益。</p>
			{:else}<p>尚無這個角色的策略紀錄。</p>{/if}
		</section>
	{/if}
	<section>
		<h4>離線證據回查 · 3 道配對題</h4>
		<p>三種方法都讀相同紀錄，由固定程式抽取答案。欄位齊全算完成，全部吻合才算正確。</p>
		<table>
			<thead><tr><th>輸入</th><th>完成</th><th>正確</th><th>回查</th><th>總字元</th></tr></thead>
			<tbody
				>{#each fixture as row}<tr
						><td
							>{row.arm === "full" ? "全文" : row.arm === "recall" ? "摘要加回查" : "只留摘要"}</td
						><td>{row.completed}/{row.attempted}</td><td><b>{row.exact}/{row.attempted}</b></td><td
							>{row.lookups}</td
						><td>{row.chars.toLocaleString()}</td></tr
					>{/each}</tbody
			>
		</table>
		<p>版本回歸結果 · 未呼叫模型。可執行 <code>npm run eval:context -- --fixture</code> 重現。</p>
	</section>
	<section>
		<header>
			<h4><Sliders />對話策略</h4>
			{#if data.sessionId}<button disabled={busy} onclick={() => sync()}>重新讀取</button>{/if}
		</header>
		{#if !data.sessionId}<p>在設定範圍選擇對話，即可設定閱讀、記憶及工具偏好。</p>
		{:else}
			{#if busy}<p role="status">處理中…</p>{:else if notice}<p role="status" class:warn={error}>
					{notice}
				</p>{/if}
			{#if edit && report}
				<fieldset disabled={busy || error}>
					<div class="choices">
						<label
							>閱讀策略<select
								aria-label="閱讀策略"
								value={edit.strategy ?? ""}
								onchange={(e) => {
									const v = e.currentTarget.value;
									if (v) edit!.strategy = v as ContextPolicy["strategy"];
									else delete edit!.strategy;
								}}
							>
								<option value="">繼承專案設定</option><option value="sliding">逐輪縮減</option
								><option value="batch">批次縮減</option><option value="brief">摘要優先</option
								><option value="adaptive">自適應</option></select
							></label
						>
						<label
							>編輯格式<select aria-label="編輯格式" bind:value={edit.editor}
								><option value="auto">自動</option><option value="unified">統一差異</option><option
									value="search-replace">搜尋取代</option
								><option value="whole-file">小檔整檔提案</option></select
							></label
						>
					</div>
					<label
						><input
							type="checkbox"
							bind:checked={edit.minimal}
						/>精簡角色工具，限搜尋、讀檔、列目錄、套用修補</label
					>
					<label><input type="checkbox" bind:checked={edit.recall} />回查本對話的舊問答</label>
					<p>閱讀與工具偏好適用於程式任務。下次啟動角色才會更新工具及編輯格式。</p>
					<button class="save" disabled={!dirty} onclick={() => sync(edit)}>儲存對話策略</button>
					{#if report.policy?.recall}
						<details open>
							<summary>記憶來源 · 釘選 {pins.length}/4</summary>
							{#each report.memory ?? [] as card}
								{@const pinned = pins.includes(card.answer)}
								<div class="card">
									<div>
										<b>段 {card.group} · {card.title}</b>
										<p>#{card.answer} {card.brief}</p>
									</div>
									<button
										disabled={dirty || (!pinned && pins.length >= 4)}
										aria-pressed={pinned}
										aria-label={(pinned ? "取消釘選" : "釘選") + "回答 " + card.answer}
										onclick={() => pin(card.answer)}><Pin />{pinned ? "已釘選" : "釘選"}</button
									>
								</div>
							{:else}<p>目前沒有可回查的文字問答。</p>{/each}
						</details>
					{/if}
				</fieldset>
				<p>
					最近策略 {report.meter?.strategy ?? "尚未記錄"} · 快取 {report.cache
						? report.cache.cached + " / " + report.cache.input + " tokens"
						: "未回報"} · 首段延遲 {report.meter?.firstDeltaMs === undefined
						? "未回報"
						: report.meter.firstDeltaMs + " ms"}
				</p>
			{/if}
		{/if}
	</section>
</div>

<style>
	.lab {
		display: grid;
		gap: 14px;
		font-size: 13px;
	}
	section {
		border: 1px solid var(--line);
		border-radius: 14px;
		padding: 16px;
		min-width: 0;
	}
	h4,
	header,
	.delta,
	label,
	.choices,
	.card {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	h4 {
		font-size: 15px;
		font-weight: 650;
	}
	header,
	.card {
		justify-content: space-between;
	}
	p,
	.delta {
		color: var(--sy-muted);
		margin: 7px 0;
	}
	.delta {
		background: var(--soft);
		padding: 10px 12px;
		border-radius: 8px;
		gap: 12px;
	}
	b,
	strong {
		color: var(--sy-accent);
	}
	label {
		margin: 5px 0;
		cursor: pointer;
		flex-wrap: nowrap;
	}
	.choices {
		gap: 4px 16px;
	}
	input {
		accent-color: var(--sy-accent);
	}
	select {
		border: 1px solid var(--line);
		padding: 6px 9px;
		background: var(--sy-canvas);
		color: var(--sy-text);
		border-radius: 8px;
		max-width: 100%;
	}
	fieldset {
		min-width: 0;
	}
	.off {
		opacity: 0.62;
	}
	table {
		width: 100%;
		font-variant-numeric: tabular-nums;
		text-align: right;
		font-size: 13px;
		margin: 10px 0;
	}
	td,
	th {
		border-bottom: 1px solid var(--line);
		padding: 7px 0;
	}
	:is(td, th):first-child {
		text-align: left;
	}
	.warn {
		color: var(--sy-text);
		font-weight: 650;
	}
	.save,
	button[aria-pressed="true"] {
		background: var(--sy-accent);
		color: var(--sy-canvas);
	}
	.card {
		border-bottom: 1px solid var(--line);
		padding: 10px 0;
	}
	.card div {
		flex: 1;
		min-width: 120px;
	}
	details {
		margin: 12px 0;
	}
	summary {
		cursor: pointer;
		font-weight: 600;
	}
	@media (max-width: 550px) {
		section {
			padding: 10px;
		}
		table {
			font-size: 12px;
		}
	}
</style>
