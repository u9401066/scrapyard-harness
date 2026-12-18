<!-- On-demand, session-scoped context statistics. Apache-2.0. -->
<script lang="ts">
	import { contextReportSchema, type ContextReport } from "@scrapyard/protocol";
	import { base } from "#lib/base";
	import { onMount, untrack } from "svelte";
	import Refresh from "~icons/lucide/refresh-cw";
	import Compact from "~icons/lucide/minimize-2";

	let { sid, disabled }: { sid: string; disabled: boolean } = $props();
	const owner = untrack(() => sid);
	const root = base + "/workspaces/api/sessions/" + encodeURIComponent(owner) + "/";
	const lifetime = new AbortController();
	const labels = { auto: "自動壓縮", manual: "手動壓縮", overflow: "溢位壓縮", repair: "修復" };
	const modes = ["auto", "manual", "overflow", "repair"] as const;
	const number = new Intl.NumberFormat("zh-TW");
	let report = $state<ContextReport>();
	let busy = $state<"context" | "compact">();
	let error = $state("");
	let denied = $state(false);
	let queued = $state<boolean>();
	const pending = $derived(queued === true || !!report?.pending);
	const cannotCompact = $derived(!!busy || disabled || !report || pending || !!error);
	const current = () => sid === owner && !lifetime.signal.aborted;

	async function request(operation: "context" | "compact") {
		const write = operation === "compact";
		if (!current() || busy || (write && cannotCompact)) return;
		busy = operation;
		error = "";
		denied = false;
		queued = undefined;
		try {
			const response = await fetch(root + operation, {
				signal: lifetime.signal,
				cache: "no-store",
				...(write
					? { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
					: {}),
			});
			if (!current()) return;
			if (!response.ok) {
				denied = response.status === 401 || response.status === 403;
				throw Error("Context request failed");
			}
			const data = await response.json();
			if (!current()) return;
			if (data?.sessionId !== owner) throw Error("Wrong session");
			if (write) {
				if (typeof data.queued !== "boolean") throw Error("Invalid receipt");
				queued = data.queued;
			} else report = contextReportSchema.parse(data);
		} catch {
			if (!current()) return;
			if (!write) report = undefined;
			error = denied
				? "沒有讀取或操作此對話的權限。請重新連線後再試。"
				: write
					? "無法確認壓縮是否排入，請先重新整理。"
					: "無法讀取上下文，請重新整理後再試。";
		} finally {
			busy = undefined;
		}
	}
	onMount(() => {
		void request("context");
		return () => lifetime.abort();
	});
</script>

{#if sid === owner}
	<section aria-label="上下文用量" aria-busy={!!busy}>
		<div class="actions">
			<button type="button" aria-disabled={cannotCompact} onclick={() => request("compact")}
				><Compact aria-hidden="true" />壓縮上下文</button
			>
			<button
				type="button"
				aria-label="重新整理上下文"
				aria-disabled={!!busy}
				onclick={() => request("context")}><Refresh aria-hidden="true" />重新整理</button
			>
		</div>
		{#if error}
			<p role="alert">
				{error}
				{#if denied}<a
						href={base + "/workspaces/pair?session=" + encodeURIComponent(owner)}
						target="_blank"
						rel="noreferrer">重新連線</a
					>{/if}
			</p>
		{:else if busy}
			<p role="status">{busy === "context" ? "正在讀取用量…" : "正在要求壓縮…"}</p>
		{:else if pending}
			<p role="status">
				已排入壓縮，將在下一個模型步驟套用。若目前沒有執行中的任務，則在下次執行時套用。
			</p>
		{:else if queued === false}
			<p role="status">已建立目前的上下文快照，未排入壓縮。</p>
		{:else if report?.skipped}
			<p role="status">
				{report.skipped === "no-gain"
					? "上次壓縮無法節省用量，已保留原內容。"
					: "上次檢查時沒有新的工具回應可壓縮。"}
			</p>
		{/if}
		{#if report}
			{#if report.latest}
				{@const item = report.latest}
				{@const ratio = item.afterTokens / item.windowTokens}
				<div class="sample">
					<div class="line">
						<h4>最近一次{labels[item.mode]}</h4>
						<time
							>{new Date(item.createdAt).toLocaleString("zh-TW", {
								dateStyle: "short",
								timeStyle: "short",
								hour12: false,
							})}</time
						>
					</div>
					<div class="line">
						<strong
							>估計 {number.format(item.beforeTokens)} → {number.format(item.afterTokens)} tokens</strong
						>
						<span>壓縮後占 {Math.round(ratio * 100)}%</span>
					</div>
					<progress
						aria-label="壓縮後的上下文用量"
						max={item.windowTokens}
						value={Math.min(item.afterTokens, item.windowTokens)}
					></progress>
					<p>
						上下文上限 {number.format(item.windowTokens)} tokens，預留 {number.format(
							item.reserveTokens
						)} tokens
					</p>
					<dl aria-label="壓縮統計">
						<dt>保留</dt>
						<dd>{number.format(item.kept)} 筆</dd>
						<dt>已壓縮</dt>
						<dd>{number.format(item.compacted)} 筆</dd>
						<dt>當時可回查</dt>
						<dd>{number.format(item.evidence)} 筆</dd>
						<dt>無法取得</dt>
						<dd class:warn={item.unavailable > 0}>{number.format(item.unavailable)} 筆</dd>
					</dl>
					<p>證據限原執行中的 Agent 回查，最長保留 30 分鐘。</p>
				</div>
			{:else}
				<p>尚無壓縮前後的用量紀錄。</p>
			{/if}
			<h4>此對話累計</h4>
			<dl aria-label="對話累計次數">
				{#each modes as mode}
					<dt>{labels[mode]}</dt>
					<dd>{number.format(report.totals[mode])} 次</dd>
				{/each}
			</dl>
		{/if}
	</section>
{/if}

<style>
	section {
		display: grid;
		gap: 12px;
		padding: 12px 0 6px;
		font-size: 14px;
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}
	.actions,
	.line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.line {
		justify-content: space-between;
	}
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		border-radius: 9px;
		border: 1px solid var(--edge, var(--sy-border));
		background: var(--panel, var(--sy-canvas));
		padding: 6px 12px;
		min-height: 38px;
		cursor: pointer;
	}
	button :global(svg) {
		width: 16px;
		height: 16px;
	}
	button[aria-disabled="true"] {
		opacity: 0.52;
		cursor: default;
	}
	button[aria-disabled="false"]:hover {
		background: var(--wash);
	}
	.sample {
		display: grid;
		gap: 7px;
		background: var(--wash);
		border-radius: 12px;
		border: 1px solid var(--edge);
		padding: 14px;
	}
	h4 {
		font-weight: 600;
	}
	time,
	dt,
	p,
	.line span {
		color: var(--sy-muted);
		font-size: 13px;
	}
	strong {
		font-size: 16px;
	}
	progress {
		display: block;
		width: 100%;
		height: 8px;
		appearance: none;
		border: 0;
		background: color-mix(in srgb, var(--sy-muted) 20%, transparent);
		accent-color: var(--sy-accent);
		border-radius: 999px;
		overflow: hidden;
	}
	progress::-webkit-progress-bar {
		background: transparent;
	}
	progress::-webkit-progress-value {
		background: var(--sy-accent);
	}
	progress::-moz-progress-bar {
		background: var(--sy-accent);
	}
	dl {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr) auto);
		align-items: baseline;
		gap: 6px 10px;
	}
	.sample dl {
		border-top: 1px solid var(--edge);
		margin-top: 4px;
		padding-top: 10px;
	}
	dd {
		font-weight: 600;
	}
	dd:not(:last-child) {
		padding-right: 10px;
	}
	.warn {
		color: var(--sy-attention);
	}
	[role="status"],
	a {
		color: var(--sy-accent);
	}
	a {
		text-decoration: underline;
	}
	[role="alert"] {
		color: var(--sy-error);
	}
	@media (max-width: 1040px) {
		dl {
			grid-template-columns: repeat(2, minmax(0, 1fr) auto);
		}
		dd:nth-child(4n) {
			padding-right: 0;
		}
	}
	@media (max-width: 640px) {
		button {
			min-height: 44px;
		}
		.sample {
			padding: 12px;
		}
	}
</style>
