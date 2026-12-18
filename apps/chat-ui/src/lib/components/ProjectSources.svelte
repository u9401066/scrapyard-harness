<!-- Scrapyard project sources and snapshot publication, Apache-2.0. -->
<script lang="ts">
	import {
		githubProjectSchema,
		portableProjectPath,
		projectLimits,
		projectNameSchema,
		type ProjectAccount,
		type ProjectChallenge,
		type ProjectPreview,
		type ProjectSourceRequest,
		type ProjectStatus,
		type WorkspaceSession,
	} from "@scrapyard/protocol";
	import Github from "~icons/bi/github";
	import Folder from "~icons/lucide/folder-open";
	import Flask from "~icons/lucide/flask-conical";
	import Lock from "~icons/lucide/lock-keyhole";
	import Globe from "~icons/lucide/globe";
	import Arrow from "~icons/lucide/arrow-right";
	import Check from "~icons/lucide/check";
	import { tick } from "svelte";

	let {
		api,
		run,
		added,
		sessions,
		project,
		connection = $bindable(),
		account = $bindable(),
	}: {
		api: <T>(path: string, body?: object) => Promise<T>;
		run: (label: string, work: () => Promise<void>) => Promise<void>;
		added: (id: string) => Promise<void>;
		sessions: WorkspaceSession[];
		project: ProjectStatus | undefined;
		connection: ProjectChallenge | undefined;
		account: ProjectAccount | undefined;
	} = $props();
	const choices = [
		{ id: "demo", icon: Flask, label: "測試專案" },
		{ id: "local", icon: Folder, label: "本機資料夾" },
		{ id: "github", icon: Github, label: "GitHub" },
	] as const;
	const send = <T,>(req: ProjectSourceRequest) => api<T>("workspace/projects/source", req);
	let mode = $state<"demo" | "local" | "github">("demo");
	let local = $state("temperature-lab"),
		source = $state(""),
		page = $state(1);
	let remote = $derived(
		source
			.trim()
			.replace(/^https:\/\/github\.com\//i, "")
			.replace(/\/$/, "")
			.replace(/\.git$/, "")
	);
	let folder = $derived(local || remote.split("/")[1] || "");
	let valid = $derived(projectNameSchema.safeParse(folder).success);
	let validSource = $derived(githubProjectSchema.safeParse(remote).success);
	let picker = $state<HTMLInputElement>();
	let candidates = $state.raw<{ path: string; file: File }[]>([]),
		skipped = $state(0),
		progress = $state("");
	let excluded = $state<string[]>([]);
	let files = $derived.by(() => {
		const blocked = new Set(excluded);
		return candidates.filter((item) => !blocked.has(item.path));
	});
	let total = $derived(files.reduce((acc, item) => acc + item.file.size, 0));
	let overflow = $derived(total > projectLimits.bytes || files.length > projectLimits.files);
	let search = $state(""),
		visibility = $state<"private" | "public">("private");
	let name = $state(""),
		sessionId = $state(""),
		sha = $state("");
	let checkpoints = $state<{ sha: string; label: string }[]>([]);
	let preview = $state<ProjectPreview>(),
		confirm = $state(""),
		receipt = $state<{ url: string; sha: string; visibility: string }>();
	let download = $derived(name || project?.repoId.split("/").at(-1) || "");
	let heading = $state<HTMLElement>();
	let active = $derived(
		sessions.filter((s) => s.repoId === project?.repoId && s.workflowMode === "ACT")
	);
	function pick(next: typeof mode) {
		mode = next;
		source = "";
		local = next === "demo" ? "temperature-lab" : "";
		candidates = [];
		excluded = [];
		skipped = 0;
	}
	function select(filesList: FileList | null) {
		let input = Array.from(filesList ?? []);
		let top = input[0]?.webkitRelativePath.split("/")[0] ?? "";
		local = projectNameSchema.safeParse(top).success ? top : "";
		excluded = [];
		candidates = input.flatMap((file) => {
			const path = file.webkitRelativePath.slice(top.length + 1);
			return top &&
				file.webkitRelativePath.startsWith(top + "/") &&
				portableProjectPath(path) &&
				file.size <= projectLimits.batch
				? [{ path, file }]
				: [];
		});
		skipped = input.length - files.length;
	}
	async function upload() {
		const { proof } = await send<{ proof: string }>({
			action: "begin",
			name: folder,
			count: files.length,
			bytes: total,
			approved: true,
		});
		try {
			let batch: { path: string; data: string }[] = [],
				size = 0;
			async function flush() {
				const { received } = await send<{ received: number }>({
					action: "batch",
					proof,
					files: batch,
				});
				progress = received + " / " + files.length + " 個檔案";
				batch = [];
				size = 0;
			}
			for (const { path, file } of files) {
				if (size + file.size > projectLimits.batch || batch.length === 100) await flush();
				const data = new Uint8Array(await file.arrayBuffer());
				let raw = "";
				for (let i = 0; i < data.length; i += 8192)
					raw += String.fromCharCode(...data.subarray(i, i + 8192));
				batch.push({ path, data: btoa(raw) });
				size += file.size;
			}
			if (batch.length) await flush();
			return await send<{ repoId: string }>({ action: "finish", proof });
		} catch (e) {
			await send({ action: "cancel", proof });
			throw e;
		} finally {
			progress = "";
		}
	}
	function create() {
		void run("正在建立專案", async () => {
			const result =
				mode === "local"
					? await upload()
					: await send<{ repoId: string }>(
							mode === "demo"
								? { action: "demo", approved: true, name: folder }
								: {
										action: "clone",
										approved: true,
										name: folder,
										source: remote,
										...(account && connection ? { proof: connection.proof } : {}),
									}
						);
			await added(result.repoId);
		});
	}
	function connect() {
		void run("正在要求核准", async () => {
			connection = await send<ProjectChallenge>({ action: "connect", approved: true });
		});
	}
	function list(n: number) {
		void run("正在讀取 GitHub", async () => {
			if (!connection) return;
			account = await send<ProjectAccount>({ action: "repos", proof: connection.proof, page: n });
			page = n;
			search = "";
		});
	}
	function disconnect() {
		void run("正在中斷連線", async () => {
			if (preview) await send({ action: "cancel", proof: preview.proof });
			if (connection) await send({ action: "cancel", proof: connection.proof });
			connection = undefined;
			account = undefined;
			preview = undefined;
			confirm = "";
			source = "";
			search = "";
		});
	}
	function versions(id: string) {
		sessionId = id;
		sha = "";
		checkpoints = [];
		if (id)
			void run("正在讀取版本", async () => {
				checkpoints = (await api<typeof checkpoints>("sessions/" + id + "/checkpoints")).reverse();
				sha = checkpoints[0]?.sha ?? "";
			});
	}
	function prepare() {
		void run("正在檢查快照", async () => {
			if (!project?.head || !connection) return;
			preview = await send<ProjectPreview>({
				action: "preview",
				repoId: project.repoId,
				sha: sessionId ? sha : project.head,
				...(sessionId ? { sessionId } : {}),
				proof: connection.proof,
				name: download,
				visibility,
			});
			confirm = "";
			await tick();
			heading?.scrollIntoView({ block: "nearest" });
		});
	}
	function cancel() {
		void run("正在取消預覽", async () => {
			if (preview) await send({ action: "cancel", proof: preview.proof });
			preview = undefined;
			confirm = "";
		});
	}
	function publish() {
		void run("正在建立 GitHub 儲存庫", async () => {
			if (!preview || confirm !== preview.destination) return;
			receipt = await send({
				action: "publish",
				proof: preview.proof,
				approved: true,
				confirm,
				visibility: preview.visibility,
			});
			preview = undefined;
			confirm = "";
		});
	}
</script>

{#snippet challenge(item: ProjectChallenge)}
	<div class="challenge">
		<strong>請在編輯器核對 <code>{item.code}</code></strong>
		<div class="bar">
			{#each ["vscode", "vscode-insiders"] as scheme}<a
					href={scheme + "://scrapyard.scrapyard-vscode-client/review-github?code=" + item.code}
					>{scheme === "vscode" ? "在 VS Code 核對" : "使用 Insiders"}</a
				>{/each}
		</div>
		<small>5 分鐘內有效。也可執行 Scrapyard: Review GitHub Project。</small>
	</div>
{/snippet}
{#snippet auth()}
	{#if account}
		<div class="bar">
			<Github /><strong>{account.owner}</strong><small>讀取授權 15 分鐘</small><button
				class="quiet"
				onclick={disconnect}>中斷連線</button
			>
		</div>
	{:else if connection}
		{@render challenge(connection)}
		<div class="bar">
			<button class="primary" onclick={() => list(1)}>已核准，載入儲存庫</button><button
				onclick={disconnect}>取消連線</button
			>
		</div>
	{:else}
		<div class="bar">
			<button onclick={connect}><Github />連線 GitHub</button><small
				>經 VS Code 核准後，使用主機的 GitHub CLI 帳號。</small
			>
		</div>
	{/if}
{/snippet}
<section class="sources">
	{#if project}
		<h3 bind:this={heading}><Github />匯出至 GitHub</h3>
		<p>{project.repoId} · 只建立新儲存庫，不修改來源或同步之後的變更。</p>
		{#if receipt}
			<div class="challenge">
				<strong><Check />已發布 · {receipt.visibility === "private" ? "私人" : "公開"}</strong><a
					href={receipt.url}
					target="_blank"
					rel="noopener noreferrer">{receipt.url}</a
				><code>{receipt.sha.slice(0, 12)}</code>
			</div>
		{:else if preview}
			<div class="summary" class:warn={preview.visibility === "public"}>
				<strong
					>{preview.visibility === "private" ? "私人儲存庫" : "公開儲存庫，任何人都能讀取"} · {preview.destination}</strong
				>
				<div>
					來源 {preview.sha.slice(0, 12)} · {preview.paths.length} 個檔案 · {Math.ceil(
						preview.bytes / 1024
					)} KiB · 排除 {preview.excluded} 項
				</div>
				<details>
					<summary>核對將發布的檔案</summary>
					<ul>
						{#each preview.paths as path}<li>{path}</li>{/each}
					</ul>
				</details>
			</div>
			<p>請自行核對檔案內容與授權。掃描無法辨認所有機密。只推送這份快照，不含舊歷史。</p>
			{@render challenge(preview)}
			<label
				>輸入 {preview.destination} 確認<input
					autocomplete="off"
					bind:value={confirm}
					placeholder={preview.destination}
				/></label
			>
			<div class="bar">
				<button onclick={cancel}>取消預覽</button><button
					class="primary"
					class:public={preview.visibility === "public"}
					disabled={confirm !== preview.destination}
					onclick={publish}
					>{preview.visibility === "private" ? "確認私人發布" : "確認公開發布"}</button
				>
			</div>
		{:else}
			{@render auth()}
			<label
				>匯出來源<select value={sessionId} onchange={(e) => versions(e.currentTarget.value)}>
					<option value="">專案 HEAD · {project.head?.slice(0, 8)}</option>
					{#each active as s}<option value={s.id}>ACT 對話 · {s.title || s.id.slice(0, 8)}</option
						>{/each}</select
				></label
			>
			{#if sessionId}
				{#if checkpoints.length}<label
						>Checkpoint<select bind:value={sha}
							>{#each checkpoints as cp}<option value={cp.sha}
									>{cp.sha.slice(0, 8)} · {cp.label}</option
								>{/each}</select
						></label
					>
				{:else}<p>這個對話還沒有可匯出的 checkpoint。</p>{/if}
			{:else}<small
					>不含未提交修改或對話工作樹。若要帶走 Agent 的成果，請選 ACT 對話的 checkpoint。</small
				>{/if}
			<label>新儲存庫名稱<input bind:value={name} placeholder={download} /></label>
			<div class="bar">
				<button aria-pressed={visibility === "private"} onclick={() => (visibility = "private")}
					><Lock />私人</button
				>
				<button aria-pressed={visibility === "public"} onclick={() => (visibility = "public")}
					><Globe />公開</button
				>
				<button
					class="primary"
					disabled={!account ||
						!projectNameSchema.safeParse(download).success ||
						(!!sessionId && !sha)}
					onclick={prepare}>預覽匯出 <Arrow /></button
				>
			</div>
		{/if}
	{:else}
		<div class="choices">
			{#each choices as option}<button
					aria-pressed={mode === option.id}
					onclick={() => pick(option.id)}><option.icon />{option.label}</button
				>{/each}
		</div>
		{#if mode === "demo"}
			<div class="sample">
				<Flask />
				<div>
					<h3>溫度換算練習</h3>
					<p>用不需下載依賴的 Node.js 小專案，試跑兩個測試，再請 Agent 加入反向換算。</p>
				</div>
			</div>
			<div class="meta"><code>node --test</code><span>5 個檔案</span><span>main 分支</span></div>
		{:else if mode === "local"}
			<h3>從這台裝置匯入</h3>
			<p>建立獨立副本，不改寫或同步原資料夾。上傳前請展開清單，取消勾選私有檔案。</p>
			<input
				bind:this={picker}
				hidden
				aria-label="選擇本機資料夾"
				type="file"
				webkitdirectory
				multiple
				onchange={(e) => select(e.currentTarget.files)}
			/>
			<div class="bar">
				<button onclick={() => picker?.click()}><Folder />選擇資料夾</button
				>{#if candidates.length || skipped}<span>{candidates.length + skipped} 個檔案</span>{/if}
			</div>
			<small
				>不套用
				.gitignore，請檢查清單。略過隱藏檔（保留部分專案規則）、常見機密、依賴、建置目錄與超過 512
				KiB 的單檔。最多 1,000 個檔案、16 MiB。</small
			>
			{#if candidates.length || skipped}
				<details>
					<summary
						>{files.length} 個檔案 · {Math.ceil(total / 1024)} KiB · 略過 {skipped +
							excluded.length} 項</summary
					>
					<ul>
						{#each candidates as entry}<li>
								<label class="file"
									><input
										type="checkbox"
										checked={!excluded.includes(entry.path)}
										onchange={(e) => {
											excluded = e.currentTarget.checked
												? excluded.filter((p) => p !== entry.path)
												: [...excluded, entry.path];
										}}
									/>{entry.path}</label
								>
							</li>{/each}
					</ul>
				</details>
				{#if overflow}<p class="warn">超出上限，請改選較小的資料夾。</p>{/if}
			{/if}
			{#if progress}<p role="status">{progress}</p>{/if}
		{:else}
			{@render auth()}
			{#if account}
				<input
					type="search"
					aria-label="篩選本頁專案"
					placeholder="篩選本頁專案"
					bind:value={search}
				/>
				<div class="results">
					{#each account.repos.filter((r) => r.source
							.toLowerCase()
							.includes(search.toLowerCase())) as r}
						<button
							aria-pressed={source === r.source}
							onclick={() => {
								source = r.source;
								local = "";
							}}>{r.source}<small>{r.private ? "私人" : "公開"}</small></button
						>
					{:else}<small>本頁沒有相符的專案。</small>{/each}
				</div>
				<div class="bar">
					<button disabled={page === 1} onclick={() => list(page - 1)}>上一頁</button><small
						>第 {page} 頁</small
					><button disabled={!account.more} onclick={() => list(page + 1)}>下一頁</button>
				</div>
			{/if}
			<label
				>GitHub 擁有者／專案<input
					placeholder="owner/repository"
					bind:value={source}
					autocomplete="off"
				/></label
			>
			{#if source && !validSource}<p class="warn">
					請填入 owner/repository 或 GitHub HTTPS 網址，勿輸入網址參數或密鑰。
				</p>{/if}
			<small>公開儲存庫可直接複製。私人專案需先連線。只取預設分支，不執行安裝腳本。</small>
		{/if}
		<label
			>本機名稱<input
				placeholder={mode === "github" ? folder : "my-project"}
				bind:value={local}
				autocomplete="off"
			/></label
		>
		{#if folder && !valid}<small class="warn">名稱須為單層，請用英數、連字號或底線。</small>{/if}
		<div class="bar">
			<button
				class="primary"
				disabled={!valid ||
					(mode === "github" && !validSource) ||
					(mode === "local" && (!files.length || overflow))}
				onclick={create}
				>{mode === "demo"
					? "建立測試專案"
					: mode === "local"
						? "確認匯入副本"
						: "確認複製專案"}<Arrow /></button
			><small>加入後，共用工作區的成員都能存取。</small>
		</div>
		{#if mode === "local"}
			<details>
				<summary>想要持續同步本機 Git？</summary>
				<p>
					若資料夾和 Harness 在同一台主機，請在原 Git 專案根目錄執行下方指令。執行前先設好
					SCRAPYARD_REPOSITORY_ROOT，並填入新的本機名稱。重新掃描後，按「同步上游」即可抓取原資料夾的新提交。
				</p>
				{#if valid}
					{@const linkCommand =
						'git clone --no-local --single-branch -- "$PWD" "$' +
						"{SCRAPYARD_REPOSITORY_ROOT:?請先設定專案根目錄}/" +
						folder +
						'"'}
					<code>{linkCommand}</code><button
						onclick={() => run("正在複製", () => navigator.clipboard.writeText(linkCommand))}
						>複製連結指令</button
					>
				{/if}
			</details>
		{/if}
		<details>
			<summary>連結伺服器上的資料夾與手動操作</summary>
			<p>
				把可信任的 Git 專案放在 Harness 主機的 SCRAPYARD_REPOSITORY_ROOT 內，確認已有初始
				commit，再按「重新掃描」。主機會直接使用該儲存庫，對話仍在隔離工作樹執行。
			</p>
			{#if mode === "github" && valid && validSource}
				{@const cmd =
					"git clone -- https://github.com/" +
					remote +
					'.git "$' +
					"{SCRAPYARD_REPOSITORY_ROOT:?請先設定專案根目錄}/" +
					folder +
					'"'}
				<code>{cmd}</code><button
					onclick={() => run("正在複製", () => navigator.clipboard.writeText(cmd))}>複製指令</button
				>
			{/if}
			<p>
				要追蹤上游，先確認分支再執行 <code>git branch --set-upstream-to=origin/main main</code>。
			</p>
		</details>
	{/if}
</section>

<style>
	.sources,
	.challenge,
	.summary,
	label {
		display: grid;
		gap: 12px;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.sources {
		padding: 4px 0 12px;
		grid-template-columns: minmax(0, 1fr);
		color: var(--ink);
	}
	.choices {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
		margin-bottom: 6px;
	}
	.bar,
	.meta,
	h3,
	.sample,
	strong,
	button {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
	}
	.sample {
		flex-wrap: nowrap;
		align-items: flex-start;
		gap: 14px;
		margin-top: 6px;
	}
	.sample :global(svg) {
		width: 25px;
		height: 25px;
		color: var(--ok);
		margin-top: 2px;
	}
	h3,
	strong {
		font-weight: 600;
	}
	h3 {
		font-size: 16px;
	}
	p,
	small,
	.meta,
	details {
		line-height: 1.65;
		color: var(--quiet);
		font-size: 13px;
	}
	.meta {
		gap: 16px;
	}
	.meta code {
		padding: 3px 8px;
		background: var(--sub);
		border-radius: 6px;
		color: var(--ink);
	}
	label {
		gap: 5px;
		font-size: 13px;
		font-weight: 500;
	}
	button,
	input,
	select {
		min-width: 0;
		border-radius: 10px;
		border: 1px solid var(--line);
		font-size: 13px;
		color: var(--ink);
		background: var(--paper);
		padding: 9px 12px;
		max-width: 100%;
	}
	input,
	select {
		width: 100%;
	}
	.file {
		display: flex;
		align-items: center;
		padding: 2px 0;
		cursor: pointer;
	}
	.file input {
		width: 16px;
		height: 16px;
		accent-color: var(--ok);
		flex: none;
	}
	button {
		cursor: pointer;
		justify-content: center;
		font-weight: 500;
	}
	button:hover:not(:disabled),
	button[aria-pressed="true"] {
		background: var(--tint);
		border-color: var(--ok);
		color: var(--ok);
	}
	button.primary {
		background: #146c58;
		color: #fff;
		border-color: transparent;
	}
	button.primary:hover:not(:disabled) {
		background: #115948;
		color: #fff;
	}
	button.public,
	button.public:hover:not(:disabled) {
		background: #a53c2b;
	}
	button:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.quiet {
		padding: 3px 9px;
		margin-left: auto;
	}
	.sources :global(svg) {
		flex-shrink: 0;
	}
	.sources button :global(svg),
	.bar :global(svg),
	strong :global(svg) {
		width: 16px;
		height: 16px;
	}
	.challenge,
	.summary {
		border-radius: 12px;
		border: 1px solid var(--line);
		background: var(--sub);
		padding: 14px;
		gap: 8px;
	}
	.challenge code {
		font-size: 15px;
		letter-spacing: 0.06em;
	}
	a {
		color: var(--ok);
		text-decoration: underline;
		text-underline-offset: 3px;
		cursor: pointer;
	}
	.warn {
		color: var(--warn);
	}
	.results,
	ul {
		display: grid;
		gap: 5px;
		overflow: auto;
		max-height: 170px;
		grid-template-columns: minmax(0, 1fr);
	}
	.results button {
		justify-content: space-between;
		text-align: left;
		overflow-wrap: anywhere;
	}
	summary {
		cursor: pointer;
		font-weight: 500;
	}
	details {
		border-top: 1px solid var(--line);
		padding-top: 10px;
		margin-top: 4px;
	}
	details p,
	ul {
		margin-top: 8px;
	}
	@media (max-width: 565px) {
		.choices button {
			flex-direction: column;
			font-size: 12px;
			padding: 10px 1px;
			gap: 5px;
		}
		.choices {
			gap: 5px;
		}
		.meta {
			gap: 8px;
		}
		.bar {
			gap: 6px;
		}
	}
</style>
