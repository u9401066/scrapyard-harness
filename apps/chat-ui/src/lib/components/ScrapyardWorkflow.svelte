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
		workflowCheckpoints,
		audiences,
		noteSource,
		capabilityLabels,
	} from "@scrapyard/client/presentation";
	import Flow from "~icons/lucide/workflow";
	import Refresh from "~icons/lucide/refresh-cw";
	import Pause from "~icons/lucide/pause";
	import Play from "~icons/lucide/play";
	import Lock from "~icons/lucide/lock-keyhole";
	import Send from "~icons/lucide/send";
	import Note from "~icons/lucide/message-square-text";
	import Check from "~icons/lucide/check-check";
	import Copy from "~icons/lucide/copy-plus";
	import Pulse from "~icons/lucide/activity";
	let {
		sid,
		revision,
		api,
		openBoard,
		active,
		compact,
		target,
		reuse,
		busy,
		project,
	}: {
		sid: string;
		revision: number;
		api: (path: string, body: object) => Promise<unknown>;
		openBoard: () => void;
		active: boolean;
		compact: boolean;
		target?: { id: string };
		reuse: (version: number, requestId: string) => Promise<void>;
		busy: boolean;
		project: string;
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
	const pending = $derived(
		node?.status === "PENDING" || (node?.status === "BLOCKED" && node.attempt > 0)
	);
	const editable = (note: PlannedNote) =>
		pending && (note.retryFor ?? 1) === (node?.attempt ?? 0) + 1;
	const sorted = (ids: string[]) => ids.map(ordinal).sort().join("、");
	const draft = $derived(drafts[selected]);
	const levels = $derived([...new Set(board?.nodes.map((n) => n.depth))]);
	const needsRefresh = $derived(
		draft?.edit &&
			!notes.some((n) => n.id === draft.edit?.id && n.version === draft.edit.version && editable(n))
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
			if (
				matchMedia("(max-width: 1151px)").matches ||
				(inspector && inspector.getBoundingClientRect().top > innerHeight - 130)
			)
				inspector?.scrollIntoView({ block: "start" });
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
			if (request.action === "gate") {
				const gate = result.nodes.find((n) => n.id === request.taskId)?.gate;
				if (!gate || gate.held !== request.held || gate.version <= request.version) throw Error();
				message = gate.held
					? "已暫緩此節點，仍可補充指引。"
					: "已解除暫緩，將依核准與前置條件派工。";
			} else if (write) {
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
							: saved.retryFor
								? `已排入第 ${saved.retryFor} 次派工，不會自動重試。`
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
		if (!active) return;
		void revision;
		untrack(() => void read());
	});
	let lastTarget: { id: string } | undefined;
	$effect(() => {
		const request = target;
		if (!active || !request || lastTarget === request || !board || saving) return;
		lastTarget = request;
		if (board.nodes.some((n) => n.id === request.id)) {
			untrack(() => void select(request.id, true));
		} else {
			error = "此節點已不在目前的計畫，請重新核對流程。";
		}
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
	function gate() {
		if (!node || !board || stale || saving || node.status !== "PENDING") return;
		if (
			node.gate.held &&
			!window.confirm("解除暫緩後，已核准且前置完成的任務可能立即派工。確定繼續？")
		)
			return;
		void sync({
			sessionId: sid,
			action: "gate",
			taskId: node.id,
			attempt: node.attempt,
			planSeq: board.planSeq,
			held: !node.gate.held,
			version: node.gate.version,
		});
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
				: {
						...base,
						id: draft.id,
						action: "add",
						...(node.attempt ? { retryFor: node.attempt + 1 } : {}),
					}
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
	let reuseRequest: { planSeq: number; requestId: string } | undefined;
	function copyPlan() {
		if (!board?.planSeq || busy || saving || stale) return;
		if (Object.values(drafts).some((d) => d.text.trim())) {
			message = "請先保存或清空各節點的草稿，再重用流程。";
			return;
		}
		if (
			!window.confirm(
				"在 " +
					project +
					" 的最新版本建立獨立工作區？只沿用原計畫、相依關係與驗收條件。工作檔、指引、暫緩和核准都不會帶入。新計畫需要重新核准。"
			)
		)
			return;
		if (reuseRequest?.planSeq !== board.planSeq)
			reuseRequest = { planSeq: board.planSeq, requestId: crypto.randomUUID() };
		void reuse(reuseRequest.planSeq, reuseRequest.requestId);
	}
	const current = $derived(board?.nodes.filter((n) => n.status === "DONE").length ?? 0);
	let network = $state<HTMLElement>();
	let connectors = $state<{ from: string; to: string; path: string }[]>([]);
	$effect(() => {
		const root = network;
		const nodes = board?.nodes;
		if (!root || !nodes || !active || compact) return;
		const cards = Array.from(root.querySelectorAll<HTMLButtonElement>(".node"));
		const measure = () => {
			const origin = root.getBoundingClientRect();
			const bounds = new Map(
				cards.map((card) => [card.dataset.task, card.getBoundingClientRect()])
			);
			const lines = [];
			for (const target of nodes) {
				const dest = bounds.get(target.id);
				if (!dest) continue;
				for (const dep of target.dependencies) {
					const src = bounds.get(dep);
					if (!src) continue;
					const x = src.left + src.width / 2 - origin.left,
						y = src.bottom - origin.top + 2;
					const u = dest.left + dest.width / 2 - origin.left,
						v = dest.top - origin.top - 3;
					const half = (v - y) / 2;
					// Route long edges outside the cards, including multi-row mobile levels.
					const path =
						v - y > 52
							? `M ${x} ${y} v 5 H 2 V ${v - 5} H ${u} V ${v}`
							: `M ${x} ${y} C ${x} ${y + half * 1.4} ${u} ${v - half * 1.4} ${u} ${v}`;
					lines.push({ from: dep, to: target.id, path: path + ` m -3 -4 l 3 4 3 -4` });
				}
			}
			connectors = lines;
		};
		const resize = new ResizeObserver(measure);
		resize.observe(root);
		for (const card of cards) resize.observe(card);
		return () => resize.disconnect();
	});
</script>

<div class="workflow" class:compact>
	<div class="top">
		<div>
			<h2><Flow />執行路線</h2>
			<p>選取節點，預先補充執行指引。</p>
		</div>
		<button onclick={() => read()} disabled={saving} aria-label="重新整理" title="重新整理"
			><Refresh />{#if !compact}重新整理{/if}</button
		>
	</div>
	{#if error}<p role="alert">{error}</p>{/if}
	{#if board}
		<details class="health-details">
			<summary><Pulse />能力檢查</summary>
			<div class="health">
				<div class="line"><span>Coder · 工具上限</span></div>
				<div class="caps">
					{#each board.capabilities as cap}
						<details>
							<summary
								><b
									class:ready={cap.state === "available"}
									class:fallback={cap.state === "fallback"}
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
		</details>
		{#if !board.nodes.length}<div class="empty">
				<Flow />
				<h3>還沒有任務</h3>
				<p>回到對話提出需求，讓 Agent 規劃步驟。核准前就能在這裡加上指引。</p>
			</div>
		{:else}
			<div class="studio">
				<section class="map" aria-label="任務相依圖">
					<div class="row">
						<strong>{compact ? "任務步驟" : "相依圖"}</strong>
						{#if board.planSeq}<button
								class="reuse"
								title="以此計畫建立新對話"
								disabled={busy || stale || saving}
								onclick={copyPlan}><Copy />重用流程</button
							>{/if}<small>{current} / {board.nodes.length} 完成</small>
					</div>
					<progress value={current} max={board.nodes.length} aria-label="流程進度"></progress>
					<div class="network" bind:this={network}>
						<svg class="wires" aria-hidden="true">
							{#each connectors as c}
								<path d={c.path} class:highlight={c.from === selected || c.to === selected} />
							{/each}
						</svg>
						{#each levels as level}
							<div class="level">
								{#each board.nodes.filter((n) => n.depth === level) as n (n.id)}
									<button
										class="node"
										title={n.title}
										data-task={n.id}
										aria-pressed={selected === n.id}
										disabled={saving}
										onclick={() => select(n.id, true)}
									>
										<span class="row"
											><span class="num">{ordinal(n.id)}</span><span
												class="sy-state"
												data-tone={n.gate.held ? "attention" : workflowState(n.status).tone}
												>{n.checkpoint
													? workflowCheckpoints[n.checkpoint].label
													: n.gate.held
														? "已暫緩"
														: workflowState(n.status).label}</span
											>{#if count(n.id)}<span class="count"><Note />{count(n.id)}</span>{/if}</span
										>
										<strong>{n.title}</strong>
										<small
											>{n.depth === null
												? "相依異常"
												: n.dependencies.length
													? "前置 " + sorted(n.dependencies)
													: "起點"}{n.waiting.length
												? n.waiting.length === n.dependencies.length
													? " · 等待中"
													: " · 等待 " + sorted(n.waiting)
												: ""}</small
										>
									</button>
								{/each}
							</div>
						{/each}
					</div>
					{#if !compact}<button class="link" onclick={openBoard}>查看執行紀錄與核准 →</button>{/if}
				</section>
				<section
					class:single={compact && board.nodes.length === 1}
					class="inspect"
					bind:this={inspector}
					aria-label="節點指引"
				>
					{#if node && draft}
						<div class="row">
							<span class="num">節點 {ordinal(node.id)}</span><span
								class="sy-state"
								data-tone={node.gate.held ? "attention" : workflowState(node.status).tone}
								>{node.gate.held ? "已暫緩" : workflowState(node.status).label}</span
							>
						</div>
						<div class="task-heading">
							<h3 class:sr-only={compact && board.nodes.length === 1}>{node.title}</h3>
							{#if node.status === "PENDING"}
								<div class="gate" class:held={node.gate.held}>
									<small>{node.gate.held ? "暫緩中，可先補充指引。" : "暫緩後可先補充指引。"}</small
									>
									<button
										disabled={stale || saving || (node.gate.held && !!draft.text.trim())}
										onclick={gate}
									>
										{#if node.gate.held}<Play />解除暫緩{:else}<Pause />暫緩派工{/if}
									</button>
								</div>
							{/if}
						</div>
						{#if node.checkpoint}
							<div class="verify" role="status">
								<strong>{workflowCheckpoints[node.checkpoint].label}</strong>
								<p>{workflowCheckpoints[node.checkpoint].detail}</p>
							</div>
						{/if}
						{#if node.attempt && pending}
							<p class="verify">
								第 {node.attempt} 次未完成。新指引只供第 {node.attempt + 1} 次使用。儲存不會觸發重試，請到看板操作。
							</p>
						{/if}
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
												: editable(note)
													? "等待派工"
													: "尚無收件紀錄"}</small
										>{/if}
								</div>
								{#if !note.withdrawn}<p>{note.text}</p>
									{#if note.retryFor}<small>僅供第 {note.retryFor} 次派工</small>{/if}
									{#if note.sourceTask}<small>來自節點 {ordinal(note.sourceTask)}</small>{/if}
									{#each note.receipts as receipt}<small class="trace"
											>{receipt.role} · 第 {receipt.attempt} 次 · {receipt.runId.slice(0, 8)}</small
										>{/each}
									{#if editable(note)}<div class="line actions">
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
						{:else}{#if !compact}<p class="subtle">此節點還沒有指引。</p>{/if}{/each}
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
									rows={compact ? 2 : 3}
									maxlength="800"
									bind:value={draft.text}
									disabled={saving}
									placeholder={draft.audience === "board"
										? "只留在圖上的備註…"
										: "輸入指引、檔案路徑或驗收要求…"}
								></textarea>
								<p class="hint">
									{draft.audience === "board"
										? "只顯示在圖上，不傳給模型。"
										: "派工時鎖定，只交給指定角色，不會改變權限。"}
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
												: node.attempt
													? "排入下次重試"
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
	.gate {
		display: flex;
		gap: 8px 14px;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
	}
	.gate button {
		font-size: 13px;
		padding: 6px 9px;
	}
	.held button {
		color: var(--ink);
		border-color: var(--ink);
		background: var(--tint);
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
		gap: 16px 10px;
		grid-template-columns: repeat(auto-fit, minmax(min(124px, 100%), 1fr));
		position: relative;
	}
	.level + .level {
		margin-top: 31px;
	}
	.network {
		position: relative;
		padding-inline: 9px;
	}
	.network svg.wires {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		overflow: visible;
	}
	.wires path {
		stroke: var(--sy-muted);
		stroke-width: 1.25;
		stroke-linejoin: round;
		fill: none;
		opacity: 0.52;
	}
	.wires .highlight {
		stroke: var(--ink);
		opacity: 1;
		stroke-width: 1.8;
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
			padding: 10px;
		}
		.node .row {
			gap: 5px;
		}
		.node .row,
		.node small {
			font-size: 12px;
		}
		.count {
			gap: 3px;
		}
		.network {
			padding-inline: 6px;
		}
	}
	.health-details {
		grid-row: 2;
		border: 0;
	}
	.health-details > summary {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--sy-muted);
		font-size: 13px;
		font-weight: 560;
		margin-bottom: 7px;
	}
	.compact {
		gap: 8px;
		position: relative;
	}
	.compact .health-details {
		grid-row: auto;
		order: 3;
		border-top: 1px solid var(--edge);
		padding: 14px 0 0;
	}
	.compact .top {
		position: absolute;
		top: 0;
		right: 0;
	}
	.compact .top > div {
		display: none;
	}
	.compact .top button {
		padding: 4px;
		border: 0;
		color: var(--sy-muted);
	}
	.compact .studio {
		grid-template-columns: minmax(0, 1fr);
		gap: 15px;
	}
	.compact .map,
	.compact .inspect {
		border: 0;
		border-radius: 0;
		padding: 0;
		background: none;
	}
	.compact .map {
		border-bottom: 1px solid var(--edge);
		padding-bottom: 14px;
	}
	.compact .map > .row {
		padding-right: 34px;
		min-height: 26px;
	}
	.compact .map > .row strong {
		font-size: 13px;
		color: var(--sy-muted);
		font-weight: 500;
	}
	.compact .network {
		padding: 0 0 0 24px;
		max-height: min(27dvh, 18rem);
		overflow: auto;
		scrollbar-width: thin;
	}
	.compact .network .wires {
		display: none;
	}
	.compact progress {
		height: 4px;
		margin: 6px 0 12px;
		border-radius: 6px;
		overflow: hidden;
	}
	.compact .level {
		grid-template-columns: 1fr;
		gap: 2px;
	}
	.compact .level + .level {
		margin-top: 2px;
	}
	.compact .node {
		grid-template-columns: auto minmax(0, 1fr) auto auto;
		align-items: center;
		column-gap: 9px;
		row-gap: 0;
		min-height: 40px;
		padding: 7px 9px;
		background: transparent;
		border: 0;
		border-radius: 8px;
		position: relative;
	}
	.compact .node .row {
		display: contents;
	}
	.compact .node .num {
		grid-column: 1;
		grid-row: 1;
		font-variant-numeric: tabular-nums;
	}
	.compact .node strong {
		grid-column: 2;
		grid-row: 1;
		font-size: 14px;
		font-weight: 550;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
	.compact .node small {
		display: none;
	}
	.compact .node .sy-state {
		grid-column: 4;
		font-size: 12px;
		white-space: nowrap;
		grid-row: 1;
	}
	.compact .node .count {
		font-size: 12px;
		grid-column: 3;
		grid-row: 1;
		gap: 2px;
	}
	.compact .node::before {
		content: "";
		position: absolute;
		left: -17px;
		top: -2px;
		bottom: -2px;
		background: var(--edge);
		width: 2px;
	}
	.compact .level:first-of-type .node:first-child::before {
		top: 50%;
	}
	.compact .level:last-child .node:last-child::before {
		bottom: 50%;
	}
	.compact .node::after {
		content: "";
		position: absolute;
		left: -22px;
		top: calc(50% - 6px);
		width: 12px;
		height: 12px;
		border: 2px solid var(--sy-border);
		border-radius: 50%;
		background: var(--panel);
	}
	.compact .node[aria-pressed="true"]::after {
		border: 3px solid var(--ink);
	}
	.compact .node[aria-pressed="true"],
	.compact .node:hover {
		box-shadow: none;
		background: var(--tint);
		color: var(--ink);
	}
	.compact .inspect {
		gap: 9px;
	}
	.compact .inspect > .row:first-child .num {
		background: var(--tint);
		padding: 3px 8px;
		border-radius: 6px;
	}
	.compact .inspect > .row:first-child .sy-state {
		display: none;
	}
	.compact .inspect h3 {
		font-size: 18px;
		line-height: 1.5;
	}
	.compact .verify {
		padding: 9px 12px;
		font-size: 13px;
	}
	.compact .gate small {
		font-size: 12px;
	}
	.compact .gate button {
		padding: 4px 8px;
	}
	.compact .compose {
		gap: 8px;
		padding-top: 10px;
	}
	.compact .compose p,
	.compact .subtle {
		font-size: 12px;
	}
	.compact .compose label {
		font-size: 13px;
	}
	.compact .compose .primary {
		justify-content: center;
		flex: 1;
		min-height: 36px;
	}
	.compact h4 {
		margin-top: 1px;
	}

	.compact .note p {
		white-space: pre-wrap;
	}
	.compact .note {
		white-space: normal;
		font-size: 13px;
	}
	.compact .note .row {
		gap: 2px;
	}
	.compact .note .actions {
		margin-top: 4px;
	}
	.task-heading {
		display: grid;
		gap: 10px;
	}
	.compact .task-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.compact .task-heading .gate {
		margin-left: auto;
		flex-shrink: 0;
	}
	.compact .task-heading .gate small {
		display: none;
	}
	.compact .compose .hint {
		order: 4;
	}
	.compact .inspect .note {
		padding: 9px 11px;
	}
	.compact .inspect .note .actions button {
		font-size: 12px;
		padding: 2px;
	}
	.compact .note .actions {
		margin-top: 1px;
	}
	.compact .studio {
		gap: 12px;
	}
	.compact .map {
		padding-bottom: 12px;
	}
	progress {
		appearance: none;
		border: 0;
		background: var(--edge);
		border-radius: 6px;
		overflow: hidden;
	}
	progress::-webkit-progress-bar {
		background: var(--edge);
	}
	progress::-webkit-progress-value {
		background: var(--ink);
	}
	progress::-moz-progress-bar {
		background: var(--ink);
	}
	@media (max-width: 767px) {
		.workflow .top h2 {
			display: none;
		}
		.workflow .top p {
			display: block;
			margin: 0;
		}
		.top button {
			font-size: 13px;
			padding: 6px 9px;
		}
		.workflow .health-details {
			order: 4;
		}
		.workflow .map > .link {
			margin-top: 6px;
		}
		.workflow .top {
			gap: 4px;
		}
		.workflow .top p {
			font-size: 12px;
		}
	}
	.map .reuse {
		margin-left: auto;
		display: inline-flex;
		font-size: 12px;
		gap: 5px;
		background: transparent;
		padding: 4px 7px;
		min-height: 28px;
		color: var(--ink);
	}
	.map .reuse :global(svg) {
		width: 14px;
		height: 14px;
	}
	.workflow .health-details {
		grid-row: auto;
		order: 4;
	}
	.compact .top {
		top: 2px;
	}
	.compact .single > .row:first-child {
		display: none;
	}
	.compact .single .task-heading {
		justify-content: flex-end;
	}
	.compact .single .task-heading:has(.sr-only:only-child) {
		display: none;
	}
	.compact .single .verify:not(p) {
		background: transparent;
		padding: 0;
	}
	.compact .single .verify strong {
		font-size: 12px;
		color: var(--sy-muted);
	}
	.compact .single .task-heading .gate small {
		display: block;
	}
	@media (max-width: 767px) {
		.compact .map > .row {
			gap: 6px;
		}
		.compact .map > .row strong {
			font-size: 12px;
		}
		.compact .map > .row small {
			font-size: 11px;
		}
		.compact .map .reuse {
			font-size: 12px;
			padding-inline: 6px;
		}
		.compact .node {
			min-height: 44px;
		}
		.compact .gate button {
			min-height: 36px;
		}
		.compact .single .task-heading .gate small {
			display: none;
		}
	}
</style>
