<!-- Scrapyard work-scoped agent composition, Apache-2.0. -->
<script lang="ts">
	import {
		recipeBookSchema,
		type RecipeBook,
		type RecipeRequest,
		type WorkExecution,
	} from "@scrapyard/protocol";
	import { compareRecipe } from "@scrapyard/client/presentation";
	let {
		api,
		sessionId,
	}: { api: <T>(path: string, body?: object) => Promise<T>; sessionId: string } = $props();
	let book = $state<RecipeBook>(),
		spec = $state<WorkExecution>(),
		chosen = $state(""),
		busy = $state(false),
		message = $state("");
	const target = $derived(book?.items.find((i) => i.id === chosen));
	const diff = $derived(book ? compareRecipe(book, target?.spec ?? book.current) : undefined);
	async function request(body: RecipeRequest) {
		if (busy) return;
		busy = true;
		message = "";
		try {
			const result = recipeBookSchema.parse(await api("workspace/recipes", body));
			if (result.sessionId !== sessionId || !result.execution) throw Error("scope");
			book = result;
			spec = { ...result.execution.current };
			chosen = "";
			if (body.action === "compose") message = "已儲存。仍須核准計畫才能執行。";
		} catch {
			message = "無法套用或讀取設定，請核對計畫與配方版本後重新讀取。";
			book = undefined;
		} finally {
			busy = false;
		}
	}
</script>

<details
	ontoggle={(e) => {
		if (e.currentTarget.open && !book) void request({ action: "list", sessionId });
	}}
>
	<summary>Agent 組裝</summary>
	{#if message}<p role="status">{message}</p>{/if}
	{#if book?.execution && spec}
		{@const execution = book.execution}
		<fieldset disabled={busy || !execution.editable}>
			<label
				>工具與上下文<select bind:value={chosen}
					><option value="">沿用目前配置</option>
					{#each book.items as item}<option value={item.id} disabled={item.catalog !== book.catalog}
							>{item.title}{item.catalog === book.catalog ? "" : "（已過期）"}</option
						>{/each}</select
				></label
			>
			{#if !book.items.length}<small>可先在對話設定的 Agent 組裝頁儲存配方。</small>{/if}
			{#each diff?.changes ?? [] as change}<p>{change}</p>{/each}
			<label
				>執行與驗證<select bind:value={spec.profile}>
					<option value="inherit">沿用專案</option><option value="adaptive"
						>自適應 · 必要時升級</option
					>
					<option value="fast">單一工作樹 · 修復及驗證</option>
					<option value="thorough">多候選 · 獨立驗證</option><option value="harness2"
						>Harness² · 隔離試驗</option
					>
				</select></label
			>
			{#each execution.roles as role}
				{@const tools = diff?.roles.find((row) => row.name === role.agent)}
				<div>
					<b>{role.agent}</b><span
						>→ {role.agent === "coder" && spec.strong ? "coder_strong" : role.route}
						{role.agent === "coder" && spec.strong ? "" : role.fallback ? "· 預設模型" : ""}</span
					><span>{tools ? tools.before + " → " + tools.after + " 工具" : ""}</span>
				</div>
			{/each}
			<label
				><input type="checkbox" disabled={!execution.strongAvailable} bind:checked={spec.strong} />
				優先使用 coder_strong {execution.strongAvailable ? "" : "（主機未設定）"}</label
			>
			<small>顯示主機角色與工具上限，實際派工仍依專案及權限縮減。此設定只影響本對話。</small>
			{#if execution.editable}<button
					onclick={() =>
						request({
							action: "compose",
							sessionId,
							revision: book!.revision,
							...(chosen ? { id: chosen } : {}),
							execution: spec!,
							approved: true,
						})}>確認儲存組裝</button
				>{:else}<p>只有計畫待核准時可變更組裝。</p>{/if}
		</fieldset>
	{/if}
	<button disabled={busy} onclick={() => request({ action: "list", sessionId })}
		>重新讀取組裝</button
	>
</details>

<style>
	details {
		flex-basis: 100%;
		font-size: 13px;
	}
	summary {
		cursor: pointer;
		color: var(--sy-accent);
		padding: 5px 0;
	}
	fieldset {
		min-width: 0;
		border: 0;
		padding: 0;
	}
	label,
	p,
	small {
		display: block;
		margin: 9px 0;
	}
	select {
		width: 100%;
		background: var(--sy-canvas);
		color: inherit;
		padding: 8px;
		border-radius: 8px;
		border: 1px solid var(--line);
		margin-top: 4px;
	}
	div {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		padding: 6px 0;
	}
	div span:last-child {
		margin-left: auto;
	}
	button {
		background: var(--tint);
		color: var(--sy-accent);
		padding: 7px 10px;
		border-radius: 8px;
		margin: 4px 0;
	}
</style>
