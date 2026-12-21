<script lang="ts">
	import Layout from "../../../scrapyard/routes/+layout.svelte";
	import ScrapyardWorkspace from "../ScrapyardWorkspace.svelte";
	let { orca = false }: { orca?: boolean } = $props();
</script>

<Layout><ScrapyardWorkspace initialOrca={orca} /></Layout>
