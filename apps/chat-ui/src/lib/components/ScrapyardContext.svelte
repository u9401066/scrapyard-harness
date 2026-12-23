<!-- Scrapyard modification: session-scoped usage planning and context statistics. Apache-2.0. -->
<script lang="ts">
	import { contextReportSchema, type ContextChange, type ContextReport } from "@scrapyard/protocol";
	import { presentOutput } from "@scrapyard/client/presentation";
	import { base } from "#lib/base";
	import { onMount, untrack } from "svelte";
	import Refresh from "~icons/lucide/refresh-cw";
	import Compact from "~icons/lucide/minimize-2";

	let { sid, disabled }: { sid: string; disabled: boolean } = $props();
	const owner = untrack(() => sid);
	const root = base + "/workspaces/api/sessions/" + encodeURIComponent(owner) + "/";
	const lifetime = new AbortController();
	const labels = { auto: "自動壓縮", manual: "手動壓縮", overflow: "溢位壓縮", repair: "修復" };
	const bases = {
		phase: "依任務階段",
		profile: "依模型設定",
		history: "依本次執行用量",
		length: "上次輸出遭截斷",
	};
	const sources = { estimate: "估算", tokenizer: "分詞", provider: "模型回報" };
	const reviewLabels = {
		disabled: "未開啟",
		idle: "等待資料",
		selecting: "選取引文中",
		reviewing: "第二次覆核中",
		accepted: "已通過",
		rewritten: "縮短後通過",
		rejected: "已拒絕",
		invalid: "格式或引文不符",
		failed: "服務失敗",
		timeout: "已逾時",
		cancelled: "已取消",
		stale: "來源已更新",
		expired: "結果已過期",
		limit: "已達預算",
	};
	const profiles = ["compact", "balanced", "preserve"] as const;
	const modes = ["auto", "manual", "overflow", "repair"] as const;
	const number = new Intl.NumberFormat("zh-TW");
	let report = $state<ContextReport>();
	let busy = $state<"context" | "compact" | "context-policy">();
	let notice = $state("");
	let error = $state("");
	let denied = $state(false);
	let queued = $state<boolean>();
	const pending = $derived(queued === true || !!report?.pending);
	const cannotCompact = $derived(!!busy || disabled || !report || pending || !!error);
	const current = () => sid === owner && !lifetime.signal.aborted;

	async function request(
		operation: "context" | "compact" | "context-policy",
		change?: ContextChange
	) {
		const write = operation === "compact";
		if (
			!current() ||
			busy ||
			(write && cannotCompact) ||
			(change && (disabled || !report || !!error))
		)
			return;
		notice = "";
		busy = operation;
		error = "";
		denied = false;
		queued = undefined;
		try {
			const response = await fetch(root + operation, {
				signal: lifetime.signal,
				cache: "no-store",
				...(write || change
					? {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(change ?? {}),
						}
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
				if (queued && report && Number.isSafeInteger(data.requestSeq) && data.requestSeq > 0)
					report = { ...report, pending: true, pendingRequest: data.requestSeq };
			} else {
				report = contextReportSchema.parse(data);
				if (change && change.action !== "cancel") notice = "已儲存此對話的設定，下次模型請求生效。";
			}
		} catch {
			if (!current()) return;
			if (!write && !change) report = undefined;
			error = denied
				? "沒有讀取或操作此對話的權限。請重新連線後再試。"
				: change
					? "設定或要求可能已變更，請重新整理後再試。"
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
			<p role="status">
				{busy === "context"
					? "正在讀取用量…"
					: busy === "context-policy"
						? "正在更新設定…"
						: "正在要求壓縮…"}
			</p>
		{:else if pending}
			<p role="status">
				已排入壓縮，將在下一個模型步驟套用。若目前沒有執行中的任務，則在下次執行時套用。
			</p>
			{#if report?.pendingRequest}
				{@const requestSeq = report.pendingRequest}
				<button
					type="button"
					{disabled}
					onclick={() => request("context-policy", { action: "cancel", requestSeq })}
					>取消排隊</button
				>
			{/if}
		{:else if queued === false}
			<p role="status">已建立目前的上下文快照，未排入壓縮。</p>
		{:else if notice}
			<p role="status">{notice}</p>
		{:else if report?.skipped === "policy"}
			<p role="status">已依設定保留近期工具結果，這次跳過壓縮。</p>
		{:else if report?.skipped === "cancelled"}
			<p role="status">已取消排隊的壓縮要求。</p>
		{:else if report?.skipped}
			<p role="status">
				{report.skipped === "no-gain"
					? "上次壓縮無法節省用量，已保留原內容。"
					: "上次檢查時沒有新的工具回應可壓縮。"}
			</p>
		{/if}
		{#if report}
			{#if report.policy}
				{@const policy = report.policy}
				<fieldset disabled={!!busy || disabled || !!error}>
					<legend>此對話的壓縮偏好</legend>
					<div class="actions">
						{#each profiles as profile}
							<button
								type="button"
								aria-pressed={policy.profile === profile}
								onclick={() => {
									if (policy.profile !== profile)
										void request("context-policy", { ...policy, action: "set", profile });
								}}
								>{{ compact: "節省用量", balanced: "平衡", preserve: "保留細節" }[profile]}</button
							>
						{/each}
						<button
							type="button"
							onclick={() =>
								request("context-policy", { action: "reset", version: policy.version })}
							>還原預設</button
						>
					</div>
					<p>
						{policy.profile === "compact"
							? "提早整理舊結果，近期回合預算減半。"
							: policy.profile === "preserve"
								? "近期回合預算加倍，空間足夠時至少保留兩批工具結果。"
								: "使用模型預算與專案設定。"}
					</p>
					{#if report.reviewAvailable || policy.review}
						<div class="actions">
							<button
								type="button"
								aria-pressed={!!policy.review}
								onclick={() =>
									request("context-policy", { ...policy, action: "set", review: !policy.review })}
								>{policy.review ? "關閉背景覆核" : "開啟背景覆核"}</button
							>
							<p>
								開啟後，新的程式任務會將篩選過的檔案片段交給同一模型端點選取與覆核，每個 Agent
								最多增加 4 次請求。
							</p>
						</div>
					{/if}
				</fieldset>
			{/if}
			{@const output = presentOutput(report)}
			{#if output && report.latestRejection}
				<div class="sample" role="group" aria-label="最近一次未完成的輸出">
					<strong class:warn={output.tone === "attention"}>{output.status}</strong>
					<p>{output.detail}</p>
				</div>
			{/if}
			{#if report.plan && output}
				{@const plan = report.plan}
				<div class="sample" role="group" aria-label="最近一次視窗規劃">
					<div class="line">
						<h4>最近一次視窗規劃</h4>
						<span>{output.phase}</span>
					</div>
					<div class="line">
						<strong class:warn={!plan.outputTokens}
							>{output.cap}{plan.outputTokens ? "" : " · 空間不足，未送出"}</strong
						>
						<span>{output.reason}</span>
					</div>
					<div class="allocation" aria-hidden="true">
						<i style:width={Math.min(100, (100 * plan.inputTokens) / plan.windowTokens) + "%"}></i>
						<i style:width={(100 * plan.outputTokens) / plan.windowTokens + "%"}></i>
					</div>
					<p>
						輸入{sources[plan.inputSource]}
						{number.format(plan.inputTokens)} · 視窗 {number.format(plan.windowTokens)}
						· 預留 {number.format(plan.reserveTokens)} tokens
					</p>
					<p>
						{bases[plan.basis]}，目標 {number.format(plan.targetTokens)} tokens。此對話累計截斷 {number.format(
							report.truncations ?? 0
						)} 次{report.streamInterruptions
							? "，串流中斷 " + number.format(report.streamInterruptions) + " 次"
							: ""}。
					</p>
					{#if plan.thinking && plan.outputTokens}
						<p>
							思考強度 {plan.thinking.level} · 預估推理 {number.format(
								plan.thinking.reasoningTokens
							)}，回答 {number.format(plan.thinking.answerTokens)} tokens。{#if plan.thinking.requestedCap === "llama-cpp"}另向
								llama.cpp 指定推理上限。{:else}模型共用輸出上限。{/if}{#if plan.thinking.observedTokens !== undefined}
								上次回報推理 {number.format(plan.thinking.observedTokens)} tokens。{/if}
						</p>
					{/if}
					{#if plan.remainingTokens !== undefined}
						<p>送出前對話餘額 {number.format(plan.remainingTokens)} tokens，含本次輸入與輸出。</p>
					{/if}
				</div>
			{/if}
			{#if report.meter}
				{@const meter = report.meter}
				<div class="sample">
					<div class="line">
						<h4>最近一次模型輸入</h4>
						<span
							>{meter.source === "llama-cpp"
								? "llama.cpp 分詞"
								: meter.source === "fallback"
									? "分詞失敗，改用估算"
									: "本機估算"}</span
						>
					</div>
					<p>
						估算 {number.format(meter.estimated)}{meter.tokenized !== undefined
							? " · 分詞 " + number.format(meter.tokenized)
							: ""} · 模型回報 {meter.actual === undefined ? "未提供" : number.format(meter.actual)} tokens
					</p>
					<p>上下文上限 {number.format(meter.window)} tokens。僅比較單次請求，不含重試累計。</p>
				</div>
			{/if}
			{#if report.review}
				{@const review = report.review}
				<div class="sample">
					<div class="line">
						<h4>背景覆核</h4>
						<span>{reviewLabels[review.state]}</span>
					</div>
					<p>
						累計 {number.format(review.calls)} 次請求，採用 {number.format(review.used)} 次，計入預算
						{number.format(review.chargedTokens)} tokens
					</p>
					<p>
						模型回報輸入 {number.format(review.promptTokens)}、輸出 {number.format(
							review.completionTokens
						)} tokens。缺少用量時保留預扣額。
					</p>
				</div>
			{/if}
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
	fieldset {
		display: grid;
		gap: 8px;
		min-width: 0;
	}
	legend {
		margin-bottom: 7px;
		font-weight: 600;
	}
	button[aria-pressed="true"] {
		color: var(--sy-accent);
		border-color: currentColor;
		background: var(--wash);
	}
	button:disabled {
		opacity: 0.55;
		cursor: default;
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
	.allocation {
		display: flex;
		height: 7px;
		overflow: hidden;
		border-radius: 999px;
		background: color-mix(in srgb, var(--sy-muted) 18%, transparent);
	}
	.allocation i:first-child {
		background: color-mix(in srgb, var(--sy-muted) 72%, transparent);
	}
	.allocation i:last-child {
		background: var(--sy-accent);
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
