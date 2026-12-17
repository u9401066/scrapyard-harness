<!-- Scrapyard checkpoint annotations, Apache-2.0. -->
<script module lang="ts">
	import type { ReviewComment } from "@scrapyard/protocol";
	export type DraftNote = Pick<ReviewComment, "line" | "side" | "content" | "endLine">;
	function span(note: DraftNote) {
		return note.endLine && note.endLine !== note.line
			? note.line + "–" + note.endLine
			: String(note.line);
	}
	function locationLabel(note: DraftNote) {
		return (note.side === "new" ? "新" : "舊") + "行 " + span(note);
	}
	function formatNotes(sha: string, items: ReviewComment[]) {
		return (
			"Checkpoint " +
			sha +
			"\n\n" +
			items
				.map(
					(item) =>
						JSON.stringify(item.file) + " (" + item.side + " " + span(item) + ")\n" + item.content
				)
				.join("\n\n")
		);
	}
</script>

<script lang="ts">
	import { tick } from "svelte";
	import {
		maxSteeringLength,
		reviewRangeEnds,
		type CheckpointNote,
		type CheckpointReview,
	} from "@scrapyard/protocol";
	import Messages from "~icons/lucide/messages-square";
	import Send from "~icons/lucide/send";

	let {
		view,
		notes,
		busy,
		draft = $bindable(),
		selected = $bindable(),
		onsave,
		onsend,
	}: {
		view: CheckpointReview;
		notes: CheckpointNote[];
		busy: boolean;
		draft: DraftNote | null;
		selected: number[];
		onsave: () => void;
		onsend: (content: string, count: number, batch: boolean) => void;
	} = $props();

	let editor = $state<HTMLTextAreaElement>();
	const selectedIds = $derived(new Set(selected));
	const chosen = $derived(notes.filter((n) => selectedIds.has(n.seq)));
	const batch = $derived(formatNotes(view.sha, chosen));
	const overflow = $derived(batch.length - maxSteeringLength);
	const ends = $derived(draft ? reviewRangeEnds(view.lines, draft.side, draft.line) : []);
	const comments = $derived.by(() => {
		const byLine = new Map<string, ReviewComment[]>();
		for (const c of view.comments) {
			const key = c.side + (c.endLine ?? c.line);
			const group = byLine.get(key) ?? [];
			group.push(c);
			byLine.set(key, group);
		}
		return byLine;
	});
	async function edit(side: DraftNote["side"], line: number, extend: boolean) {
		if (busy) return;
		if (extend && draft?.side === side && ends.includes(line)) {
			draft.endLine = line;
		} else if (draft?.side !== side || draft.line !== line) {
			if (draft?.content.trim() && !confirm("捨棄這則尚未儲存的評論，改為評論另一行？")) return;
			draft = { side, line, content: "" };
		}
		await tick();
		editor?.focus();
	}
	function valid() {
		return draft && draft.content.trim() && ends.includes(draft.endLine ?? draft.line);
	}
</script>

{#if notes.length}
	<details class="notes">
		<summary
			><Messages />審查評論 · {notes.length}<span
				>{chosen.length ? "已選 " + chosen.length : "整批傳送"}</span
			></summary
		>
		<div class="actions">
			<button disabled={busy} onclick={() => (selected = notes.map((item) => item.seq))}
				>全選</button
			>
			<button disabled={busy || !chosen.length} onclick={() => (selected = [])}>清除選取</button>
			<button
				class="send"
				disabled={busy || !chosen.length || overflow > 0}
				onclick={() => onsend(batch, chosen.length, true)}
				><Send />傳送 {chosen.length} 則給 agent</button
			>
		</div>
		{#if overflow > 0}<p role="alert">超過指示上限 {overflow} 個字元，請減少勾選的評論。</p>{/if}
		<div class="list">
			{#each notes as item (item.seq)}
				<label>
					<input type="checkbox" disabled={busy} value={item.seq} bind:group={selected} />
					<span><strong>{item.file} · {locationLabel(item)}</strong>{item.content}</span>
				</label>
			{/each}
		</div>
	</details>
{/if}

{#if !view.lines.length}
	<p>這個檔案沒有可逐行評論的文字差異。</p>
{:else}
	<div class="diff" aria-label="檔案差異">
		{#each view.lines as row}
			{@const n = draft && row[draft.side]}
			<div
				class="line"
				class:add={row.text.startsWith("+")}
				class:del={row.text.startsWith("-")}
				class:marked={draft && n !== null && n >= draft.line && n <= (draft.endLine ?? draft.line)}
			>
				{#each ["old", "new"] as k}
					{@const side = k as DraftNote["side"]}
					{#if row[side] !== null}
						<button
							title={"評論 " + side + " " + row[side]}
							aria-label={"評論" + (side === "new" ? "新" : "舊") + "行 " + row[side]}
							disabled={busy}
							onclick={(e) => edit(side, row[side]!, e.shiftKey)}>{row[side]}</button
						>
					{:else}<span></span>{/if}
				{/each}
				<code>{row.text}</code>
			</div>
			{#each ["old", "new"] as side}
				{#each comments.get(side + row[side as DraftNote["side"]]) ?? [] as c}
					<div class="comment">
						<b>{locationLabel(c)}</b>
						<span>{c.content}</span>
						<button disabled={busy} onclick={() => onsend(formatNotes(view.sha, [c]), 1, false)}
							>傳給 agent</button
						>
					</div>
				{/each}
			{/each}
			{#if draft && n === (draft.endLine ?? draft.line)}
				<form
					onsubmit={(e) => {
						e.preventDefault();
						if (valid() && !busy) onsave();
					}}
				>
					<div class="actions">
						<b>{locationLabel(draft)}</b>
						{#if ends.length > 1}
							<label
								>結束行
								<select
									disabled={busy}
									value={draft.endLine ?? draft.line}
									onchange={(e) => {
										if (draft) draft.endLine = Number(e.currentTarget.value);
									}}
								>
									{#each ends as end}<option value={end}>{end}</option>{/each}
								</select>
							</label>
						{/if}
					</div>
					<textarea
						bind:this={editor}
						aria-label="逐行評論"
						placeholder="逐行評論"
						maxlength="4000"
						disabled={busy}
						bind:value={draft.content}
						onkeydown={(e) => {
							if (e.isComposing) return;
							if (e.key === "Escape") {
								e.preventDefault();
								draft = null;
							}
							if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
								e.preventDefault();
								e.currentTarget.form?.requestSubmit();
							}
						}}
					></textarea>
					<div class="actions">
						<button type="button" disabled={busy} onclick={() => (draft = null)}>取消</button>
						<button class="send" disabled={busy || !valid()}>儲存評論</button>
					</div>
				</form>
			{/if}
		{/each}
	</div>
{/if}

<style>
	.notes,
	.diff {
		min-width: 0;
		border: 1px solid var(--edge);
		border-radius: 0.75rem;
		font-size: 0.875rem;
	}
	.notes {
		padding: 0 0.85rem;
	}
	summary,
	.actions,
	.comment,
	button {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	summary {
		cursor: pointer;
		min-height: 46px;
		font-weight: 600;
	}
	summary span {
		margin-left: auto;
		color: var(--sy-accent);
		font-size: 0.82rem;
	}
	.notes :global(svg) {
		width: 1rem;
		height: 1rem;
	}
	.actions,
	.comment {
		flex-wrap: wrap;
	}
	.actions {
		margin: 0.5rem 0;
	}
	.list {
		max-height: 32dvh;
		overflow-y: auto;
	}
	.list label {
		display: flex;
		align-items: flex-start;
		gap: 0.65rem;
		padding: 0.75rem 0;
		border-top: 1px solid var(--edge);
		cursor: pointer;
	}
	.list input {
		flex: none;
		width: 1.1rem;
		height: 1.1rem;
		margin-top: 0.1rem;
		accent-color: var(--sy-accent);
	}
	.list strong {
		display: block;
		margin-bottom: 0.2rem;
		color: var(--sy-accent);
	}
	.list span,
	.comment span {
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}
	button,
	select,
	textarea {
		padding: 0.45rem 0.65rem;
		border: 1px solid var(--edge);
		border-radius: 0.6rem;
		background: var(--panel);
	}
	button:disabled {
		opacity: 0.5;
	}
	.send {
		margin-left: auto;
		background: var(--sy-accent);
		color: var(--sy-canvas);
		border-color: transparent;
	}
	.diff {
		overflow: auto;
		max-height: 56dvh;
	}
	.line {
		display: grid;
		grid-template-columns: 3em 3em 1fr;
		min-width: max-content;
		align-items: center;
	}
	code {
		font-family: ui-monospace, monospace;
		white-space: pre;
		padding-right: 0.5rem;
	}
	.line button {
		border: 0;
		padding: 0.33rem 0;
		justify-content: center;
		color: var(--sy-muted);
		background: transparent;
	}
	.add {
		background: color-mix(in srgb, var(--sy-success) 12%, transparent);
	}
	.del {
		background: color-mix(in srgb, var(--sy-error) 12%, transparent);
	}
	.line button:hover,
	.marked {
		background: color-mix(in srgb, var(--sy-accent) 18%, transparent);
	}
	.comment,
	form {
		position: sticky;
		left: 0;
		background: var(--wash);
		padding: 0.6rem 0.9rem;
	}
	.comment span {
		flex: 1 1 8rem;
	}
	.comment b {
		color: var(--sy-accent);
	}
	textarea {
		width: 100%;
		min-height: 5rem;
		font-size: 1rem;
	}
	@media (max-width: 767px) {
		button,
		select,
		.line {
			min-height: 40px;
		}
		.line {
			grid-template-columns: 40px 40px 1fr;
		}
		.actions {
			gap: 0.3rem;
		}
		.actions button {
			padding: 0.4rem 0.45rem;
			font-size: 0.8rem;
		}
	}
</style>
