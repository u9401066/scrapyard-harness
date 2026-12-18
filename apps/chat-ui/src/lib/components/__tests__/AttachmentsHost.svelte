<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import Layout from "../../../scrapyard/routes/+layout.svelte";
	import ChatWindow from "../chat/ChatWindow.svelte";
	import WorkspaceAttachments from "../WorkspaceAttachments.svelte";
	import WorkspaceAttachmentList from "../WorkspaceAttachmentList.svelte";
	import type { ChatAttachment } from "#lib/types/ChatAttachment";
	import type { Model } from "#lib/types/Model";

	let {
		images = true,
		sid = "one",
		onchange,
		disabled = false,
	}: {
		images?: boolean;
		sid?: string;
		onchange: (files: ChatAttachment[]) => void;
		disabled?: boolean;
	} = $props();
	let picker = $state<WorkspaceAttachments>();
	let files = $state<ChatAttachment[]>([]);
	let pending = $state(false);
	let error = $state("");
	const model: Model = {
		id: "scrapyard",
		name: "scrapyard",
		displayName: "Scrapyard Harness",
		preprompt: "",
		promptExamples: [],
		isRouter: false,
		unlisted: false,
		hasInferenceAPI: false,
		multimodal: false,
		supportsTools: false,
		supportsReasoning: false,
		supportsArtifacts: false,
	};
	function change(next: ChatAttachment[]) {
		files = next;
		error = "";
		onchange(next);
	}
</script>

{#snippet empty()}{/snippet}
{#snippet tools()}
	<div class="flex h-10 min-w-0 items-center gap-1.5 px-3 pr-12 pb-2">
		{#key sid}
			<WorkspaceAttachments
				bind:this={picker}
				{files}
				{disabled}
				{images}
				onchange={change}
				onstatus={(loading, message) => {
					pending = loading;
					error = message;
				}}
			/>
		{/key}
	</div>
{/snippet}
{#snippet bar()}
	<WorkspaceAttachmentList {files} {disabled} {pending} {error} onchange={change} />
{/snippet}
<Layout>
	<div class="isolate grid h-dvh">
		<ChatWindow
			currentModel={model}
			models={[model]}
			workspace={{
				id: sid,
				submitting: pending,
				sendLabel: "送出",
				placeholder: "輸入訊息…",
				tools,
				footer: empty,
				introduction: empty,
				attachmentsBar: bar,
				attachments: { add: (items) => void picker?.add(items) },
			}}
		/>
	</div>
</Layout>
