<!-- Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0). -->
<script lang="ts" module>
	export const titles: { [key: string]: string } = {
		today: "Today",
		yesterday: "Yesterday",
		week: "This week",
		month: "This month",
		older: "Older",
	} as const;
</script>

<script lang="ts">
	import { base } from "#lib/base";

	import Logo from "#lib/components/icons/Logo.svelte";
	import CarbonSearch from "~icons/carbon/search";
	import Compose from "~icons/lucide/square-pen";
	import Bubble from "~icons/lucide/message-circle";
	import Forget from "~icons/lucide/log-out";
	import ScrapyardLinks from "./ScrapyardLinks.svelte";
	import Blocks from "~icons/lucide/blocks";
	import MoreIcon from "~icons/lucide/ellipsis";
	import Settings from "~icons/lucide/settings";
	import Tasks from "~icons/lucide/inbox";
	import Projects from "~icons/lucide/folder";

	import { chatLabels } from "@scrapyard/client/presentation";
	import IconSun from "#lib/components/icons/IconSun.svelte";
	import IconMoon from "#lib/components/icons/IconMoon.svelte";
	import { switchTheme, subscribeToTheme } from "#lib/switchTheme";
	import { isAborted } from "#lib/stores/isAborted";
	import { onDestroy } from "svelte";

	import NavConversationItem from "./NavConversationItem.svelte";

	import type { ConvSidebar } from "#lib/types/ConvSidebar";
	import type { Model } from "#lib/types/Model";
	import { page } from "$app/state";
	import InfiniteScroll from "./InfiniteScroll.svelte";
	import { CONV_NUM_PER_PAGE } from "#lib/constants/pagination";
	import { browser } from "$app/env";
	import { usePublicConfig } from "#lib/utils/PublicConfig.svelte";
	import { useAPIClient, handleResponse } from "#lib/APIClient";
	import { requireAuthUser } from "#lib/utils/auth";
	import { enabledServersCount } from "#lib/stores/mcpServers";
	import { isPro } from "#lib/stores/isPro";
	import IconPro from "#lib/components/icons/IconPro.svelte";
	import MCPServerManager from "./mcp/MCPServerManager.svelte";

	const publicConfig = usePublicConfig();
	const client = useAPIClient();

	interface Props {
		conversations: ConvSidebar[];
		workspace?: {
			organize: (conv: ConvSidebar, action: "rename" | "archive" | "restore") => void;
			tasks?: () => void;
			projects?: () => void;
			settings?: () => void;
			assembly?: () => void;
			workbench?: () => void;
			newChat: () => void;
			select: (id: string) => void;
			id: string;
		};
		user: { username?: string | null; email?: string | null } | null | undefined;
		p?: number;
		ondeleteConversation?: (id: string) => void;
		oneditConversationTitle?: (payload: { id: string; title: string }) => void;
	}

	let {
		conversations = $bindable(),
		workspace,
		user,
		p = $bindable(0),
		ondeleteConversation,
		oneditConversationTitle,
	}: Props = $props();

	let hasMore = $state(true);

	function handleNewChatClick(e: MouseEvent) {
		if (workspace) {
			e.preventDefault();
			filter = "recent";
			query = "";
			workspace.newChat();
			return;
		}
		isAborted.set(true);

		if (requireAuthUser()) {
			e.preventDefault();
		}
	}

	function handleNavItemClick(e: MouseEvent) {
		if (requireAuthUser()) {
			e.preventDefault();
		}
	}

	const dateRanges = [
		new Date().setHours(0, 0, 0, 0),
		new Date(new Date().setHours(0, 0, 0, 0)).setDate(new Date().getDate() - 1),
		new Date().setDate(new Date().getDate() - 7),
		new Date().setMonth(new Date().getMonth() - 1),
	];

	let query = $state("");
	let filter = $state<"recent" | "pending" | "archived">("recent");
	const needsApproval = $derived(filter === "pending");
	const waiting = $derived(conversations.filter((item) => item.pendingDecisions));
	const candidates = $derived(
		!workspace
			? conversations
			: needsApproval
				? waiting
				: conversations.filter((c) => !!c.archived === (filter === "archived"))
	);
	const search = $derived(query.trim().normalize().toLocaleLowerCase());
	const workspaceTitles: Record<string, string> = {
		today: "今天",
		yesterday: "昨天",
		week: "本週",
		month: "本月",
		older: "更早",
	};
	let filtered = $derived(
		workspace && search
			? candidates.filter((item) =>
					[item.title, item.repoId].some((text) =>
						text?.normalize().toLocaleLowerCase().includes(search)
					)
				)
			: candidates
	);
	let groupedConversations = $derived({
		today: filtered.filter((c) => c.updatedAt.getTime() >= dateRanges[0]),
		yesterday: filtered.filter(
			(c) => c.updatedAt.getTime() >= dateRanges[1] && c.updatedAt.getTime() < dateRanges[0]
		),
		week: filtered.filter(
			(c) => c.updatedAt.getTime() >= dateRanges[2] && c.updatedAt.getTime() < dateRanges[1]
		),
		month: filtered.filter(
			(c) => c.updatedAt.getTime() >= dateRanges[3] && c.updatedAt.getTime() < dateRanges[2]
		),
		older: filtered.filter((c) => c.updatedAt.getTime() < dateRanges[3]),
	});

	const nModels: number = (page.data.models ?? []).filter((el: Model) => !el.unlisted).length;

	async function handleVisible() {
		p++;
		const newConvs = await client.conversations
			.get({
				query: {
					p,
				},
			})
			.then(handleResponse<{ conversations: ConvSidebar[] }>)
			.then((r) => r?.conversations ?? [])
			.catch((): ConvSidebar[] => []);

		if (newConvs.length === 0) {
			hasMore = false;
		}

		conversations = [...conversations, ...newConvs];
	}

	$effect(() => {
		if (conversations.length <= CONV_NUM_PER_PAGE) {
			// reset p to 0 if there's only one page of content
			// that would be caused by a data loading invalidation
			p = 0;
		}
	});

	const utilitiesId = $props.id();
	let utilityPanel = $state<HTMLDivElement>();
	function anchorUtilities(e: MouseEvent) {
		if (!utilityPanel) return;
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		utilityPanel.style.left = Math.max(8, rect.right - 250) + "px";
		utilityPanel.style.bottom = innerHeight - rect.top + 6 + "px";
	}
	let isDark = $state(false);
	let unsubscribeTheme: (() => void) | undefined;
	let showMcpModal = $state(false);

	if (browser) {
		unsubscribeTheme = subscribeToTheme(({ isDark: nextIsDark }) => {
			isDark = nextIsDark;
		});
	}

	onDestroy(() => {
		unsubscribeTheme?.();
	});
</script>

{#if workspace}
	<div class="rail-top" data-sy-shell>
		<a href={base + "/workspaces"} class="brand"><Bubble />{publicConfig.PUBLIC_APP_NAME}</a>
		<a href={base + "/workspaces"} onclick={handleNewChatClick} class="compose"
			><Compose />&nbsp;新對話</a
		>
		{#if workspace.tasks}<button
				class="rail-action"
				aria-haspopup="dialog"
				onclick={workspace.tasks}
				><Tasks />{chatLabels.taskCenter}{#if waiting.length}<span
						class="inbox-count"
						aria-hidden="true">{waiting.length}</span
					>{/if}</button
			>{/if}
		{#if workspace.projects}<button
				class="rail-action"
				aria-haspopup="dialog"
				onclick={workspace.projects}><Projects />{chatLabels.projects}</button
			>{/if}
		<div class="rail-line"></div>
		<label class="search"
			><CarbonSearch /><input
				type="search"
				placeholder="搜尋對話"
				aria-label="搜尋對話"
				bind:value={query}
			/></label
		>
		<div class="filters" role="group" aria-label="篩選對話">
			<button aria-pressed={filter === "recent"} onclick={() => (filter = "recent")}>最近</button>
			<button
				aria-pressed={needsApproval}
				aria-label={chatLabels.pending + " " + waiting.length + " 個對話"}
				onclick={() => (filter = needsApproval ? "recent" : "pending")}
				>{chatLabels.pending}{#if waiting.length}<small>{waiting.length}</small>{/if}</button
			>
			<button aria-pressed={filter === "archived"} onclick={() => (filter = "archived")}
				>{chatLabels.archived}</button
			>
		</div>
	</div>
{:else}
	<div
		class="sticky top-0 flex flex-none touch-none items-center justify-between px-1.5 py-3.5 max-sm:pt-0"
	>
		<a
			class="flex items-center rounded-xl text-lg font-semibold select-none"
			href={(publicConfig.PUBLIC_ORIGIN ?? "") + base + "/"}
			><Logo classNames="dark:invert mr-[2px]" />{publicConfig.PUBLIC_APP_NAME}</a
		>
		<a
			href={base + "/"}
			onclick={handleNewChatClick}
			class="flex rounded-lg border bg-white px-2 py-0.5 text-center whitespace-nowrap shadow-xs hover:shadow-none sm:text-smd dark:border-gray-600 dark:bg-gray-700"
			title="Ctrl/Cmd + Shift + O">New Chat</a
		>
	</div>
{/if}
<div
	class:rail-list={!!workspace}
	class="scrollbar-custom flex min-h-0 touch-pan-y flex-col gap-1 overflow-y-auto px-3 pt-2 pb-3 text-[.9rem]"
>
	{#if workspace && !filtered.length}
		<p class="mt-4 px-2 text-sm text-gray-500 dark:text-gray-400">
			{needsApproval && !waiting.length
				? "目前沒有待核准的對話"
				: query.trim()
					? "找不到相符的對話"
					: filter === "archived"
						? "尚無已封存的對話"
						: "從新對話開始"}
		</p>
	{/if}
	<div class="flex flex-col gap-px">
		{#each Object.entries(groupedConversations) as [group, convs]}
			{#if convs.length}
				<h4 class="mt-4 mb-1.5 pl-0.5 text-xs text-gray-400 first:mt-0 dark:text-gray-500">
					{workspace ? workspaceTitles[group] : titles[group]}
				</h4>
				{#each convs as conv (String(conv.id))}
					<NavConversationItem
						readOnly={workspace || conv.managedBy ? true : undefined}
						{workspace}
						allowDelete={!!conv.managedBy}
						{conv}
						{oneditConversationTitle}
						{ondeleteConversation}
					/>
				{/each}
			{/if}
		{/each}
	</div>
	{#if hasMore && !workspace}
		<InfiniteScroll onvisible={handleVisible} />
	{/if}
</div>
<div
	class:rail-bottom={!!workspace}
	class="flex touch-none flex-col gap-px rounded-r-xl border border-l-0 border-gray-100 p-3 text-base sm:text-sm md:mt-3 md:bg-linear-to-l md:from-gray-50 dark:border-transparent md:dark:from-gray-800/30"
>
	{#if !workspace}
		{#if user?.username || user?.email}
			<div
				class="group flex h-8 items-center gap-1.5 rounded-lg pr-2 pl-2 hover:bg-gray-100 first:hover:bg-transparent max-sm:h-10 dark:hover:bg-gray-700 dark:first:hover:bg-transparent"
			>
				<img
					src="https://huggingface.co/api/users/{user.username}/avatar?redirect=true"
					class="size-3.5 rounded-full border bg-gray-500 dark:border-white/40"
					alt=""
				/>
				{#if publicConfig.isHuggingChat && user?.username}
					<a
						href="https://huggingface.co/{user.username}"
						target="_blank"
						rel="noopener noreferrer"
						class="min-w-0 truncate pr-2 text-gray-500 hover:underline dark:text-gray-400"
						>{user.username}</a
					>
				{:else}
					<span class="min-w-0 truncate pr-2 text-gray-500 dark:text-gray-400"
						>{user?.username || user?.email}</span
					>
				{/if}

				{#if publicConfig.isHuggingChat && $isPro === false}
					<a
						href="https://huggingface.co/subscribe/pro?from=HuggingChat"
						target="_blank"
						rel="noopener noreferrer"
						class="ml-auto flex h-[20px] shrink-0 items-center gap-1 px-1.5 py-0.5 text-xs text-gray-500 dark:text-gray-400"
					>
						<IconPro />
						Get PRO
					</a>
				{:else if publicConfig.isHuggingChat && $isPro === true}
					<span
						class="ml-auto flex h-[20px] shrink-0 items-center gap-1 px-1.5 py-0.5 text-xs text-gray-500 dark:text-gray-400"
					>
						<IconPro />
						PRO
					</span>
				{/if}
			</div>
		{/if}
		<a
			href="{base}/models"
			class="flex h-8 flex-none items-center gap-1.5 rounded-lg pr-2 pl-2 text-gray-500 hover:bg-gray-100 max-sm:h-10 dark:text-gray-400 dark:hover:bg-gray-700"
			onclick={handleNavItemClick}
		>
			Models
			<span
				class="ml-auto rounded-md bg-gray-500/5 px-1.5 py-0.5 text-xs text-gray-400 dark:bg-gray-500/20 dark:text-gray-400"
				>{nModels}</span
			>
		</a>

		{#if user?.username || user?.email}
			<button
				onclick={() => (showMcpModal = true)}
				class="flex h-8 flex-none items-center gap-1.5 rounded-lg pr-2 pl-2 text-gray-500 hover:bg-gray-100 max-sm:h-10 dark:text-gray-400 dark:hover:bg-gray-700"
			>
				MCP Servers
				{#if $enabledServersCount > 0}
					<span
						class="ml-auto rounded-md bg-blue-600/10 px-1.5 py-0.5 text-xs text-blue-600 dark:bg-blue-600/20 dark:text-blue-400"
					>
						{$enabledServersCount}
					</span>
				{/if}
			</button>
		{/if}
	{/if}
	{#if workspace}
		<div class="rail-settings">
			{#if workspace.settings}<button
					class="rail-action"
					aria-haspopup="dialog"
					onclick={workspace.settings}><Settings />工作區設定</button
				>{/if}
			<button
				class="extras"
				aria-label="工作區選單"
				title="安裝、GitHub 與偏好設定"
				popovertarget={utilitiesId}
				onclick={anchorUtilities}><MoreIcon /></button
			>
		</div>
		<div
			id={utilitiesId}
			class="rail-utilities"
			data-sy-shell
			bind:this={utilityPanel}
			popover="auto"
		>
			{#if workspace.workbench}<button
					class="rail-action"
					onclick={() => {
						utilityPanel?.hidePopover();
						workspace?.workbench?.();
					}}><Blocks />切換至 Orca 工作台</button
				>{/if}
			{#if workspace.assembly}<button
					class="rail-action"
					aria-haspopup="dialog"
					onclick={() => {
						utilityPanel?.hidePopover();
						workspace?.assembly?.();
					}}><Blocks />Agent 組裝圖</button
				>{/if}
			<button class="rail-action" onclick={() => switchTheme()}
				>{#if isDark}<IconSun />{:else}<IconMoon />{/if}切換明暗主題</button
			>
			<ScrapyardLinks compact />
			<form
				action={base + "/workspaces/logout"}
				method="post"
				onsubmit={(e) => {
					if (!confirm("忘記此瀏覽器後，需要重新配對。確定要繼續嗎？")) e.preventDefault();
				}}
			>
				<button
					aria-label="忘記此瀏覽器"
					title="忘記此瀏覽器"
					class="flex size-9 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-700"
					><Forget class="size-4" />忘記此瀏覽器</button
				>
			</form>
		</div>
	{:else}
		<div class="flex items-center gap-px">
			<a
				href="{base}/settings/application"
				class="flex h-8 flex-none grow items-center gap-1.5 rounded-lg pr-2 pl-2 text-gray-500 hover:bg-gray-100 max-sm:h-10 dark:text-gray-400 dark:hover:bg-gray-700"
				onclick={handleNavItemClick}
			>
				Settings
			</a>
			<button
				onclick={() => {
					switchTheme();
				}}
				aria-label="Toggle theme"
				title="Toggle theme"
				class="flex size-8 min-w-[1.5em] flex-none items-center justify-center rounded-lg p-2 text-gray-500 hover:bg-gray-100 max-sm:size-10 dark:text-gray-400 dark:hover:bg-gray-700"
			>
				{#if browser}
					{#if isDark}
						<IconSun />
					{:else}
						<IconMoon />
					{/if}
				{/if}
			</button>
		</div>
	{/if}
</div>
{#if showMcpModal}
	<MCPServerManager onclose={() => (showMcpModal = false)} />
{/if}

<style>
	.rail-settings {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	.rail-settings .rail-action {
		flex: 1;
	}
	.extras {
		padding: 10px;
		border-radius: 10px;
	}
	.extras:hover {
		background: #8882;
	}
	.rail-utilities {
		position: fixed;
		inset: auto;
		margin: 0;
		max-height: 70dvh;
		width: min(250px, 94vw);
		border-radius: 16px;
		padding: 10px;
		background: var(--sy-canvas);
		color: inherit;
		border: 1px solid var(--sy-border);
		box-shadow: 0 8px 36px #0003;
	}
	.rail-utilities form button {
		display: flex;
		align-items: center;
		justify-content: flex-start;
		gap: 10px;
		width: 100%;
		padding: 10px;
		font-size: 14px;
	}
	.rail-utilities form {
		border-top: 1px solid var(--sy-border);
		margin-top: 7px;
		padding-top: 6px;
	}
	.rail-top,
	.rail-bottom,
	.rail-list {
		background: #f7f8f7;
		color: #202927;
		border-right: 1px solid #e2e6e4;
	}
	:global(.dark) :is(.rail-top, .rail-bottom, .rail-list) {
		background: #151a19;
		color: #e6eeeb;
		border-color: #303b37;
	}
	.rail-top {
		padding: 14px 13px 8px;
		display: flex;
		flex-direction: column;
		gap: 4px;
		max-height: 52dvh;
		overflow: auto;
	}
	.brand,
	.rail-action,
	.compose,
	.search,
	.filters {
		display: flex;
		align-items: center;
		gap: 10px;
		border-radius: 9px;
	}
	.brand {
		font-size: 20px;
		font-weight: 660;
		letter-spacing: -0.4px;
		padding: 1px 7px 15px;
	}
	.rail-line {
		margin: 6px 0 3px;
		border-bottom: 1px solid #86959050;
	}
	.inbox-count {
		font-size: 12px;
		line-height: 20px;
		min-width: 20px;
		margin-left: auto;
		background: #f6ca70;
		color: #382200;
		border-radius: 16px;
		text-align: center;
	}
	:global(.dark) .compose {
		background: var(--sy-accent, #95dcc1);
		color: #102921;
	}
	:global(.dark) .compose:hover {
		filter: brightness(1.06);
	}
	.brand :global(svg) {
		color: var(--sy-accent);
		width: 24px;
		height: 24px;
		stroke-width: 2.1;
	}
	.rail-action,
	.compose {
		width: 100%;
		min-height: 40px;
		font-size: 14px;
		padding: 0 12px;
		font-weight: 550;
	}
	.rail-action:hover {
		background: #80808017;
	}
	.compose {
		background: #146e5e;
		color: #fff;
		gap: 6px;
	}
	.compose:hover {
		background: #0f5c4c;
	}
	.rail-action :global(svg),
	.compose :global(svg),
	.search :global(svg) {
		flex: none;
		width: 18px;
		height: 18px;
	}
	.search {
		border: 1px solid #84908e63;
		min-height: 37px;
		color: var(--sy-muted);
		padding: 0 11px;
		margin: 7px 0 10px;
	}
	.search:focus-within {
		outline: 2px solid var(--sy-accent);
	}
	.search input {
		width: 100%;
		min-width: 0;
		outline: none;
		font-size: 14px;
		color: var(--sy-text);
		background: none;
	}
	.filters {
		padding: 2px;
		gap: 2px;
		border: 1px solid #83928d36;
		font-size: 13px;
	}
	.filters button {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		min-height: 31px;
		border-radius: 7px;
		flex: 1;
		white-space: nowrap;
	}
	.filters button:nth-child(2) {
		flex: 1.28;
	}
	.filters button:hover {
		background: #80808014;
	}
	.filters [aria-pressed="true"] {
		background: #dcece6;
		color: #144d43;
		font-weight: 650;
	}
	:global(.dark) .filters [aria-pressed="true"] {
		background: #29423b;
		color: #cbf4e6;
	}
	.filters small {
		padding: 1px 5px;
		border-radius: 5px;
		background: #9772221a;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}
	.rail-list {
		padding: 6px 7px 20px;
	}
	.rail-list h4 {
		padding-left: 12px;
		font-weight: 550;
		color: #66746e;
	}
	:global(.dark) .rail-list h4 {
		color: #9eafa8;
	}
	.rail-bottom {
		margin: 0;
		border-radius: 0;
		border-left: none;
		border-bottom: none;
		padding: 6px 10px 10px;
		background-image: none;
	}
	.rail-bottom :global(.install.compact) {
		padding: 0;
		margin: 0;
	}
	.rail-bottom :global(.compact .links) {
		justify-content: flex-start;
		gap: 0;
	}
	.rail-bottom :global(.compact .links a) {
		padding: 5px 6px;
		gap: 4px;
	}
	@media (max-width: 767px) {
		.rail-top {
			padding-top: 6px;
		}
		.filters button {
			min-height: 37px;
		}
		.search input {
			font-size: 16px;
		}
	}
</style>
