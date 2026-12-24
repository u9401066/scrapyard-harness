<!-- Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0). -->
<script lang="ts">
	import { base } from "#lib/base";
	import { page } from "$app/state";
	import { tick } from "svelte";
	import { DropdownMenu } from "bits-ui";

	import CarbonTrashCan from "~icons/carbon/trash-can";
	import CarbonEdit from "~icons/carbon/edit";
	import BiRobot from "~icons/bi/robot";
	import LucideEllipsis from "~icons/lucide/ellipsis";
	import Archive from "~icons/lucide/archive";
	import Restore from "~icons/lucide/archive-restore";
	import Bell from "~icons/lucide/bell";
	import Repo from "~icons/lucide/git-branch";
	import Chat from "~icons/lucide/message-square";
	import { chatLabels } from "@scrapyard/client/presentation";
	import type { ConvSidebar } from "#lib/types/ConvSidebar";

	import EditConversationModal from "#lib/components/EditConversationModal.svelte";
	import DeleteConversationModal from "#lib/components/DeleteConversationModal.svelte";
	import { requireAuthUser } from "#lib/utils/auth";
	import {
		useActiveGenerationsStore,
		type LiveTurnStatus,
	} from "#lib/stores/activeGenerations.svelte";

	const activeGenerations = useActiveGenerationsStore();

	// One entry per turn status an ML Intern row can be in (idle = no live turn).
	// One hue per state so they read apart at dot size: orange = generating,
	// blue = needs an answer, red = failed, gray = parked on a timer. The two
	// states that move (or want the user) pulse; the settled ones hold still.
	const ML_TURN_BADGE: Record<LiveTurnStatus | "idle", { label: string; dot?: string }> = {
		running: { label: "Generating…", dot: "animate-pulse bg-[#ea580c] dark:bg-[#fb923c]" },
		waiting: { label: "Waiting to resume", dot: "bg-gray-400 dark:bg-gray-500" },
		awaiting_input: {
			label: "Needs your answer",
			dot: "animate-pulse bg-blue-500 dark:bg-blue-400",
		},
		failed: { label: "Failed", dot: "bg-red-500 dark:bg-red-400" },
		idle: { label: "Idle" },
	};

	interface Props {
		conv: ConvSidebar;
		workspace?: {
			organize: (conv: ConvSidebar, action: "rename" | "archive" | "restore") => void;
			select: (id: string) => void;
			id: string;
		};
		standalone?: boolean;
		readOnly?: true;
		allowDelete?: boolean;
		ondeleteConversation?: (id: string) => void;
		oneditConversationTitle?: (payload: { id: string; title: string }) => void;
	}

	let {
		conv,
		workspace,
		standalone = false,
		readOnly,
		allowDelete = false,
		ondeleteConversation,
		oneditConversationTitle,
	}: Props = $props();

	let deleteOpen = $state(false);
	let renameOpen = $state(false);
	let isMenuOpen = $state(false);
	let inlineEditing = $state(false);
	let inlineCancelled = $state(false);
	let inlineTitle = $state("");
	let inputEl: HTMLInputElement | undefined = $state();

	async function startInlineEdit() {
		if (readOnly || requireAuthUser()) return;
		inlineTitle = conv.title;
		inlineCancelled = false;
		inlineEditing = true;
		await tick();
		inputEl?.focus();
		inputEl?.select();
	}

	function commitInlineEdit() {
		if (!inlineEditing || inlineCancelled) return;
		const trimmed = inlineTitle.trim();
		inlineEditing = false;
		if (trimmed && trimmed !== conv.title) {
			oneditConversationTitle?.({ id: conv.id.toString(), title: trimmed });
		}
	}

	function cancelInlineEdit() {
		inlineCancelled = true;
		inlineEditing = false;
	}
</script>

<div
	class:session-row={!!workspace}
	class:current={workspace?.id === conv.id}
	class="group flex h-8 flex-none items-center gap-1.5 rounded-lg pr-1.5 pl-2 text-base text-gray-600 hover:bg-gray-100 max-sm:h-10 sm:text-sm dark:text-gray-300 dark:hover:bg-gray-700
		{conv.id === (workspace?.id ?? page.params.id) ? 'bg-gray-100 dark:bg-gray-700' : ''}"
>
	{#if standalone}
		<span class="kind" aria-hidden="true"
			>{#if conv.repoId}<Repo />{:else}<Chat />{/if}</span
		>
	{/if}
	{#if conv.mlAssistant}
		{@const ml = ML_TURN_BADGE[activeGenerations.statusFor(conv.id) ?? "idle"]}
		<!-- The mode's own gold, in the strip's palette. A filled glyph rather than
		     an outline: at 14px a hairline robot in this orange reads as a
		     mis-tinted icon, where a solid one reads as a mark. An icon rather
		     than an "ML" chip, so a run of mode conversations doesn't read as a
		     wall of repeated text. The status dot keeps its own hue and sits
		     beside the mark, so the two never compete for the same pixels. -->
		<span
			class="flex flex-none items-center gap-1 text-[#c2410c] dark:text-[#fdba74]"
			title="ML Intern — {ml.label}"
		>
			<BiRobot class="size-[15px]" />
			{#if ml.dot}
				<span class="size-1.5 rounded-full {ml.dot}"></span>
			{/if}
			<span class="sr-only">ML Intern — {ml.label}</span>
		</span>
	{:else if activeGenerations.has(conv.id)}
		<span
			class="size-1.5 flex-none animate-pulse rounded-full bg-blue-500 dark:bg-blue-400"
			title="Generating…"
			aria-label="Generating"
		></span>
	{/if}
	{#if inlineEditing}
		<input
			bind:this={inputEl}
			type="text"
			value={inlineTitle}
			oninput={(e) => (inlineTitle = (e.currentTarget as HTMLInputElement).value)}
			onkeydown={(e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					commitInlineEdit();
				} else if (e.key === "Escape") {
					e.preventDefault();
					cancelInlineEdit();
				}
			}}
			onblur={commitInlineEdit}
			class="my-0 h-full min-w-0 flex-1 truncate border-none bg-transparent p-0 text-inherit outline-hidden first-letter:uppercase focus:ring-0"
		/>
	{:else}
		<a
			data-sveltekit-noscroll
			data-sveltekit-preload-data="tap"
			href={workspace ? base + "/workspaces?session=" + conv.id : base + "/conversation/" + conv.id}
			aria-current={workspace?.id === conv.id ? "page" : undefined}
			title={workspace && conv.repoId ? conv.repoId + " · " + conv.title : conv.title}
			class="min-w-0 flex-1 truncate py-2 first-letter:uppercase"
			onclick={(e) => {
				if (workspace && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
					e.preventDefault();
					workspace.select(String(conv.id));
					return;
				}
				if (e.detail >= 2) {
					e.preventDefault();
					startInlineEdit();
				}
			}}
		>
			<span class="block truncate">{conv.title}</span>
			{#if workspace && (conv.repoId || conv.archived)}<span
					aria-hidden="true"
					class="sub block truncate"
					>{conv.archived ? chatLabels.archived + (conv.repoId ? " · " : "") : ""}{conv.repoId ||
						""}</span
				>{/if}
			{#if workspace && conv.pendingDecisions}
				<span class="sr-only">，{conv.pendingDecisions} 項{chatLabels.pending}</span>
			{/if}
		</a>
		{#if workspace && conv.pendingDecisions}
			<span
				class="pointer-events-none inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-900 dark:text-amber-100"
				aria-hidden="true"
			>
				<Bell class="size-3" />{conv.pendingDecisions}
			</span>
		{/if}

		{#if workspace || !readOnly || allowDelete}
			<DropdownMenu.Root
				bind:open={isMenuOpen}
				onOpenChange={(open) => {
					if (!workspace && open && requireAuthUser()) {
						isMenuOpen = false;
						return;
					}
					isMenuOpen = open;
				}}
			>
				<DropdownMenu.Trigger
					class={workspace
						? "flex size-9 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-black/5 aria-expanded:bg-black/10 dark:text-gray-300 dark:hover:bg-white/10"
						: "flex h-6 w-6 items-center justify-center rounded-md text-gray-400 hover:bg-gray-200 hover:text-gray-600 data-[state=open]:bg-gray-200 data-[state=open]:text-gray-600 md:hidden md:group-hover:flex md:data-[state=open]:flex dark:hover:bg-gray-600 dark:hover:text-gray-200 dark:data-[state=open]:bg-gray-600 dark:data-[state=open]:text-gray-200"}
					aria-label={workspace ? "對話選單 · " + conv.title : "Conversation actions"}
					title={workspace ? "對話選單" : "More options"}
				>
					<LucideEllipsis class="size-[18px]" />
				</DropdownMenu.Trigger>
				<DropdownMenu.Portal>
					<DropdownMenu.Content
						class="z-50 min-w-36 rounded-xl border border-gray-200 bg-white/95 p-1 text-gray-800 shadow-lg backdrop-blur-sm dark:border-gray-700/60 dark:bg-gray-800/95 dark:text-gray-100"
						side="bottom"
						align="end"
						sideOffset={4}
						trapFocus={false}
						onCloseAutoFocus={(e) => e.preventDefault()}
						interactOutsideBehavior="defer-otherwise-close"
					>
						{#if workspace}
							{@const menuItem =
								"flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-sm select-none focus-visible:outline-hidden data-highlighted:bg-gray-100 dark:data-highlighted:bg-white/10"}
							<DropdownMenu.Item
								class={menuItem}
								onSelect={() => workspace?.organize(conv, "rename")}
								><CarbonEdit class="size-4" />{chatLabels.rename}</DropdownMenu.Item
							>
							<DropdownMenu.Item
								class={menuItem}
								onSelect={() => workspace?.organize(conv, conv.archived ? "restore" : "archive")}
								>{#if conv.archived}<Restore class="size-4" />{chatLabels.restore}{:else}<Archive
										class="size-4"
									/>{chatLabels.archive}{/if}</DropdownMenu.Item
							>
						{:else}
							{#if !readOnly}
								<DropdownMenu.Item
									class="flex h-9 items-center gap-2 rounded-md px-2 text-sm text-gray-700 select-none focus-visible:outline-hidden data-highlighted:bg-gray-100 sm:h-8 dark:text-gray-200 dark:data-highlighted:bg-white/10"
									onSelect={() => (renameOpen = true)}
								>
									<CarbonEdit class="size-4 opacity-90 dark:opacity-80" />
									Rename
								</DropdownMenu.Item>{/if}
							<DropdownMenu.Item
								class="flex h-9 items-center gap-2 rounded-md px-2 text-sm text-red-500 select-none focus-visible:outline-hidden data-highlighted:bg-red-50 data-highlighted:text-red-600 sm:h-8 dark:text-red-400 dark:data-highlighted:bg-red-500/10 dark:data-highlighted:text-red-400"
								onSelect={() => (deleteOpen = true)}
							>
								<CarbonTrashCan class="size-4 opacity-90 dark:opacity-80" />
								Delete
							</DropdownMenu.Item>
						{/if}</DropdownMenu.Content
					>
				</DropdownMenu.Portal>
			</DropdownMenu.Root>
		{/if}
	{/if}
</div>

<!-- Edit title modal -->
{#if renameOpen}
	<EditConversationModal
		open={renameOpen}
		title={conv.title}
		onclose={() => (renameOpen = false)}
		onsave={(payload) => {
			renameOpen = false;
			oneditConversationTitle?.({ id: conv.id.toString(), title: payload.title });
		}}
	/>
{/if}

<!-- Delete confirmation modal -->
{#if deleteOpen}
	<DeleteConversationModal
		open={deleteOpen}
		title={conv.title}
		onclose={() => (deleteOpen = false)}
		ondelete={() => {
			deleteOpen = false;
			ondeleteConversation?.(conv.id.toString());
		}}
	/>
{/if}

<style>
	.session-row {
		height: auto;
		min-height: 37px;
		border-radius: 7px;
		padding: 0 1px 0 10px;
		color: inherit;
		gap: 4px;
	}
	.kind {
		display: flex;
		align-items: center;
		opacity: 0.75;
		margin-right: 4px;
	}
	.kind :global(svg) {
		width: 15px;
		height: 15px;
	}
	.session-row a {
		font-size: 14px;
		line-height: 1.35;
		font-weight: 470;
		padding-block: 5px;
	}
	.session-row a::first-letter {
		text-transform: none;
	}
	.session-row .sub {
		font-size: 12px;
		opacity: 0.8;
		margin-top: 1px;
		font-weight: 400;
	}
	.session-row.current {
		background: #dcece6;
		color: #123e34;
		box-shadow: inset 3px 0 #25836a;
	}
	.session-row.current a {
		font-weight: 630;
	}
	:global(.dark) .session-row.current {
		background: #243c34;
		color: #cdf8e8;
		box-shadow: inset 3px 0 #90debf;
	}
	@media (hover: hover) {
		.session-row:not(:hover, :focus-within, .current) :global(button:not([aria-expanded="true"])) {
			opacity: 0;
		}
	}
	@media (max-width: 767px) {
		.session-row {
			min-height: 44px;
		}
		.session-row a {
			padding-block: 8px;
		}
	}
</style>
