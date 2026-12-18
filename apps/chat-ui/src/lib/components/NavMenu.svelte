<!-- Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0). -->
<script lang="ts" module>
	export const titles: { [key: string]: string } = {
		today: "Today",
		week: "This week",
		month: "This month",
		older: "Older",
	} as const;
</script>

<script lang="ts">
	import { base } from "#lib/base";

	import Logo from "#lib/components/icons/Logo.svelte";
	import CarbonSearch from "~icons/carbon/search";
	import Bell from "~icons/lucide/bell";
	import ScrapyardLinks from "./ScrapyardLinks.svelte";
	import Settings from "~icons/lucide/settings";
	import Tasks from "~icons/lucide/list-checks";
	import Arrow from "~icons/lucide/chevron-right";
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
			tasks?: () => void;
			settings?: () => void;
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
		new Date().setDate(new Date().getDate() - 1),
		new Date().setDate(new Date().getDate() - 7),
		new Date().setMonth(new Date().getMonth() - 1),
	];

	let query = $state("");
	let needsApproval = $state(false);
	const waiting = $derived(conversations.filter((item) => item.pendingDecisions));
	const candidates = $derived(workspace && needsApproval ? waiting : conversations);
	const search = $derived(query.trim().normalize().toLocaleLowerCase());
	const workspaceTitles: Record<string, string> = {
		today: "今天",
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
		today: filtered.filter(({ updatedAt }) => updatedAt.getTime() > dateRanges[0]),
		week: filtered.filter(
			({ updatedAt }) => updatedAt.getTime() > dateRanges[1] && updatedAt.getTime() < dateRanges[0]
		),
		month: filtered.filter(
			({ updatedAt }) => updatedAt.getTime() > dateRanges[2] && updatedAt.getTime() < dateRanges[1]
		),
		older: filtered.filter(({ updatedAt }) => updatedAt.getTime() < dateRanges[2]),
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

<div
	class="sticky top-0 flex flex-none touch-none items-center justify-between px-1.5 py-3.5 max-sm:pt-0"
>
	<a
		class="flex items-center rounded-xl text-lg font-semibold select-none"
		href={workspace ? base + "/workspaces" : (publicConfig.PUBLIC_ORIGIN ?? "") + base + "/"}
	>
		<Logo classNames="dark:invert mr-[2px]" />
		{publicConfig.PUBLIC_APP_NAME}
	</a>
	<a
		href={workspace ? base + "/workspaces" : base + "/"}
		onclick={handleNewChatClick}
		class="flex rounded-lg border bg-white px-2 py-0.5 text-center whitespace-nowrap shadow-xs hover:shadow-none sm:text-smd dark:border-gray-600 dark:bg-gray-700"
		title={workspace ? "新對話" : "Ctrl/Cmd + Shift + O"}
	>
		{workspace ? "新對話" : "New Chat"}
	</a>
</div>

<div
	class="scrollbar-custom flex touch-pan-y flex-col gap-1 overflow-y-auto rounded-r-xl border border-l-0 border-gray-100 from-gray-50 px-3 pt-2 pb-3 text-[.9rem] max-sm:bg-linear-to-t md:bg-linear-to-l dark:border-transparent dark:from-gray-800/30"
>
	{#if workspace}
		{#if workspace.tasks}
			<button
				type="button"
				aria-haspopup="dialog"
				class="flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium text-gray-800 hover:bg-gray-100 dark:text-gray-100 dark:hover:bg-gray-800"
				onclick={workspace.tasks}
			>
				<Tasks class="size-4" />{chatLabels.taskCenter}<Arrow class="ml-auto size-4 opacity-60" />
			</button>
		{/if}
		{#if workspace.settings}
			<button
				type="button"
				aria-haspopup="dialog"
				class="flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium text-gray-800 hover:bg-gray-100 dark:text-gray-100 dark:hover:bg-gray-800"
				onclick={workspace.settings}
			>
				<Settings class="size-4" />工作區設定<Arrow class="ml-auto size-4 opacity-60" />
			</button>
		{/if}
		<label
			class="mt-1 mb-3 flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-gray-500 focus-within:border-gray-400 dark:border-gray-700 dark:bg-gray-800"
		>
			<CarbonSearch class="size-4 shrink-0" />
			<input
				type="search"
				placeholder="搜尋對話"
				aria-label="搜尋對話"
				bind:value={query}
				class="min-w-0 flex-1 bg-transparent text-sm text-gray-800 outline-none dark:text-gray-200"
			/>
		</label>
		{#if waiting.length || needsApproval}
			<button
				type="button"
				aria-pressed={needsApproval}
				onclick={() => (needsApproval = !needsApproval)}
				class="mb-2 flex min-h-9 items-center gap-2 rounded-lg border border-gray-200 px-2.5 text-sm text-gray-600 aria-pressed:border-amber-400 aria-pressed:bg-amber-50 aria-pressed:text-amber-900 dark:border-gray-600 dark:text-gray-300 dark:aria-pressed:bg-amber-950 dark:aria-pressed:text-amber-100"
			>
				<Bell class="size-4" />{chatLabels.pending}
				<span class="ml-auto">{waiting.length} 個對話</span>
			</button>
		{/if}
		{#if (query.trim() || needsApproval) && !filtered.length}<p class="px-1 text-sm text-gray-500">
				{needsApproval && !waiting.length ? "目前沒有待核准的對話" : "找不到相符的對話"}
			</p>{/if}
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
	{#if workspace}<ScrapyardLinks compact />{/if}
	<span class="flex gap-px">
		{#if workspace}
			<form class="grow" action={base + "/workspaces/logout"} method="post">
				<button
					class="flex h-8 w-full items-center rounded-lg px-2 text-gray-500 hover:bg-gray-100 max-sm:h-10 dark:text-gray-400 dark:hover:bg-gray-700"
					>忘記此瀏覽器</button
				>
			</form>
		{:else}
			<a
				href="{base}/settings/application"
				class="flex h-8 flex-none grow items-center gap-1.5 rounded-lg pr-2 pl-2 text-gray-500 hover:bg-gray-100 max-sm:h-10 dark:text-gray-400 dark:hover:bg-gray-700"
				onclick={handleNavItemClick}
			>
				Settings
			</a>
		{/if}
		<button
			onclick={() => {
				switchTheme();
			}}
			aria-label={workspace ? "切換明暗主題" : "Toggle theme"}
			title={workspace ? "切換明暗主題" : "Toggle theme"}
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
	</span>
</div>
{#if showMcpModal}
	<MCPServerManager onclose={() => (showMcpModal = false)} />
{/if}
