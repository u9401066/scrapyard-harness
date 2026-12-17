<script lang="ts">
	import "../../styles/main.css";
	import { base } from "#lib/base";
	import orcaLicense from "#lib/orca-mobile/LICENSE?url&no-inline";
	import { onMount, setContext } from "svelte";
	import { createSettingsStore } from "#lib/stores/settings";
	import { getThemePreference, setTheme } from "#lib/switchTheme";
	import { getConfigManager } from "#lib/utils/PublicConfig.svelte";
	import { createActiveGenerationsStore } from "#lib/stores/activeGenerations.svelte";
	createActiveGenerationsStore();
	createSettingsStore({
		shareConversationsWithModelAuthors: false,
		welcomeModalSeen: true,
		welcomeModalSeenAt: null,
		mlInternOnboardingSeen: true,
		activeModel: "scrapyard",
		customPrompts: {},
		customPromptsEnabled: {},
		multimodalOverrides: {},
		toolsOverrides: {},
		artifactsOverrides: {},
		hidePromptExamples: {},
		providerOverrides: {},
		reasoningEffortOverrides: {},
		reasoningOverrides: {},
		streamingMode: "raw",
		directPaste: true,
		hapticsEnabled: false,
	});
	onMount(() => setTheme(getThemePreference()));
	let { children } = $props();
	setContext(
		"publicConfig",
		getConfigManager({ PUBLIC_APP_NAME: "Scrapyard", PUBLIC_APP_ASSETS: "chatui" })
	);
</script>

<svelte:head>
	<link rel="icon" type="image/svg+xml" href={base + "/chatui/favicon.svg"} />
	<link rel="license" href={orcaLicense} title="Orca mobile components (MIT)" />
</svelte:head>
{@render children()}
