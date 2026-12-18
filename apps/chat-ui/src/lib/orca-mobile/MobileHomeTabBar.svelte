<!-- Port of Orca MobileHomeTabBar and MobileHomeMoreTab. Copyright (c) 2026 Lovecast Inc. MIT, see LICENSE. -->
<script module lang="ts">
	export type WorkspaceView = "chat" | "board" | "changes" | "workflow" | "verification";
	export type WorkspaceShortcut = "controls" | "runs" | "diagnostics" | "conversations";
</script>

<script lang="ts">
	import { chatLabels } from "@scrapyard/client/presentation";
	import Verify from "~icons/lucide/clipboard-check";
	import Chat from "~icons/lucide/message-square";
	import Workflow from "~icons/lucide/workflow";
	import Board from "~icons/lucide/columns-3";
	import Changes from "~icons/lucide/git-compare-arrows";
	import Activity from "~icons/lucide/activity";
	import Controls from "~icons/lucide/sliders-horizontal";
	import Diagnostics from "~icons/lucide/square-terminal";
	import Conversations from "~icons/lucide/messages-square";
	import Chevron from "~icons/lucide/chevron-right";
	import BottomDrawer from "./BottomDrawer.svelte";
	import { EASE_OUT_CSS } from "./sheet-motion-values";

	let {
		active,
		inset,
		repo,
		pending,
		blocked,
		runs,
		onselect,
		onshortcut,
	}: {
		active: WorkspaceView;
		inset: number;
		repo: string;
		pending: number;
		blocked: number;
		runs: number;
		onselect: (tab: WorkspaceView) => void;
		onshortcut: (key: WorkspaceShortcut) => void;
	} = $props();
	let open = $state(false);
	const tabs = $derived([
		{ id: "chat", label: chatLabels.chat, icon: Chat, badge: pending, reason: "待核准" },
		{ id: "workflow", label: chatLabels.workflow, icon: Workflow, badge: 0, reason: "" },
		{ id: "board", label: chatLabels.board, icon: Board, badge: blocked, reason: "受阻" },
		{ id: "changes", label: chatLabels.changes, icon: Changes, badge: 0, reason: "" },
	] as const);
	const items = $derived([
		{ id: "controls", label: "執行控制", icon: Controls },
		{ id: "runs", label: "Agent 執行紀錄", icon: Activity, count: runs },
		{ id: "diagnostics", label: chatLabels.diagnostics, icon: Diagnostics },
		{ id: "conversations", label: "切換對話", icon: Conversations },
	] as const);
	const dots = (r: number) =>
		[5, 12, 19]
			.map((x) => `M${x - r} 12a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0-${2 * r} 0Z`)
			.join("");
	const DOTS_IDLE = dots(1.75);
	const DOTS_ACTIVE = dots(2.125);
</script>

<nav class="tabs" aria-label="手機工作階段檢視" hidden={inset > 0} style:--ease={EASE_OUT_CSS}>
	{#each tabs as tab (tab.id)}
		<button
			type="button"
			aria-pressed={active === tab.id}
			onclick={() => onselect(tab.id)}
			aria-label={tab.badge > 0 ? `${tab.label}，${tab.badge} 項${tab.reason}` : tab.label}
		>
			<span class="icon"
				><tab.icon />
				{#if tab.badge > 0}<span class="badge" aria-hidden="true"
						>{tab.badge > 99 ? "99+" : tab.badge}</span
					>{/if}
			</span>
			{tab.id === "chat"
				? "對話"
				: tab.id === "workflow"
					? "流程"
					: tab.id === "changes"
						? "變更"
						: "看板"}
		</button>
	{/each}
	<button
		type="button"
		aria-haspopup="dialog"
		aria-expanded={open}
		aria-pressed={active === "verification"}
		onclick={() => (open = true)}
	>
		<span class="icon"
			><svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"
				><path fill="currentColor" d={open ? DOTS_ACTIVE : DOTS_IDLE} /></svg
			></span
		>更多
	</button>
</nav>
{#if open}
	<BottomDrawer title="更多" subtitle={repo} {inset} onclose={() => (open = false)}>
		<button
			type="button"
			class="item"
			onclick={() => {
				open = false;
				onselect("verification");
			}}><Verify /><span>{chatLabels.verification}</span><Chevron /></button
		>
		{#each items as item (item.id)}
			<button
				type="button"
				class="item"
				onclick={() => {
					open = false;
					onshortcut(item.id);
				}}
			>
				<item.icon /><span>{item.label}</span>{#if "count" in item}<small>{item.count}</small
					>{/if}<Chevron />
			</button>
		{/each}
	</BottomDrawer>
{/if}

<style>
	.tabs {
		display: none;
	}
	@media (max-width: 767px) {
		.tabs:not([hidden]) {
			display: flex;
			flex: none;
			background: var(--sy-canvas);
			border-top: 1px solid color-mix(in srgb, var(--sy-border) 48%, transparent);
			padding: 6px max(4px, env(safe-area-inset-right)) max(9px, env(safe-area-inset-bottom))
				max(4px, env(safe-area-inset-left));
		}
	}
	.tabs button {
		flex: 1;
		display: flex;
		min-height: 46px;
		min-width: 0;
		flex-direction: column;
		align-items: center;
		gap: 3px;
		padding-top: 2px;
		color: var(--sy-muted);
		font-size: 0.72rem;
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		border-radius: 12px;
	}
	.icon {
		width: 30px;
		height: 26px;
		display: grid;
		place-items: center;
		position: relative;
	}
	.icon :global(svg) {
		width: 22px;
		height: 22px;
		stroke-width: 1.75;
	}
	.tabs :is([aria-pressed="true"], [aria-expanded="true"]) {
		color: var(--sy-accent);
		font-weight: 700;
	}
	.tabs [aria-pressed="true"] .icon :global(svg) {
		stroke-width: 2.25;
		fill: color-mix(in srgb, currentColor 12%, transparent);
	}
	button:active {
		background: color-mix(in srgb, var(--sy-muted) 10%, transparent);
	}
	.badge {
		position: absolute;
		top: -3px;
		left: 20px;
		min-width: 17px;
		padding: 0 4px;
		border-radius: 20px;
		background: #ac4a23;
		color: white;
		box-shadow: 0 0 0 2px var(--sy-canvas);
		font-size: 10px;
		font-weight: 650;
		line-height: 17px;
		animation: appear 150ms var(--ease);
	}
	@keyframes appear {
		from {
			transform: scale(0.9);
			opacity: 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.badge {
			animation: none;
		}
	}
	.item {
		display: flex;
		align-items: center;
		gap: 14px;
		width: 100%;
		padding: 14px 4px;
		min-height: 55px;
		text-align: left;
		color: var(--sy-text);
	}
	.item + .item {
		border-top: 1px solid color-mix(in srgb, var(--sy-border) 42%, transparent);
	}
	.item span {
		flex: 1;
		font-size: 0.95rem;
		font-weight: 500;
	}
	.item :global(svg) {
		width: 21px;
		height: 21px;
		color: var(--sy-accent);
	}
	.item :global(svg:last-child) {
		width: 17px;
		color: var(--sy-muted);
	}
	small {
		color: var(--sy-muted);
	}
</style>
