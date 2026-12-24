<!-- Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0). -->
<script lang="ts">
	import { connectWorkbench, type WorkbenchHost } from "#lib/utils/orcaWorkbench";
	import WorkbenchLinks from "./WorkbenchLinks.svelte";
	import type { Snippet } from "svelte";
	import MobileNav from "./MobileNav.svelte";
	import ExpandNavigation from "./ExpandNavigation.svelte";
	let {
		title,
		navigation,
		children,
		onnewchat,
		navigationLabel,
		mobileStatus,
		keyboardInset = 0,
		workbench,
	}: {
		title?: string;
		navigation: Snippet;
		children: Snippet;
		onnewchat?: () => void;
		navigationLabel?: string;
		mobileStatus?: Snippet;
		keyboardInset?: number;
		workbench?: WorkbenchHost;
	} = $props();
	let isNavCollapsed = $state(false);
</script>

<div
	use:connectWorkbench={workbench}
	data-sy-shell={workbench ? "" : undefined}
	class:workbench={!!workbench}
	style:--keyboard-inset={`${keyboardInset}px`}
	class="layout fixed grid h-dvh w-screen grid-cols-1 grid-rows-[auto_1fr] overflow-hidden text-smd {!isNavCollapsed
		? 'md:grid-cols-[260px_1fr]'
		: 'md:grid-cols-[0px_1fr]'} transition-[300ms] [transition-property:grid-template-columns] md:grid-rows-[1fr] dark:text-gray-300"
>
	{#if workbench}
		<div {...{ slot: "links" }}><WorkbenchLinks /></div>
	{:else}
		<ExpandNavigation
			isCollapsed={isNavCollapsed}
			onClick={() => (isNavCollapsed = !isNavCollapsed)}
			classNames="absolute inset-y-0 z-10 my-auto {!isNavCollapsed
				? 'left-[260px]'
				: 'left-0'} *:transition-transform"
		/>

		<MobileNav {title} {onnewchat} {mobileStatus}>
			{@render navigation()}
		</MobileNav>
		<nav
			aria-label={navigationLabel}
			inert={isNavCollapsed}
			aria-hidden={isNavCollapsed}
			class="grid max-h-dvh grid-cols-1 grid-rows-[auto_1fr_auto] overflow-hidden *:w-[260px] max-md:hidden"
		>
			{@render navigation()}
		</nav>
	{/if}
	{@render children()}
</div>

<style>
	.layout.workbench {
		display: block;
		transition: none;
	}
	@media (max-width: 767px) {
		.layout {
			height: calc(100dvh - var(--keyboard-inset));
			padding: env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);
		}
		.layout :global(textarea),
		.layout :global(input[type="search"]) {
			font-size: 16px;
		}
	}
</style>
