<!-- Scrapyard explicit per-repository plan submission, Apache-2.0. -->
<script lang="ts">
	import { onMount } from "svelte";
	import type { ProjectCatalog, TaskSubmission } from "@scrapyard/protocol";
	import Branch from "~icons/lucide/git-branch";
	import Send from "~icons/lucide/send";
	let {
		api,
		initial,
		busy = $bindable(false),
		onback,
		onprojects,
	}: {
		api: <T>(path: string, body?: object) => Promise<T>;
		initial: string;
		busy: boolean;
		onback: (count: number) => void;
		onprojects: () => void;
	} = $props();
	let catalog = $state<ProjectCatalog>(),
		target = $state(""),
		objective = $state(""),
		base = $state<"head" | "upstream">("head");
	let includeSetup = $state(false);
	let loading = $state(false),
		problem = $state("");
	type Attempt = { input: TaskSubmission; id?: string; error?: string };
	let attempts = $state<Attempt[]>([]);
	const accepted = $derived(attempts.filter((a) => a.id).length);
	const group = $derived(catalog?.groups.find((g) => "g:" + g.id === target));
	const repos = $derived(group?.repoIds ?? (target.startsWith("r:") ? [target.slice(2)] : []));
	const selectedBase = $derived(group?.base ?? base);
	const preview = $derived(
		repos.map((repoId) => {
			const p = catalog?.projects.find((p) => p.repoId === repoId);
			const remote = selectedBase === "upstream";
			const sha = remote ? p?.remoteHead : p?.head;
			const pin = group?.pins?.find((item) => item.repoId === repoId);
			const setup = remote ? p?.remoteSetup : p?.setup;
			return {
				repoId,
				sha,
				setup: setup ?? [],
				branch: remote ? p?.upstream : p?.branch,
				error: !p
					? "找不到儲存庫"
					: pin && pin.sha !== sha
						? "版本組合固定 " + pin.sha.slice(0, 8) + "，版本已變更。請在儲存庫管理核對並重新儲存。"
						: p.error || (remote && p.lastSync?.ok === false ? "上次抓取失敗" : ""),
			};
		})
	);
	async function scan() {
		loading = true;
		problem = "";
		try {
			catalog = await api<ProjectCatalog>("workspace/projects");
			target =
				catalog.groups.some((g) => "g:" + g.id === initial) ||
				catalog.projects.some((p) => "r:" + p.repoId === initial)
					? initial
					: catalog.projects[0]
						? "r:" + catalog.projects[0].repoId
						: "";
		} catch (e) {
			problem = "儲存庫讀取失敗。" + String(e);
		} finally {
			loading = false;
		}
	}
	onMount(() => void scan());
	function objectiveFor(steps: string[]) {
		const text = objective.trim();
		return includeSetup && steps.length
			? [
					text,
					"請將以下偵測到的建置與驗證步驟納入計畫，先核對依賴與權限，等待核准再執行。",
					...steps,
				].join("\n")
			: text;
	}
	let tooLong = $derived(preview.some((p) => objectiveFor(p.setup).length > 4000));
	const valid = $derived(
		!loading &&
			!tooLong &&
			!!objective.trim() &&
			preview.length > 0 &&
			preview.every((p) => p.sha && !p.error)
	);
	async function submit() {
		if (!valid || busy) return;
		if (!attempts.length)
			attempts = preview.map((p) => ({
				input: {
					requestId: crypto.randomUUID(),
					repoId: p.repoId,
					sha: p.sha!,
					base: selectedBase,
					objective: objectiveFor(p.setup),
					...(group?.pins ? { template: { id: group.id, version: group.version } } : {}),
				},
			}));
		busy = true;
		try {
			for (const item of attempts) {
				if (item.id) continue;
				delete item.error;
				try {
					const { id } = await api<{ id: string }>("workspace/tasks", item.input);
					item.id = id;
				} catch (e) {
					item.error = String(e);
				}
			}
			if (attempts.every((a) => a.id)) onback(attempts.length);
		} finally {
			busy = false;
		}
	}
</script>

<div class="form scrollbar-custom">
	{#if loading}<p>正在讀取儲存庫與基準版本…</p>
	{:else if problem}<p role="alert">{problem}</p>
		<button onclick={scan}>重新掃描</button>
	{:else if !catalog?.projects.length}<p>目前沒有可用的儲存庫。請先在儲存庫管理加入儲存庫。</p>
		<button onclick={onprojects}>儲存庫管理</button>
	{:else}
		<div class="options">
			<label
				>儲存庫或群組
				<select
					aria-label="儲存庫或群組"
					bind:value={target}
					onchange={() => (includeSetup = false)}
					disabled={!!attempts.length}
				>
					{#if catalog.groups.length}<optgroup label="儲存庫群組"
							>{#each catalog.groups as g}<option value={"g:" + g.id}
									>{g.name} · {g.repoIds.length} 個儲存庫{g.pins ? " · 已固定" : ""}</option
								>{/each}</optgroup
						>{/if}
					<optgroup label="儲存庫"
						>{#each catalog.projects as p}<option value={"r:" + p.repoId}>{p.repoId}</option
							>{/each}</optgroup
					>
				</select></label
			>
			<label
				>基準版本
				{#if group}<span>{group.base === "head" ? "本機 HEAD" : "已抓取的上游"} · 群組設定</span>
				{:else}<select
						bind:value={base}
						onchange={() => (includeSetup = false)}
						disabled={!!attempts.length}
						><option value="head">本機 HEAD</option><option value="upstream">已抓取的上游</option
						></select
					>{/if}
			</label>
		</div>
		{#if group?.pins}<p>已固定版本組合 · 第 {group.version} 版</p>{/if}
		<ul>
			{#each preview as p, i}
				{@const item = attempts[i]}
				<li>
					<div>
						<Branch /><strong>{p.repoId}</strong><span>{p.branch ?? ""}</span><code
							>{p.sha?.slice(0, 8)}</code
						>
					</div>
					{#if p.setup.length}<p class="commands">{p.setup.join(" → ")}</p>{/if}
					{#if p.error || !p.sha}<p role="alert">
							{p.error || "沒有可用的版本，請先在儲存庫管理同步。"}
						</p>
					{:else if item?.error}<p role="alert">{item.error}</p>
					{:else if item?.id}<p>已受理 · {item.id.slice(0, 8)}</p>
					{:else if busy}<p>送出中…</p>{/if}
				</li>
			{/each}
		</ul>
		{#if preview.some((p) => p.setup.length)}
			<label class="include"
				><input
					type="checkbox"
					bind:checked={includeSetup}
					disabled={!!attempts.length}
				/>將各庫建置與驗證步驟加入規劃</label
			>
		{/if}
		{#if tooLong}<p role="alert">加入步驟後超過 4,000 字，請縮短任務目標。</p>{/if}
		<label
			>任務目標
			<textarea
				rows="5"
				maxlength="4000"
				placeholder="例如，找出登入逾時的原因，提出修正步驟與回歸測試。"
				bind:value={objective}
				disabled={!!attempts.length}
			></textarea>
		</label>
		<p>
			每個儲存庫會從所列 commit
			建立獨立工作樹，不含未提交的變更。目標與各自的儲存庫摘要會送到已設定的模型。你可以離開頁面，等規劃完成後逐一核准。
		</p>
		{#if attempts.some((a) => a.error)}<p>
				已受理 {accepted}/{attempts.length}。重試會沿用原版本和送出識別碼。若版本已變更，請返回清單，只為未受理的儲存庫另建任務。
			</p>{/if}
	{/if}
</div>
<footer>
	<button disabled={busy} onclick={() => onback(accepted)}>返回清單</button>
	<button class="primary" disabled={busy || !valid} onclick={submit}
		><Send />{busy
			? "送出中…"
			: attempts.length
				? "重試未受理項目"
				: "送出 " + preview.length + " 筆規劃"}</button
	>
</footer>

<style>
	.form {
		overflow: auto;
		flex: 1;
		padding: 24px clamp(16px, 6vw, 76px);
	}
	.options {
		display: grid;
		grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
		gap: 18px;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 8px;
		font-weight: 600;
		min-width: 0;
	}
	.include {
		flex-direction: row;
		align-items: center;
		margin-block: 12px;
		min-height: 36px;
		font-weight: 400;
	}
	.commands {
		font-family: monospace;
		font-size: 13px;
	}
	label span,
	select,
	textarea {
		font-weight: 400;
	}
	label span {
		padding-block: 10px;
		color: var(--sy-muted);
	}
	textarea {
		resize: vertical;
		min-height: 110px;
	}
	ul {
		margin-block: 20px 23px;
		border: 1px solid var(--line);
		border-radius: 10px;
		background: var(--tint);
	}
	li {
		padding: 12px 14px;
		overflow-wrap: anywhere;
	}
	li + li {
		border-top: 1px solid var(--line);
	}
	li div,
	footer {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	li span,
	code {
		color: var(--sy-muted);
		font-size: 13px;
	}
	li strong {
		margin-right: auto;
	}
	p {
		margin-top: 10px;
		color: var(--sy-muted);
		line-height: 1.7;
		overflow-wrap: anywhere;
	}
	p[role="alert"] {
		color: var(--sy-error);
	}
	footer {
		justify-content: space-between;
		padding: 14px 20px;
		border-top: 1px solid var(--line);
	}
	@media (max-width: 600px) {
		.options {
			grid-template-columns: 1fr;
			gap: 12px;
		}
		.form {
			padding: 18px 16px;
		}
		footer {
			padding: 12px;
		}
		li div {
			flex-wrap: wrap;
		}
	}
</style>
