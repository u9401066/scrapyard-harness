<!-- Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0). -->
<script lang="ts">
	import type { Snippet } from "svelte";
	import MobileNav from "./MobileNav.svelte";
	import ExpandNavigation from "./ExpandNavigation.svelte";
	let {
		title,
		navigation,
		children,
		onnewchat,
		navigationLabel,
	}: {
		title?: string;
		navigation: Snippet;
		children: Snippet;
		onnewchat?: () => void;
		navigationLabel?: string;
	} = $props();
	let isNavCollapsed = $state(false);
</script>

<div
	class="fixed grid h-dvh w-screen grid-cols-1 grid-rows-[auto_1fr] overflow-hidden text-smd {!isNavCollapsed
		? 'md:grid-cols-[260px_1fr]'
		: 'md:grid-cols-[0px_1fr]'} transition-[300ms] [transition-property:grid-template-columns] md:grid-rows-[1fr] dark:text-gray-300"
>
	<ExpandNavigation
		isCollapsed={isNavCollapsed}
		onClick={() => (isNavCollapsed = !isNavCollapsed)}
		classNames="absolute inset-y-0 z-10 my-auto {!isNavCollapsed
			? 'left-[260px]'
			: 'left-0'} *:transition-transform"
	/>

	<MobileNav {title} {onnewchat}>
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
	{@render children()}
</div>
