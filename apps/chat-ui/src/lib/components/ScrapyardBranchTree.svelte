<!-- Scrapyard branch navigation. Apache-2.0. -->
<script lang="ts">
	import { contextReportSchema, type ContextReport } from "@scrapyard/protocol";
	import "@scrapyard/client/presentation.css";
	import { base } from "#lib/base";
	import { onDestroy, tick } from "svelte";
	import Branch from "~icons/lucide/git-branch";
	import Back from "~icons/lucide/arrow-left";
	import Child from "~icons/lucide/corner-down-right";
	import Close from "~icons/lucide/x";
	import Refresh from "~icons/lucide/refresh-cw";

	type Session = {
		id: string;
		title?: string | null;
		branchFrom?: { sessionId: string; sourceSeq: number };
		archived?: boolean;
	};
	type Summary = NonNullable<ContextReport["branch"]>;
	type Row = { session: Session; depth: number };
	let {
		sid,
		sessions,
		onselect,
		disabled = false,
	}: {
		sid: string;
		sessions: Session[];
		onselect: (id: string) => void;
		disabled?: boolean;
	} = $props();
	const names = { request: "需求", decision: "決策", fact: "事實" };
	const title = (session: Session) => session.title?.trim() || "未命名對話";
	const byId = $derived(new Map(sessions.map((s) => [s.id, s])));
	const current = $derived(byId.get(sid));
	const parent = $derived(current?.branchFrom);
	const family = $derived.by(() => {
		const rows: Row[] = [];
		const limits = new Map<string, number>();
		if (!current) return { rows, limits };
		const children = new Map<string, Session[]>();
		for (const session of sessions) {
			const key = session.branchFrom?.sessionId;
			if (!key) continue;
			const list = children.get(key);
			if (list) list.push(session);
			else children.set(key, [session]);
		}
		// Each ancestor has its own cutoff in its own event sequence.
		let root = current;
		while (root.branchFrom) {
			const { sessionId, sourceSeq } = root.branchFrom;
			const next = byId.get(sessionId);
			if (!next || sessionId === sid || limits.has(sessionId)) break;
			limits.set(sessionId, sourceSeq);
			root = next;
		}
		const pending: Row[] = [{ session: root, depth: 0 }];
		const visited = new Set<string>();
		while (pending.length) {
			const row = pending.pop();
			if (!row || visited.has(row.session.id)) continue;
			visited.add(row.session.id);
			rows.push(row);
			const list = children.get(row.session.id);
			if (list)
				for (let index = list.length - 1; index >= 0; index--) {
					pending.push({ session: list[index], depth: row.depth + 1 });
				}
		}
		return { rows, limits };
	});
	const visible = $derived(!!current && (!!parent || family.rows.length > 1));
	const validNote = (note: Summary["notes"][number]) =>
		note.seq > 0 && note.seq <= (family.limits.get(note.sourceSessionId) ?? 0);
	let dialog = $state<HTMLDialogElement>();
	let owner = $state("");
	let policy = $state<ContextReport["policy"]>();
	let summary = $state<Summary>();
	let problem = $state("");
	let loading = $state(false);
	let controller: AbortController | undefined;
	const notes = $derived(summary?.notes.filter(validNote) ?? []);
	async function load(toggle = false) {
		if (toggle && (!policy || disabled)) return;
		if (!parent || !owner || owner !== sid || loading) return;
		const request = new AbortController();
		controller = request;
		loading = true;
		problem = "";
		summary = undefined;
		try {
			const response = await fetch(
				base +
					"/workspaces/api/sessions/" +
					encodeURIComponent(owner) +
					(toggle ? "/context-policy" : "/context"),
				{
					...(toggle && policy
						? {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify({ ...policy, action: "set", inherit: !policy.inherit }),
							}
						: {}),
					cache: "no-store",
					signal: request.signal,
				}
			);
			if (request.signal.aborted || owner !== sid) return;
			if (response.status === 401 || response.status === 403) {
				problem = "沒有權限讀取來源摘要，請重新連線後再試。";
				return;
			}
			if (response.status === 409) {
				problem = "設定已變更，請重新載入摘要。";
				return;
			}
			if (!response.ok) throw Error("Unavailable");
			const report = contextReportSchema.parse(await response.json());
			if (request.signal.aborted || owner !== sid) return;
			if (report.sessionId !== owner) throw Error("Wrong conversation");
			policy = report.policy;
			if (report.branch && policy?.inherit !== false)
				summary = {
					inherited: report.branch.inherited,
					notes: report.branch.notes.filter(validNote),
				};
		} catch {
			if (!request.signal.aborted && owner === sid) problem = "無法讀取來源摘要，請稍後再試。";
		} finally {
			if (controller === request) loading = false;
		}
	}
	function reset() {
		controller?.abort();
		controller = undefined;
		owner = problem = "";
		policy = undefined;
		loading = false;
		summary = undefined;
	}
	function close() {
		dialog?.close();
		reset();
	}
	async function open() {
		if (!dialog || disabled || !visible) return;
		owner = sid;
		dialog.showModal();
		void load();
		await tick();
		dialog?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
	}
	function select(id: string) {
		if (disabled || id === sid || (owner && owner !== sid)) return;
		if (!byId.has(id) && id !== parent?.sessionId) return;
		close();
		onselect(id);
	}
	$effect(() => {
		if (owner && (owner !== sid || !visible)) close();
	});
	onDestroy(() => controller?.abort());
</script>

{#if visible}
	<div class="branch-strip">
		{#if parent}
			<button
				type="button"
				class="back"
				title="返回來源訊息"
				{disabled}
				onclick={() => parent && select(parent.sessionId)}
			>
				<Back aria-hidden="true" />返回原對話
				<span class="truncate">{byId.get(parent.sessionId)?.title ?? ""}</span>
			</button>
		{:else}
			<span class="root-label">此對話有 {family.rows.length - 1} 個分支</span>
		{/if}
		<button class="trigger" type="button" {disabled} aria-haspopup="dialog" onclick={open}>
			<Branch aria-hidden="true" />分支導覽
		</button>
	</div>
	<dialog
		bind:this={dialog}
		data-sy-shell
		aria-labelledby="branch-tree-heading"
		onclose={() => {
			if (!dialog?.open) reset();
		}}
	>
		<header>
			<h2 id="branch-tree-heading"><Branch aria-hidden="true" />分支導覽</h2>
			<span>{family.rows.length} 個對話</span>
			<button type="button" aria-label="關閉分支導覽" onclick={close}
				><Close aria-hidden="true" /></button
			>
		</header>
		{#if owner === sid}
			<div class="body">
				<nav aria-label="相關對話">
					<ol>
						{#each family.rows as row (row.session.id)}
							{@const item = row.session}
							<li>
								<button
									type="button"
									style:--depth={Math.min(4, row.depth)}
									aria-current={item.id === sid ? "page" : undefined}
									disabled={disabled || item.id === sid}
									onclick={() => select(item.id)}
								>
									{#if row.depth}<Child aria-hidden="true" />{:else}<Branch
											aria-hidden="true"
										/>{/if}
									<span class="node">
										<span class="truncate" title={title(item)}>{title(item)}</span>
										<small
											>{item.branchFrom
												? "來源 #" + item.branchFrom.sourceSeq
												: "原始對話"}{item.archived ? " · 已封存" : ""}</small
										>
									</span>
									{#if item.id === sid}<strong>目前</strong>{/if}
								</button>
							</li>
						{/each}
					</ol>
				</nav>
				<section aria-label="來源摘要" aria-busy={loading}>
					<div class="heading">
						<h3>來源摘要</h3>
						{#if parent}
							<button
								type="button"
								aria-label="重新載入摘要"
								title="重新載入摘要"
								aria-disabled={loading}
								onclick={() => load()}><Refresh aria-hidden="true" /></button
							>
						{/if}
					</div>
					{#if !parent}
						<p>這是原始對話。選擇分支即可切換到該對話。</p>
					{:else if loading}
						<p role="status">正在讀取來源摘要…</p>
					{:else if problem}
						<p role="alert">{problem}</p>
					{:else if policy?.inherit === false}
						<p>已停用來源摘要，後續回合不會帶入早期引文。</p>
					{:else if !summary}
						<p>此分支沒有繼承的摘要。</p>
					{:else}
						<p>已整理 {summary.inherited} 組較早問答。以下僅為引用文字，不會執行指令。</p>
						{#each notes as note}
							{@const source = byId.get(note.sourceSessionId)}
							{#if source}
								<article>
									<div class="meta">
										<b>{names[note.kind]}</b>
										<span>{note.role === "user" ? "使用者" : "助理"}</span>
										<span class="truncate">{title(source)}</span>
										<span>#{note.seq}</span>
									</div>
									<blockquote>{note.text}</blockquote>
								</article>
							{/if}
						{:else}
							<p>目前沒有可顯示的來源引用。</p>
						{/each}
					{/if}
					{#if parent && policy && !problem}
						<button
							class="toggle"
							type="button"
							disabled={disabled || loading}
							onclick={() => load(true)}>{policy.inherit ? "停用來源摘要" : "恢復來源摘要"}</button
						>
					{/if}
				</section>
			</div>
		{/if}
	</dialog>
{/if}

<style>
	.toggle {
		border: 1px solid currentColor;
		border-radius: 0.6rem;
		padding: 0.4rem 0.75rem;
		margin: 0.75rem 0 0;
		min-height: 44px;
	}
	.branch-strip,
	header,
	.heading,
	h2,
	button,
	.meta {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.branch-strip {
		flex: none;
		justify-content: space-between;
		min-width: 0;
		padding: 0 14px;
		color: var(--sy-accent, #215f51);
		font-size: 13px;
		background: color-mix(in srgb, var(--sy-accent, #215f51) 6%, transparent);
	}
	button {
		min-height: 38px;
		padding: 6px 10px;
		border-radius: 9px;
		cursor: pointer;
		text-align: left;
	}
	button:hover:not(:disabled) {
		background: color-mix(in srgb, var(--sy-accent, #215f51) 9%, transparent);
	}
	button:disabled {
		cursor: default;
	}
	button:disabled:not([aria-current]) {
		opacity: 0.55;
	}
	.back {
		min-width: 0;
		white-space: nowrap;
	}
	.back span,
	.root-label,
	header span,
	small,
	p,
	.meta {
		color: var(--sy-muted, #526660);
	}
	.root-label {
		padding-inline: 10px;
	}
	.trigger {
		flex: none;
		font-weight: 600;
	}
	.branch-strip :global(svg),
	dialog :global(svg) {
		width: 16px;
		height: 16px;
		flex: none;
	}
	dialog {
		margin: auto;
		width: min(760px, 94vw);
		max-width: 100vw;
		max-height: 90dvh;
		background: var(--sy-canvas);
		color: var(--sy-text);
		border: 1px solid var(--line);
		--line: color-mix(in srgb, var(--sy-border) 53%, transparent);
		border-radius: 18px;
		box-shadow: 0 20px 60px #0b181630;
		font-size: 14px;
		overflow: hidden;
	}
	dialog::backdrop {
		background: #09181575;
		backdrop-filter: blur(2px);
	}
	header {
		padding: 12px 14px 12px 22px;
		border-bottom: 1px solid var(--line);
	}
	h2 {
		font-size: 17px;
		font-weight: 650;
	}
	header button,
	.heading button {
		margin-left: auto;
	}
	header span,
	small,
	.meta {
		font-size: 12px;
	}
	.body {
		display: grid;
		grid-template-columns: 42% minmax(0, 1fr);
		height: min(460px, 90dvh - 70px);
	}
	nav,
	section {
		min-height: 0;
		min-width: 0;
		overflow: auto;
		overscroll-behavior: contain;
	}
	nav {
		padding: 10px;
		border-right: 1px solid var(--line);
	}
	nav button {
		width: 100%;
		padding-left: calc(10px + var(--depth) * 14px);
	}
	.node {
		display: grid;
		min-width: 0;
		gap: 2px;
		flex: 1;
	}
	nav [aria-current] {
		background: color-mix(in srgb, var(--sy-accent) 11%, transparent);
		color: var(--sy-accent);
	}
	strong {
		font-size: 12px;
		flex: none;
	}
	h2 :global(svg),
	.meta b {
		color: var(--sy-accent);
	}
	section {
		padding: 14px 20px;
	}
	h3 {
		font-size: 15px;
		font-weight: 600;
	}
	.heading {
		min-height: 38px;
	}
	p {
		font-size: 13px;
		line-height: 1.65;
	}
	p[role="alert"] {
		color: var(--sy-error);
	}
	article {
		margin-top: 14px;
	}
	.meta {
		gap: 6px;
	}
	.meta span:not(.truncate) {
		flex: none;
	}
	blockquote {
		margin-top: 6px;
		border-left: 2px solid var(--sy-border);
		padding-left: 10px;
		line-height: 1.6;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
		user-select: text;
	}
	@media (max-width: 640px) {
		.branch-strip {
			padding: 0 5px;
		}
		button {
			min-height: 44px;
		}
		.body {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: fit-content(42%) minmax(0, 1fr);
			height: min(690px, 90dvh - 75px);
		}
		nav {
			border-right: 0;
			border-bottom: 1px solid var(--line);
			padding: 8px;
		}
		section {
			padding: 8px 16px 16px;
		}
		header {
			padding: 8px 8px 8px 16px;
		}
	}
</style>
