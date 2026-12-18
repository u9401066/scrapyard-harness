<!-- Scrapyard Agent Builder • Apache-2.0 -->
<script lang="ts">
	import { onMount, tick } from "svelte";
	import {
		activationLabel,
		activationLabels,
		compareRecipe,
		recipeLabels,
	} from "@scrapyard/client/presentation";
	import {
		discoveryPlugins,
		type ActivationRule,
		type RecipeSpec,
		type RecipeBook,
		type RecipeRequest,
		recipeBookSchema,
	} from "@scrapyard/protocol";
	import { kinds } from "./pluginKinds";
	import Save from "~icons/lucide/bookmark-plus";
	import Trash from "~icons/lucide/trash-2";
	import Stack from "~icons/lucide/blocks";
	import Rotate from "~icons/lucide/rotate-ccw";
	import Change from "~icons/lucide/git-compare-arrows";
	import Arrow from "~icons/lucide/arrow-right";
	import Box from "~icons/lucide/box";
	import Check from "~icons/lucide/check";
	let {
		sessionId,
		project,
		api,
		lock,
		openMap,
	}: {
		sessionId: string;
		project: string;
		api: <T>(path: string, body?: object) => Promise<T>;
		lock: (value: boolean) => void;
		openMap: () => void;
	} = $props();
	let book = $state<RecipeBook>(),
		draft = $state<RecipeSpec>(),
		chosen = $state(""),
		role = $state("coder"),
		title = $state("");
	let busy = $state(false),
		notice = $state(""),
		error = $state(false),
		pending = $state<"apply" | "delete">();
	let dialog: HTMLDialogElement;
	let alive = false;
	const selected = $derived(book?.items.find((i) => i.id === chosen));
	const outdated = $derived(!!selected && selected.catalog !== book?.catalog);
	const source = $derived(selected?.spec ?? book?.current);
	const dirty = $derived(
		!!draft &&
			!!source &&
			(JSON.stringify(draft.conditions ?? []) !== JSON.stringify(source.conditions ?? []) ||
				draft.strategy !== source.strategy ||
				draft.minimal !== source.minimal ||
				draft.editor !== source.editor ||
				draft.profile !== source.profile ||
				[...draft.disabled].sort().join() !== [...source.disabled].sort().join())
	);
	const diff = $derived(book && draft && !outdated ? compareRecipe(book, draft) : undefined);
	const active = $derived(diff?.roles.find((r) => r.name === role) ?? diff?.roles[0]);
	const duplicate = $derived(
		book?.items.some((r) => r.title.toLowerCase() === title.trim().toLowerCase())
	);
	function choose(value: string) {
		chosen = value;
		const spec = book?.items.find((r) => r.id === value)?.spec ?? book?.current;
		draft = spec ? { ...spec, disabled: [...spec.disabled] } : undefined;
		title = notice = "";
	}
	async function sync(request: RecipeRequest) {
		if (busy) return;
		busy = true;
		error = false;
		notice = "";
		lock(true);
		try {
			const response = recipeBookSchema.parse(await api("workspace/recipes", request));
			if (!alive) return;
			if (response.sessionId !== sessionId) throw Error("scope");
			const saved =
				request.action === "save"
					? response.items.find((i) => i.title === request.title.normalize("NFC"))
					: undefined;
			if (request.action === "save" && !saved) throw Error("save");
			if (
				request.action === "apply" &&
				(!selected || compareRecipe(response, selected.spec).changes.length)
			)
				throw Error("apply");
			if (request.action === "delete" && response.items.some((i) => i.id === request.id))
				throw Error("delete");
			book = response;
			choose(saved?.id ?? (request.action === "apply" ? request.id : ""));
			notice =
				request.action === "save"
					? "已存為專案配方，尚未套用。"
					: request.action === "apply"
						? "已套用至目前對話。"
						: request.action === "delete"
							? "已刪除配方，對話設定維持不變。"
							: "";
		} catch {
			error = true;
			notice =
				request.action === "list"
					? "無法讀取配方，請選擇進行中的專案對話。"
					: "無法確認變更，設定可能已更新。請重新讀取後再試。";
		} finally {
			busy = false;
			if (alive) lock(false);
		}
	}
	function reload() {
		return sync({ action: "list", sessionId });
	}
	onMount(() => {
		alive = true;
		void reload();
		return () => {
			alive = false;
		};
	});
	function toggle(name: string) {
		if (!draft) return;
		draft.disabled = draft.disabled.includes(name)
			? draft.disabled.filter((n) => n !== name)
			: [...draft.disabled, name];
		notice = "";
	}
	let editing = $state("");
	const plugin = $derived(
		book?.controls.find((c) => c.name === editing)?.name ?? book?.controls[0]?.name ?? ""
	);
	const condition = $derived(draft?.conditions?.find((r) => r.plugin === plugin));
	function setRule(
		fields: Partial<Pick<ActivationRule, "role" | "intent">> & { includeReads?: boolean }
	) {
		if (!draft || !plugin) return;
		const next: ActivationRule = {
			plugin,
			role: condition?.role ?? "any",
			intent: condition?.intent ?? "any",
			...(fields.role ? { role: fields.role } : {}),
			...(fields.intent ? { intent: fields.intent } : {}),
		};
		if ((fields.includeReads ?? condition?.includeReads) && next.intent !== "any")
			next.includeReads = true;
		const list = (draft.conditions ?? []).filter((r) => r.plugin !== plugin);
		if (next.role !== "any" || next.intent !== "any") list.push(next);
		draft.conditions = list.sort((a, b) => a.plugin.localeCompare(b.plugin));
		notice = "";
	}
	function save() {
		if (!draft || !book || !title.trim() || duplicate || outdated || error || busy) return;
		void sync({
			action: "save",
			sessionId,
			title: title.trim(),
			spec: $state.snapshot(draft),
			revision: book.revision,
		});
	}
	async function confirm(action: "apply" | "delete") {
		if (
			!book ||
			!selected ||
			busy ||
			error ||
			(action === "apply" && (dirty || outdated || !diff?.changes.length))
		)
			return;
		pending = action;
		await tick();
		dialog.showModal();
	}
	function commit() {
		const action = pending;
		dialog.close();
		pending = undefined;
		if (!action || !book || !selected) return;
		void sync({ action, id: selected.id, revision: book.revision, sessionId, approved: true });
	}
</script>

<div class="recipes">
	<header>
		<div>
			<h3>Agent 配方</h3>
			<p>同一專案共用配方。儲存後，確認套用才會改變對話。</p>
		</div>
		<button class="soft" disabled={busy} onclick={openMap}><Stack />查看組裝圖</button>
	</header>
	{#if error}<div role="alert">{notice}<button onclick={reload}>重新讀取配方</button></div>
	{:else if busy}<p role="status">同步配方中…</p>
	{:else if notice}<p class="ok" role="status"><Check />{notice}</p>{/if}
	{#if book && draft}
		<fieldset disabled={busy || error}>
			<div class="toolbar">
				<label
					>配方來源<select value={chosen} onchange={(e) => choose(e.currentTarget.value)}>
						<option value="">目前對話</option>
						{#each book.items as item}<option value={item.id}
								>{item.title}{item.catalog !== book.catalog ? " · 已過期" : ""}</option
							>{/each}
					</select></label
				>
				<span class="meta">{book.items.length} / 24</span>
				{#if dirty}<button class="sub" onclick={() => choose(chosen)}><Rotate />還原草稿</button
					>{/if}
				{#if selected}<button
						class="trash"
						aria-label="刪除配方"
						title="刪除配方"
						onclick={() => confirm("delete")}><Trash /></button
					>{/if}
			</div>
			{#if outdated}<p role="alert">
					外掛目錄已變更。這個配方已過期，請從目前對話重新建立。
				</p>{:else}
				<div class="columns">
					<div class="compose">
						<h4>
							外掛工具 <small
								>啟用 {book.controls.length - draft.disabled.length} / {book.controls.length}</small
							>
						</h4>
						<div class="switches">
							{#each book.controls as control}
								{@const info = kinds.get(control.name)}
								{@const Icon = info?.icon ?? Box}
								{@const on = !draft.disabled.includes(control.name)}
								<button
									class="plugin"
									role="switch"
									aria-label={info?.label ?? control.name}
									aria-checked={on}
									title={control.tools.join("、")}
									onclick={() => toggle(control.name)}
								>
									<span class="icon"><Icon /></span>
									<span class="name"
										>{info?.label ?? control.name}<small>{control.tools.length} 項工具</small></span
									>
									<span class="track"></span>
								</button>
							{/each}
						</div>
						{#if book.controls.length}
							<details class="rules">
								<summary>外掛啟動條件 <small>{draft.conditions?.length ?? 0} 條規則</small></summary
								>
								<p>兩個條件都符合，才保留路由為這個角色選中的工具。停用設定優先。</p>
								<div class="choices">
									<label
										>外掛<select
											aria-label="條件外掛"
											value={plugin}
											onchange={(e) => (editing = e.currentTarget.value)}
										>
											{#each book.controls as c}<option value={c.name}
													>{kinds.get(c.name)?.label ?? c.name}</option
												>{/each}
										</select></label
									>
									<label
										>啟動角色<select
											value={condition?.role ?? "any"}
											onchange={(e) =>
												setRule({ role: e.currentTarget.value as ActivationRule["role"] })}
										>
											{#each Object.entries(activationLabels.role) as [key, text]}<option
													value={key}>{text}</option
												>{/each}
										</select></label
									>
									<label
										>任務條件<select
											value={condition?.intent ?? "any"}
											onchange={(e) =>
												setRule({ intent: e.currentTarget.value as ActivationRule["intent"] })}
										>
											{#each Object.entries(activationLabels.intent) as [key, text]}<option
													value={key}>{text}</option
												>{/each}
										</select></label
									>
								</div>
								{#if discoveryPlugins.some((p) => p === plugin) && condition && condition.intent !== "any"}
									<label class="minimal"
										><input
											type="checkbox"
											checked={!!condition.includeReads}
											onchange={(e) => setRule({ includeReads: e.currentTarget.checked })}
										/>條件命中時，加入此角色可用的本機唯讀工具</label
									>
								{/if}
								{#if draft.disabled.includes(plugin)}<p>這個外掛已停用，條件暫不生效。</p>{/if}
								{#each draft.conditions ?? [] as rule}
									<div class="rule">
										<b>{kinds.get(rule.plugin)?.label ?? rule.plugin}</b><span
											>{activationLabel(rule)}</span
										>
										<button
											type="button"
											class="sub"
											aria-label={"移除條件 " + rule.plugin}
											onclick={() => {
												if (draft)
													draft.conditions = (draft.conditions ?? []).filter(
														(r) => r.plugin !== rule.plugin
													);
											}}>移除</button
										>
									</div>
								{/each}
								<p>
									例如限定終端機只在驗證角色執行測試時可用。套用後到組裝圖輸入任務，即可檢查結果。
								</p>
							</details>
						{/if}
						<h4>閱讀與編輯</h4>
						<div class="choices">
							<label
								>閱讀策略<select aria-label="配方閱讀策略" bind:value={draft.strategy}
									>{#each Object.entries(recipeLabels.strategy) as [value, label]}<option {value}
											>{label}</option
										>{/each}</select
								></label
							>
							<label
								>保留偏好<select bind:value={draft.profile}
									>{#each Object.entries(recipeLabels.profile) as [value, label]}<option {value}
											>{label}</option
										>{/each}</select
								></label
							>
							<label
								>編輯格式<select bind:value={draft.editor}
									>{#each Object.entries(recipeLabels.editor) as [value, label]}<option {value}
											>{label}</option
										>{/each}</select
								></label
							>
						</div>
						<label class="minimal"
							><input
								type="checkbox"
								bind:checked={draft.minimal}
							/>精簡工具，僅保留搜尋、讀檔、列目錄、套用修補的權限交集</label
						>
						<form
							onsubmit={(e) => {
								e.preventDefault();
								save();
							}}
						>
							<label
								>另存為新配方<input
									type="text"
									aria-label="新配方名稱"
									placeholder="例如，精簡修補"
									maxlength="48"
									bind:value={title}
								/></label
							>
							<button
								class="soft"
								type="submit"
								disabled={!title.trim() ||
									duplicate ||
									book.items.length >= 24 ||
									!/^[\p{L}\p{N} _.-]+$/u.test(title)}><Save />儲存配方</button
							>
						</form>
						<p>
							{duplicate
								? "名稱已使用，請換一個名稱。"
								: book.items.length >= 24
									? "專案已達 24 份上限，請先移除不再使用的配方。"
									: "限中英文字、數字、空格、底線、連字號與句點。請勿輸入機密資料。"}
						</p>
					</div>
					<aside>
						<h4><Change />套用前比較</h4>
						<div class="pair">
							<span>目前對話</span><Arrow /><b>{dirty || !selected ? "編輯中" : selected.title}</b>
						</div>
						<label
							>檢視角色<select
								aria-label="比較角色"
								value={active?.name}
								onchange={(e) => (role = e.currentTarget.value)}
								>{#each diff?.roles ?? [] as r}<option value={r.name}>{r.name}</option
									>{/each}</select
							></label
						>
						{#if active}
							<div class="number">
								<strong>{active.before} → {active.after}</strong><span>可用工具</span>
							</div>
							{#each active.removed as t}<code class="removed">− {t}</code>{/each}
							{#each active.added as t}<code>+ {t}</code>{/each}
							{#if !active.added.length && !active.removed.length}<p>
									角色的工具權限維持不變。實際選用仍受啟動條件限制。
								</p>{/if}
						{/if}
						<div class="changes">
							<b>設定差異 · {diff?.changes.length ?? 0}</b>
							{#each diff?.changes ?? [] as line}<p>{line}</p>{/each}
						</div>
						<button
							class="apply"
							disabled={!selected || dirty || !diff?.changes.length}
							onclick={() => confirm("apply")}>套用至對話<Arrow /></button
						>
						<p>
							{dirty ? "先另存配方，再確認套用。" : "只影響這個對話。必要檢查與核准規則維持不變。"}
						</p>
					</aside>
				</div>
			{/if}
		</fieldset>
	{/if}
</div>
<dialog
	bind:this={dialog}
	aria-labelledby="recipe-confirmation"
	onclose={() => (pending = undefined)}
>
	{#if pending && selected}
		<h3 id="recipe-confirmation">
			{pending === "delete" ? "刪除專案配方" : "套用配方"}「{selected.title}」？
		</h3>
		<p>{project} · {sessionId.slice(0, 8)}</p>
		{#if pending === "apply"}
			<ul>
				{#each diff?.changes ?? [] as line}<li>{line}</li>{/each}
			</ul>
			<p>
				工具撤銷立即生效。新增權限仍受角色及原有核准限制，工具組與編輯偏好在下次啟動角色時更新。
			</p>
		{:else}<p>本專案所有使用者將無法再選取這份配方。既有對話設定維持不變。</p>{/if}
		<div class="buttons">
			<button onclick={() => dialog.close()}>取消</button><button class="apply" onclick={commit}
				>{pending === "apply" ? "確認套用" : "確認刪除"}</button
			>
		</div>
	{/if}
</dialog>

<style>
	.recipes {
		container-type: inline-size;
	}
	fieldset {
		min-width: 0;
	}
	header,
	h4,
	.toolbar,
	.pair,
	.number,
	form,
	.buttons,
	.ok,
	.minimal,
	[role="alert"] {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	header,
	.number,
	.pair {
		justify-content: space-between;
	}
	h3 {
		font-size: 21px;
		font-weight: 700;
		line-height: 1.4;
	}
	h4 {
		font-weight: 650;
		font-size: 15px;
		margin-bottom: 12px;
	}
	p,
	small,
	.meta {
		display: block;
		color: var(--sy-muted);
		font-size: 12px;
		line-height: 1.55;
	}
	p {
		margin: 4px 0 0;
	}
	small {
		font-weight: 400;
	}
	.toolbar {
		margin: 18px 0 20px;
		padding: 12px 16px;
		border-radius: 12px;
		background: var(--soft);
		flex-wrap: wrap;
	}
	label {
		display: grid;
		gap: 6px;
		font-size: 13px;
		color: var(--sy-muted);
		min-width: 0;
	}
	.toolbar label {
		display: flex;
		align-items: center;
		gap: 12px;
		flex: 1;
		white-space: nowrap;
		max-width: 460px;
	}
	select,
	input[type="text"] {
		height: 38px;
		border: 1px solid var(--sy-border);
		color: var(--sy-text);
		border-radius: 8px;
		padding: 6px 10px;
		background: var(--sy-canvas);
		width: 100%;
		min-width: 0;
		font-size: 14px;
	}
	.toolbar .trash {
		margin-left: auto;
		color: var(--sy-error);
	}
	.columns {
		display: grid;
		grid-template-columns: minmax(0, 1.8fr) minmax(255px, 1fr);
		gap: 24px;
		align-items: start;
	}
	.switches,
	.choices {
		display: grid;
		gap: 10px;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		margin-bottom: 22px;
	}
	.choices {
		grid-template-columns: repeat(3, minmax(0, 1fr));
		margin-bottom: 14px;
	}
	.rules {
		border-block: 1px solid var(--line);
		margin-bottom: 18px;
		padding: 12px 0;
	}
	.rules summary {
		cursor: pointer;
		font-weight: 650;
		color: var(--sy-accent);
	}
	.rules summary small {
		display: inline;
		margin-left: 6px;
	}
	.rules .choices {
		margin: 12px 0;
		gap: 8px;
	}
	.rules .choices select {
		width: 100%;
		min-width: 0;
	}
	.rule {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		background: var(--soft);
		padding: 6px 10px;
		border-radius: 8px;
		font-size: 13px;
		margin: 6px 0;
	}
	.rule button {
		margin-left: auto;
	}
	@media (max-width: 640px) {
		.rules .choices {
			grid-template-columns: 1fr;
		}
	}
	.recipes button.plugin {
		padding: 13px 12px;
		border-radius: 11px;
		background: var(--sy-canvas);
		border: 1px solid var(--line);
		gap: 10px;
		white-space: normal;
		text-align: left;
		justify-content: flex-start;
	}
	.plugin .icon {
		background: var(--soft);
		color: var(--sy-muted);
		border-radius: 8px;
		width: 34px;
		height: 34px;
		display: grid;
		place-items: center;
		flex: none;
	}
	.plugin[aria-checked="true"] .icon,
	.recipes .soft,
	.ok {
		background: var(--highlight);
		color: var(--sy-accent);
	}
	.plugin:hover {
		outline: 1px solid var(--sy-accent);
	}
	.track {
		width: 31px;
		flex: none;
		height: 18px;
		background: var(--sy-border);
		border-radius: 12px;
		margin-left: auto;
		padding: 3px;
	}
	.track:before {
		content: "";
		display: block;
		width: 12px;
		height: 12px;
		border-radius: 50%;
		background: var(--sy-canvas);
	}
	[aria-checked="true"] .track {
		background: var(--sy-accent);
	}
	[aria-checked="true"] .track:before {
		margin-left: 13px;
	}
	.minimal {
		line-height: 1.6;
		cursor: pointer;
	}
	.minimal input {
		accent-color: var(--sy-accent);
		width: 16px;
		height: 16px;
		flex: none;
	}
	form {
		border-top: 1px solid var(--line);
		padding-top: 17px;
		margin-top: 20px;
		align-items: end;
	}
	form label {
		flex: 1;
	}
	.recipes form button {
		min-height: 38px;
	}
	aside {
		border-radius: 14px;
		background: var(--soft);
		border: 1px solid var(--line);
		padding: 18px;
		min-width: 0;
	}
	.pair {
		margin: 10px 0 16px;
		justify-content: flex-start;
		flex-wrap: wrap;
		color: var(--sy-muted);
		font-size: 13px;
	}
	b {
		color: var(--sy-text);
		font-weight: 620;
	}
	.number {
		align-items: baseline;
		margin: 12px 0 5px;
		justify-content: flex-start;
		color: var(--sy-muted);
		font-size: 12px;
	}
	strong {
		font-size: 27px;
		color: var(--sy-accent);
		font-variant-numeric: tabular-nums;
	}
	code {
		display: block;
		font-size: 12px;
		line-height: 1.65;
		color: var(--sy-success);
	}
	.removed {
		color: var(--sy-error);
	}
	.changes {
		border-top: 1px solid var(--line);
		margin: 15px 0;
		padding-top: 12px;
		font-size: 13px;
	}
	.apply {
		background: var(--sy-accent);
		color: var(--sy-canvas);
	}
	aside .apply {
		width: 100%;
		margin: 4px 0 7px;
	}
	.ok,
	[role="alert"] {
		padding: 8px 12px;
		border-radius: 10px;
		margin-top: 12px;
		font-size: 13px;
	}
	[role="alert"] {
		color: var(--sy-error);
		background: var(--soft);
	}
	dialog {
		background: var(--sy-canvas);
		color: var(--sy-text);
		padding: 22px;
		max-width: min(430px, 93vw);
		border-radius: 14px;
		overflow-wrap: anywhere;
	}
	dialog::backdrop {
		background: #10232066;
		backdrop-filter: blur(2px);
	}
	dialog h3 {
		font-size: 17px;
	}
	ul {
		margin: 16px 0;
		padding: 12px;
		background: var(--soft);
		border-radius: 10px;
		font-size: 13px;
	}
	.buttons {
		justify-content: flex-end;
		margin-top: 20px;
	}
	@container (max-width:770px) {
		.columns {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@container (max-width:530px) {
		.switches,
		.choices {
			grid-template-columns: minmax(0, 1fr);
			gap: 7px;
		}
		.recipes button.plugin {
			padding: 8px 11px;
		}
		.toolbar {
			padding: 10px;
			gap: 6px;
		}
		.toolbar label {
			flex-basis: 100%;
		}
		header {
			align-items: flex-start;
			flex-wrap: wrap;
		}
		select,
		input[type="text"] {
			font-size: 16px;
		}
		.name small {
			display: inline;
			margin-left: 8px;
		}
		.recipes button.plugin {
			font-size: 13px;
		}
		.columns {
			gap: 13px;
		}
	}
</style>
