<!-- Scrapyard Agent Plugin and routing projections, Apache-2.0. -->
<script lang="ts">
	import type { WorkspaceIntegrations, IntegrationAction } from "@scrapyard/protocol";
	import type { SettingsSection } from "./ScrapyardSettings.svelte";
	import Chevron from "~icons/lucide/chevron-right";
	import Plug from "~icons/lucide/plug";
	import Box from "~icons/lucide/box";
	import Lock from "~icons/lucide/lock-keyhole";
	import Agent from "~icons/lucide/bot";
	import Add from "~icons/lucide/plus";
	import Search from "~icons/lucide/search";
	import Shield from "~icons/lucide/shield-check";
	import Code from "~icons/lucide/code-xml";
	import Git from "~icons/lucide/git-branch";
	import Terminal from "~icons/lucide/terminal";
	import Book from "~icons/lucide/book-open";
	import Goal from "~icons/lucide/target";
	import Workflow from "~icons/lucide/workflow";
	import Spark from "~icons/lucide/lightbulb";
	let {
		section,
		data,
		filter,
		busy,
		ask,
		show,
	}: {
		section: SettingsSection;
		data: WorkspaceIntegrations;
		filter: string;
		busy: boolean;
		ask: (action: Exclude<IntegrationAction, { action: "preview" }>) => void;
		show: (section: SettingsSection, query?: string) => void;
	} = $props();
	const query = $derived(filter.trim().toLowerCase());
	const matches = (...words: string[]) =>
		!query || words.some((w) => w.toLowerCase().includes(query));
	const scope = $derived(data.sessionId);
	const kinds = new Map([
		["scrapyard-code-hygiene", { label: "程式碼品質檢查", icon: Shield }],
		["scrapyard-code-mutate", { label: "結構化程式碼修改", icon: Code }],
		["scrapyard-code-search", { label: "程式碼搜尋", icon: Search }],
		["scrapyard-core", { label: "核心工具", icon: Box }],
		["scrapyard-git-workflow", { label: "Git 工作流程", icon: Git }],
		["scrapyard-github", { label: "GitHub 整合", icon: Git }],
		["scrapyard-goal-mode", { label: "目標管理", icon: Goal }],
		["scrapyard-lsp-verify", { label: "語言服務驗證", icon: Shield }],
		["scrapyard-reasoning-assist", { label: "推理輔助", icon: Spark }],
		["scrapyard-smart-terminal", { label: "終端機", icon: Terminal }],
		["scrapyard-structural-review", { label: "結構審查", icon: Workflow }],
		["scrapyard-toon", { label: "TOON 訊息編碼", icon: Code }],
	]);
	const plugins = $derived(
		data.plugins
			.map((p) => ({
				...p,
				info: kinds.get(p.name) ?? { label: p.name, icon: Box },
				owned: data.tools.filter((t) => t.owners.includes(p.name)),
				control: data.pluginControls.find((c) => c.name === p.name),
			}))
			.filter((p) => matches(p.name, p.info.label, ...p.owned.map((t) => t.name)))
	);
	const skills = $derived(data.skills.filter((s) => matches(s.name, s.source, s.description)));
	const servers = $derived(
		data.mcp.filter((s) => matches(s.id, s.transport, s.plugin ?? "", ...s.tools))
	);
	const phases = { pre_tool_use: "執行工具前", post_tool_use: "執行工具後", on_stop: "任務結束時" };
	const hooks = $derived(
		data.hooks.filter((h) =>
			matches(h.matcher, h.phase, phases[h.phase], h.builtIn ? "內建" : "專案")
		)
	);
	const reasons = {
		role: "角色限制",
		group: "工具群組限制",
		missing: "未註冊",
		session: "此對話已停用",
	};
	const connection = {
		idle: "尚未連線",
		connected: "已連線",
		failed: "連線失敗",
		unsupported: "不支援的傳輸方式",
	};
	const empty = $derived(query ? "找不到符合條件的項目。" : "目前沒有可顯示的項目。");
</script>

{#if section === "plugins"}
	{#if data.issues.length}
		<details class="issues">
			<summary><Chevron />發現 {data.issues.length} 項設定問題</summary>
			{#each data.issues as issue}<p>
					{issue.owner ?? "工具登錄"} · {issue.target} · {issue.code}
				</p>{/each}
		</details>
	{/if}
	{#if scope && data.canActivate}
		<p class="hint">開關只控制此對話中 Agent 可用的工具。展開外掛可查看工具清單。</p>
	{/if}
	<div class="rows">
		{#each plugins as p (p.name)}
			{@const Icon = p.info.icon}
			{@const control = p.control}
			<article>
				<details>
					<summary class:has-control={!!control && !!scope}>
						<Chevron /><span class="badge"><Icon /></span>
						<span class="copy">
							<strong>{p.info.label}</strong>
							<span class="meta"
								>{#if p.info.label !== p.name}<span>{p.name}</span> ·
								{/if}{p.version ? "v" + p.version : "未標示版本"}</span
							>
						</span>
						<span class="totals">{p.owned.length} 工具 · {p.skills} 技能</span>
					</summary>
					<div class="detail">
						{#if scope && !control}<p class="locked"><Lock />這個外掛由伺服器管理。</p>{/if}
						{#each p.owned as t}
							<div class="line">
								<code>{t.name}</code><span
									>{!t.registered ? "未註冊" : t.readOnly ? "唯讀" : "可執行變更"}</span
								>
							</div>
						{:else}<p>此外掛不直接提供模型工具。</p>{/each}
						{#if p.skills || p.mcp}
							<div class="links">
								{#if p.skills}<button disabled={busy} onclick={() => show("skills", p.name)}
										>檢視技能 <Chevron /></button
									>{/if}
								{#if p.mcp}<button disabled={busy} onclick={() => show("mcp", p.name)}
										>檢視 MCP <Chevron /></button
									>{/if}
							</div>
						{/if}
					</div>
				</details>
				{#if control && scope}
					<button
						class="toggle"
						role="switch"
						aria-checked={control.enabled}
						aria-label={(control.enabled ? "停用 " : "啟用 ") + p.name + " 的工具"}
						title={control.enabled ? "停用此對話的工具" : "啟用此對話的工具"}
						disabled={busy || !data.canActivate}
						onclick={() =>
							scope &&
							ask({
								action: "set-plugin",
								name: p.name,
								enabled: !control.enabled,
								sessionId: scope,
								approved: true,
							})}><span></span></button
					>
				{/if}
			</article>
		{:else}<p class="empty">{empty}</p>{/each}
	</div>
{:else if section === "skills"}
	<div class="rows">
		{#each skills as s (s.name)}
			<div class="item">
				<span class="badge"><Book /></span>
				<div class="copy">
					<strong>{s.name}</strong>
					{#if s.description}<p>{s.description}</p>{/if}
					<span class="meta">{s.source === "project" ? "專案技能" : s.source}</span>
				</div>
				{#if scope && s.pending}<span class="selected">待套用</span>
				{:else if scope}
					<button
						class="secondary"
						aria-label={"加入 " + s.name}
						disabled={!data.canActivate || busy}
						onclick={() =>
							scope &&
							ask({
								action: "activate-skill",
								sessionId: scope,
								name: s.name,
								source: s.source,
								approved: true,
							})}
					>
						<Add />加入</button
					>
				{/if}
			</div>
		{:else}<p class="empty">{empty}</p>{/each}
	</div>
{:else if section === "mcp"}
	{#each servers as s (s.id)}
		<article class="server">
			<div class="item">
				<span class="badge"><Plug /></span>
				<div class="copy">
					<strong>{s.id}</strong>
					<span class="meta">{s.transport} · {s.plugin ?? "伺服器設定"}</span>
				</div>
				{#if scope}
					<button
						class="toggle"
						role="switch"
						aria-checked={s.enabled}
						aria-label={(s.enabled ? "停用 " : "啟用 ") + s.id}
						disabled={busy || !data.canActivate || s.status === "unsupported"}
						onclick={() =>
							scope &&
							ask({
								action: "set-mcp",
								id: s.id,
								sessionId: scope,
								enabled: !s.enabled,
								approved: true,
							})}><span></span></button
					>
				{/if}
			</div>
			<div class="line">
				<span
					class="sy-state"
					data-tone={!s.enabled
						? ""
						: s.status === "connected"
							? "success"
							: s.status === "failed"
								? "error"
								: "attention"}>{s.enabled ? connection[s.status] : "此對話已停用"}</span
				>
				{#if s.enabled && s.status !== "unsupported"}
					<button
						class="secondary"
						aria-label={"檢查 " + s.id + " 連線"}
						disabled={busy}
						onclick={() =>
							ask({ action: "check-mcp", id: s.id, sessionId: scope ?? undefined, approved: true })}
						>檢查連線</button
					>
				{/if}
			</div>
			{#if s.enabled && s.status === "connected"}
				<div class="tools">
					{#each s.tools as tool}<code>{tool}</code>{:else}<p>沒有可用工具。</p>{/each}
				</div>
			{/if}
		</article>
	{:else}<p class="empty">
			{query ? empty : "尚未註冊 MCP 伺服器。請由伺服器管理者加入受信任的 MCP 設定。"}
		</p>{/each}
{:else if section === "hooks"}
	{#if data.hookStatus === "invalid"}<p role="alert">無法讀取此專案的 Hooks，請檢查專案設定。</p>
	{:else if data.hookStatus === "no-project"}<p class="empty">
			請先選擇專案對話，以檢視工作樹的 Hooks。
		</p>
	{:else}
		<p class="hint">
			這裡只顯示觸發條件。專案規則由 scrapyard.manifest.yaml 管理，內建檢查無法在此停用。
		</p>
		{#each Object.entries(phases) as [phase, label]}
			{@const items = hooks.filter((h) => h.phase === phase)}
			{#if items.length}
				<section>
					<h4>{label}<span class="meta">{phase}</span></h4>
					{#each items as h}
						<div class="line">
							<code>{h.matcher}</code><span>{h.builtIn ? "內建檢查" : "專案規則"}</span>
						</div>
					{/each}
				</section>
			{/if}
		{/each}
		{#if !hooks.length}<p class="empty">{empty}</p>{/if}
	{/if}
{:else if section === "agents"}
	<div class="rows">
		{#each data.agents as a (a.name)}
			{@const route = data.modelRoutes.find((r) => r.agent === a.name)}
			<details>
				<summary
					><Chevron /><span class="badge"><Agent /></span>
					<span class="copy"
						><strong>{a.name}</strong><span class="meta"
							>{a.name === a.role ? "" : a.role + " · "}可用 {a.eligible.length} 項 · 受限 {a
								.blocked.length} 項</span
						></span
					>
					<span class="totals">已選用 {a.selected.length} 項工具</span>
				</summary>
				<div class="detail">
					{#if route}<div class="line">
							<code>{route.model ?? "模型名稱已隱藏"}</code><span
								>路由 {route.route}{route.fallback ? " · 使用預設模型" : ""}</span
							>
						</div>{/if}
					{#each a.selected as name}<div class="line">
							<code>{name}</code><span class="selected">已選用</span>
						</div>{/each}
					{#each a.eligible.filter((name) => !a.selected.includes(name)) as name}<div class="line">
							<code>{name}</code><span>可用</span>
						</div>{/each}
					{#each a.blocked as blocked}<div class="line">
							<code>{blocked.name}</code><span>{reasons[blocked.reason]}</span>
						</div>{/each}
					{#if !a.eligible.length && !a.blocked.length}<p>此角色沒有可列出的工具。</p>{/if}
				</div>
			</details>
		{:else}<p class="empty">{empty}</p>{/each}
	</div>
{/if}

<style>
	.rows,
	section,
	.server {
		border: 1px solid var(--line);
		border-radius: 13px;
		overflow: clip;
	}
	.rows > article + article,
	.rows > details + details,
	.rows > .item + .item {
		border-top: 1px solid var(--line);
	}
	article {
		position: relative;
	}
	.server,
	section {
		margin-bottom: 14px;
		padding: 0 17px 14px;
	}
	.item,
	summary,
	.line,
	h4,
	.links,
	.locked,
	.tools {
		display: flex;
		gap: 12px;
		align-items: center;
	}
	.item,
	summary {
		min-height: 77px;
		padding: 14px 16px;
		list-style: none;
	}
	summary {
		cursor: pointer;
		padding-left: 12px;
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary:hover,
	details[open] > summary {
		background: var(--soft);
	}
	summary :global(> svg) {
		color: var(--sy-muted);
		width: 15px;
	}
	details[open] > summary :global(> svg) {
		transform: rotate(90deg);
	}
	summary.has-control {
		padding-right: 80px;
	}
	.badge {
		display: grid;
		place-items: center;
		background: var(--highlight);
		color: var(--sy-accent);
		border-radius: 10px;
		width: 35px;
		height: 35px;
		flex: none;
	}
	.copy {
		min-width: 0;
		flex: 1;
	}
	.meta,
	.totals,
	.line,
	.locked,
	.hint,
	.empty,
	p {
		color: var(--sy-muted);
		font-size: 13px;
	}
	.meta {
		display: block;
		font-size: 12px;
		margin-top: 2px;
	}
	.totals {
		margin-left: auto;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	strong,
	h4 {
		font-weight: 600;
		font-size: 15px;
	}
	.detail {
		padding: 10px 19px 14px 42px;
	}
	.hint {
		margin: 0 0 15px;
	}
	.line,
	.locked {
		justify-content: space-between;
		gap: 10px;
		padding: 7px 0;
	}
	.line + .line {
		border-top: 1px solid var(--line);
	}
	.line span {
		flex: none;
	}
	.locked {
		justify-content: flex-start;
	}
	.selected,
	.links {
		color: var(--sy-success);
	}
	code {
		font-size: 12px;
		white-space: normal;
		color: var(--sy-text);
		overflow-wrap: anywhere;
	}
	.empty {
		padding: 38px 12px;
		text-align: center;
	}
	.item {
		align-items: flex-start;
	}
	.item p {
		margin-block: 5px;
	}
	.server .item {
		padding-inline: 0;
		align-items: center;
	}
	.server .line {
		border-top: 1px solid var(--line);
		padding-top: 15px;
	}
	.tools {
		flex-wrap: wrap;
		gap: 7px;
		margin: 6px 0;
	}
	.tools code {
		background: var(--soft);
		border-radius: 6px;
		padding: 5px 9px;
	}
	.links {
		margin-top: 8px;
		flex-wrap: wrap;
	}
	h4 {
		padding: 14px 0 8px;
		flex-wrap: wrap;
	}
	.issues {
		color: var(--sy-error);
		border: 1px solid currentColor;
		border-radius: 10px;
		margin-bottom: 14px;
	}
	.issues summary {
		min-height: 44px;
	}
	.issues p {
		padding: 8px 15px;
	}
	article > button.toggle {
		position: absolute;
		top: 16px;
		right: 9px;
	}
	button.toggle {
		min-height: 44px;
		padding: 8px;
	}
	button.toggle span {
		position: relative;
		width: 37px;
		height: 22px;
		border-radius: 16px;
		background: var(--sy-muted);
		opacity: 0.76;
	}
	button.toggle span::after {
		content: "";
		position: absolute;
		left: 3px;
		top: 3px;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: var(--sy-canvas);
	}
	button.toggle[aria-checked="true"] span {
		background: var(--sy-accent);
		opacity: 1;
	}
	button.toggle[aria-checked="true"] span::after {
		left: auto;
		right: 3px;
	}
	@media (max-width: 640px) {
		.item,
		summary {
			padding: 13px 12px;
			gap: 7px;
		}
		summary {
			display: grid;
			grid-template-columns: 15px minmax(0, 1fr);
			gap: 3px 8px;
		}
		.totals {
			grid-column: 2;
			margin: 0;
			text-align: left;
			font-size: 12px;
		}
		.badge {
			display: none;
		}
		.detail {
			padding: 10px 14px;
		}
		.item .copy {
			flex: 1;
		}
		summary.has-control {
			padding-right: 63px;
		}
		article > button.toggle {
			top: 18px;
			right: 5px;
		}
		.server,
		section {
			padding: 0 13px 10px;
		}
	}
</style>
