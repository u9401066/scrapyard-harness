<!-- Opt-in, session-scoped diagnostics. Apache-2.0. -->
<script lang="ts">
	import { chatLabels } from "@scrapyard/client/presentation";
	import { base } from "#lib/base";
	let { id }: { id: string } = $props();
	import type { WorkspaceDiagnostics as Snapshot } from "@scrapyard/protocol";
	let open = $state(false),
		filter = $state(""),
		snapshot = $state<Snapshot>({ events: [], terminal: [] }),
		connection = $state("");
	$effect(() => {
		if (!open || !id) return;
		const source = new EventSource(base + "/workspaces/api/sessions/" + id + "/diagnostics");
		connection = "連線中";
		source.onmessage = (event) => {
			snapshot = JSON.parse(event.data);
			connection = "即時更新";
		};
		source.onerror = () => {
			connection = "等待重新連線";
		};
		return () => source.close();
	});
</script>

<details data-workspace-section="diagnostics" bind:open>
	<summary>{chatLabels.diagnostics}</summary>
	{#if open}<div class="diagnostics">
			<label>篩選事件 <input bind:value={filter} placeholder="例如 TOOL_RESULT" /></label><small
				>{connection}</small
			>
			<ul aria-label="背景事件">
				{#each snapshot.events.filter((e) => (e.eventType + " " + e.sourceClient)
						.toLowerCase()
						.includes(filter.toLowerCase())) as event (event.seq)}
					<li>
						<time>{new Date(event.createdAt).toLocaleTimeString()}</time>
						<code>{event.eventType}</code>
						· {event.sourceClient}
					</li>{/each}
			</ul>
			<h3>終端輸出活動</h3>
			{#if !snapshot.terminal.length}<p>目前沒有近期輸出。</p>{/if}
			<ul>
				{#each snapshot.terminal as d}<li>
						{new Date(d.timestamp).toLocaleTimeString()} · <code>{d.stream}</code> · {d.bytes} bytes
					</li>{/each}
			</ul>
		</div>{/if}
</details>

<style>
	details {
		padding: 0.65rem 0;
		border-bottom: 1px solid var(--edge, var(--sy-border));
	}
	summary {
		font-weight: 600;
		cursor: pointer;
	}
	.diagnostics {
		margin-top: 0.5rem;
	}
	small {
		margin-left: 0.6rem;
	}
	ul {
		max-height: 15rem;
		overflow: auto;
		font:
			0.83rem/1.6 ui-monospace,
			monospace;
	}
	input {
		padding: 0.2rem 0.4rem;
		border: 1px solid var(--edge, var(--sy-border));
		border-radius: 0.3rem;
		background: transparent;
	}
	h3 {
		margin-top: 0.55rem;
	}
</style>
