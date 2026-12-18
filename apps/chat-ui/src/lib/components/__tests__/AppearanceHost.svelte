<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import Layout from "../../../scrapyard/routes/+layout.svelte";
	import ScrapyardAppearance from "../ScrapyardAppearance.svelte";
	import ChatMessage from "../chat/ChatMessage.svelte";
</script>

<Layout>
	<div class="mx-auto max-w-2xl space-y-6 p-4">
		<ScrapyardAppearance />
		<ChatMessage message={{ id: "a", from: "user", content: "顯示程式碼" }} readOnly />
		<ChatMessage
			message={{ id: "b", from: "assistant", content: "這是範例\n\n```ts\nconst n = 42;\n```" }}
			readOnly
		/>
	</div>
</Layout>
