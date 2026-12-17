<!-- Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0). -->
<script lang="ts">
	import { usePublicConfig } from "#lib/utils/PublicConfig.svelte";

	const publicConfig = usePublicConfig();

	interface Props {
		classNames?: string;
	}

	let { classNames = "" }: Props = $props();
</script>

<img
	width="32"
	height="32"
	class={classNames}
	alt="{publicConfig.PUBLIC_APP_NAME} logo"
	src="{publicConfig.assetPath}/logo.svg"
/>
