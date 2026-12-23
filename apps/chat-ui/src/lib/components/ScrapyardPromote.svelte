<!-- Scrapyard chat to project review, Apache-2.0. -->
<script lang="ts">
	import { onMount } from "svelte";
	import {
		projectNameSchema,
		projectReadme,
		type ProjectCatalog,
		type PromoteChat,
		type WorkBoard,
	} from "@scrapyard/protocol";
	import { projectProviderLabel } from "@scrapyard/client/presentation";
	import type { ProjectTarget } from "./ProjectSources.svelte";
	import Branch from "~icons/lucide/git-branch";
	import Folder from "~icons/lucide/folder-git-2";
	import Close from "~icons/lucide/x";
	import Arrow from "~icons/lucide/arrow-right";
	import Quote from "~icons/lucide/quote";
	let {
		api,
		source,
		onclose,
		onjoined,
		onbind,
		addedRepo = "",
		onimport,
	}: {
		api: <T>(path: string, body?: object) => Promise<T>;
		source: {
			id: string;
			throughSeq: number;
			quotes: { seq: number; by: string; content: string }[];
			suggested: string;
		};
		onclose: () => void;
		onjoined: (
			session: string,
			name: string,
			objective: string,
			projectId: string
		) => Promise<void>;
		onbind: (session: string, repo: string, sha: string) => Promise<void>;
		addedRepo?: string;
		onimport: (target: ProjectTarget) => void;
	} = $props();
	let dialog: HTMLDialogElement;
	let board = $state<WorkBoard>();
	let repos = $state<ProjectCatalog["projects"]>([]);
	let onlyRepo = $state(false);
	let kind = $state<PromoteChat["target"]["kind"]>("project");
	let projectId = $state(""),
		repo = $state(""),
		slug = $state(""),
		name = $state("");
	let objective = $state(""),
		acceptance = $state(""),
		quote = $state(0);
	let busy = $state(false),
		error = $state("");
	let includeBrief = $state(false);
	let linked = $state<string[]>([]);
	let writable = $state<string[]>([]);
	let relatedOpen = $state(false);
	const root = "workspace/projects";
	const requestId = crypto.randomUUID();
	let projects = $derived(
		board?.projects.filter((p) => repos.some((r) => p.repoIds.includes(r.repoId))) ?? []
	);
	let project = $derived(projects.find((p) => p.id === projectId));
	let candidates = $derived(
		kind === "project" ? repos.filter((r) => project?.repoIds.includes(r.repoId)) : repos
	);
	let selected = $derived(candidates.find((r) => r.repoId === repo));
	let others = $derived(candidates.filter((r) => kind === "fresh" || r.repoId !== repo));
	let companions = $derived(
		others
			.filter((r) => linked.includes(r.repoId))
			.map((r) => ({
				repoId: r.repoId,
				sha: r.head!,
				referenceOnly: !writable.includes(r.repoId),
			}))
	);
	let validSlug = $derived(
		projectNameSchema.safeParse(slug).success && !repos.some((r) => r.repoId === slug)
	);
	const choices = [
		["project", "加入專案"],
		["repository", "已有儲存庫"],
		["fresh", "從零建立"],
	] as const;
	function choose(value: typeof kind) {
		kind = value;
		onlyRepo = false;
		includeBrief = false;
		linked = writable = [];
		relatedOpen = false;
		repo = candidates[0]?.repoId ?? "";
		error = "";
	}
	// Keep the reviewed pins when returning from a source import. A changed
	// existing HEAD must be reviewed again, not silently replaced by a scan.
	$effect(() => {
		const id = addedRepo;
		if (!id) return;
		let active = true;
		busy = true;
		void api<ProjectCatalog>(root)
			.then((catalog) => {
				if (!active) return;
				const row = catalog.projects.find((r) => r.repoId === id && r.head && !r.error);
				if (!row) throw Error("找不到剛加入的儲存庫，請重新開啟。");
				if (!repos.some((r) => r.repoId === id)) repos = [...repos, row];
				if (kind === "fresh") {
					if (!linked.includes(id) && linked.length < 19) linked = [...linked, id];
					else if (linked.length >= 19) error = "已達 20 庫上限。已加入來源，請調整本次選擇。";
					relatedOpen = true;
				} else if (kind === "repository") {
					repo = id;
				}
			})
			.catch((e) => {
				if (active) error = String(e);
			})
			.finally(() => {
				if (active) busy = false;
			});
		return () => {
			active = false;
		};
	});
	onMount(() => {
		dialog.showModal();
		objective = source.suggested;
		quote = source.quotes[0]?.seq ?? 0;
		void Promise.all([
			api<ProjectCatalog>(root),
			api<WorkBoard>(root + "/work", { action: "read" }),
		])
			.then(([catalog, work]) => {
				repos = catalog.projects.filter((r) => r.head && !r.error);
				board = work;
				projectId = projects[0]?.id ?? "";
				choose(projects.length ? "project" : repos.length ? "repository" : "fresh");
			})
			.catch((e) => (error = String(e)));
	});
	function insert(field: "objective" | "acceptance") {
		const excerpt = source.quotes.find((q) => q.seq === quote)?.content;
		if (!excerpt) return;
		const text = [field === "objective" ? objective : acceptance, excerpt]
			.filter(Boolean)
			.join("\n");
		if (field === "objective") objective = text;
		else acceptance = text;
	}
	let target = $derived.by((): PromoteChat["target"] | undefined => {
		if (kind === "fresh")
			return name.trim() && validSlug
				? {
						kind,
						name: name.trim(),
						repoId: slug,
						...(includeBrief ? { includeBrief: true as const } : {}),
					}
				: undefined;
		if (!selected?.head) return;
		const pin = { repoId: selected.repoId, sha: selected.head };
		if (kind === "project") return project ? { kind, projectId: project.id, ...pin } : undefined;
		return name.trim() ? { kind, name: name.trim(), ...pin } : undefined;
	});
	let valid = $derived(
		target &&
			objective.trim() &&
			acceptance.trim() &&
			objective.length <= 2000 &&
			acceptance.length <= 1200
	);
	async function save() {
		if (busy) return;
		busy = true;
		error = "";
		try {
			if (onlyRepo && selected?.head && kind === "repository") {
				await onbind(source.id, selected.repoId, selected.head);
				return;
			}
			if (!valid || !target) return;
			const request: PromoteChat = {
				action: "promote",
				id: requestId,
				sessionId: source.id,
				throughSeq: source.throughSeq,
				approved: true,
				objective: objective.trim(),
				acceptance: acceptance.trim(),
				...(companions.length ? { companions } : {}),
				target,
			};
			const result = await api<WorkBoard>(root + "/work", request);
			const item = result.items.find((i) => i.id === requestId);
			const group = result.projects.find((p) => p.id === item?.projectId);
			if (
				!group ||
				!item?.members.some((m) => m.sessionId === source.id && m.repoId === request.target.repoId)
			)
				throw Error("尚未確認工作歸屬，請重試。");
			await onjoined(source.id, group.name, item.objective, group.id);
		} catch (e) {
			error = String(e);
		} finally {
			busy = false;
		}
	}
</script>

<dialog
	data-sy-shell
	bind:this={dialog}
	aria-labelledby="promote-title"
	oncancel={(e) => {
		e.preventDefault();
		if (!busy) onclose();
	}}
>
	<div class="shell">
		<header>
			<h2 id="promote-title"><Folder />將對話轉為專案</h2>
			<button type="button" aria-label="關閉" disabled={busy} onclick={onclose}><Close /></button>
		</header>
		<div class="scroll">
			{#if board}
				<fieldset disabled={busy}>
					<div class="choices" role="group" aria-label="專案來源">
						{#each choices as [key, label]}
							<button
								type="button"
								aria-pressed={kind === key}
								disabled={(key === "project" && !projects.length) ||
									(key === "repository" && !repos.length)}
								onclick={() => choose(key)}>{label}</button
							>
						{/each}
					</div>
					<div class="targets" class:single={onlyRepo}>
						{#if kind === "project"}
							<label
								>加入現有專案<select
									value={projectId}
									onchange={(e) => {
										projectId = e.currentTarget.value;
										linked = writable = [];
										repo = candidates[0]?.repoId ?? "";
									}}
									>{#each projects as p}<option value={p.id}>{p.name}</option>{/each}</select
								></label
							>
						{:else if !onlyRepo}
							<label
								>新專案名稱<input
									bind:value={name}
									maxlength="60"
									placeholder="例如 讀書計時器"
								/></label
							>
						{/if}
						{#if kind === "fresh"}
							<label
								>儲存庫名稱<input
									bind:value={slug}
									maxlength="100"
									placeholder="reading-timer"
									spellcheck="false"
								/></label
							>
						{:else}
							<label
								>主儲存庫<select
									bind:value={repo}
									onchange={(e) => {
										linked = linked.filter((id) => id !== e.currentTarget.value);
										writable = writable.filter((id) => id !== e.currentTarget.value);
									}}
									>{#each candidates as r}<option value={r.repoId}
											>{r.repoId} · {projectProviderLabel(r)}</option
										>{/each}</select
								></label
							>
						{/if}
					</div>
					{#if kind === "fresh"}
						{#if slug && !validSlug}<p class="error">
								請使用未被占用的英文或數字名稱，可含底線、連字號及句點。
							</p>
						{:else}<p>
								在 Harness 主機建立 Git 儲存庫。預設只寫入庫名，之後可另行審核並匯出至 GitHub 或
								GitLab。
							</p>{/if}
					{:else if selected}
						<p>
							從本機 HEAD <code>{selected.head?.slice(0, 8)}</code> 建立獨立工作樹，未提交的修改不會帶入。
						</p>
					{/if}
					{#if kind === "repository"}
						<label class="simple"
							><input type="checkbox" bind:checked={onlyRepo} />僅連結儲存庫，不建立工作</label
						>
					{/if}
					{#if onlyRepo}
						<p>
							規劃時會帶入連結前的聊天節錄。若只想帶入指定內容，請取消勾選並填寫工作目標和驗收條件。
						</p>
					{:else}
						{#if kind !== "project" || others.length}
							<details class="related" bind:open={relatedOpen}>
								<summary><Branch />協作儲存庫 · 已選 {companions.length} / 19</summary>
								<p>原對話留在主儲存庫。其他庫預設僅供比對，可改成獨立規劃，逐庫核准。</p>
								{#each others as r (r.repoId)}
									<div class="repo">
										<label class="simple">
											<input
												type="checkbox"
												aria-label={"加入 " + r.repoId}
												bind:group={linked}
												value={r.repoId}
												disabled={companions.length >= 19 && !linked.includes(r.repoId)}
												onchange={(event) => {
													if (!event.currentTarget.checked)
														writable = writable.filter((id) => id !== r.repoId);
												}}
											/>
											<span
												>{r.repoId}<small>{projectProviderLabel(r)} · {r.head?.slice(0, 8)}</small
												></span
											>
										</label>
										{#if linked.includes(r.repoId)}
											<label class="simple"
												><input
													type="checkbox"
													aria-label={r.repoId + " 獨立規劃"}
													bind:group={writable}
													value={r.repoId}
												/>獨立規劃</label
											>
										{/if}
									</div>
								{/each}
								{#if kind !== "project"}
									<div class="actions">
										<button type="button" onclick={() => onimport("local")}>匯入本機資料夾</button>
										<button type="button" onclick={() => onimport("github")}>加入 GitHub</button>
										<button type="button" onclick={() => onimport("gitlab")}>加入 GitLab</button>
									</div>
								{/if}
							</details>
						{/if}
						<div class="divider"></div>
						<label
							>工作目標<textarea
								bind:value={objective}
								rows="2"
								maxlength="2000"
								placeholder="這次要完成什麼？"
							></textarea></label
						>
						{#if objective.length > 2000}<p class="error">
								工作目標超過 2,000 字，請精簡內容。
							</p>{/if}
						<label
							>驗收條件<textarea
								bind:value={acceptance}
								rows="2"
								maxlength="1200"
								placeholder="怎麼確認成果符合預期？"
							></textarea></label
						>
						{#if acceptance.length > 1200}<p class="error">
								驗收條件超過 1,200 字，請精簡內容。
							</p>{/if}
						{#if source.quotes.length}
							<details>
								<summary><Quote />從對話挑選內容</summary>
								<select aria-label="選擇訊息" bind:value={quote}
									>{#each source.quotes as q}<option value={q.seq}
											>{q.by} · {q.content.slice(0, 60)}</option
										>{/each}</select
								>
								<p class="extract">{source.quotes.find((q) => q.seq === quote)?.content}</p>
								<div class="actions">
									<button type="button" onclick={() => insert("objective")}>加入目標</button><button
										type="button"
										onclick={() => insert("acceptance")}>加入驗收條件</button
									>
								</div>
							</details>
						{/if}
						{#if kind === "fresh"}
							<label class="simple"
								><input type="checkbox" bind:checked={includeBrief} />將確認過的目標和驗收條件寫入
								README.md</label
							>
							{#if includeBrief}
								<pre aria-label="README.md 預覽">{projectReadme(slug, objective, acceptance)}</pre>
							{/if}
						{/if}
						<p>原對話與草稿會保留。規劃僅使用上面兩欄。確認後不會自動派工或發布。</p>
					{/if}
				</fieldset>
			{:else if !error}<p role="status">正在載入專案與儲存庫…</p>{/if}
		</div>
		{#if error}<p class="error" role="alert">{error}</p>{/if}
		<footer>
			<button type="button" disabled={busy} onclick={onclose}>取消</button>
			<button
				type="button"
				class="primary"
				disabled={busy || (onlyRepo ? !selected?.head : !valid)}
				onclick={() => save()}
				>{busy ? "連結中…" : onlyRepo ? "確認連結" : "確認轉為專案"}<Arrow /></button
			>
		</footer>
	</div>
</dialog>

<style>
	dialog {
		padding: 0;
		margin: auto;
		width: min(640px, calc(100vw - 24px));
		max-width: none;
		max-height: none;
		border-radius: 18px;
		background: var(--sy-canvas);
		color: var(--sy-text);
		border: 1px solid color-mix(in srgb, var(--sy-border) 55%, transparent);
		box-shadow: 0 20px 80px #0003;
		font-size: 14px;
	}
	dialog::backdrop {
		background: #09161288;
	}
	.shell {
		display: flex;
		flex-direction: column;
		max-height: calc(100dvh - 32px);
		--line: color-mix(in srgb, var(--sy-border) 62%, transparent);
		--soft: color-mix(in srgb, var(--sy-accent) 9%, var(--sy-canvas));
		--pad: 22px;
	}
	header,
	footer,
	.actions,
	h2,
	button,
	summary {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	h2 {
		font-size: 18px;
		font-weight: 650;
		letter-spacing: 0.01em;
	}
	header {
		padding: 16px var(--pad) 8px;
		justify-content: space-between;
	}
	.scroll {
		overflow: auto;
		overscroll-behavior: contain;
		padding: 8px var(--pad) 18px;
	}
	fieldset {
		border: none;
		margin: 0;
		padding: 0;
		min-width: 0;
		display: grid;
		gap: 12px;
		grid-template-columns: minmax(0, 1fr);
	}
	label {
		display: grid;
		gap: 6px;
		min-width: 0;
		font-weight: 550;
	}
	.targets,
	.choices {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 12px;
	}
	.choices {
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
		background: var(--soft);
		padding: 4px;
		border-radius: 11px;
		margin-bottom: 3px;
	}
	button,
	summary {
		justify-content: center;
		font-weight: 550;
		min-height: 35px;
		padding: 6px 10px;
		border-radius: 8px;
		cursor: pointer;
		line-height: 1.4;
	}
	button:disabled {
		opacity: 0.48;
		cursor: default;
	}
	.choices button {
		padding: 6px 2px;
		font-size: 13px;
	}
	.choices button[aria-pressed="true"] {
		background: var(--sy-canvas);
		color: var(--sy-accent);
		box-shadow: 0 1px 4px #0002;
	}
	select,
	input,
	textarea {
		font: inherit;
		font-weight: 400;
		padding: 8px 10px;
		border-radius: 9px;
		border: 1px solid var(--line);
		color: inherit;
		background: var(--sy-canvas);
		width: 100%;
		min-width: 0;
	}
	textarea {
		resize: vertical;
		line-height: 1.55;
	}
	p {
		color: var(--sy-muted);
		font-size: 13px;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	p.error {
		color: var(--sy-error);
	}
	.shell > p {
		padding: 6px var(--pad);
	}
	.divider,
	footer {
		border-top: 1px solid var(--line);
	}
	footer {
		justify-content: flex-end;
		padding: 14px var(--pad);
		flex-wrap: wrap;
	}
	.single {
		grid-template-columns: 1fr;
	}
	.simple {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.simple input {
		flex: none;
		width: 16px;
		height: 16px;
		accent-color: var(--sy-accent);
	}
	.related {
		min-width: 0;
	}
	.related .actions {
		flex-wrap: wrap;
		margin-block: 8px;
	}
	.repo {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		border-bottom: 1px solid var(--line);
		padding-block: 8px;
		overflow-wrap: anywhere;
	}
	.repo small {
		display: block;
		color: var(--sy-muted);
		font-size: 0.8rem;
	}
	pre {
		background: var(--soft);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 13px;
		padding: 12px;
		max-height: 160px;
		overflow: auto;
	}
	.primary {
		background: var(--sy-accent);
		color: var(--sy-canvas);
		padding: 9px 14px;
	}
	button:hover:enabled,
	summary:hover {
		background: var(--soft);
		color: var(--sy-accent);
	}
	.primary:hover:enabled {
		background: var(--sy-accent);
		color: var(--sy-canvas);
		filter: brightness(0.9);
	}
	summary {
		width: fit-content;
		font-size: 13px;
		color: var(--sy-accent);
		padding: 0;
	}
	.extract {
		white-space: pre-wrap;
		max-height: 110px;
		overflow: auto;
		margin: 8px 0;
	}
	.actions button {
		border: 1px solid var(--line);
		font-size: 13px;
	}
	dialog :global(svg) {
		flex-shrink: 0;
		width: 17px;
		height: 17px;
	}
	@media (max-width: 520px) {
		.shell {
			--pad: 14px;
		}
		.targets {
			grid-template-columns: 1fr;
			gap: 9px;
		}
		fieldset {
			gap: 10px;
		}
		footer {
			gap: 4px;
			padding-block: 10px;
		}
		footer button {
			font-size: 13px;
			padding-inline: 6px;
		}
		.primary {
			padding-inline: 9px;
		}
		input,
		select,
		textarea {
			font-size: 16px;
		}
		header {
			padding-top: 10px;
		}
	}
</style>
