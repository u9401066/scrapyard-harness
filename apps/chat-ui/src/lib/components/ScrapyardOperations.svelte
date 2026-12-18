<!-- Scrapyard session controls. Apache-2.0. -->
<script lang="ts">
	import type { WorkspaceWorkbench } from "@scrapyard/protocol";
	import ScrapyardContext from "./ScrapyardContext.svelte";
	let {
		sid,
		state: bench,
		mode,
		status,
		blocked,
		operate,
	}: {
		sid: string;
		state: WorkspaceWorkbench;
		mode: string;
		status: string;
		blocked: boolean;
		operate: (path: string, body?: object, method?: "POST" | "DELETE") => Promise<unknown>;
	} = $props();
	let contextOpen = $state(false);
	let followup = $state(""),
		goal = $state(""),
		verifier = $state("verifier"),
		busy = $state(false),
		notice = $state(""),
		problem = $state("");
	async function run(path: string, body: object = {}, method: "POST" | "DELETE" = "POST") {
		if (busy) return;
		busy = true;
		notice = problem = "";
		try {
			const result = (await operate(path, body, method)) as {
				synced?: boolean;
				bytes?: number;
				branchName?: string;
			} | null;
			if (path === "queue" || path === "steer") followup = "";
			if (path === "goals/revise") goal = "";
			notice =
				path === "node/sync"
					? result?.synced
						? "已同步至 VS Code"
						: "沒有待同步的變更"
					: path === "git/land"
						? "已整合至 " + result?.branchName
						: path === "evolution/propose" && !result
							? "目前沒有可提出的改善"
							: "操作完成";
		} catch (e) {
			problem = String(e);
		} finally {
			busy = false;
		}
	}
</script>

<div class="operations">
	<details data-workspace-section="controls">
		<summary>執行控制</summary>
		<fieldset disabled={busy}>
			<div class="row">
				{#if mode === "ACT"}
					<button onclick={() => run("act")}>執行任務</button>
					{#if bench.controls.paused}<button onclick={() => run("continue")}>繼續</button
						>{:else}<button onclick={() => run("pause")}>暫停</button>{/if}
					<button
						disabled={!blocked}
						onclick={() => run("retry", { bumpThinking: true, execute: true })}>重試受阻任務</button
					>
					<button
						disabled={status === "COMPLETED" || status === "FAILED"}
						onclick={() => confirm("停止這個工作階段的執行？") && run("stop")}>停止執行</button
					>
				{/if}
				<button onclick={() => run("answer-now")}>立即回覆</button>
			</div>
			<div class="row">
				<label
					>思考強度 <select
						value={bench.controls.thinkingLevel}
						onchange={(e) => run("thinking", { level: e.currentTarget.value })}
						>{#each ["off", "low", "medium", "high", "max"] as level}<option>{level}</option
							>{/each}</select
					></label
				>
				<button onclick={() => run("thinking/more")}>增加思考預算</button>
				<button
					aria-pressed={bench.controls.ultracode}
					onclick={() => run("ultracode", { enabled: !bench.controls.ultracode })}
					>UltraCode · {bench.controls.ultracode ? "開" : "關"}</button
				>
			</div>
		</fieldset>
	</details>
	<details data-workspace-section="context" bind:open={contextOpen}>
		<summary>上下文</summary>
		{#if contextOpen}
			<ScrapyardContext {sid} disabled={busy} />
		{/if}
	</details>
	<details>
		<summary>指示與佇列 · {bench.queue.length}</summary>
		<fieldset disabled={busy}>
			{#if mode === "PLAN"}<small
					>核准前請先將佇列需求併入計畫或另存並清空。ACT 追加工作會在原步驟完成後執行。</small
				>{/if}
			<label>後續指示<textarea bind:value={followup} rows="2"></textarea></label>
			<div class="row">
				<button
					disabled={!followup.trim()}
					onclick={() => run("steer", { content: followup.trim(), sourceClient: "WEB" })}
					>調整目前任務</button
				>
				<button
					disabled={!followup.trim()}
					onclick={() => run("queue", { content: followup.trim(), sourceClient: "WEB" })}
					>加入佇列</button
				>
				<button
					disabled={!bench.queue.length}
					onclick={() => confirm("清除所有等待中的指示？") && run("queue", {}, "DELETE")}
					>清空佇列</button
				>
			</div>
			<ol>
				{#each bench.queue as item (item.id)}<li>{item.content}</li>{/each}
			</ol>
		</fieldset>
	</details>
	{#if bench.goals}<details>
			<summary>目標與驗證 · {bench.goals.length}</summary>
			<ul>
				{#each bench.goals as item (item.id)}<li>
						<b>{item.title}</b> · {item.status} · {item.verifierAgent}
						{#each item.acceptanceCriteria as criterion}<p>
								{criterion}
							</p>{/each}{#if item.verificationNote}<p>{item.verificationNote}</p>{/if}
					</li>{/each}
			</ul>
			<fieldset disabled={busy}>
				<label>新目標<input bind:value={goal} maxlength="300" /></label>
				<div class="row">
					<label
						>驗證者 <select bind:value={verifier}
							><option>verifier</option><option>reviewer</option></select
						></label
					>
					<button
						disabled={!goal.trim()}
						onclick={() =>
							run("goals/revise", {
								operations: [{ op: "add", goal: { title: goal.trim(), verifierAgent: verifier } }],
								reason: "從任務看板新增目標",
								syncTasks: true,
							})}>新增目標</button
					>
					<button disabled={!bench.goals.length} onclick={() => run("goals/verify")}
						>驗證目標</button
					>
				</div>
			</fieldset>
		</details>{/if}
	<details>
		<summary>工作區與同步 · {bench.nodes} 個 IDE 節點</summary>
		<fieldset class="row" disabled={busy}>
			<button onclick={() => run("fork")}>複製工作樹與計畫</button>
			<small>副本需重新核准。原有指引與暫緩只留在來源對話。</small>
			<button disabled={!bench.nodes || mode !== "ACT"} onclick={() => run("node/sync")}
				>同步變更至 VS Code</button
			>
			<button
				disabled={mode !== "ACT"}
				onclick={() => confirm("將這個工作區的變更整合至專案分支？") && run("git/land")}
				>整合至專案分支</button
			>
		</fieldset>
	</details>
	<details>
		<summary>Harness 改善提案 · {bench.proposals.length}</summary>
		<fieldset disabled={busy}>
			<button onclick={() => run("evolution/propose")}>產生改善提案</button>
			{#each bench.proposals as p (p.id)}<div class="row">
					<span>{p.title} · {p.status}</span>
					{#if p.status === "proposed"}<button onclick={() => run("evolution/" + p.id + "/replay")}
							>重播驗證</button
						>{/if}
					{#if p.status === "verified"}<button
							disabled={mode !== "ACT"}
							onclick={() =>
								confirm("將已驗證的提案套用至這個工作區？") &&
								run("evolution/" + p.id + "/apply", { approved: true })}>套用提案</button
						>{/if}
				</div>{/each}
		</fieldset>
	</details>
	{#if notice}<p role="status">{notice}</p>{/if}{#if problem}<p role="alert">{problem}</p>{/if}
</div>

<style>
	.operations {
		margin: 1rem 0;
	}
	.operations details {
		border-bottom: 1px solid var(--edge, var(--sy-border));
		padding: 0.6rem 0;
	}
	summary {
		cursor: pointer;
		font-weight: 600;
	}
	fieldset {
		border: 0;
		padding: 0.5rem 0;
	}
	.row {
		display: flex;
		align-items: end;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin: 0.5rem 0;
	}
	label {
		display: grid;
		gap: 0.2rem;
	}
	button,
	input,
	textarea,
	select {
		font: inherit;
		color: inherit;
		background: var(--panel, Canvas);
		border: 1px solid var(--edge, var(--sy-border));
		border-radius: 0.35rem;
		padding: 0.28rem 0.55rem;
	}
	button:disabled {
		opacity: 0.5;
	}
	li {
		margin: 0.4rem 0;
		overflow-wrap: anywhere;
	}
	textarea {
		width: 100%;
	}
	p[role="alert"] {
		color: var(--sy-error);
	}
</style>
