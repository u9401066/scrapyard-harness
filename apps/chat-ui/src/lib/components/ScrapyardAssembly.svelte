<!-- Scrapyard Harness • Apache-2.0 -->
<script lang="ts">
	import {
		activationLabel,
		activationLabels,
		presentAssemblyRound,
	} from "@scrapyard/client/presentation";
	import { tick } from "svelte";
	import {
		type WorkspaceIntegrations,
		type IntegrationAction,
		type AssemblyHistory,
		assemblyHistorySchema,
	} from "@scrapyard/protocol";
	import type { SettingsSection } from "./ScrapyardSettings.svelte";
	import probe from "./assembly-fixture.json";
	import { kinds } from "./pluginKinds";
	import Cube from "~icons/lucide/box";
	import Route from "~icons/lucide/route";
	import Check from "~icons/lucide/check";
	import Lock from "~icons/lucide/lock-keyhole";
	import Arrow from "~icons/lucide/arrow-up-right";
	import Search from "~icons/lucide/search";
	import Adjust from "~icons/lucide/sliders-horizontal";
	import Flask from "~icons/lucide/flask-conical";
	import Back from "~icons/lucide/arrow-up";
	let {
		api,
		data,
		ask,
		show,
		busy,
		objective = $bindable(),
		preview,
		applied,
		compare,
	}: {
		compare: (agent: string, name?: string) => void;
		api: <T>(path: string, body?: object) => Promise<T>;
		data: WorkspaceIntegrations;
		ask: (action: Exclude<IntegrationAction, { action: "preview" }>) => void;
		show: (section: SettingsSection, query?: string) => void;
		objective: string;
		preview: () => void;
		busy: boolean;
		applied: string;
	} = $props();
	const stage = {
		prototype: "原型",
		experimental: "實驗中",
		candidate: "候選",
		stable: "穩定",
		deprecated: "待淘汰",
		archived: "封存",
		unknown: "未標示",
	};
	const types = {
		codec: "訊息編碼",
		context: "上下文",
		agent: "角色",
		prompt: "提示",
		skill: "技能",
		mcp: "MCP",
		lsp: "語言服務",
		tool: "工具",
		review: "結構審查",
		merge: "合併",
	};
	const layerNames = { core: "核心", guard: "檢查", extension: "擴展" };
	const status = {
		disabled: "工具已停用",
		routed: "路由選用",
		available: "角色可用",
		unavailable: "未授予",
		service: "已載入",
		issue: "宣告異常",
	};
	const denial = { missing: "未註冊", group: "群組限制", role: "角色限制", session: "對話限制" };
	let chosen = $state(""),
		focus = $state(""),
		filter = $state("all");
	const agent = $derived(
		data.agents.find((a) => a.name === chosen) ??
			data.agents.find((a) => a.role === "coder") ??
			data.agents[0]
	);
	const previewTrace = $derived(
		data.assembly?.previews?.find((p) => p.agent === agent?.name)?.trace
	);
	const recent = $derived(data.assembly?.recent?.find((p) => p.role === agent?.role));
	let open = $state(false),
		loadingHistory = $state(false),
		historyError = $state(false),
		allRoles = $state(false);
	let page = $state<AssemblyHistory>(),
		sequence = $state(0),
		generation = 0;
	const selectedRound = $derived(page?.rounds.find((r) => r.seq === sequence));
	const details = $derived(
		selectedRound
			? presentAssemblyRound(
					selectedRound,
					selectedRound.role === agent?.role ? agent.selected : undefined,
					(name) => {
						const reason = agent?.blocked.find((b) => b.name === name)?.reason;
						if (reason) return denial[reason];
						const owners = data.tools.find((t) => t.name === name)?.owners;
						const decision = previewTrace?.decisions.find((d) => owners?.includes(d.plugin));
						return decision && decision.reason !== "selected"
							? activationLabels.reason[decision.reason]
							: "路由未選用";
					}
				)
			: undefined
	);
	function closeHistory() {
		++generation;
		open = false;
		loadingHistory = false;
		page = undefined;
		historyError = false;
	}
	async function loadHistory(before?: number) {
		if (!data.sessionId || !agent) return;
		const ticket = ++generation;
		open = true;
		loadingHistory = true;
		historyError = false;
		const sessionId = data.sessionId;
		const role = allRoles ? undefined : agent.role;
		try {
			const result = assemblyHistorySchema.parse(
				await api("workspace/assembly", {
					sessionId,
					...(role ? { role } : {}),
					...(before ? { before } : {}),
				})
			);
			if (ticket !== generation) return;
			if (result.sessionId !== sessionId || (role && result.rounds.some((r) => r.role !== role)))
				throw Error();
			page = result;
			sequence = result.rounds[0]?.seq ?? 0;
		} catch {
			if (ticket === generation) historyError = true;
		} finally {
			if (ticket === generation) loadingHistory = false;
		}
	}
	const route = $derived(data.modelRoutes.find((m) => m.agent === agent?.name));
	const attempts = $derived(data.assembly?.attempts.filter((a) => a.role === agent?.role) ?? []);
	const blocks = $derived.by(() => {
		const result = (data.assembly?.blocks ?? []).map((block) => {
			const name = block.name;
			const control = data.pluginControls.find((c) => c.name === name);
			const reasonLabel = previewTrace?.decisions.find((d) => d.plugin === name)?.reason;
			const plugin = data.plugins.find((p) => p.name === name);
			const tools = data.tools
				.filter((t) => t.owners.includes(name))
				.map((t) => {
					const allowed = !!agent?.eligible.includes(t.name),
						routed = !!agent?.selected.includes(t.name);
					const reason = agent?.blocked.find((b) => b.name === t.name)?.reason;
					const trace = t.owners.length === 1 ? attempts.find((a) => a.tool === t.name) : undefined;
					const caption = !t.registered
						? "未註冊"
						: routed
							? "路由選用"
							: allowed
								? "可用"
								: reason
									? denial[reason]
									: "未授予";
					return { ...t, allowed, routed, trace, caption };
				})
				.sort(
					(a, b) => Number(b.routed) - Number(a.routed) || Number(b.allowed) - Number(a.allowed)
				);
			const eligible = tools.filter((t) => t.allowed).length;
			const picked = tools.filter((t) => t.routed).length;
			const runs = tools.flatMap((t) => (t.trace ? [t.trace] : []));
			const issues = data.issues.filter(
				(i) => i.owner === name || tools.some((t) => t.name === i.target)
			);
			const state: keyof typeof status = issues.length
				? "issue"
				: control?.enabled === false
					? "disabled"
					: picked
						? "routed"
						: eligible
							? "available"
							: tools.length
								? "unavailable"
								: "service";
			const info = kinds.get(name) ?? { label: name, icon: Cube };
			const agents = data.agents.filter((a) => a.provider === name);
			const skills = data.skills.filter((s) => s.source === name);
			const mcp = data.mcp.filter((s) => s.plugin === name);
			return {
				...block,
				...info,
				reasonLabel,
				control,
				plugin,
				tools,
				agents,
				skills,
				mcp,
				issues,
				picked,
				eligible,
				runs,
				state,
			};
		});
		return result.sort(
			(a, b) =>
				Number(b.name === agent?.provider) - Number(a.name === agent?.provider) ||
				b.picked - a.picked ||
				a.name.localeCompare(b.name)
		);
	});
	type Block = (typeof blocks)[number];
	const visible = $derived(
		blocks.filter(
			(b) => filter === "all" || (filter === "route" ? b.picked > 0 : b.runs.length > 0)
		)
	);
	const core = $derived(visible.filter((b) => b.layer === "core"));
	const guards = $derived(visible.filter((b) => b.layer === "guard"));
	const extensions = $derived(visible.filter((b) => b.layer === "extension"));
	const selected = $derived(
		visible.find((b) => b.name === focus) ??
			visible.find((b) => b.name === agent?.provider) ??
			visible[0]
	);
	let graph = $state<HTMLDivElement>(),
		detail = $state<HTMLElement>();
	let paths = $state<{ d: string; name: string; state: string; end: number; y: number }[]>([]);
	// Anchor curves to the rendered cards, including user packages, translations and wrapped labels.
	$effect(() => {
		const panel = graph;
		if (!panel) return;
		const list = visible;
		function draw() {
			if (!panel) return;
			const actor = panel.querySelector(".actor")?.getBoundingClientRect();
			const bounds = panel.getBoundingClientRect();
			if (!actor || bounds.width < 570) {
				paths = [];
				return;
			}
			const mid = actor.top + actor.height / 2 - bounds.top;
			paths = Array.from(panel.querySelectorAll<HTMLElement>("[data-block]")).flatMap((node) => {
				const rect = node.getBoundingClientRect();
				const block = list.find((b) => b.name === node.dataset.block);
				if (!block) return [];
				const left = rect.left < actor.left;
				const x = (left ? actor.left : actor.right) - bounds.left;
				const end = (left ? rect.right : rect.left) - bounds.left;
				const y = rect.top + rect.height / 2 - bounds.top;
				const cx = (end - x) * 0.57;
				const start =
					mid + Math.max(-actor.height * 0.37, Math.min(actor.height * 0.37, (y - mid) * 0.31));
				return [
					{
						d:
							"M" +
							x +
							"," +
							start +
							" C" +
							(x + cx) +
							"," +
							start +
							" " +
							(end - cx) +
							"," +
							y +
							" " +
							end +
							"," +
							y,
						name: block.name,
						state: block.state,
						end,
						y,
					},
				];
			});
		}
		const resize = new ResizeObserver(draw);
		resize.observe(panel);
		for (const el of panel.querySelectorAll("[data-block],.actor")) resize.observe(el);
		draw();
		return () => resize.disconnect();
	});
	async function inspect(name: string) {
		focus = name;
		await tick();
		if (detail && graph && detail.offsetTop >= graph.offsetTop + graph.offsetHeight - 1) {
			detail.focus({ preventScroll: true });
			detail.scrollIntoView({ block: "nearest" });
		}
	}
	function toggle(block: Block) {
		if (!data.canActivate || !data.sessionId || !block.control || busy) return;
		ask({
			action: "set-plugin",
			name: block.name,
			enabled: !block.control.enabled,
			sessionId: data.sessionId,
			approved: true,
		});
	}
</script>

{#snippet stack(title: string, items: Block[])}
	{#if items.length}
		<div class="stack">
			<h4>{title}<small>{items.length}</small></h4>
			{#each items as b (b.name)}
				{@const Icon = b.icon}
				<button
					type="button"
					class="block-node"
					class:active={selected?.name === b.name}
					data-block={b.name}
					data-state={b.state}
					aria-label={"檢視 " + b.name}
					aria-pressed={selected?.name === b.name}
					onclick={() => inspect(b.name)}
				>
					<span class="glyph"><Icon /></span>
					<span class="text"
						><b>{b.label}</b>
						<small
							>{b.reasonLabel && b.reasonLabel !== "idle" && b.state === "available"
								? activationLabels.reason[b.reasonLabel]
								: status[b.state]}{b.picked
								? " · " + b.picked + " 項"
								: b.state === "available" && (!b.reasonLabel || b.reasonLabel === "idle")
									? " · " + b.eligible + " 項"
									: ""}</small
						></span
					>
					<i class="dot"></i>
				</button>
			{/each}
		</div>
	{/if}
{/snippet}
<div class="builder">
	<div class="title">
		<div>
			<h3>Agent 組裝圖</h3>
			<p>
				已載入 {blocks.length} 個外掛 · {data.tools.filter((t) => t.registered).length} 項已註冊工具 ·
				{data.agents.length} 個角色定義
			</p>
		</div>
		<div class="actions">
			<button class="lab" onclick={() => show("recipes")}><Adjust />管理配方</button>
			<button
				class="lab"
				onclick={() =>
					compare(agent?.name ?? "", selected?.control?.enabled ? selected.name : undefined)}
				><Flask />移除試驗<Arrow /></button
			>
		</div>
	</div>
	{#if !data.assembly}<p role="alert">伺服器沒有提供組裝資料。</p>
	{:else if !agent}<p>尚無可檢視的角色。</p>
	{:else}
		<form
			onsubmit={(e) => {
				e.preventDefault();
				preview();
			}}
		>
			<label
				>角色<select
					value={agent.name}
					aria-label="組裝角色"
					onchange={(e) => {
						closeHistory();
						chosen = e.currentTarget.value;
					}}
					>{#each data.agents as a}<option value={a.name}>{a.name}</option>{/each}</select
				></label
			>
			<div class="search">
				<Search /><input
					aria-label="組裝任務"
					placeholder="輸入任務，例如重新命名函式"
					maxlength="2000"
					bind:value={objective}
				/>
			</div>
			<button type="submit" disabled={busy}><Route />預覽路由</button>
		</form>
		{#if previewTrace}
			<div class="signals">
				<b>任務判斷</b>
				{#each previewTrace.signals as s}<span class:excluded={s.negative}
						>{activationLabels.source[s.source]} · {s.negative ? "排除 " : ""}{activationLabels
							.intent[s.intent]}</span
					>
				{:else}<small>使用角色預設路由</small>{/each}
				{#if recent}<details>
						<summary>最近一次送模 · {recent.trace.visible.length} 項工具</summary>
						<p>同一角色最近一次模型請求的工具清單。工具是否執行請看呼叫紀錄。</p>
						<p>{recent.trace.visible.join("、") || "未提供工具"}</p>
					</details>{/if}
			</div>{/if}
		{#if data.sessionId}
			<div class="history">
				<div class="history-actions">
					<button
						class="link"
						aria-expanded={open}
						onclick={() => (open ? closeHistory() : loadHistory())}
					>
						<Route />{open ? "收起逐回合紀錄" : "查看逐回合紀錄"}
					</button>
					{#if open}
						<label
							><input
								type="checkbox"
								checked={allRoles}
								onchange={(event) => {
									allRoles = event.currentTarget.checked;
									page = undefined;
									void loadHistory();
								}}
							/>所有角色</label
						>
					{/if}
				</div>
				{#if open}
					<section aria-label="逐回合組裝紀錄" aria-busy={loadingHistory}>
						<div class="history-actions">
							{#if page?.rounds.length}
								<select aria-label="回查送模回合" bind:value={sequence} disabled={loadingHistory}>
									{#each page.rounds as round (round.seq)}
										<option value={round.seq}
											>{presentAssemblyRound(round).title} · {round.agentRunId.slice(0, 8)}</option
										>
									{/each}
								</select>
								{#if page.before}
									<button
										disabled={loadingHistory}
										onclick={() => loadHistory(page?.before ?? undefined)}>更早的回合</button
									>
								{/if}
							{/if}
							<button disabled={loadingHistory} onclick={() => loadHistory()}>更新至最新回合</button
							>
						</div>
						{#if historyError}
							<p role="alert">無法讀取這頁組裝紀錄，請再試一次。</p>
						{:else if loadingHistory}
							<p role="status">正在讀取組裝紀錄…</p>
						{:else if !selectedRound}
							<p>目前範圍還沒有送模紀錄。</p>
						{/if}
						{#if details && selectedRound}
							{@const rest = details.rows.filter((row) => !row.highlight)}
							<p title={selectedRound.agentRunId}>{details.version}</p>
							<strong>{details.verdict}</strong>
							<p class="counts">{details.countsText}</p>
							{#snippet toolRow(row: { name: string; details: string })}
								<div class="history-tool"><code>{row.name}</code><span>{row.details}</span></div>
							{/snippet}
							{#each details.rows.filter((row) => row.highlight) as row}
								{@render toolRow(row)}
							{/each}
							{#if rest.length}
								{#key selectedRound.seq}
									<details>
										<summary>其餘 {rest.length} 項工具</summary>
										{#each rest as row}{@render toolRow(row)}{/each}
									</details>
								{/key}
							{/if}
							<small>送模指交給模型介面的工具。驗收結論涵蓋整次執行，同一步重試各自保留紀錄。</small
							>
						{/if}
					</section>
				{/if}
			</div>
		{/if}
		<div class="stage">
			<div class="board">
				<div class="bar">
					<span class="caption"
						>{applied ? "任務 · " + applied : "預設路由"}{data.assembly.minimal
							? " · 精簡工具"
							: ""}</span
					>
					<select bind:value={filter} aria-label="篩選外掛"
						><option value="all">全部外掛</option><option value="route">路由選用</option><option
							value="history">有執行紀錄</option
						></select
					>
				</div>
				<div class="map" bind:this={graph}>
					<svg class="wires" aria-hidden="true">
						{#each paths as wire (wire.name)}
							<g data-state={wire.state} class:active={selected?.name === wire.name}>
								<path d={wire.d} /><circle cx={wire.end} cy={wire.y} r="3" />
							</g>
						{/each}
					</svg>
					<div class="banks">
						{@render stack("核心管線", core)}{@render stack("品質檢查", guards)}
					</div>
					<div class="actor">
						<div class="badge">
							<svg viewBox="0 0 44 44" fill="none" aria-hidden="true"
								><path d="M3 29 22 19 41 29 22 39Z" fill="#6de8b0" /><path
									d="M3 22 22 12 41 22 22 32Z"
									stroke="#15372e"
									stroke-width="2"
									fill="#a3f1d2"
								/><path
									d="M3 15 22 5 41 15 22 25Z"
									fill="#f4fffa"
									stroke="#15372e"
									stroke-width="2"
								/></svg
							>
						</div>
						<div class="identity">
							<small>AGENT</small><strong>{agent.name}</strong><span
								>{route?.model ?? route?.route ?? "模型未公開"}</span
							>
						</div>
						<div class="totals">
							<div><b>{agent.eligible.length}</b>可用</div>
							<div><b>{agent.selected.length}</b>選用</div>
						</div>
					</div>
					<div class="banks">{@render stack("功能擴展", extensions)}</div>
					{#if !visible.length}<p class="empty">
							{filter === "history" ? "這個角色還沒有工具紀錄。" : "這個角色沒有選用外掛工具。"}
						</p>{/if}
				</div>
				<div class="legend">
					<span data-state="routed"><i class="dot"></i>選用</span><span data-state="available"
						><i class="dot"></i>可用</span
					><span data-state="service"><i class="dot"></i>已載入</span><span data-state="disabled"
						><i class="dot"></i>停用或未授予</span
					>
				</div>
			</div>
			{#if selected}
				{@const b = selected}
				{@const decision = previewTrace?.decisions.find((d) => d.plugin === b.name)}
				{@const actual = recent?.trace.decisions.find((d) => d.plugin === b.name)}

				{@const Icon = b.icon}
				<aside tabindex="-1" aria-label="外掛詳情" bind:this={detail}>
					<button class="back" onclick={() => graph?.scrollIntoView({ block: "start" })}
						><Back />返回組裝圖</button
					>
					<div class="meta">
						<span class="glyph"><Icon /></span><span>{layerNames[b.layer]}</span> · {stage[
							b.maturity
						]}
					</div>
					<h4>{b.label}</h4>
					<code>{b.name}{b.plugin?.version ? " · v" + b.plugin.version : ""}</code>
					<div class="tags">
						{#each b.interfaces as type}<span>{types[type]}</span>{/each}
					</div>
					{#if decision}
						<div class="condition">
							<b>啟動條件 · {activationLabel(decision.rule)}</b>
							<p>
								預覽 · {activationLabels.reason[decision.reason]}{decision.tools.length
									? " · " + decision.tools.length + " 項工具"
									: ""}
							</p>
							{#if actual}<p>
									最近送模 · {activationLabels.reason[actual.reason]}{actual.tools.length
										? " · " + actual.tools.join("、")
										: ""}
								</p>{/if}
						</div>
					{/if}
					{#if b.agents.length}<p>提供 {b.agents.map((a) => a.name).join("、")} 角色</p>{/if}
					{#if b.name === agent.provider}<p class="source"><Check />定義目前角色</p>{/if}
					{#if b.control}
						{#if data.canActivate}
							<button
								disabled={busy}
								class="toggle"
								role="switch"
								aria-checked={b.control.enabled}
								onclick={() => toggle(b)}
								>{b.control.enabled ? "停用" : "啟用"}此對話的外掛工具</button
							>
						{:else}<p>選擇進行中的專案對話即可調整。</p>{/if}
					{:else}<p class="locked"><Lock />由伺服器管理</p>{/if}
					{#if b.issues.length}<div role="alert">
							{#each b.issues as i}<p>{i.code} · {i.target}</p>{/each}
						</div>{/if}
					{#if b.name === probe.plugin && b.plugin?.version === probe.version}
						<div class="evidence">
							<b>離線定位試驗 · {probe.totals[0].attempted} 題</b>
							<p>工具呼叫 {probe.totals[0].calls} → {probe.totals[1].calls} 次</p>
							<p>
								答對 {probe.totals[0].exact} → {probe.totals[1].exact} 題 · 退步 {probe.regressed} 題
							</p>
							<small>逐檔讀取與搜尋對照 · 固定程式</small>
						</div>
					{:else if b.name === "scrapyard-context"}<button
							class="link"
							onclick={() => compare(agent.name)}>看證據回查試驗<Arrow /></button
						>
					{/if}
					<hr />
					{#if b.tools.length}
						<h5>工具路由 <span>{b.picked} 選用 / {b.eligible} 可用</span></h5>
						{#each b.tools as t}
							<div class="tool">
								<code>{t.name}</code><span class:routed={t.routed}>{t.caption}</span>
								{#if t.trace}<p>
										回傳 {t.trace.returned} · 失敗 {t.trace.failed} · 阻擋 {t.trace.blocked}
									</p>{/if}
							</div>
						{/each}
					{:else}<p>這個外掛沒有直接註冊模型工具。</p>{/if}
					{#if b.skills.length}<h5>技能</h5>
						<p>{b.skills.map((s) => s.name).join("、")}</p>{/if}
					{#if b.mcp.length}<h5>MCP</h5>
						{#each b.mcp as m}<p>{m.id} · {m.enabled ? m.status : "已停用"}</p>{/each}{/if}
					<button class="link" onclick={() => show("plugins", b.name)}>查看完整宣告<Arrow /></button
					>
				</aside>
			{/if}
		</div>
		<div class="note">
			連線表示角色與外掛的關係。預覽依授權和任務篩選，不呼叫模型。紀錄按同一對話的 {agent.role} 角色彙整，正常回傳不代表任務成功。
		</div>
		{#if data.issues.length}<button class="link" onclick={() => show("plugins")}
				>檢視 {data.issues.length} 項登錄問題<Arrow /></button
			>{/if}
		<div class="footer">
			<button onclick={() => show("skills")}>技能 {data.skills.length}<Arrow /></button>
			<button onclick={() => show("mcp")}>MCP {data.mcp.length}<Arrow /></button>
			<button onclick={() => show("hooks")}
				>Hooks {data.hookStatus === "ready"
					? data.hooks.length
					: data.hookStatus === "invalid"
						? "讀取失敗"
						: "未選專案"}<Arrow /></button
			>
		</div>
	{/if}
</div>

<style>
	.history {
		margin: 0 0 12px;
		overflow-wrap: anywhere;
	}
	.history section {
		padding: 10px 12px;
		background: var(--soft);
		border: 1px solid var(--line);
		border-radius: 12px;
		line-height: 1.6;
	}
	.history-actions {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		margin-bottom: 4px;
	}
	.history-actions input {
		width: auto;
		accent-color: var(--ink);
	}
	.history-actions select {
		min-height: 36px;
		padding: 4px 8px;
		border: 1px solid var(--line);
		border-radius: 8px;
	}
	.history-tool {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
		gap: 4px 12px;
		border-top: 1px solid var(--line);
		padding: 6px 0;
	}
	.history-tool code {
		font-size: 12px;
	}
	.history summary {
		cursor: pointer;
		color: var(--ink);
		padding: 6px 0;
	}
	.history .counts {
		color: var(--sy-text);
		padding: 4px 0;
		font-variant-numeric: tabular-nums;
	}
	@container (max-width: 460px) {
		.history-tool {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	.signals {
		margin: 0 0 14px;
		font-size: 12px;
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		color: var(--sy-muted);
	}
	.signals span,
	.condition {
		background: color-mix(in srgb, var(--sy-accent) 8%, var(--sy-canvas));
		color: var(--sy-accent);
		border-radius: 8px;
		padding: 4px 8px;
	}
	.signals .excluded {
		color: var(--sy-error);
	}
	.signals details {
		margin-left: auto;
		max-width: 100%;
		overflow-wrap: anywhere;
	}
	.signals details[open] {
		width: 100%;
	}
	.signals summary {
		cursor: pointer;
		color: var(--sy-accent);
	}
	.condition {
		font-size: 13px;
		padding: 10px 12px;
		line-height: 1.6;
		margin: 10px 0;
		overflow-wrap: anywhere;
	}
	.actions {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.builder {
		container-type: inline-size;
		color: var(--sy-text);
		font-size: 13px;
		--ink: var(--sy-accent);
		--violet: color-mix(in srgb, #7566d7 76%, var(--sy-text));
		--sky: color-mix(in srgb, #3080bb 77%, var(--sy-text));
		--off: var(--sy-border);
	}
	.title,
	form,
	label,
	.search,
	.bar,
	.legend,
	.meta,
	.tags,
	.footer,
	.source,
	.locked,
	h5,
	.legend span {
		display: flex;
		align-items: center;
		gap: 9px;
	}
	.title,
	.bar,
	h5 {
		justify-content: space-between;
	}
	h3 {
		font-weight: 700;
		font-size: 21px;
		letter-spacing: -0.03em;
	}
	p,
	.caption,
	.note,
	small,
	.legend,
	.meta,
	.tags,
	.link,
	.tool span,
	h5 span {
		color: var(--sy-muted);
		font-size: 12px;
	}
	.evidence {
		background: var(--soft);
		padding: 10px 12px;
		line-height: 1.55;
		border-radius: 10px;
		margin: 12px 0 0;
	}
	.evidence b {
		color: var(--ink);
	}
	.evidence small {
		font-size: 11px;
	}
	.builder .lab,
	.builder .link,
	.builder .back {
		color: var(--ink);
	}
	.builder .lab {
		background: var(--highlight);
		font-weight: 600;
	}
	form {
		margin: 15px 0;
		min-width: 0;
	}
	form :is(label, .search) {
		border: 1px solid var(--line);
		border-radius: 9px;
		height: 38px;
		padding: 0 11px;
		min-width: 0;
		color: var(--sy-muted);
	}
	form label {
		max-width: 33%;
		white-space: nowrap;
	}
	.search {
		flex: 1;
	}
	.search:focus-within {
		outline: 2px solid var(--ink);
	}
	input,
	select {
		min-width: 0;
		max-width: 100%;
		font: inherit;
		background: var(--sy-canvas);
		color: var(--sy-text);
	}
	input {
		width: 100%;
		outline: none;
	}
	.builder form button,
	.builder .toggle {
		background: var(--ink);
		color: var(--sy-canvas);
		font-size: 13px;
		min-height: 38px;
	}
	.stage {
		display: grid;
		grid-template-columns: minmax(0, 1fr) clamp(239px, 25%, 310px);
		border: 1px solid var(--line);
		border-radius: 15px;
		overflow: hidden;
	}
	.board {
		min-width: 0;
		display: flex;
		flex-direction: column;
		background: var(--soft);
	}
	.bar,
	.legend {
		padding: 8px 15px;
		min-height: 41px;
		flex-wrap: wrap;
	}
	.bar {
		border-bottom: 1px solid var(--line);
	}
	.bar select {
		background: transparent;
		font-size: 12px;
		cursor: pointer;
	}
	.bar option {
		background: var(--sy-canvas);
	}
	.caption {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 600;
	}
	.map {
		position: relative;
		isolation: isolate;
		display: grid;
		grid-template-columns: minmax(0, 1fr) 25% minmax(0, 1fr);
		column-gap: 9%;
		padding: 11px 19px 14px;
		align-items: center;
		flex: 1;
		min-height: 290px;
		background-image: radial-gradient(var(--line) 0.78px, transparent 0.95px);
		background-size: 15px 15px;
	}
	.map .wires {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		z-index: -1;
		pointer-events: none;
	}
	[data-state] {
		--tone: var(--off);
	}
	[data-state="routed"] {
		--tone: var(--sy-success);
	}
	[data-state="available"] {
		--tone: var(--sky);
	}
	[data-state="service"] {
		--tone: var(--violet);
	}
	[data-state="issue"] {
		--tone: var(--sy-error);
	}
	.wires path {
		stroke: var(--tone);
		stroke-width: 1.55;
		fill: none;
		opacity: 0.52;
	}
	.wires circle,
	.dot {
		fill: var(--tone);
		background: var(--tone);
	}
	.wires g:is([data-state="disabled"], [data-state="unavailable"]) path {
		stroke-dasharray: 4 4;
	}
	.wires .active path {
		opacity: 1;
		stroke-width: 2.7;
	}
	.banks,
	.stack {
		min-width: 0;
		display: grid;
		gap: 8px;
	}
	.banks {
		gap: 16px;
	}
	.stack h4 {
		display: flex;
		gap: 7px;
		align-items: center;
		font-size: 12px;
		font-weight: 650;
		letter-spacing: 0.06em;
	}
	.stack h4 small {
		border-radius: 6px;
		background: var(--highlight);
		padding: 0 6px;
		font-size: 11px;
	}
	.builder .block-node {
		display: flex;
		position: relative;
		justify-content: flex-start;
		background: var(--sy-canvas);
		border: 1px solid var(--line);
		text-align: left;
		min-width: 0;
		width: 100%;
		min-height: 51px;
		padding: 5px 10px;
		gap: 9px;
		box-shadow: 0 2px 4px #18372b07;
		transition:
			border-color 0.15s,
			box-shadow 0.15s;
	}
	.builder .block-node:hover,
	.builder .block-node.active {
		border-color: var(--ink);
		background: var(--sy-canvas);
		box-shadow: 0 0 0 3px var(--highlight);
	}
	.glyph {
		width: 30px;
		height: 30px;
		background: color-mix(in srgb, var(--tone, var(--ink)) 12%, var(--sy-canvas));
		color: var(--sy-muted);
		display: grid;
		place-items: center;
		border-radius: 8px;
		flex: none;
	}
	.block-node:is([data-state="routed"], [data-state="available"], [data-state="service"]) .glyph {
		color: var(--tone);
	}
	.text {
		display: grid;
		min-width: 0;
		gap: 2px;
	}
	.text b,
	.text small {
		white-space: normal;
		overflow-wrap: anywhere;
		font-weight: 600;
		line-height: 1.32;
		font-size: 13px;
	}
	.text small {
		font-size: 11px;
		font-weight: 450;
	}
	.dot {
		height: 7px;
		width: 7px;
		flex: none;
		border-radius: 50%;
		margin-left: auto;
	}
	.actor {
		display: grid;
		gap: 10px;
		justify-items: center;
		text-align: center;
		min-width: 0;
		position: relative;
		box-shadow: 0 7px 18px #0d382722;
		background: linear-gradient(150deg, #215b49, #102f29);
		color: #fff;
		border-radius: 16px;
		padding: 19px 10px 13px;
		overflow-wrap: anywhere;
	}
	.actor .badge svg {
		width: 44px;
		height: 44px;
	}
	.identity {
		display: grid;
		gap: 3px;
		min-width: 0;
	}
	.actor small {
		letter-spacing: 0.19em;
		font-size: 10px;
		font-weight: 650;
		color: #a9e6cf;
	}
	.identity strong {
		font-size: 18px;
		line-height: 1.2;
	}
	.identity span {
		font-size: 11px;
		color: #d4e5dc;
	}
	.totals {
		display: flex;
		justify-content: space-around;
		font-size: 11px;
		line-height: 1.42;
		width: 100%;
		color: #d4e5dc;
		padding-top: 9px;
		border-top: 1px solid #ffffff36;
		margin-top: 4px;
	}
	.totals b {
		display: block;
		font-size: 17px;
		color: #fff;
		line-height: 1.35;
		font-variant-numeric: tabular-nums;
	}
	.legend {
		border-top: 1px solid var(--line);
		gap: 9px 16px;
	}
	.legend span {
		gap: 5px;
		font-size: 11px;
	}
	.empty {
		grid-column: 1/-1;
		text-align: center;
	}
	aside {
		min-width: 0;
		border-left: 1px solid var(--line);
		padding: 17px;
		max-height: 556px;
		overflow: auto;
		outline: none;
		scroll-margin: 10px;
	}
	.meta .glyph {
		color: var(--ink);
		background: var(--highlight);
	}
	aside h4 {
		font-size: 17px;
		font-weight: 650;
		margin: 11px 0 3px;
	}
	aside code {
		font-size: 11.5px;
		overflow-wrap: anywhere;
		line-height: 1.45;
	}
	aside > code {
		color: var(--sy-muted);
	}
	.tags {
		flex-wrap: wrap;
		gap: 5px;
		margin: 12px 0;
	}
	.tags span {
		padding: 2px 7px;
		background: var(--soft);
		border: 1px solid var(--line);
		border-radius: 6px;
		font-size: 11px;
	}
	.source,
	.locked {
		gap: 5px;
		margin-top: 7px;
	}
	.source,
	.routed {
		color: var(--sy-success);
	}
	.builder .toggle {
		margin-top: 14px;
		width: 100%;
	}
	hr {
		border-color: var(--line);
		margin: 15px 0;
	}
	h5 {
		font-weight: 650;
		margin: 10px 0 6px;
	}
	h5 span {
		font-weight: 450;
	}
	.tool {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 4px 8px;
		padding: 8px 0;
		border-bottom: 1px solid var(--line);
	}
	.tool span {
		font-size: 11px;
	}
	.tool span.routed {
		font-weight: 600;
		color: var(--sy-success);
	}
	.tool p {
		width: 100%;
		font-variant-numeric: tabular-nums;
	}
	.builder .link,
	.builder .back {
		padding-inline: 0;
		font-size: 13px;
		margin-top: 5px;
	}
	.builder .back {
		display: none;
	}
	.note {
		margin: 11px 0 4px;
	}
	.footer {
		flex-wrap: wrap;
		gap: 2px;
	}
	.footer button {
		font-size: 12px;
	}
	@container (max-width:920px) {
		.stage {
			grid-template-columns: minmax(0, 1fr);
		}
		aside {
			border-left: none;
			border-top: 1px solid var(--line);
			max-height: none;
		}
		.builder .back {
			display: flex;
			float: right;
			margin: 0;
		}
	}
	@container (max-width:572px) {
		.map {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 14px 9px;
			padding: 13px 10px;
			align-items: start;
			min-height: 0;
		}
		.map .wires {
			display: none;
		}
		.actor {
			grid-row: 1;
			grid-column: 1/-1;
			display: flex;
			padding: 13px;
			gap: 11px;
			text-align: left;
			align-items: center;
			border-radius: 12px;
		}
		.identity {
			flex: 1;
		}
		.identity strong {
			font-size: 16px;
		}
		.actor .badge svg {
			width: 33px;
			height: 33px;
		}
		.actor .totals {
			width: 82px;
			text-align: center;
			border: none;
			padding: 0;
			margin: 0;
			gap: 10px;
			flex: none;
		}
		.actor small {
			display: none;
		}
		.builder .block-node {
			gap: 6px;
			padding: 7px;
		}
		.glyph {
			height: 24px;
			width: 24px;
		}
		.block-node .dot {
			width: 5px;
			height: 5px;
		}
		.text b {
			font-size: 12px;
		}
		.stack {
			gap: 7px;
		}
		form {
			display: grid;
			grid-template-columns: minmax(0, 1fr) auto;
			margin-top: 12px;
		}
		form label {
			grid-column: 1/-1;
			max-width: none;
			justify-content: space-between;
		}
		form select,
		input {
			font-size: 16px;
		}
		.search :global(svg) {
			display: none;
		}
		.title {
			align-items: flex-start;
			flex-wrap: wrap;
			gap: 4px;
		}
		.title h3 {
			font-size: 18px;
		}
		.builder .lab {
			padding: 5px 8px;
			min-height: 30px;
			font-size: 12px;
		}
		.legend {
			padding: 9px;
			gap: 5px 9px;
		}
		.bar {
			padding: 7px 11px;
		}
	}
	@container (max-width:345px) {
		.block-node .glyph {
			display: none;
		}
		.identity span {
			font-size: 10px;
		}
		.title p {
			font-size: 11px;
		}
	}
</style>
