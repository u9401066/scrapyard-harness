<!-- Scrapyard workflow and planned queue. Apache-2.0 -->
<script lang="ts">
	import { tick, untrack } from "svelte";
	import {
		workflowBoardSchema,
		type WorkflowBoard,
		type WorkflowRequest,
		type PlannedNote,
		type Audience,
	} from "@scrapyard/protocol";
	import {
		workflowState,
		audiences,
		noteSource,
		capabilityLabels,
	} from "@scrapyard/client/presentation";
	import Flow from "~icons/lucide/workflow";
	import Refresh from "~icons/lucide/refresh-cw";
	import Lock from "~icons/lucide/lock-keyhole";
	import Send from "~icons/lucide/send";
	import Note from "~icons/lucide/message-square-text";
	import Check from "~icons/lucide/check-check";
	import Pulse from "~icons/lucide/activity";
	let {
		sid,
		revision,
		api,
		openBoard,
	}: {
		sid: string;
		revision: number;
		api: (path: string, body: object) => Promise<unknown>;
		openBoard: () => void;
	} = $props();
	let board = $state<WorkflowBoard>(),
		selected = $state(""),
		error = $state(""),
		message = $state(""),
		saving = $state(false),
		stale = $state(false);
	let inspector = $state<HTMLElement>(),
		editor = $state<HTMLTextAreaElement>();
	type Draft = {
		id: string;
		text: string;
		audience: Audience;
		edit?: { id: string; version: number };
	};
	let drafts = $state<Record<string, Draft>>({});
	const node = $derived(board?.nodes.find((n) => n.id === selected));
	const notes = $derived(board?.notes.filter((n) => n.taskId === selected) ?? []);
	const pending = $derived(node?.status === "PENDING" && node.attempt === 0);
	const draft = $derived(drafts[selected]);
	const levels = $derived([...new Set(board?.nodes.map((n) => n.depth))]);
	const needsRefresh = $derived(
		draft?.edit && notes.find((n) => n.id === draft.edit?.id)?.version !== draft.edit.version
	);
	let generation = 0,
		queued = false;
	function fresh(): Draft {
		return { text: "", audience: "coder", id: crypto.randomUUID() };
	}
	async function select(id: string, focus = false) {
		selected = id;
		drafts[id] ??= fresh();
		message = "";
		if (focus) {
			await tick();
			if (matchMedia("(max-width: 820px)").matches) inspector?.scrollIntoView({ block: "start" });
		}
	}
	async function sync(request: WorkflowRequest) {
		const write = request.action !== "read";
		if (saving) {
			if (!write) queued = true;
			return;
		}
		const ticket = ++generation;
		if (write) saving = true;
		error = "";
		try {
			const result = workflowBoardSchema.parse(await api("workspace/workflow", request));
			if (ticket !== generation) return;
			if (result.sessionId !== sid) throw Error();
			const replaced = board && board.planSeq !== result.planSeq;
			if (replaced) {
				drafts = {};
				selected = "";
				message = "計畫已替換，舊指引不會移至新計畫。";
			}
			board = result;
			stale = false;
			if (write) {
				const saved = result.notes.find((n) => n.id === request.id);
				if (
					!saved ||
					(request.action === "withdraw" ? !saved.withdrawn : saved.text !== request.text)
				)
					throw Error();
				if (request.action !== "withdraw" || drafts[request.taskId]?.edit?.id === request.id)
					drafts[request.taskId] = fresh();
				message =
					request.action === "withdraw"
						? "已撤回。"
						: saved.audience === "board"
							? "已保存圖上備註。"
							: "已排入指引，等待指定角色執行。";
			}
			if (!result.nodes.some((n) => n.id === selected)) {
				const next =
					result.nodes.find((n) => n.status === "PENDING" && !n.attempt) ?? result.nodes[0];
				if (next) void select(next.id);
			}
		} catch {
			if (ticket === generation) {
				stale = true;
				error = "無法確認流程狀態。請重新整理，核對節點與字數上限後再試。";
			}
		} finally {
			if (write) {
				saving = false;
				if (queued) {
					queued = false;
					void read();
				}
			}
		}
	}
	function read() {
		return sync({ action: "read", sessionId: sid });
	}
	$effect(() => {
		void revision;
		untrack(() => void read());
	});
	function edit(note: PlannedNote) {
		drafts[selected] = {
			...fresh(),
			audience: note.audience,
			text: note.text,
			edit: { id: note.id, version: note.version },
		};
		editor?.focus();
	}
	function submit() {
		if (
			!node ||
			!board ||
			!draft ||
			!draft.text.trim() ||
			!pending ||
			stale ||
			needsRefresh ||
			saving
		)
			return;
		const base = {
			sessionId: sid,
			taskId: node.id,
			planSeq: board.planSeq,
			audience: draft.audience,
			text: draft.text.trim(),
		};
		void sync(
			draft.edit
				? { ...base, ...draft.edit, action: "edit" }
				: { ...base, id: draft.id, action: "add" }
		);
	}
	function withdraw(note: PlannedNote) {
		if (
			board &&
			pending &&
			!saving &&
			!stale &&
			window.confirm("撤回這則內容？原紀錄仍保留，後續不會交付。")
		)
			void sync({
				action: "withdraw",
				sessionId: sid,
				taskId: note.taskId,
				planSeq: board.planSeq,
				id: note.id,
				version: note.version,
			});
	}
	const ordinal = (id: string) =>
		String((board?.nodes.findIndex((n) => n.id === id) ?? -1) + 1).padStart(2, "0");
	const count = (id: string) =>
		board?.notes.filter((n) => n.taskId === id && !n.withdrawn).length ?? 0;
	const current = $derived(board?.nodes.filter((n) => n.status === "DONE").length ?? 0);
</script>

<div class="workflow">
	<div class="top">
		<div>
			<h2><Flow />工作流程</h2>
			<p>選取節點，預先補充執行指引。</p>
		</div>
		<button onclick={() => read()} disabled={saving}><Refresh />重新整理</button>
	</div>
	{#if error}<p role="alert">{error}</p>{/if}
	{#if board}
		<div class="health">
			<div class="line"><Pulse /><strong>能力檢查</strong><span>Coder · 工具上限</span></div>
			<div class="caps">
				{#each board.capabilities as cap}
					<details>
						<summary
							><b class:ready={cap.state === "available"} class:fallback={cap.state === "fallback"}
							></b>{capabilityLabels[cap.name]} · {cap.state === "available"
								? "可用"
								: cap.state === "fallback"
									? "替代"
									: cap.state === "unchecked"
										? "未檢查"
										: "缺少"}</summary
						>
						<small
							>{cap.provider ?? "目前沒有可用的提供者"}{#if cap.name === "external"}
								· 已連線 {board.mcp.connected} / {board.mcp.enabled} · 異常 {board.mcp
									.failed}{/if}</small
						>
					</details>
				{/each}
			</div>
		</div>
		{#if !board.nodes.length}<div class="empty">
				<Flow />
				<h3>還沒有任務</h3>
				<p>回到對話提出需求，讓 Agent 規劃步驟。核准前就能在這裡加上指引。</p>
			</div>
		{:else}
			<div class="studio">
				<section class="map" aria-label="任務相依圖">
					<div class="row">
						<strong>執行路線</strong><small>{current} / {board.nodes.length} 完成</small>
					</div>
					<progress value={current} max={board.nodes.length} aria-label="流程進度"></progress>
					{#each levels as level}
						<div class="level">
							{#each board.nodes.filter((n) => n.depth === level) as n (n.id)}
								<button
									class="node"
									aria-pressed={selected === n.id}
									disabled={saving}
									onclick={() => select(n.id, true)}
								>
									<span class="row"
										><span class="num">{ordinal(n.id)}</span><span
											class="sy-state"
											data-tone={workflowState(n.status).tone}>{workflowState(n.status).label}</span
										>{#if count(n.id)}<span class="count"><Note />{count(n.id)}</span>{/if}</span
									>
									<strong>{n.title}</strong>
									<small
										>{n.depth === null
											? "相依異常"
											: n.dependencies.length
												? "前置 " + n.dependencies.map(ordinal).join("、")
												: "起點"}{n.waiting.length
											? " · 等待 " + n.waiting.map(ordinal).join("、")
											: ""}</small
									>
								</button>
							{/each}
						</div>
					{/each}
					<button class="link" onclick={openBoard}>查看執行紀錄與核准 →</button>
				</section>
				<section class="inspect" bind:this={inspector} aria-label="節點指引">
					{#if node && draft}
						<div class="row">
							<span class="num">節點 {ordinal(node.id)}</span><span
								class="sy-state"
								data-tone={workflowState(node.status).tone}>{workflowState(node.status).label}</span
							>
						</div>
						<h3>{node.title}</h3>
						{#if node.verification}<div class="verify">
								<strong>驗收條件</strong>
								<p>{node.verification}</p>
							</div>{/if}
						{#if node.dependencies.length}<div class="line">
								<small>前置任務</small>{#each node.dependencies as dep}<button
										class="link"
										disabled={saving}
										onclick={() => select(dep)}
										>{ordinal(dep)} {board.nodes.find((n) => n.id === dep)?.title}</button
									>{/each}
							</div>{/if}
						<h4><Note />預排指引 <span>{count(node.id)}</span></h4>
						{#each notes as note (note.id)}
							<div class="note" class:withdrawn={note.withdrawn}>
								<div class="row">
									<strong>{noteSource[note.author]} → {audiences[note.audience]}</strong>
									{#if note.withdrawn}<small>已撤回</small>
									{:else if note.receipts.length}<small class="sent"
											><Check />已交付 · {note.receipts.length}</small
										>
									{:else}<small
											>{note.audience === "board"
												? "圖上備註"
												: pending
													? "等待派工"
													: "尚無收件紀錄"}</small
										>{/if}
								</div>
								{#if !note.withdrawn}<p>{note.text}</p>
									{#if note.sourceTask}<small>來自節點 {ordinal(note.sourceTask)}</small>{/if}
									{#each note.receipts as receipt}<small class="trace"
											>{receipt.role} · 第 {receipt.attempt} 次 · {receipt.runId.slice(0, 8)}</small
										>{/each}
									{#if pending}<div class="line actions">
											{#if note.author === "WEB" || note.author === "VSCODE"}<button
													class="link"
													disabled={saving || stale || !!draft.text}
													onclick={() => edit(note)}>編輯</button
												>{/if}
											<button class="link" disabled={saving || stale} onclick={() => withdraw(note)}
												>撤回</button
											>
										</div>{/if}
								{/if}
							</div>
						{:else}<p class="subtle">此節點還沒有指引。</p>{/each}
						{#if pending}
							<div class="compose">
								<label
									>交付對象<select
										bind:value={draft.audience}
										disabled={saving}
										aria-label="交付對象"
										>{#each Object.entries(audiences) as [value, label]}<option {value}
												>{label}</option
											>{/each}</select
									></label
								>
								<textarea
									bind:this={editor}
									aria-label="節點說明"
									rows="3"
									maxlength="800"
									bind:value={draft.text}
									disabled={saving}
									placeholder="例如，先確認所有呼叫端，再更新函式名稱。"
								></textarea>
								<p>
									{draft.audience === "board"
										? "只顯示在圖上，不傳給模型。"
										: "派工時鎖定，僅交給此節點實際啟動的指定角色。指引不會授予權限。"}
								</p>
								{#if needsRefresh}<p role="alert">原指引已更新，請取消編輯後重新核對。</p>{/if}
								<div class="row">
									<small>{draft.text.length} / 800</small>
									{#if draft.edit}<button
											class="link"
											disabled={saving}
											onclick={() => (drafts[selected] = fresh())}>取消編輯</button
										>{/if}
									<button
										class="primary"
										disabled={saving || stale || needsRefresh || !draft.text.trim()}
										onclick={submit}
										><Send />{draft.edit
											? "儲存修改"
											: draft.audience === "board"
												? "新增備註"
												: "排入指引"}</button
									>
								</div>
							</div>
						{:else}<div class="locked"><Lock />此節點已派工，指引已鎖定。</div>
							{#if draft.text}<p class="note">未送出 · {draft.text}</p>{/if}{/if}
						{#if message}<p role="status">{message}</p>{/if}
					{/if}
				</section>
			</div>
		{/if}
	{:else if !error}<p role="status">讀取流程中…</p>{/if}
</div>

<style>
	.workflow {
		font-size: 14px;
		color: var(--sy-text);
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 16px;
		line-height: 1.55;
		overflow-wrap: anywhere;
		--tint: color-mix(in srgb, var(--sy-accent) 7%, var(--panel));
		--ink: var(--sy-accent);
	}
	.top,
	.row,
	.line,
	h2,
	h4,
	.count,
	.sent,
	.locked,
	button {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	.top,
	.row {
		justify-content: space-between;
	}
	.top p,
	.subtle,
	.compose p,
	small,
	.line span,
	.locked {
		color: var(--sy-muted);
		font-size: 13px;
	}
	h2 {
		font-size: 21px;
		font-weight: 670;
	}
	h3 {
		font-size: 18px;
		font-weight: 640;
	}
	h4 {
		font-size: 15px;
		font-weight: 620;
		margin-top: 8px;
	}
	h4 span,
	.num,
	.link,
	.sent,
	.count,
	[role="status"] {
		color: var(--ink);
	}
	.workflow :global(svg) {
		width: 16px;
		height: 16px;
		flex: none;
	}
	h2 :global(svg) {
		width: 22px;
		height: 22px;
		color: var(--ink);
	}
	button,
	select,
	textarea {
		min-width: 0;
		max-width: 100%;
		border: 1px solid var(--edge);
		border-radius: 9px;
		padding: 8px 12px;
		background: var(--panel);
		color: inherit;
		font: inherit;
	}
	button,
	summary,
	select {
		cursor: pointer;
	}
	button:hover:not(:disabled) {
		border-color: var(--ink);
	}
	button:disabled {
		opacity: 0.52;
		cursor: default;
	}
	.link {
		border: 0;
		background: none;
		padding: 3px;
		color: var(--ink);
		text-align: left;
	}
	.studio {
		display: grid;
		grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
		gap: 16px;
		align-items: start;
	}
	.health,
	.map,
	.inspect,
	.empty {
		min-width: 0;
		border: 1px solid var(--edge);
		border-radius: 16px;
		background: var(--panel);
		padding: 18px;
	}
	.health,
	.caps {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 9px 14px;
	}
	.health {
		padding: 12px 16px;
	}
	.caps {
		min-width: 0;
		font-size: 13px;
	}
	summary {
		list-style: none;
		display: flex;
		align-items: center;
		gap: 5px;
	}
	summary b {
		width: 8px;
		height: 8px;
		background: var(--sy-muted);
		border-radius: 50%;
	}
	summary b.ready {
		background: var(--sy-success);
	}
	summary b.fallback {
		background: var(--sy-attention, var(--sy-muted));
	}
	.map {
		background-color: var(--wash);
		background-image: radial-gradient(var(--edge) 0.8px, transparent 0.8px);
		background-size: 15px 15px;
	}
	progress {
		width: 100%;
		height: 5px;
		display: block;
		accent-color: var(--ink);
		margin: 10px 0 19px;
	}
	.level {
		display: grid;
		gap: 10px;
		grid-template-columns: repeat(auto-fit, minmax(min(176px, 100%), 1fr));
		position: relative;
	}
	.level + .level {
		margin-top: 31px;
	}
	.level + .level::before {
		content: "";
		position: absolute;
		height: 28px;
		top: -30px;
		left: 50%;
		width: 1px;
		background: var(--sy-muted);
	}
	.level + .level::after {
		content: "";
		position: absolute;
		top: -11px;
		left: calc(50% - 4px);
		width: 9px;
		height: 9px;
		border-bottom: 1px solid var(--sy-muted);
		border-right: 1px solid var(--sy-muted);
		transform: rotate(45deg);
	}
	.node {
		display: grid;
		text-align: left;
		width: 100%;
		align-content: start;
		gap: 6px;
		padding: 14px;
		border-radius: 13px;
	}
	.node[aria-pressed="true"] {
		background: color-mix(in srgb, var(--sy-accent) 8%, var(--panel));
		border-color: var(--ink);
		box-shadow: 0 0 0 1px var(--ink);
	}
	.node .row {
		justify-content: flex-start;
	}
	.count {
		margin-left: auto;
		gap: 4px;
	}
	.num {
		font-size: 12px;
		font-weight: 650;
		letter-spacing: 0.06em;
	}
	.map > .link {
		margin-top: 18px;
		font-size: 13px;
	}
	.inspect,
	.compose,
	.empty {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 12px;
	}
	.inspect {
		scroll-margin: 14px;
	}
	.verify,
	.note {
		padding: 11px 13px;
		background: var(--wash);
		border-radius: 10px;
		white-space: pre-wrap;
	}
	.note {
		border: 1px solid var(--edge);
		background: var(--panel);
	}
	.note p,
	.verify p {
		margin-top: 5px;
	}
	.note strong,
	.verify strong {
		font-size: 13px;
	}
	.withdrawn {
		color: var(--sy-muted);
	}
	.trace {
		display: block;
		margin-top: 4px;
	}
	.actions {
		justify-content: end;
		font-size: 13px;
	}
	.compose {
		padding-top: 15px;
		border-top: 1px solid var(--edge);
	}
	label {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}
	select {
		flex: 1;
	}
	textarea {
		width: 100%;
		resize: vertical;
	}
	.primary {
		color: var(--sy-canvas);
		background: var(--ink);
		border-color: var(--ink);
	}
	[role="alert"] {
		color: var(--sy-error);
	}
	@media (max-width: 1060px) {
		.studio {
			grid-template-columns: minmax(0, 1fr);
		}
		.health,
		.map,
		.inspect {
			padding: 14px;
		}
	}
	@media (max-width: 580px) {
		.workflow {
			gap: 12px;
		}
		.level {
			grid-template-columns: 1fr;
		}
		.top p {
			display: none;
		}
		textarea,
		select {
			font-size: 16px;
		}
		.link {
			min-height: 38px;
		}
		.node {
			padding: 11px;
		}
	}
</style>
