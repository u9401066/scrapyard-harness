<!-- Scrapyard settings for the Hugging Face Chat UI workspace, Apache-2.0. -->
<script lang="ts" module>
	import Puzzle from "~icons/lucide/puzzle";
	import Server from "~icons/lucide/server";
	import Skills from "~icons/lucide/book-open";
	import Hooks from "~icons/lucide/workflow";
	import Agents from "~icons/lucide/bot";
	import Appearance from "~icons/lucide/monitor";
	import Flask from "~icons/lucide/flask-conical";
	import Blocks from "~icons/lucide/blocks";
	import Recipes from "~icons/lucide/sliders-horizontal";
	export const pages = [
		{ id: "recipes", label: "Agent 配方", icon: Recipes },
		{ id: "assembly", label: "組裝圖", icon: Blocks },
		{ id: "lab", label: "實驗室", icon: Flask },
		{ id: "plugins", label: "外掛", icon: Puzzle },
		{ id: "mcp", label: "MCP 伺服器", icon: Server },
		{ id: "skills", label: "技能", icon: Skills },
		{ id: "hooks", label: "Hooks", icon: Hooks },
		{ id: "agents", label: "Agent 角色", icon: Agents },
		{ id: "appearance", label: "外觀與閱讀", icon: Appearance },
	] as const;
	export type SettingsSection = (typeof pages)[number]["id"];
	export function settingsSection(value: string | null): SettingsSection {
		return pages.find((p) => p.id === value)?.id ?? "plugins";
	}
</script>

<script lang="ts">
	import { conversationHeading } from "@scrapyard/client/presentation";
	import { onMount, tick, untrack } from "svelte";
	import type {
		WorkspaceSession,
		WorkspaceIntegrations,
		IntegrationAction,
	} from "@scrapyard/protocol";
	import Close from "~icons/lucide/x";
	import Refresh from "~icons/lucide/refresh-cw";
	import Settings from "~icons/lucide/settings";
	import Search from "~icons/lucide/search";
	import Alert from "~icons/lucide/triangle-alert";
	import Check from "~icons/lucide/check-circle-2";
	import ScrapyardAppearance from "./ScrapyardAppearance.svelte";
	import ScrapyardRecipes from "./ScrapyardRecipes.svelte";
	import ScrapyardAssembly from "./ScrapyardAssembly.svelte";
	import ScrapyardLab from "./ScrapyardLab.svelte";
	import IntegrationList, { searchCatalog } from "./IntegrationList.svelte";
	let {
		api,
		sessions,
		sid,
		section,
		onsection,
		onclose,
	}: {
		api: <T>(path: string, body?: object) => Promise<T>;
		sessions: WorkspaceSession[];
		sid: string;
		section: SettingsSection;
		onsection: (section: SettingsSection) => void;
		onclose: () => void;
	} = $props();
	const projects = $derived(sessions.filter((s) => s.repoId || s.id === sid));
	let scope = $state(untrack(() => (projects.some((s) => s.id === sid) ? sid : "catalog")));
	let sessionId = $derived(scope === "catalog" ? undefined : scope);
	function label(s: WorkspaceSession) {
		return (
			(s.repoId ?? "一般對話") +
			" · " +
			conversationHeading(s.title || s.plan?.objective || "未命名對話").slice(0, 48) +
			" · " +
			s.id.slice(0, 8)
		);
	}
	const scopeName = $derived(projects.find((s) => s.id === scope));
	let dialog: HTMLDialogElement;
	let confirmDialog: HTMLDialogElement;
	let scroll: HTMLDivElement;
	let data = $state<WorkspaceIntegrations>();
	let loading = $state(false),
		saving = $state(false),
		error = $state(""),
		notice = $state("");
	let filter = $state(""),
		objective = $state(""),
		applied = $state("");
	let pending = $state<Exclude<IntegrationAction, { action: "preview" }>>();
	const results = $derived(data ? searchCatalog(data, filter) : undefined);
	const catalogPages = pages.filter(
		(p) =>
			p.id === "plugins" ||
			p.id === "mcp" ||
			p.id === "skills" ||
			p.id === "agents" ||
			p.id === "hooks"
	);
	const searchable = $derived(catalogPages.some((p) => p.id === section));
	function count(id: SettingsSection) {
		return results && id !== "assembly" && id !== "appearance" && id !== "lab" && id !== "recipes"
			? results[id].length
			: 0;
	}
	const current = $derived(pages.find((p) => p.id === section)!);
	const endpoint = "workspace/integrations";
	const description = $derived({
		recipes: "保存專案共用的外掛與上下文設定。",
		assembly: "依角色查看核心、檢查與外掛的連接方式。",
		lab: "比較移除外掛前後的工具，或調整這個對話的上下文策略。",
		plugins:
			(data?.plugins.length ?? 0) +
			" 個外掛 · " +
			(data?.tools.filter((t) => t.registered).length ?? 0) +
			" 項已註冊工具",
		skills: "將技能加入指定對話，供 Agent 在後續工作中使用。",
		mcp: "檢查已註冊的伺服器，管理 Agent 能使用的外部工具。",
		hooks: "檢視執行工具前後與任務結束時的檢查規則。",
		agents: "比較各角色可使用的工具，以及本次任務會選到的工具。",
		appearance: "調整這個瀏覽器中的工作區與訊息顯示方式。",
	});
	let comparison = $state<{ agent: string; name?: string }>();
	let generation = 0,
		recipeReload = $state(0);
	async function request(action?: IntegrationAction) {
		if (saving) return;
		const n = ++generation;
		const scopeAtStart = sessionId;
		const mutation = action && action.action !== "preview";
		saving = !!mutation;
		loading = !mutation;
		error = notice = "";
		if (!action) {
			data = undefined;
			applied = "";
		}
		try {
			const snapshot = await api<WorkspaceIntegrations>(
				endpoint +
					(!action && scopeAtStart ? "?sessionId=" + encodeURIComponent(scopeAtStart) : ""),
				action
			);
			if (n !== generation) return;
			if (snapshot.sessionId !== (scopeAtStart ?? null)) throw Error("scope");
			data = snapshot;
			applied = action?.action === "preview" ? action.objective : "";
			if (action?.action === "activate-skill") notice = "已加入技能 " + action.name + "。";
			if (action?.action === "check-mcp") {
				const found = snapshot.mcp.find((s) => s.id === action.id);
				if (found?.status === "connected")
					notice = "已連線至 " + action.id + "，可用工具 " + found.tools.length + " 項。";
				else error = "無法連線至 " + action.id + "，請檢查伺服器設定後重試。";
			}
			if (action?.action === "set-mcp" || action?.action === "set-plugin") {
				const mcp = action.action === "set-mcp";
				const updated = mcp
					? snapshot.mcp.find((s) => s.id === action.id)
					: snapshot.pluginControls.find((c) => c.name === action.name);
				if (updated?.enabled !== action.enabled) throw Error("unexpected result");
				notice =
					(action.enabled ? "已啟用 " : "已停用 ") +
					(mcp ? action.id : action.name) +
					"。只影響所選對話。";
			}
		} catch {
			if (n !== generation) return;
			if (mutation) {
				data = undefined;
				error = "無法確認操作結果，請重新讀取狀態後再決定是否重試。";
			} else if (action) {
				error = "無法預覽工具路由，請稍後再試。";
				applied = "";
			} else error = "無法讀取工作區設定，請檢查連線或重新選擇對話。";
		} finally {
			if (n === generation) saving = loading = false;
		}
	}
	function preview() {
		if (!loading && !saving)
			void request({ action: "preview", objective: objective.trim(), sessionId });
	}
	function changeScope(value: string) {
		comparison = undefined;
		scope = value;
		filter = objective = "";
		scroll.scrollTop = 0;
		data = undefined;
		if (section !== "recipes") void request();
	}
	async function show(
		next: SettingsSection,
		search = "",
		trial?: { agent: string; name?: string }
	) {
		if (saving) return;
		comparison = trial;
		filter = search;
		notice = error = "";
		onsection(next);
		await tick();
		scroll.scrollTop = 0;
		if (next === "recipes") {
			generation++;
			data = undefined;
			loading = false;
			applied = "";
		}
		if (next !== "recipes" && next !== "appearance" && !data && !loading) void request();
		dialog
			.querySelector("nav [aria-current=page]")
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}
	function ask(action: NonNullable<typeof pending>) {
		if (loading || saving || pending || !data || data.sessionId !== (sessionId ?? null)) return;
		pending = action;
		confirmDialog.showModal();
	}
	function confirm() {
		const action = pending;
		confirmDialog.close();
		pending = undefined;
		if (action && action.sessionId === sessionId) {
			const route = applied,
				id = sessionId;
			void request(action).then(() => {
				if (
					section === "assembly" &&
					id === sessionId &&
					route &&
					!error &&
					data &&
					!saving &&
					!loading
				)
					void request({ action: "preview", objective: route, sessionId: id });
			});
		}
	}
	onMount(() => {
		dialog.showModal();
		if (section !== "appearance" && section !== "recipes") void request();
		dialog
			.querySelector("nav [aria-current=page]")
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
		return () => {
			generation++;
		};
	});
</script>

<dialog
	class="settings"
	class:wide={section === "assembly" || section === "recipes"}
	bind:this={dialog}
	data-sy-shell
	aria-labelledby="settings-title"
	{onclose}
	oncancel={(e) => {
		if (saving) e.preventDefault();
	}}
>
	<header>
		<h2 id="settings-title"><Settings />工作區設定</h2>
		<button
			class="icon"
			aria-label="關閉工作區設定"
			disabled={saving}
			onclick={() => dialog.close()}><Close /></button
		>
	</header>
	<div class="layout">
		<nav aria-label="設定分類">
			{#each pages as item}
				{#if item.id === "recipes"}<strong>組裝與實驗</strong
					>{:else if item.id === "plugins"}<strong>能力與權限</strong
					>{:else if item.id === "appearance"}<strong>偏好設定</strong>{/if}
				<button
					aria-current={section === item.id ? "page" : undefined}
					disabled={saving}
					onclick={() =>
						show(item.id, searchable && catalogPages.some((p) => p.id === item.id) ? filter : "")}
					aria-label={item.label}
				>
					<item.icon /><span>{item.label}</span>
					{#if data && item.id !== "appearance" && item.id !== "lab" && item.id !== "assembly" && item.id !== "recipes"}<small
							aria-hidden="true">{count(item.id)}</small
						>{/if}
				</button>
			{/each}
		</nav>
		<div class="main">
			{#if section !== "appearance"}
				<div class="scope">
					<label for="manage-scope">設定範圍</label>
					<select
						id="manage-scope"
						value={scope}
						disabled={saving}
						onchange={(e) => changeScope(e.currentTarget.value)}
					>
						<option value="catalog">伺服器目錄</option>
						{#each projects as s}<option value={s.id}>{label(s)}</option>{/each}
					</select>
					<button
						class="icon"
						title="重新整理"
						aria-label="重新整理設定"
						disabled={loading || saving}
						onclick={() => (section === "recipes" ? recipeReload++ : request())}><Refresh /></button
					>
				</div>
			{/if}
			<div class="scroll scrollbar-custom" bind:this={scroll} aria-busy={saving || loading}>
				{#if section !== "assembly" && section !== "recipes"}<div class="heading">
						<div>
							<h3>{current.label}</h3>
							{#if data || section === "appearance"}<p>{description[section]}</p>{/if}
						</div>
						{#if data && searchable}
							<label class="search"
								><Search /><input
									aria-label="搜尋所有能力"
									placeholder="搜尋能力、工具或角色"
									type="search"
									bind:value={filter}
								/></label
							>
						{/if}
					</div>
				{/if}
				{#if results?.query && searchable}
					<div class="matches" aria-label="搜尋結果分類" role="group">
						{#each catalogPages.filter((p) => count(p.id) > 0) as p}
							<button
								disabled={saving}
								aria-pressed={p.id === section}
								onclick={() => show(p.id, filter)}>{p.label} · {count(p.id)}</button
							>
						{:else}<span>沒有相符的能力</span>{/each}
						<button disabled={saving} onclick={() => (filter = "")}>清除搜尋</button>
					</div>
				{/if}
				{#if section === "recipes"}
					{#key scope + ":" + recipeReload}
						{#if sessionId && scopeName?.repoId}
							<ScrapyardRecipes
								{api}
								{sessionId}
								project={scopeName.repoId}
								lock={(value) => (saving = value)}
								openMap={() => show("assembly")}
							/>
						{:else}<h3>Agent 配方</h3>
							<p>請在上方選擇已加入專案的對話。配方由同一專案共用，套用時只變更所選對話。</p>{/if}
					{/key}
				{:else if section === "appearance"}
					<ScrapyardAppearance />
				{:else}
					{#if notice}<p class="ok" role="status"><Check />{notice}</p>{/if}
					{#if error}<div role="alert" class="error">
							<Alert />{error}{#if !data}<button class="secondary" onclick={() => request()}
									>重試</button
								>{/if}
						</div>{/if}
					{#if saving || loading}<p role="status" class="pending">
							{saving ? "正在套用設定…" : data ? "正在預覽…" : "正在讀取…"}
						</p>{/if}
					{#if data}
						{#if section !== "agents" && section !== "lab" && section !== "assembly" && section !== "hooks" && !data.canActivate}
							<p class="info">
								{sessionId
									? "目前無法調整這個對話的設定。"
									: "選擇專案對話即可管理工具及加入技能。"}{#if !projects.length}請先在聊天輸入區加入專案。{/if}
							</p>
						{/if}
						{#if section === "agents"}
							<form
								onsubmit={(e) => {
									e.preventDefault();
									preview();
								}}
							>
								<input
									aria-label="任務描述"
									placeholder="例如，搜尋程式碼並修復測試"
									maxlength="2000"
									bind:value={objective}
								/>
								<button class="primary" disabled={loading}>預覽路由</button>
							</form>
							<p class="caption">
								{applied ? "預覽任務 · " + applied : "目前顯示預設路由。"} 預覽不呼叫模型或工具。
							</p>
						{/if}
						{#key section}
							{#if section === "assembly"}
								{#key data.sessionId}
									<ScrapyardAssembly
										{api}
										compare={(agent, name) => show("lab", "", { agent, name })}
										{data}
										{ask}
										{show}
										busy={saving || loading}
										{applied}
										bind:objective
										{preview}
									/>
								{/key}
							{:else if section === "lab"}
								{#key data.sessionId}
									<ScrapyardLab {comparison} {applied} {data} {api} onminimal={() => request()} />
								{/key}
							{:else if results}<IntegrationList
									{section}
									{data}
									{results}
									busy={saving || loading}
									{ask}
									{show}
								/>{/if}
						{/key}
					{/if}
				{/if}
			</div>
		</div>
	</div>
	<dialog
		class="confirm"
		bind:this={confirmDialog}
		aria-labelledby="confirm-operation"
		onclose={() => {
			pending = undefined;
		}}
	>
		{#if pending}
			{@const connecting = pending.action === "check-mcp"}
			{@const skill = pending.action === "activate-skill"}
			{@const verb = connecting
				? "連線"
				: skill
					? "加入"
					: "enabled" in pending && pending.enabled
						? "啟用"
						: "停用"}
			<h3 id="confirm-operation">{verb}{skill ? "技能" : connecting ? " MCP 伺服器" : "工具"}？</h3>
			<strong>{"name" in pending ? pending.name : pending.id}</strong>
			{#if connecting}
				<p>
					會在伺服器上啟動已設定的程序或建立網路連線，並列出允許的工具。連線可能由其他對話共用。本次不會呼叫工具。
				</p>
			{:else}
				<p>{scopeName ? label(scopeName) : "未選取對話"}</p>
				{#if pending.action === "activate-skill"}
					<p>
						將 {pending.source} 提供的指令加入此對話。只加入你信任的技能，操作不會自動核准計畫或工具。
					</p>
				{:else}
					<p>只調整這個對話後續可用的 Agent 工具。其他對話、必要檢查及原有核准規則維持不變。</p>
				{/if}
			{/if}
			<div class="actions">
				<button class="secondary" onclick={() => confirmDialog.close()}>取消</button>
				<button class="primary" onclick={confirm}>確認{verb}</button>
			</div>
		{/if}
	</dialog>
</dialog>

<style>
	nav strong {
		font-size: 12px;
		font-weight: 560;
		color: var(--sy-muted);
		padding: 12px 10px 4px;
	}
	nav strong:first-child {
		padding-top: 0;
	}
	.matches {
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		font-size: 13px;
		margin: 0 0 16px;
	}
	.matches button {
		font-size: 13px;
		border-radius: 20px;
		padding: 6px 12px;
		background: var(--soft);
	}
	.matches button[aria-pressed="true"] {
		color: var(--sy-accent);
		background: var(--highlight);
	}
	@media (max-width: 760px) {
		nav strong {
			display: none;
		}
	}

	dialog {
		margin: auto;
		color: var(--sy-text);
		background: var(--sy-canvas);
		padding: 0;
		border: 1px solid var(--line);
		border-radius: 18px;
		box-shadow: 0 22px 88px #0003;
		font-size: 14px;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	dialog::backdrop {
		background: #0a121866;
		backdrop-filter: blur(3px);
	}
	.settings {
		--line: color-mix(in srgb, var(--sy-border) 54%, transparent);
		--soft: color-mix(in srgb, var(--sy-accent) 4%, var(--sy-canvas));
		--highlight: color-mix(in srgb, var(--sy-accent) 10%, var(--sy-canvas));
		width: min(1020px, 95vw);
		height: min(760px, 92dvh);
		max-width: 100vw;
		max-height: 100dvh;
		overflow: hidden;
	}
	.settings[open],
	.main {
		display: flex;
		flex-direction: column;
		min-height: 0;
		min-width: 0;
	}
	.settings :global(svg) {
		width: 17px;
		height: 17px;
		flex: none;
	}
	.settings :global(button) {
		display: inline-flex;
		justify-content: center;
		align-items: center;
		gap: 7px;
		cursor: pointer;
		padding: 7px 11px;
		min-height: 36px;
		font-size: 14px;
		line-height: 1.4;
		font-weight: 500;
		white-space: nowrap;
		border-radius: 9px;
	}
	.settings :global(button:hover) {
		background: var(--highlight);
	}
	.settings :global(button:disabled) {
		opacity: 0.55;
		cursor: default;
	}
	.settings :global(button.primary) {
		color: var(--sy-canvas);
		background: var(--sy-accent);
	}
	.settings :global(button.secondary) {
		border: 1px solid var(--line);
		color: var(--sy-text);
	}
	.settings button.icon {
		padding: 8px;
		width: 36px;
		color: var(--sy-muted);
	}
	header,
	.scope,
	h2,
	.heading,
	form,
	.search,
	.actions,
	.error,
	.ok {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	header,
	.heading {
		justify-content: space-between;
	}
	header {
		padding: 14px 19px 14px 23px;
		border-bottom: 1px solid var(--line);
	}
	h2 {
		font-size: 17px;
		font-weight: 650;
	}
	h2 :global(svg) {
		width: 20px;
		height: 20px;
	}
	h3 {
		font-weight: 650;
		font-size: 21px;
	}
	.layout {
		display: grid;
		grid-template-columns: 201px minmax(0, 1fr);
		flex: 1;
		min-height: 0;
	}
	nav {
		display: flex;
		flex-direction: column;
		gap: 5px;
		overflow: auto;
		padding: 17px 12px;
		background: var(--soft);
		border-right: 1px solid var(--line);
	}
	.settings nav button {
		min-height: 42px;
		width: 100%;
		justify-content: flex-start;
		gap: 10px;
		color: var(--sy-muted);
	}
	nav button[aria-current] {
		background: var(--highlight);
		color: var(--sy-accent);
		font-weight: 650;
	}
	nav small {
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		margin-left: auto;
	}

	.scope {
		padding: 11px 24px;
		border-bottom: 1px solid var(--line);
		color: var(--sy-muted);
		font-size: 13px;
	}
	.scope label {
		flex: none;
	}
	select,
	form input,
	.search {
		min-width: 0;
		border-radius: 9px;
		border: 1px solid var(--line);
		color: var(--sy-text);
		background: var(--sy-canvas);
		height: 37px;
		padding: 6px 10px;
	}
	select {
		max-width: 460px;
		text-overflow: ellipsis;
		flex: 1;
	}
	.scope button {
		margin-left: auto;
		flex: none;
	}
	.scroll {
		overflow: auto;
		overscroll-behavior: contain;
		padding: 23px 28px 34px;
		min-height: 0;
	}
	.heading {
		margin-bottom: 20px;
		flex-wrap: wrap;
	}
	p {
		font-size: 13px;
		color: var(--sy-muted);
		margin: 3px 0 0;
	}
	.search {
		color: var(--sy-muted);
		width: min(235px, 100%);
	}
	input {
		min-width: 0;
		flex: 1;
		color: var(--sy-text);
	}
	.search input:focus-visible {
		outline: 0;
	}
	.search:focus-within {
		border-color: var(--sy-accent);
	}
	.confirm {
		width: min(420px, 92vw);
		padding: 24px;
	}
	.confirm strong {
		display: block;
		margin: 12px 0 4px;
	}
	.confirm p {
		margin: 8px 0;
		font-size: 14px;
	}
	.actions {
		justify-content: flex-end;
		margin-top: 23px;
	}
	.error,
	.ok,
	.info,
	.pending {
		padding: 11px 14px;
		border-radius: 9px;
		margin: 0 0 16px;
		background: var(--soft);
		font-size: 13px;
	}
	.ok {
		color: var(--sy-success);
	}
	.error {
		color: var(--sy-error);
		background: color-mix(in srgb, var(--sy-error) 8%, transparent);
	}
	.error button {
		margin-left: auto;
	}
	.caption {
		margin: 10px 0 19px;
	}
	@media (min-width: 761px) {
		.settings.wide {
			width: min(1410px, 97vw);
			height: min(888px, 94dvh);
		}
		.wide .layout {
			grid-template-columns: 184px minmax(0, 1fr);
		}
		.wide .scroll {
			padding: 17px 21px 20px;
		}
	}
	@media (max-width: 540px) {
		.settings nav :global(svg) {
			display: none;
		}
	}
	@media (max-width: 760px) {
		.settings {
			width: 100vw;
			height: 100dvh;
			border: none;
			border-radius: 0;
			padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom)
				env(safe-area-inset-left);
		}
		.layout {
			display: flex;
			flex-direction: column;
		}
		header {
			padding: 10px 14px 10px 18px;
		}
		nav {
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
			flex: none;
			padding: 8px 12px;
			border-right: none;
			border-bottom: 1px solid var(--line);
			gap: 3px;
		}
		.settings nav button {
			justify-content: center;
			padding: 6px 2px;
			font-size: 13px;
			width: auto;
			flex: none;
			min-height: 34px;
			gap: 5px;
		}

		nav small {
			display: none;
		}
		.scope {
			padding: 8px 14px;
			gap: 8px;
		}
		select,
		input {
			font-size: 16px;
		}
		.heading {
			align-items: flex-start;
			gap: 13px;
			margin-bottom: 15px;
		}
		.search {
			width: 100%;
			height: 40px;
		}
		.scroll {
			padding: 18px 16px 30px;
		}
		.confirm {
			padding: 19px;
		}
	}
</style>
