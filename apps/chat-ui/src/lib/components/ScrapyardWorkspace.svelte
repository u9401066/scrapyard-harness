<!-- Scrapyard workspace and checkpoint review, Apache-2.0. -->
<script lang="ts">
	import type { WorkbenchIntent, WorkbenchHost } from "#lib/utils/orcaWorkbench";
	import ScrapyardThinking from "./ScrapyardThinking.svelte";
	import AgentActivity from "./AgentActivity.svelte";
	import WorktreeTerminal from "./WorktreeTerminal.svelte";
	import WorkspaceCommands, { type WorkspaceCommand } from "./WorkspaceCommands.svelte";
	import VerifyIcon from "~icons/lucide/clipboard-check";
	import InspectIcon from "~icons/lucide/panel-right";
	import ScrapyardVerification from "./ScrapyardVerification.svelte";
	import CommandIcon from "~icons/lucide/search";
	import ActivityIcon from "~icons/lucide/activity";
	import AssemblyIcon from "~icons/lucide/blocks";
	import Expand from "~icons/lucide/maximize-2";
	import Shrink from "~icons/lucide/minimize-2";
	import Close from "~icons/lucide/x";
	import HistoryIcon from "~icons/lucide/history";
	import TerminalIcon from "~icons/lucide/square-terminal";
	import MoreTools from "~icons/lucide/ellipsis";
	import Approve from "~icons/lucide/check";
	import Return from "~icons/lucide/undo-2";
	import ScrapyardWorkflow from "./ScrapyardWorkflow.svelte";
	import FlowIcon from "~icons/lucide/workflow";
	import {
		conversationHeading,
		planEnvelope,
		projectPlanEnvelope,
		chatLabels,
		presentAgentActivity,
		type AgentActivityGroup,
		presentOutput,
		workbenchLabels,
		pendingDecisions,
		workflowState,
	} from "@scrapyard/client/presentation";
	import { createComposerDrafts, type PendingTurn } from "#lib/stores/composerDrafts";
	import "@scrapyard/client/presentation.css";
	import { onMount, tick } from "svelte";
	import MobileHomeTabBar, {
		type WorkspaceShortcut,
		type WorkspaceView,
	} from "#lib/orca-mobile/MobileHomeTabBar.svelte";
	import MobileDiffReviewFilesSheet from "#lib/orca-mobile/MobileDiffReviewFilesSheet.svelte";
	import {
		currentSoftKeyboardHeight,
		subscribeSoftKeyboard,
	} from "#lib/orca-mobile/keyboard-occlusion.web";
	import { base } from "#lib/base";
	import { replaceState } from "$app/navigation";
	import { page } from "$app/state";
	import ScrapyardSettings, {
		pages as settingsPages,
		settingsSection,
		type SettingsSection,
	} from "./ScrapyardSettings.svelte";
	import ScrapyardSideChat from "./ScrapyardSideChat.svelte";
	import SideIcon from "~icons/lucide/messages-square";
	import { isWebSideQuestion, webSideQuestion } from "#lib/utils/sideQuestion";
	import ScrapyardProjects from "./ScrapyardProjects.svelte";
	import type { ProjectTarget } from "./ProjectSources.svelte";
	import ScrapyardPromote from "./ScrapyardPromote.svelte";
	import ScrapyardTaskCenter from "./ScrapyardTaskCenter.svelte";
	import SettingsIcon from "~icons/lucide/settings-2";
	import ScrapyardOperations from "./ScrapyardOperations.svelte";
	import ScrapyardDiagnostics from "./ScrapyardDiagnostics.svelte";
	import ScrapyardIde from "./ScrapyardIde.svelte";
	import ScrapyardIdeFleet from "./ScrapyardIdeFleet.svelte";
	import ScrapyardReview, { type DraftNote } from "./ScrapyardReview.svelte";
	import ChatLayout from "./ChatLayout.svelte";
	import ChatWindow from "./chat/ChatWindow.svelte";
	import {
		type ChatAttachment,
		type ChatAttachmentSummary,
		type ProjectSummary,
		idePresenceSchema,
		outputReportSchema,
		projectNavigationSchema,
		reviewBatchSchema,
		steeringMessageSchema,
	} from "@scrapyard/protocol";
	import WorkspaceAttachments from "./WorkspaceAttachments.svelte";
	import WorkspaceAttachmentList from "./WorkspaceAttachmentList.svelte";
	import SharedDraft from "./SharedDraft.svelte";
	import DraftIcon from "~icons/lucide/notebook-pen";
	import AddProject from "~icons/lucide/folder-plus";
	import OrganizeConversation from "./OrganizeConversation.svelte";
	import type { OrganizeSessionRequest, SessionOrganization } from "@scrapyard/protocol";
	import type { ConvSidebar } from "#lib/types/ConvSidebar";
	import BranchConversation from "./BranchConversation.svelte";
	import type { BranchSessionRequest, SessionBranch } from "@scrapyard/protocol";
	import ScrapyardBranchTree from "./ScrapyardBranchTree.svelte";
	import NavMenu from "./NavMenu.svelte";
	import { closeMobileNav, openMobileNav } from "./MobileNav.svelte";
	import FilesIcon from "~icons/lucide/files";
	import ChevronDown from "~icons/lucide/chevron-down";
	import type { Message } from "#lib/types/Message";
	import type { Model } from "#lib/types/Model";
	import ChatIcon from "~icons/lucide/message-square";
	import BoardIcon from "~icons/lucide/columns-3";
	import DiffIcon from "~icons/lucide/git-compare-arrows";
	import FolderIcon from "~icons/lucide/folder-git-2";
	import CodeIcon from "~icons/lucide/code-xml";
	import PlanIcon from "~icons/lucide/list-checks";
	let { initialOrca = false }: { initialOrca?: boolean } = $props();
	let selectedSurface = $state<boolean>();
	const orca = $derived(selectedSurface ?? initialOrca);
	const workspacePath = $derived(base + (orca ? "/orca" : "/workspaces"));
	let menuRequest = $state(0);
	let workbenchFailed = $state(false);
	let terminalOpen = $state(false);
	const harness: Model = {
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
	let messages = $state<Entry[]>([]),
		older = $state(false),
		draft = $state(""),
		sending = $state(false),
		chatError = $state("");
	let output = $state<ReturnType<typeof presentOutput>>();
	let ready = $state(false);
	let picker = $state<WorkspaceAttachments>();
	let attachments = $state.raw<ChatAttachment[]>([]);
	let images = $state(false);
	let attachmentBusy = $state(false);
	let attachmentError = $state("");
	let sharing = $state(false);
	function changeAttachments(files: ChatAttachment[]) {
		attachments = files;
		attachmentError = "";
		retry = undefined;
	}
	async function shareDraft() {
		const owner = sid || (await startSession(undefined, true));
		if (sid === owner) sharing = true;
	}
	function closeDraft() {
		sharing = false;
		const owner = sid;
		requestAnimationFrame(() => {
			if (owner === sid && !sharing)
				document
					.querySelector<HTMLTextAreaElement>(".chat-pane textarea")
					?.focus({ preventScroll: true });
		});
	}
	let manageProjects = $state(false);
	let sourceTarget = $state<ProjectTarget>("all");
	let addedRepo = $state("");
	let selectedProject = $state("");
	function openRepositories(target: ProjectTarget = "all") {
		addedRepo = "";
		sourceTarget = target;
		manageProjects = true;
	}
	function returnFromCatalog(id = "") {
		manageProjects = false;
		addedRepo = id;
		catalogRevision++;
	}
	let settings = $state<SettingsSection>();
	let organization = $state<{ conv: ConvSidebar; action: OrganizeSessionRequest["action"] }>();
	let catalogVersion = 0;
	let projectList = $state.raw<ProjectSummary[]>([]);
	let projectsLoading = $state(true);
	let projectsUnavailable = $state(false);
	let projectListVersion = 0;
	async function refreshProjectList() {
		const version = ++projectListVersion;
		try {
			const data = await api("workspace/projects/navigation");
			if (version !== projectListVersion) return;
			projectList = projectNavigationSchema.parse(data);
			projectsUnavailable = false;
		} catch {
			if (version !== projectListVersion) return;
			// The session catalog is independent. Fall back to an ungrouped list.
			projectList = [];
			projectsUnavailable = true;
		} finally {
			if (version === projectListVersion) projectsLoading = false;
		}
	}
	function openSidebarProject(id?: string) {
		if (id !== undefined && !projectList.some((project) => project.id === id)) return;
		void openCenter(true, false, id);
	}
	async function organize(id: string, change: OrganizeSessionRequest) {
		const result: SessionOrganization = await api(
			"sessions/" + encodeURIComponent(id) + "/organize",
			change
		);
		if (result.sessionId !== id) throw Error("Wrong conversation");
		const version = ++catalogVersion;
		const list: Session[] = await api("sessions?approvals=counts");
		if (version === catalogVersion) sessions = list;
	}
	function settingsUrl(next: SettingsSection | undefined) {
		const q = new URLSearchParams();
		if (!next && taskCenter && showProjects) {
			q.set("view", "projects");
			if (selectedProject) q.set("project", selectedProject);
			return "?" + q;
		}
		if (sid) q.set("session", sid);
		if (!next && route && tab !== "chat") q.set("view", tab);
		if (next) {
			q.set("view", "settings");
			q.set("section", next);
		}
		return q.size ? "?" + q : "";
	}
	function changeSettings(next?: SettingsSection) {
		settings = next;
		replaceState(workspacePath + settingsUrl(next), page.state);
	}
	async function openSettings(next: SettingsSection = "plugins") {
		closeMobileNav();
		await tick();
		changeSettings(next);
	}
	let improvementAvailable = $state(false),
		showImprovement = $state(false),
		showProjects = $state(false),
		catalogRevision = $state(0),
		taskCenter = $state(false),
		taskRevision = $state(0);
	let fleetOpen = $state(false);
	let idePanel = $state<ReturnType<typeof ScrapyardIde>>();
	async function visitIde(id: string) {
		if (working || sending || attachmentBusy || !sessions.some((item) => item.id === id))
			throw Error("對話目前無法切換");
		if (id !== sid) await select(id);
		if (sid !== id || current?.id !== id) throw Error("對話已切換");
		switchView("chat");
		await tick();
		idePanel?.showNodes();
	}
	async function openCenter(projects = false, improvement = false, project = "") {
		selectedProject = project;
		addedRepo = "";
		showImprovement = improvement;
		showProjects = projects;
		closeMobileNav();
		await tick();
		taskCenter = true;
		if (projects) setProjectRoute(project);
	}
	function setProjectRoute(id?: string) {
		if (!taskCenter) return;
		showProjects = id !== undefined;
		selectedProject = id ?? "";
		replaceState(workspacePath + settingsUrl(settings), page.state);
	}
	function closeCenter() {
		if (showProjects) setProjectRoute();
		taskCenter = false;
	}
	function openImprovement() {
		return openCenter(false, true);
	}
	async function visitTask(id: string, next: WorkspaceView) {
		if (sid !== id) {
			const list: Session[] = await api("sessions?approvals=counts");
			if (!list.some((s) => s.id === id)) throw new Error("找不到工作階段，請重新整理。");
			sessions = list;
			await select(id);
		} else await refresh();
		if (sid !== id) throw new Error("對話已切換，請重新選擇。");
		if (next === "changes") {
			expanded = false;
			await showChanges();
		} else switchView(next);
		closeCenter();
	}
	function scanned(ids: string[]) {
		repos = ids;
		if (!ids.includes(repo)) repo = ids[0] ?? "";
	}
	async function visitProject(id: string, instructions = "") {
		const previous = sid;
		const list: Session[] = await api("sessions?approvals=counts");
		if (previous !== sid || !list.some((s) => s.id === id))
			throw new Error("對話已更新，請重新選擇。");
		sessions = list;
		if (sid !== id) await select(id, !previous);
		else await refresh();
		if (sid !== id) return;
		if (instructions) draft = [draft, instructions].filter(Boolean).join("\n\n");
		manageProjects = false;
		closeCenter();
	}
	let chatMessages = $derived<Message[]>(
		messages.map((entry) => ({
			id: sid + "/" + entry.seq,
			from: entry.payload.role === "user" ? "user" : "assistant",
			content:
				entry.payload.role === "assistant" && entry.payload.failed
					? chatLabels.failedReply
					: (entry.payload.content ?? ""),
		}))
	);
	const drafts = createComposerDrafts();
	let retry: PendingTurn | undefined;
	async function transcript(id: string) {
		const last = messages.at(-1)?.seq;
		let cursor = last;
		for (;;) {
			const batch = await api(
				"sessions/" + id + "/messages" + (cursor === undefined ? "" : "?afterSeq=" + cursor)
			);
			if (id !== sid || messages.at(-1)?.seq !== cursor) return;
			if (cursor === undefined) older = batch.more;
			if (batch.messages.length) messages = [...messages, ...batch.messages];
			if (cursor === undefined || !batch.more || !batch.messages.length) return;
			cursor = messages.at(-1)?.seq;
		}
	}
	async function loadOlder() {
		const id = sid,
			first = messages[0]?.seq;
		if (!first) return;
		const batch = await api(url("messages?beforeSeq=" + first));
		if (id === sid && first === messages[0]?.seq) {
			messages = [...batch.messages, ...messages];
			older = batch.more;
		}
	}
	let side = $state<{ sid: string; sourceSeq: number | undefined; initial: string }>();
	const sourceSeq = $derived(
		messages.findLast(
			(e) => !e.payload.failed && (e.payload.role === "assistant" || e.payload.role === "user")
		)?.seq
	);
	function openSide(initial = "") {
		if (!sid || (initial && !sourceSeq)) {
			chatError = "請先在主對話傳送一則訊息，再使用側邊提問。";
			return;
		}
		chatError = "";
		side = { sid, sourceSeq, initial };
	}
	function insertSide(answer: string) {
		if (side?.sid !== sid) return;
		draft = [draft, answer].filter(Boolean).join("\n\n");
		const parent = sid;
		requestAnimationFrame(() => {
			if (sid === parent && !side)
				document
					.querySelector<HTMLTextAreaElement>(".chat-pane textarea")
					?.focus({ preventScroll: true });
		});
	}
	let branch = $state<{ request: BranchSessionRequest; excerpt: string; parent: string }>();
	const withFiles = $derived(
		new Set(messages.filter((e) => e.payload.attachments?.length).map((e) => e.payload.messageId))
	);
	const byId = $derived(new Map(messages.map((entry) => [sid + "/" + entry.seq, entry])));
	function turnActions(message: Message) {
		const entry = byId.get(String(message.id));
		if (!entry) return;
		const selectAction = (action: BranchSessionRequest["action"]) => () => {
			if (!sid || byId.get(String(message.id)) !== entry) return;
			branch = {
				request: { action, sourceSeq: entry.seq, requestId: crypto.randomUUID() },
				excerpt: (entry.payload.content ?? "").slice(0, 360),
				parent: sid,
			};
		};
		const user = entry.payload.role === "user";
		return {
			disabled: !ready || working || sending || attachmentBusy,
			attachments: entry.payload.attachments,
			requiresFiles: !user && !!entry.payload.messageId && withFiles.has(entry.payload.messageId),
			...(user
				? { edit: selectAction("edit") }
				: entry.payload.messageId && !withFiles.has(entry.payload.messageId)
					? { regenerate: selectAction("regenerate") }
					: {}),
			...(!entry.payload.failed ? { branch: selectAction("branch") } : {}),
		};
	}
	async function confirmBranch(request: BranchSessionRequest) {
		const parent = sid;
		if (!branch || branch.parent !== sid || !parent || sending || working) return;
		const result: SessionBranch = await api(url("branch"), request);
		if (
			parent !== sid ||
			result.sourceSessionId !== parent ||
			result.sourceSeq !== request.sourceSeq ||
			result.action !== request.action ||
			result.sessionId === parent
		)
			throw Error("Wrong branch receipt");
		const list: Session[] = await api("sessions?approvals=counts");
		const child = list.find((s) => s.id === result.sessionId);
		if (
			parent !== sid ||
			!child ||
			child.repoId ||
			child.branchFrom?.sessionId !== parent ||
			child.branchFrom?.sourceSeq !== request.sourceSeq
		)
			throw Error("Wrong branch source");
		catalogVersion++;
		sessions = list;
		branch = undefined;
		try {
			await select(child.id);
			if (sid !== child.id) return;
			if (result.draft) draft = result.draft;
			if (request.action === "regenerate") await send(result.draft, true);
			else {
				await tick();
				document
					.querySelector<HTMLTextAreaElement>(".chat-pane textarea")
					?.focus({ preventScroll: true });
			}
		} catch {
			if (sid === child.id) chatError = "已建立分支，請重新整理對話。";
		}
	}
	async function backToSource(source: { sessionId: string; sourceSeq: number }) {
		await select(source.sessionId);
		while (
			sid === source.sessionId &&
			older &&
			messages.length &&
			messages[0].seq > source.sourceSeq
		) {
			const first = messages[0].seq;
			await loadOlder();
			if (messages[0]?.seq === first) break;
		}
		await tick();
		if (sid !== source.sessionId) return;
		const found = document.querySelector<HTMLElement>(
			'[data-message-id="' + sid + "/" + source.sourceSeq + '"]'
		);
		if (found)
			requestAnimationFrame(() => {
				found.scrollIntoView({ block: "center" });
				if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
					found.animate([{ background: "#73bda333" }, { background: "transparent" }], {
						duration: 1350,
					});
			});
	}
	async function send(text: string, forceChat = false) {
		const content = text.trim();
		if (!ready || !content || attachmentBusy) return;
		const selected = attachments;
		if (selected.length && content.startsWith("/")) {
			chatError = "附件不能搭配斜線指令。請先移除附件，或改用一般訊息。";
			return;
		}
		if (selected.some((file) => file.type !== "text/plain") && (!images || current?.repoId)) {
			chatError = "圖片僅適用於支援圖片的一般對話。請先移除圖片。";
			return;
		}
		const chatOnly =
			forceChat || (!current?.repoId && (!!current?.branchFrom || selected.length > 0));
		if (!forceChat && isWebSideQuestion(content)) {
			openSide(webSideQuestion(content));
			if (side && draft.trim() === content) draft = "";
			return;
		}
		if (working || sending) return;
		let id = sid;
		sending = true;
		chatError = "";
		try {
			if (!id) id = await startSession(undefined, true);
			const turn =
				retry?.text === content &&
				retry.session === id &&
				retry.files === selected &&
				retry.chatOnly === chatOnly
					? retry
					: { id: crypto.randomUUID(), text: content, session: id, files: selected, chatOnly };
			if (id === sid) retry = turn;
			await api("sessions/" + id + "/chat", {
				content,
				messageId: turn.id,
				...(chatOnly ? { chatOnly: true } : {}),
				...(selected.length ? { attachments: selected } : {}),
			});
			if (id === sid) {
				if (attachments === selected) {
					if (draft.trim() === content) draft = "";
					attachments = [];
				}
				retry = undefined;
				await refresh();
			} else drafts.delivered(turn);
		} catch (e) {
			if (id === sid) chatError = String(e);
		} finally {
			sending = false;
		}
	}
	let lastView = $state<WorkspaceView>("workflow");
	let tab = $state<WorkspaceView>("chat"),
		wide = $state(false),
		expanded = $state(false),
		commandsOpen = $state(false),
		visitedFlow = $state(false),
		focusedTask = $state<{ id: string }>(),
		previewed = $state(false),
		workflowRevision = $state(0);
	let phone = $state(false);
	let keyboardInset = $state(0);
	let showFiles = $state(false);
	let boardPanel: HTMLDivElement | undefined = $state();
	let workbench = $state<WorkspaceWorkbench | null>(null);
	import type {
		WorkspaceWorkbench,
		WorkspaceSession as Session,
		TaskRoute as Route,
		CheckpointNote,
		CheckpointReview as Review,
		WorkspaceUpdates,
	} from "@scrapyard/protocol";
	type Checkpoint = { sha: string; label: string };
	function checkpointLabel(label: string) {
		if (label.startsWith("before-tool:")) return "工具執行前";
		if (label.startsWith("after-tool:")) return "工具執行後";
		return label;
	}
	const lanes = ["PENDING", "IN_PROGRESS", "BLOCKED", "DONE"];
	let sessions = $state<Session[]>([]),
		repos = $state<string[]>([]),
		repo = $state(""),
		sid = $state("");
	let route = $state<Route | null>(null),
		checkpoints = $state<Checkpoint[]>([]),
		sha = $state(""),
		file = $state(""),
		files = $state<string[]>([]);
	// Match only immutable message IDs. An unloaded or missing anchor belongs
	// before the visible transcript, never under an unrelated newer message.
	const activity = $derived.by(() => {
		const index = new Map<string | null, { group: AgentActivityGroup; offset: number }[]>();
		let offset = 0;
		for (const group of presentAgentActivity(route)) {
			const anchor = sid + "/" + group.anchor;
			const key = group.anchor !== null && byId.has(anchor) ? anchor : null;
			const rows = index.get(key) ?? [];
			rows.push({ group, offset });
			index.set(key, rows);
			offset += group.runs.length;
		}
		return index;
	});
	const reviewDrafts = new Map<string, DraftNote>();
	let notes = $state<CheckpointNote[]>([]);
	let selectedNotes = $state<number[]>([]);
	let receipt = $state("");
	let view = $state<Review | null>(null),
		anchor = $state<DraftNote | null>(null),
		message = $state(""),
		working = $state(false);
	let current = $derived(sessions.find((s) => s.id === sid));
	let promotion = $state<{
		id: string;
		throughSeq: number;
		quotes: { seq: number; by: string; content: string }[];
		suggested: string;
	}>();
	let joined = $state<{ id: string; name: string; objective: string; projectId: string }>();
	const promotable = $derived(
		!!current &&
			!current.repoId &&
			!current.archived &&
			messages.some((m) => m.payload.role === "user") &&
			messages.at(-1)?.payload.role === "assistant"
	);
	const promotionBusy = $derived(
		!ready ||
			sending ||
			working ||
			attachmentBusy ||
			attachments.some((f) => f.type !== "text/plain")
	);
	function reviewChat() {
		const last = messages.at(-1);
		if (!last || !promotable || promotionBusy) return;
		const quotes = messages
			.filter((m) => !m.payload.failed && m.payload.content?.trim())
			.map((m) => ({
				seq: m.seq,
				by: m.payload.role === "user" ? "我" : "助手",
				content: m.payload.content!.trim(),
			}))
			.reverse();
		const latest = quotes.find((q) => q.by === "我" && !q.content.startsWith("/"))?.content ?? "";
		addedRepo = "";
		promotion = {
			id: sid,
			throughSeq: last.seq,
			quotes,
			suggested: latest.length <= 2000 ? latest : "",
		};
	}
	async function joinedProject(id: string, name: string, objective: string, projectId: string) {
		if (sid !== id) throw Error("請回到原對話確認工作。");
		await visitProject(id);
		if (sid !== id || !current?.repoId) throw Error("請重試以更新對話狀態。");
		joined = { id, name, objective, projectId };
		promotion = undefined;
		catalogRevision++;
	}
	const split = $derived(!!route && tab !== "chat" && wide && !expanded);
	const panelVisible = $derived(!!route && !!current && tab !== "chat");
	type Entry = {
		seq: number;
		sourceClient: string;
		eventType: string;
		payload: {
			messageId?: string;
			attachments?: ChatAttachmentSummary[];
			role?: string;
			content?: string;
			approved?: boolean;
			failed?: boolean;
		};
	};
	let boardRequest = 0,
		opsRequest = 0;
	let generation = 0;
	let followCheckpoint = true;
	let feed: EventSource | undefined;
	let ide = $state.raw<WorkspaceUpdates["ide"]>();
	let live = $state<"connecting" | "online" | "offline">("connecting");
	function disconnectIde() {
		ide = undefined;
		live = "offline";
	}
	function watch(id: string) {
		const recovering = live === "offline";
		feed?.close();
		ide = undefined;
		live = "connecting";
		const source = new EventSource(
			base +
				"/workspaces/api/workspace/updates" +
				(id ? "?sessionId=" + encodeURIComponent(id) : "")
		);
		feed = source;
		if (recovering) void refreshProjectList();
		let pendingCatalog = false,
			pendingMessages = false,
			pendingRoute = false,
			pendingOps = false,
			pendingReview = false,
			busy = false;
		async function sync() {
			if (busy) return;
			busy = true;
			try {
				while (
					feed === source &&
					(pendingCatalog || pendingMessages || pendingRoute || pendingOps || pendingReview)
				) {
					const catalog = pendingCatalog,
						updates = { messages: pendingMessages, route: pendingRoute, operations: pendingOps },
						review = pendingReview;
					pendingCatalog = pendingMessages = pendingRoute = pendingOps = pendingReview = false;
					if (catalog) {
						const version = ++catalogVersion;
						const list: Session[] = await api("sessions?approvals=counts");
						if (feed !== source) return;
						if (version === catalogVersion) sessions = list;
					}
					if (id && (updates.messages || updates.route || updates.operations))
						await refresh(updates);
					if (review && feed === source && tab === "changes" && sha) await refreshNotes();
				}
			} catch (e) {
				if (feed === source) {
					console.warn("Workspace update unavailable", e instanceof Error ? e.name : "Error");
					source.close();
					disconnectIde();
					retryFeed = setTimeout(() => {
						if (feed === source) watch(id);
					}, 2000);
				}
			} finally {
				busy = false;
			}
		}
		source.onmessage = (event) => {
			if (feed !== source) return;
			const change: WorkspaceUpdates = JSON.parse(event.data);
			if (id && sid === id && change.ide !== undefined) {
				const presence = idePresenceSchema.safeParse(change.ide);
				ide = presence.data;
				if (!presence.success) console.warn("Invalid workspace IDE presence");
			}
			if (change.projectCatalog || live === "offline" || (projectsUnavailable && change.catalog))
				void refreshProjectList();
			improvementAvailable = change.improvementAvailable === true;
			if (id && sid === id && change.output !== undefined)
				output = presentOutput(outputReportSchema.safeParse(change.output).data ?? null);
			live = "online";
			if (taskCenter && (change.tasks || change.catalog || change.projectCatalog)) taskRevision++;
			pendingCatalog ||= change.catalog;
			pendingMessages ||= change.messages ?? change.project;
			pendingRoute ||= change.route ?? change.project;
			pendingOps ||= change.operations ?? change.project;
			pendingReview ||= change.review;
			void sync();
		};
		source.onerror = () => {
			if (feed === source) disconnectIde();
		};
	}
	let retryFeed: ReturnType<typeof setTimeout> | undefined;
	async function result(res: Response) {
		if (res.status === 401) {
			const returnTo = new URLSearchParams(settingsUrl(settings));
			if (orca) returnTo.set("surface", "orca");
			window.location.replace(base + "/workspaces/pair" + (returnTo.size ? "?" + returnTo : ""));
			throw new Error("請重新連線");
		}
		const data = await res.json().catch(() => null);
		if (!res.ok) throw new Error(data?.error ?? "HTTP " + res.status);
		return data;
	}
	async function api(
		path: string,
		body?: object,
		method: "POST" | "DELETE" = "POST",
		signal?: AbortSignal
	) {
		const data = await result(
			await fetch(
				base + "/workspaces/api/" + path,
				method === "DELETE"
					? { method }
					: body === undefined
						? { cache: "no-store", signal }
						: {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify(body),
							}
			)
		);
		// Also update the initiating browser when its SSE feed is disconnected.
		if (
			path === "workspace/projects/work" &&
			live !== "online" &&
			body &&
			"action" in body &&
			["project", "updateProject", "promote", "start"].includes(String(body.action))
		)
			void refreshProjectList();
		return data;
	}
	function url(suffix: string) {
		return "sessions/" + sid + "/" + suffix;
	}
	async function select(id: string, keepDraft = false) {
		terminalOpen = false;
		promotion = undefined;
		joined = undefined;
		side = undefined;
		branch = undefined;
		rememberReviewDraft();
		generation++;
		closeMobileNav();
		showFiles = false;
		tab = "chat";
		lastView = "workflow";
		visitedFlow = false;
		previewed = false;
		focusedTask = undefined;
		expanded = false;
		commandsOpen = false;
		followCheckpoint = true;
		messages = [];
		output = undefined;
		older = false;
		if (!keepDraft) {
			drafts.saveComposerDraft(sid, { draft, retry, files: attachments });
			({ draft, retry, files: attachments = [] } = drafts.takeComposerDraft(id));
		} else retry = undefined;
		sharing = false;
		attachmentBusy = false;
		attachmentError = "";
		chatError = "";
		workbench = null;
		sid = id;
		route = null;
		checkpoints = [];
		sha = "";
		file = "";
		files = [];
		view = null;
		anchor = null;
		notes = [];
		selectedNotes = [];
		receipt = "";
		message = "";
		watch(id);
		if (id) {
			// Opening a project may restore the last conversation underneath it.
			// Do not let that selection consume a project link before the dialog mounts.
			if (ready || new URLSearchParams(location.search).get("view") !== "projects")
				replaceState(workspacePath + "?session=" + id, page.state);
			await refresh();
		}
	}
	async function refresh(updates = { messages: true, route: true, operations: true }) {
		const id = sid;
		if (!id) return;
		const requests: Promise<void>[] = [];
		if (updates.messages) requests.push(transcript(id));
		if (sessions.find((s) => s.id === id)?.repoId) {
			if (updates.route) requests.push(refreshBoard(id));
			if (updates.operations) requests.push(refreshControls(id));
		}
		await Promise.all(requests);
	}
	async function refreshBoard(id: string) {
		const version = ++boardRequest;
		const [next, cps] = await Promise.all([
			api("sessions/" + id + "/task-route"),
			api("sessions/" + id + "/checkpoints"),
		]);
		if (sid !== id || version !== boardRequest) return;
		route = next;
		if (next.status === "WAITING_APPROVAL" && next.steps.length && !previewed) {
			previewed = true;
			if (
				wide &&
				!draft.trim() &&
				tab === "chat" &&
				!settings &&
				!commandsOpen &&
				!fleetOpen &&
				!taskCenter &&
				!new URLSearchParams(location.search).has("view")
			)
				switchView("workflow");
		}
		workflowRevision++;
		checkpoints = [...cps].reverse();
		if (
			tab === "changes" &&
			followCheckpoint &&
			!anchor &&
			!selectedNotes.length &&
			checkpoints[0] &&
			checkpoints[0].sha !== sha
		)
			await selectSha(checkpoints[0].sha);
	}
	async function refreshControls(id: string) {
		const version = ++opsRequest;
		const data = await api("sessions/" + id + "/workbench");
		if (id === sid && version === opsRequest) workbench = data;
	}
	async function showChanges() {
		lastView = tab = "changes";
		updateView();
		const revision =
			followCheckpoint && !anchor && !selectedNotes.length ? checkpoints[0]?.sha : sha;
		if (!revision) return;
		if (revision === sha && file && view) await refreshNotes();
		else await selectSha(revision);
	}
	function updateView() {
		if (sid && !settings) replaceState(workspacePath + settingsUrl(undefined), page.state);
	}
	function switchView(next: WorkspaceView) {
		if (next === tab) return;
		if (boardPanel) boardPanel.scrollTop = 0;
		showFiles = false;
		expanded = false;
		if (next === "changes") {
			void action(showChanges);
			return;
		}
		if (next !== "chat") lastView = next;
		tab = next;
		if (next === "workflow") visitedFlow = true;
		updateView();
	}
	function jumpToStep(id: string) {
		if (!route?.steps.some((s) => s.id === id)) return;
		focusedTask = { id };
		switchView("workflow");
	}
	function openCommands() {
		if (!ready || commandsOpen || document.querySelector("dialog[open]")) return;
		closeMobileNav();
		commandsOpen = true;
	}
	function shortcut(e: KeyboardEvent) {
		if (
			e.defaultPrevented ||
			e.repeat ||
			e.isComposing ||
			e.keyCode === 229 ||
			e.altKey ||
			e.shiftKey ||
			!(e.ctrlKey || e.metaKey) ||
			e.key.toLowerCase() !== "k"
		)
			return;
		if (!ready || (!commandsOpen && document.querySelector("dialog[open]"))) return;
		e.preventDefault();
		if (commandsOpen) commandsOpen = false;
		else openCommands();
	}
	async function openShortcut(key: WorkspaceShortcut) {
		if (key === "conversations") {
			if (orca) {
				menuRequest++;
				return;
			}
			await tick();
			openMobileNav();
			return;
		}
		switchView("board");
		await tick();
		const section = boardPanel?.querySelector<HTMLDetailsElement>(
			`[data-workspace-section="${key}"]`
		);
		if (!section) return;
		section.open = true;
		section.querySelector("summary")?.focus({ preventScroll: true });
		section.scrollIntoView({ block: "start" });
	}
	function chooseFile(path: string) {
		if (working) return;
		showFiles = false;
		if (file !== path) void action(() => selectFile(path));
	}
	async function operate(path: string, body: object = {}, method: "POST" | "DELETE" = "POST") {
		const id = sid;
		const result = await api("sessions/" + id + "/" + path, body, method);
		if (id !== sid) return result;
		if (path === "fork") {
			sessions = [result, ...sessions.filter((s) => s.id !== result.id)];
			await select(result.id);
		} else await refresh({ messages: false, route: true, operations: true });
		return result;
	}
	function rememberReviewDraft() {
		if (!file) return;
		const key = JSON.stringify([sid, sha, file]);
		reviewDrafts.delete(key);
		if (anchor?.content.trim()) reviewDrafts.set(key, anchor);
	}
	let notesRequest = 0;
	async function refreshNotes() {
		const request = ++notesRequest;
		const id = sid,
			revision = sha;
		const snapshot: Review = await api(url("review?sha=" + revision));
		if (request !== notesRequest || id !== sid || revision !== sha) return;
		notes = snapshot.notes ?? [];
		if (view && snapshot.notes) view.comments = notes.filter((n) => n.file === file);
		else if (view && file) {
			// Older servers return comments only for an individual file.
			const version = generation;
			const detail: Review = await api(
				url("review?sha=" + sha + "&file=" + encodeURIComponent(file))
			);
			if (version === generation && request === notesRequest && view)
				view.comments = detail.comments;
		}
	}
	async function selectSha(revision: string, manual = false) {
		rememberReviewDraft();
		if (manual) followCheckpoint = revision === checkpoints[0]?.sha;
		showFiles = false;
		const version = ++generation;
		sha = revision;
		file = "";
		files = [];
		view = null;
		anchor = null;
		notes = [];
		selectedNotes = [];
		receipt = "";
		if (!sha) return;
		const request = ++notesRequest;
		const data: Review = await api(url("review?sha=" + sha));
		if (version !== generation) return;
		if (request === notesRequest) notes = data.notes ?? [];
		files = data.files;
		if (files[0]) await selectFile(files[0]);
	}
	async function selectFile(name: string) {
		rememberReviewDraft();
		const version = ++generation;
		file = name;
		view = null;
		const key = JSON.stringify([sid, sha, file]);
		anchor = reviewDrafts.get(key) ?? null;
		reviewDrafts.delete(key);
		const data = await api(url("review?sha=" + sha + "&file=" + encodeURIComponent(name)));
		if (version === generation) view = data;
	}
	async function action(fn: () => Promise<void>) {
		if (working) return;
		working = true;
		message = "";
		try {
			await fn();
		} catch (e) {
			message = String(e);
		} finally {
			working = false;
		}
	}
	async function command(name: string, body: object = {}) {
		await api(url(name), body);
		await refresh();
	}
	async function reusePlan(planSeq: number, requestId: string) {
		const id = sid,
			project = current?.repoId;
		if (!project || !id || working || sending) return;
		await action(async () => {
			const copy: Session = await api("sessions", {
				reuseWorkflow: { sessionId: id, planSeq, requestId },
			});
			if (copy.id === id || copy.repoId !== project || !copy.plan)
				throw Error("無法確認新計畫的來源，請檢查收件匣。");
			sessions = [copy, ...sessions.filter((s) => s.id !== copy.id)];
			if (id !== sid) return;
			await select(copy.id);
			if (sid === copy.id) switchView("workflow");
		});
	}
	async function startSession(project?: string, keepDraft = false) {
		const previous = sid;
		const session: Session = await api("sessions", project ? { repoId: project } : {});
		sessions = [session, ...sessions.filter((item) => item.id !== session.id)];
		if (sid === previous) await select(session.id, keepDraft);
		return session.id;
	}
	// Keep Send disabled through both creation and the first controls write.
	// The keyed menu can remount on selection, so the workspace owns write errors.
	async function saveThinking(update: (id: string) => Promise<void>) {
		if (sending) return;
		await action(async () => {
			const owner = sid || (await startSession(undefined, true));
			if (owner !== sid) return;
			try {
				await update(owner);
			} catch {
				if (owner === sid) throw Error("思考強度未確認，請重新開啟選單核對。");
			}
		});
	}
	async function create() {
		if (ready && !sending) await startSession();
	}
	async function bindProject() {
		const id = sid;
		if (!id) {
			await startSession(repo, true);
			return;
		}
		const updated = await api("sessions/" + id + "/repository", { repoId: repo });
		sessions = sessions.map((s) => (s.id === id ? updated : s));
		if (id === sid) await refresh();
	}
	const conversations = $derived(
		sessions.map((s) => ({
			id: s.id,
			title: conversationHeading(s.title || s.plan?.objective || s.repoId || "新對話"),
			pendingDecisions: pendingDecisions(s),
			archived: !!s.archived,
			repoId: s.repoId,
			updatedAt: new Date(s.updatedAt),
		}))
	);
	async function comment() {
		if (!anchor?.content.trim()) return;
		const data = { ...anchor, content: anchor.content.trim(), sha, file };
		const version = generation;
		await api(url("review/comments"), data);
		if (version !== generation) return;
		anchor = null;
		receipt = "";
		await refreshNotes();
	}
	// Persist only opaque IDs in this tab. A lost acknowledgement must survive
	// navigating away and reselecting the same notes in any order.
	const reviewRetries = new Map<string, string>();
	function reviewRequestId(key: string) {
		const retry = reviewRetries.get(key);
		if (retry) return retry;
		let requestId: string | undefined;
		try {
			const stored = reviewBatchSchema.shape.requestId.safeParse(sessionStorage.getItem(key));
			if (stored.success) requestId = stored.data;
		} catch {
			console.warn("無法讀取審查重試識別碼，將暫存在此頁面。");
		}
		if (!requestId) {
			requestId = crypto.randomUUID();
			try {
				sessionStorage.setItem(key, requestId);
			} catch {
				console.warn("無法儲存審查重試識別碼，重新整理前請確認傳送結果。");
			}
		}
		reviewRetries.set(key, requestId);
		return requestId;
	}
	async function sendReview(content: string, noteSeqs?: number[]) {
		const id = sid,
			revision = sha;
		receipt = "";
		const key = noteSeqs && ["scrapyard.review.v1", id, revision, ...noteSeqs].join("/");
		const reviewBatch =
			key && noteSeqs ? { requestId: reviewRequestId(key), sha: revision, noteSeqs } : undefined;
		const result = await api(url("steer"), { content, sourceClient: "WEB", reviewBatch });
		if (key && reviewBatch) {
			if (
				!steeringMessageSchema.shape.id.safeParse(result?.id).success ||
				result.sessionId !== id ||
				result.content !== content ||
				result.sourceClient !== "WEB"
			) {
				throw new Error("尚未收到相符的審查回執，請重試。");
			}
			reviewRetries.delete(key);
			try {
				if (sessionStorage.getItem(key) === reviewBatch.requestId) sessionStorage.removeItem(key);
			} catch {
				console.warn("無法清除已傳送的審查重試識別碼。");
			}
		}
		if (sid !== id || sha !== revision) return;
		if (noteSeqs) selectedNotes = selectedNotes.filter((seq) => !noteSeqs.includes(seq));
		receipt = "已將 " + (noteSeqs?.length ?? 1) + " 則評論傳給 agent";
	}
	onMount(() => {
		let disposed = false;
		const mobile = matchMedia("(max-width: 767px)");
		const desktop = matchMedia("(min-width: 1152px)");
		const layout = () => {
			wide = desktop.matches;
			if (!wide) expanded = false;
		};
		layout();
		desktop.addEventListener("change", layout);
		window.addEventListener("keydown", shortcut);
		const adjust = (height: number) => {
			// Browser zoom and device pixel rounding can leave a fractional gap.
			keyboardInset = mobile.matches && height > 1 ? height : 0;
		};
		const measure = () => {
			phone = mobile.matches;
			adjust(currentSoftKeyboardHeight());
		};
		measure();
		mobile.addEventListener("change", measure);
		const unsubscribe = subscribeSoftKeyboard(adjust, () => adjust(0));
		// A browser can cache the whole document without unmounting Svelte.
		let reconnect = false;
		const disconnect = () => {
			reconnect = !!feed;
			projectListVersion++;
			clearTimeout(retryFeed);
			feed?.close();
			feed = undefined;
			disconnectIde();
		};
		const restore = (event: PageTransitionEvent) => {
			if (!event.persisted) return;
			measure();
			void refreshProjectList();
			if (reconnect && !feed) watch(sid);
		};
		window.addEventListener("pagehide", disconnect);
		window.addEventListener("pageshow", restore);
		void refreshProjectList();
		void (async () => {
			try {
				const [list, models] = await Promise.all([api("sessions?approvals=counts"), api("models")]);
				if (disposed) return;
				sessions = list;
				images = models.images === true;
				repos = models.data.map((m: { id: string }) =>
					m.id.replace(/^scrapyard\//, "").replace(/ \(remote\)$/, "")
				);
				repo = repos[0] ?? "";
				const q = new URLSearchParams(location.search);
				const id = q.get("session");
				if (!disposed) {
					const selected = sessions.find((s) => s.id === id);
					const wantsSettings = q.get("view") === "settings";
					await select(
						selected?.id ??
							((wantsSettings ||
								["workflow", "changes", "board", "verification", "promote"].includes(
									q.get("view") ?? ""
								)) &&
							id
								? ""
								: (sessions.find((s) => !s.archived)?.id ?? ""))
					);
					ready = true;
					if (q.get("view") === "changes" && route) await showChanges();
					if (q.get("view") === "workflow" && route) switchView("workflow");
					if (q.get("view") === "board" && route) switchView("board");
					if (q.get("view") === "verification" && route) switchView("verification");
					if (q.get("view") === "tasks") await openCenter();
					if (q.get("view") === "projects") {
						const project = q.get("project") ?? "";
						await openCenter(
							true,
							false,
							/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(project) ? project : ""
						);
					}
					if (q.get("view") === "glimmer") await openImprovement();
					if (q.get("view") === "promote") {
						if (selected && sid === id && promotable) reviewChat();
						else message = "請先開啟尚未連結儲存庫的一般對話，並完成一輪聊天。";
					}
					if (wantsSettings) await openSettings(settingsSection(q.get("section")));
				}
			} catch (e) {
				message = String(e);
			}
		})();
		return () => {
			disposed = true;
			mobile.removeEventListener("change", measure);
			desktop.removeEventListener("change", layout);
			window.removeEventListener("keydown", shortcut);
			unsubscribe();
			window.removeEventListener("pagehide", disconnect);
			window.removeEventListener("pageshow", restore);
			disconnect();
		};
	});
	let title = $derived(
		conversationHeading(current?.title || current?.plan?.objective || current?.repoId || "新對話")
	);
	const stepsDone = $derived(
		route?.workflowMode === "ACT" &&
			route.status === "RUNNING" &&
			route.steps.length > 0 &&
			route.steps.every((step) => step.status === "DONE") &&
			!workbench?.approvals.length &&
			!workbench?.controls.paused
	);
	const runState = $derived(
		workbench?.controls.paused ? "PAUSED" : stepsDone ? "STEPS_DONE" : (route?.status ?? "IDLE")
	);
	const pendingPlan = $derived(route?.status === "WAITING_APPROVAL");
	const planEchoId = $derived.by(() => {
		if (!route || !pendingPlan) return;
		const echo = planEnvelope(sid, route.steps);
		const projectEcho =
			route.planSeq && current?.plan?.summary
				? projectPlanEnvelope(sid, current.plan.summary, route.planSeq, route.steps)
				: undefined;
		return chatMessages.findLast(
			(m) =>
				m.from === "assistant" &&
				(m.content === echo || (!!projectEcho && m.content === projectEcho))
		)?.id;
	});
	let toolPopup = $state<HTMLDivElement>();
	function closeTools() {
		toolPopup?.hidePopover();
	}
	function positionTools(e: MouseEvent) {
		if (!toolPopup) return;
		const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
		toolPopup.style.left = Math.max(8, Math.min(window.innerWidth - 212, box.left)) + "px";
		toolPopup.style.bottom = window.innerHeight - box.top + 6 + "px";
	}
	const syncLabel = $derived(
		live === "online" ? "即時同步中" : live === "connecting" ? "正在連線" : "同步中斷，正在重新連線"
	);
	function switchSurface(next: boolean) {
		closeMobileNav();
		workbenchFailed = false;
		terminalOpen = false;
		selectedSurface = next;
		replaceState(workspacePath + settingsUrl(settings), page.state);
	}
	function dispatchWorkbench(intent: WorkbenchIntent, id?: string) {
		if (intent === "lightweight") {
			switchSurface(false);
			return;
		}
		if (!ready || working) return;
		switch (intent) {
			case "newChat":
				void action(create);
				return;
			case "projects":
				openSidebarProject(id);
				return;
			case "tasks":
				void openCenter();
				return;
			case "commands":
				openCommands();
				return;
			case "plugins":
			case "assembly":
				void openSettings(intent);
				return;
			case "terminal":
				if (current?.repoId) terminalOpen = !terminalOpen;
				return;
			case "chat":
			case "workflow":
			case "board":
			case "changes":
			case "verification":
				if (route) switchView(intent);
				return;
			case "select":
			case "rename":
			case "archive":
			case "restore": {
				const conv = conversations.find((row) => row.id === id);
				if (!conv) return;
				if (intent === "select") {
					if (conv.id !== sid) void action(() => select(conv.id));
					else switchView("chat");
				} else organization = { conv, action: intent };
			}
		}
	}
	const renderer = $derived<WorkbenchHost | undefined>(
		orca
			? {
					projection: {
						labels: workbenchLabels,
						projects: projectList,
						projectsLoading,
						projectsUnavailable,
						sessions: conversations.map(
							({ id, title, repoId, archived, pendingDecisions, updatedAt }) => ({
								id,
								title,
								repoId,
								archived,
								pendingDecisions,
								updatedAt: updatedAt.getTime(),
							})
						),
						id: sid,
						title,
						ready: ready && !working,
						menuRequest,
						hasRoute: !!route,
						hasRepo: !!current?.repoId,
						showTerminal: terminalOpen,
						view: tab,
						progress: {
							done: route?.steps.filter((step) => step.status === "DONE").length ?? 0,
							total: route?.steps.length ?? 0,
						},
						connection: syncLabel,
						online: live === "online",
						fallback: base + "/workspaces" + settingsUrl(settings),
					},
					dispatch: dispatchWorkbench,
					failed: () => {
						switchSurface(false);
						workbenchFailed = true;
					},
				}
			: undefined
	);
	const views = [
		{ id: "chat", label: chatLabels.chat, icon: ChatIcon },
		{ id: "workflow", label: chatLabels.workflow, icon: FlowIcon },
		{ id: "board", label: chatLabels.board, icon: BoardIcon },
		{ id: "changes", label: chatLabels.changes, icon: DiffIcon },
		{ id: "verification", label: chatLabels.verification, icon: VerifyIcon },
	] as const;
	const commands = $derived.by(() => {
		const items: WorkspaceCommand[] = [];
		items.push(
			{
				id: "portfolio",
				group: "工作區",
				label: chatLabels.projects,
				keywords: "專案管理 專案工作 工作項目 交付 驗收",
				icon: FolderIcon,
				run: () => void openCenter(true),
			},
			{
				id: "tasks",
				group: "工作區",
				label: chatLabels.taskCenter,
				keywords: "任務中心 快速規劃 待核准",
				icon: PlanIcon,
				run: () => void openCenter(),
			}
		);
		if (ready && improvementAvailable)
			items.push({
				id: "glimmer",
				group: "工作區",
				label: "Glimmer 自主改進進度",
				keywords: "背景任務 自我改進",
				icon: ActivityIcon,
				run: openImprovement,
			});
		items.push({
			id: "assembly",
			group: "工作區",
			label: workbenchLabels.assembly,
			keywords: "graph",
			icon: AssemblyIcon,
			run: () => void openSettings("assembly"),
		});
		if (!working && !sending)
			items.push({
				id: "projects",
				group: "工作區",
				label: chatLabels.repositories,
				keywords: "環境 建置 同步 repo",
				icon: FolderIcon,
				run: () => openRepositories(),
			});
		if (promotable && !promotionBusy)
			items.push({
				id: "promote",
				group: "目前對話",
				label: "轉為專案",
				icon: AddProject,
				keywords: "建立 儲存庫 repo 專案 工作",
				run: reviewChat,
			});
		if (route) {
			for (const v of views)
				items.push({
					id: v.id,
					group: "目前對話",
					label: v.label,
					icon: v.icon,
					keywords:
						v.id === "workflow"
							? "計畫 指引 暫緩 plan"
							: v.id === "changes"
								? "diff review 檔案 審查"
								: "",
					run: () => switchView(v.id),
				});
			items.push(
				{
					id: "controls",
					group: "目前對話",
					label: "執行控制",
					icon: SettingsIcon,
					keywords: "暫停 繼續 重試",
					run: () => void openShortcut("controls"),
				},
				{
					id: "runs",
					group: "目前對話",
					label: "Agent 執行紀錄",
					icon: HistoryIcon,
					run: () => void openShortcut("runs"),
				},
				{
					id: "diagnostics",
					group: "目前對話",
					label: chatLabels.diagnostics,
					icon: TerminalIcon,
					run: () => void openShortcut("diagnostics"),
				}
			);
		}
		if (ready && !working && !sending && !attachmentBusy)
			items.push({
				id: "draft",
				group: "目前對話",
				label: "跨裝置草稿",
				icon: DraftIcon,
				run: () => void action(shareDraft),
			});
		if (sid)
			items.push({
				id: "side",
				group: "目前對話",
				label: "側邊提問",
				icon: SideIcon,
				keywords: "btw",
				run: () => openSide(),
			});
		if (route)
			for (const step of route.steps)
				items.push({
					id: "step-" + step.id,
					group: "流程節點",
					label: step.title,
					icon: FlowIcon,
					keywords: "指引 " + workflowState(step.status).label,
					run: () => jumpToStep(step.id),
				});
		for (const p of settingsPages) {
			if (p.id === "assembly") continue;
			items.push({
				id: p.id,
				group: "工作區設定",
				label: p.label,
				icon: p.icon,
				run: () => void openSettings(p.id),
			});
		}
		return items;
	});
</script>

<svelte:head><title>{title} · Scrapyard</title></svelte:head>

{#snippet attachmentsBar()}
	<WorkspaceAttachmentList
		files={attachments}
		disabled={working || sending}
		pending={attachmentBusy}
		error={attachmentError}
		onchange={changeAttachments}
	/>
	{#if attachments.length}
		<p class="mx-3 mt-1 text-xs text-gray-600 dark:text-gray-300">
			{current?.repoId
				? "附件內容可能保留在專案計畫或後續指示中。"
				: "只在本次提問傳送附件，歷史保留檔名與大小。"}
		</p>
	{/if}
{/snippet}
{#snippet composerTools()}
	<div
		class="flex h-10 min-w-0 items-center gap-0.5 pr-12 pb-2 pl-1.5 text-xs text-gray-600 sm:gap-1.5 sm:pl-3 dark:text-gray-300"
	>
		{#key sid}
			<WorkspaceAttachments
				bind:this={picker}
				files={attachments}
				images={images && !current?.repoId}
				disabled={!ready || working || sending}
				onchange={changeAttachments}
				onstatus={(pending, error) => {
					attachmentBusy = pending;
					attachmentError = error;
				}}
			/>
		{/key}
		{#if current?.repoId}
			<button
				type="button"
				class="project-chip min-w-0"
				disabled={!route}
				onclick={() => switchView("board")}
				title="開啟專案看板"><FolderIcon /> <span class="truncate">{current.repoId}</span></button
			>
		{:else if promotable}
			<button
				type="button"
				class="project-chip shrink-0"
				class:compact={improvementAvailable}
				disabled={promotionBusy}
				onclick={reviewChat}
				title={attachments.some((f) => f.type !== "text/plain")
					? "請先移除草稿中的圖片"
					: "加入既有專案或新建儲存庫"}><AddProject />轉為專案</button
			>
		{:else if ready && repos.length}
			<FolderIcon class="hidden size-4 shrink-0 sm:block" />
			<select
				aria-label="選擇儲存庫"
				bind:value={repo}
				class="max-w-[45%] min-w-0 truncate rounded bg-transparent py-1 dark:bg-gray-800"
				>{#each repos as r}<option>{r}</option>{/each}</select
			>
			<button
				type="button"
				class="project-chip shrink-0"
				aria-label="連結儲存庫"
				title="連結儲存庫"
				disabled={working ||
					sending ||
					!repo ||
					attachmentBusy ||
					attachments.some((f) => f.type !== "text/plain")}
				onclick={() => action(bindProject)}
				><AddProject class="sm:hidden" /><span class="hidden sm:inline">連結儲存庫</span></button
			>
		{:else if !ready}<ChatIcon class="size-4" />一般對話{/if}
		{#if ready}
			<button
				class="project-chip utility"
				type="button"
				aria-label="更多對話工具"
				title="更多對話工具"
				popovertarget="composer-tools"
				onclick={positionTools}><MoreTools /></button
			>
			<div id="composer-tools" class="composer-menu" popover="auto" bind:this={toolPopup}>
				{#if !current?.repoId}
					{#key sid}<ScrapyardThinking
							{sid}
							{api}
							disabled={working || sending}
							save={saveThinking}
						/>{/key}
				{/if}
				<button
					type="button"
					disabled={working || sending}
					onclick={() => {
						closeTools();
						openRepositories();
					}}><SettingsIcon />{chatLabels.repositories}</button
				>
				<button
					type="button"
					disabled={working || sending || attachmentBusy}
					onclick={() => {
						closeTools();
						action(shareDraft);
					}}><DraftIcon />跨裝置草稿</button
				>
				{#if sid}<button
						type="button"
						onclick={() => {
							closeTools();
							openSide();
						}}><SideIcon />側邊提問</button
					>{/if}
			</div>
			{#if improvementAvailable}
				<button
					type="button"
					class="project-chip improvement-link"
					aria-label="開啟 Glimmer 進度"
					title="Glimmer 自主改進進度"
					aria-haspopup="dialog"
					onclick={openImprovement}><ActivityIcon />Glimmer 進度</button
				>
			{/if}
		{/if}
	</div>
{/snippet}
{#snippet footer()}
	{#if sending}正在送出…{:else if route && !pendingPlan}<span
			class="sy-state"
			data-tone={workflowState(runState).tone}
			>{workflowState(route.workflowMode).label} · {workflowState(runState).label}</span
		>{:else if !route}一般對話{/if}
	<span class="ml-auto hidden sm:inline">Shift + Enter 換行</span>
{/snippet}
{#snippet approval()}
	{#if route && pendingPlan}
		{@const planSeq = route.planSeq}
		<section
			class="plan-card"
			class:standalone={!chatMessages.length}
			aria-label={chatLabels.planApproval}
		>
			<div class="plan-heading">
				<h2><span></span>{chatLabels.planApproval}</h2>
				{#if tab !== "workflow"}<button class="guide" onclick={() => switchView("workflow")}
						>在流程圖加指引</button
					>{/if}
			</div>
			{#if !chatMessages.length}<p>{route.objective || title}</p>{/if}
			{#if planEchoId && current?.plan?.summary}<p>{current.plan.summary}</p>{/if}
			{#snippet stepList()}
				<ol>
					{#each route?.steps ?? [] as step, i}<li>
							<button type="button" onclick={() => jumpToStep(step.id)}
								><span>{i + 1}</span>{step.title}</button
							>
							{#if step.verification}<p>驗證 · {step.verification}</p>{/if}
						</li>{/each}
				</ol>
			{/snippet}
			{#if route.steps.length > 3}<details>
					<summary>查看計畫 · {route.steps.length} 項任務</summary>{@render stepList()}
				</details>
			{:else}{@render stepList()}{/if}
			<div class="decide">
				<button
					class="approve"
					disabled={working || !planSeq}
					onclick={() => action(() => command("approval", { approved: true, planSeq }))}
					><Approve />{chatLabels.approvePlan}</button
				>
				<button
					disabled={working || !planSeq}
					onclick={() => action(() => command("approval", { approved: false, planSeq }))}
					><Return />{chatLabels.rejectPlan}</button
				>
			</div>
		</section>{/if}
{/snippet}
{#snippet agentActivity(anchor: string | null)}
	{#each activity.get(anchor) ?? [] as { group, offset } (group.key)}
		<AgentActivity {group} {offset} />
	{/each}
{/snippet}

{#snippet planPreview()}
	{#if route}
		<section class="plan-preview" aria-label="計畫摘要">
			<div class="plan-line"><PlanIcon />計畫摘要</div>
			<h2>{route.objective || title}</h2>
			<p>任務拆解 · {route.steps.length} 項</p>
			<ol>
				{#each route.steps as task}
					<li>
						<button type="button" title="查看節點與預排指引" onclick={() => jumpToStep(task.id)}>
							<span class="mark"><FlowIcon /></span>
							<span
								><b>{task.title}</b>{#if tab !== "board" && task.verification}<small
										>{task.verification}</small
									>{/if}</span
							>
						</button>
					</li>
				{/each}
			</ol>
		</section>
	{/if}
{/snippet}
{#snippet introduction(fill: (prompt: string) => void)}
	<p class="mx-auto -mt-5 max-w-sm px-3 text-sm leading-relaxed text-gray-600 dark:text-gray-300">
		{#if current?.repoId}
			已連結 {current.repoId}，描述想做的變更，先看計畫再執行。
		{:else}
			直接提問或加入附件。聊出方向後，可以把這段對話轉為專案。
		{/if}
	</p>
	<div class="flex flex-wrap justify-center gap-2">
		<button class="suggestion" type="button" onclick={() => fill("請幫我規劃實作步驟：" + draft)}
			><PlanIcon />規劃實作</button
		>
		<button class="suggestion" type="button" onclick={() => fill("請幫我解釋這段程式碼：" + draft)}
			><CodeIcon />解釋程式碼</button
		>
	</div>
{/snippet}

{#if commandsOpen}<WorkspaceCommands {commands} dismiss={() => (commandsOpen = false)} />{/if}
{#if sharing && sid}
	<SharedDraft
		{sid}
		{title}
		{draft}
		{api}
		onapply={(content) => {
			draft = content;
		}}
		onclose={closeDraft}
	/>
{/if}
{#if side && side.sid === sid}
	<ScrapyardSideChat
		{sid}
		{api}
		initial={side.initial}
		sourceSeq={side.sourceSeq}
		oninsert={insertSide}
		onclose={() => (side = undefined)}
	/>
{/if}
{#if branch}<BranchConversation
		request={branch.request}
		excerpt={branch.excerpt}
		onconfirm={confirmBranch}
		oncancel={() => (branch = undefined)}
	/>{/if}
{#if organization}<OrganizeConversation
		{...organization}
		submit={organize}
		onclose={() => (organization = undefined)}
	/>{/if}
{#if settings}
	<ScrapyardSettings
		{api}
		{sessions}
		{sid}
		section={settings}
		onsection={changeSettings}
		onclose={() => changeSettings()}
	/>
{/if}
{#if taskCenter}
	<ScrapyardTaskCenter
		{api}
		revision={taskRevision}
		initialProjects={showProjects}
		initialImprovement={showImprovement}
		{catalogRevision}
		{addedRepo}
		{selectedProject}
		{sid}
		live={syncLabel}
		onvisit={visitTask}
		onclose={closeCenter}
		onprojectroute={setProjectRoute}
		onprojects={openRepositories}
	/>
{/if}
{#if fleetOpen}
	<ScrapyardIdeFleet
		{sessions}
		{sid}
		load={(signal) => api("workspace/nodes", undefined, undefined, signal)}
		onvisit={visitIde}
		onclose={() => (fleetOpen = false)}
	/>
{/if}
{#if promotion}
	<ScrapyardPromote
		{api}
		source={promotion}
		{addedRepo}
		onimport={openRepositories}
		onclose={() => (promotion = undefined)}
		onjoined={joinedProject}
		onbind={async (id, target, sha) => {
			if (sid !== id) throw Error("對話已切換。");
			const bound = await api("workspace/projects/open", {
				sessionId: id,
				repoId: target,
				sha,
				base: "head",
			});
			if (bound.id !== id || sid !== id) throw Error("對話已切換。");
			await visitProject(id);
			promotion = undefined;
		}}
	/>
{/if}
{#if manageProjects}
	<ScrapyardProjects
		{api}
		{sessions}
		{sid}
		initial={current?.repoId || repo}
		target={sourceTarget}
		onadded={taskCenter || promotion ? returnFromCatalog : undefined}
		onscan={scanned}
		onvisit={visitProject}
		onclose={() => returnFromCatalog()}
	/>
{/if}
<ChatLayout
	workbench={renderer}
	{title}
	{keyboardInset}
	navigationLabel="對話清單"
	onnewchat={() => action(create)}
>
	{#snippet mobileStatus()}
		<button
			type="button"
			class="flex size-9 shrink-0 items-center justify-center"
			aria-label="快速操作"
			aria-haspopup="dialog"
			onclick={openCommands}><CommandIcon class="size-5" /></button
		>
		<button
			class="flex size-10 shrink-0 items-center justify-center"
			aria-label={chatLabels.taskCenter}
			aria-haspopup="dialog"
			onclick={() => openCenter()}><PlanIcon class="size-5" /></button
		>
		<span class="connection-dot shrink-0" data-live={live} role="status" title={syncLabel}
			><span class="sr-only">{syncLabel}</span></span
		>
	{/snippet}
	{#snippet navigation()}
		<NavMenu
			{conversations}
			user={null}
			workspace={{
				id: sid,
				newChat: () => action(create),
				organize: (conv, action) => (organization = { conv, action }),
				tasks: () => openCenter(),
				projectList,
				projectsLoading,
				projectsUnavailable,
				projects: openSidebarProject,
				settings: () => openSettings(),
				assembly: () => openSettings("assembly"),
				workbench: page.data?.orcaAvailable ? () => switchSurface(true) : undefined,
				select: (id) => action(() => select(id)),
			}}
		/>
	{/snippet}
	<main data-sy-shell class="isolate flex min-h-0 min-w-0 flex-col overflow-hidden" class:split>
		{#if !orca}
			<header class="workspace-header" class:with-views={!!route}>
				<div class="identity">
					<h1 {title}>{title}</h1>
					{#if current?.repoId}<span><FolderIcon />{current.repoId}</span>{/if}
				</div>
				<button
					type="button"
					aria-label="快速操作"
					aria-haspopup="dialog"
					aria-keyshortcuts="Control+k Meta+k"
					title="快速操作 (Ctrl / ⌘ + K)"
					class="command-trigger"
					onclick={openCommands}><CommandIcon /><span>快速操作</span><kbd>⌘ / Ctrl K</kbd></button
				>
				<span
					role="status"
					class="sync-status inline-flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400"
					><span class="connection-dot" data-live={live}></span>{syncLabel}</span
				>
				{#if route}<button
						class="inspect-trigger"
						aria-pressed={panelVisible}
						aria-label={chatLabels.details}
						title={panelVisible ? "收合工作詳情" : "上次檢視或工作流程"}
						onclick={() => switchView(panelVisible ? "chat" : lastView)}
						><InspectIcon />{chatLabels.details}</button
					>{/if}
			</header>
		{/if}
		{#if ready}
			<ScrapyardIde
				bind:this={idePanel}
				session={current?.id ?? ""}
				{ide}
				{api}
				offline={live === "offline"}
				onfleet={() => (fleetOpen = true)}
			/>
		{/if}
		<ScrapyardBranchTree
			{sid}
			{sessions}
			disabled={working}
			onselect={(id) => {
				const source = current?.branchFrom;
				void action(() => (source?.sessionId === id ? backToSource(source) : select(id)));
			}}
		/>
		{#if current?.archived}<div class="archived-note">
				<span>對話已封存</span><button
					onclick={() => {
						const conv = conversations.find((c) => c.id === sid);
						if (conv) organization = { conv, action: "restore" };
					}}>還原至最近</button
				>
			</div>{/if}
		{#if joined?.id === sid && joined && route && !route.steps.length}
			<div class="joined" role="status">
				<span
					>已加入「<button
						type="button"
						aria-label="查看已加入的專案"
						onclick={() => joined && openCenter(true, false, joined.projectId)}
						>{joined.name}</button
					>」 · 送出需求後開始規劃</span
				>
				<button
					type="button"
					onclick={() => {
						if (joined) draft = [draft, joined.objective].filter(Boolean).join("\n\n");
						joined = undefined;
					}}>將目標加入草稿</button
				>
				<button type="button" aria-label="關閉專案提示" onclick={() => (joined = undefined)}
					>×</button
				>
			</div>
		{/if}
		{#if workbenchFailed}<div class="archived-note" role="status">
				Orca 工作台無法載入，已保留對話並切換至輕量聊天。<button
					onclick={() => (workbenchFailed = false)}>關閉</button
				>
			</div>{/if}
		{#if message || chatError}<p
				class="mx-5 my-1 text-sm text-red-700 dark:text-red-300"
				role="alert"
			>
				{message || chatError}
			</p>{/if}
		{#if output && (!panelVisible || split)}
			<details class="sy-output" data-tone={output.tone} aria-label="模型輸出紀錄">
				<summary>{output.cap} <span aria-live="polite">{output.status}</span></summary>
				<p>{output.detail}</p>
			</details>
		{/if}
		<div class="deck">
			{#if route && (stepsDone || route.status === "COMPLETED" || route.status === "FAILED" || workbench?.approvals.length || route.steps.some((step) => step.status === "BLOCKED"))}
				<div class="decisions scrollbar-custom max-h-[28dvh] shrink-0 overflow-auto px-5 md:px-8">
					{#if stepsDone}<div class="outcome">
							<b>{workflowState("STEPS_DONE").label}</b> · {route.steps.length}/{route.steps.length}
							<button onclick={() => switchView("changes")}>檢視變更</button>
							<button onclick={() => switchView("verification")}>查看驗證</button>
						</div>
					{:else if route.status === "COMPLETED" || route.status === "FAILED"}<div class="outcome">
							<b>{route.status === "COMPLETED" ? "任務已完成" : "任務需要處理"}</b> · {route.steps.filter(
								(t) => t.status === "DONE"
							).length}/{route.steps.length} 個步驟完成
							{#if route.steps.some((t) => t.status === "BLOCKED")}
								· {route.steps.filter((t) => t.status === "BLOCKED").length} 個步驟受阻{/if}
						</div>{/if}
					{#each workbench?.approvals ?? [] as a (a.id)}<div class="decision">
							<strong>需要授權 · {a.tool}</strong>
							<p>{a.summary}</p>
							<button
								disabled={working}
								onclick={() => action(() => command("approvals/" + a.id, { approved: true }))}
								>{chatLabels.allowOnce}</button
							>
							<button
								disabled={working}
								onclick={() => action(() => command("approvals/" + a.id, { approved: false }))}
								>{chatLabels.rejectOnce}</button
							>
						</div>{/each}
					{#if route.steps.some((step) => step.status === "BLOCKED") && tab === "chat"}<button
							onclick={() => switchView("board")}>有任務受阻，查看任務看板</button
						>{/if}
				</div>
			{/if}
			<div
				class="chat-pane isolate min-h-0 flex-1"
				aria-busy={!ready}
				inert={!ready}
				hidden={panelVisible && !split}
			>
				<ChatWindow
					currentModel={harness}
					models={[harness]}
					messages={chatMessages}
					bind:draft
					onmessage={send}
					workspace={{
						id: sid,
						submitting: !ready || sending || working || attachmentBusy,
						attachments: {
							add: (files) => {
								void picker?.add(files);
							},
						},
						attachmentsBar,
						sendLabel: chatLabels.send,
						placeholder: !ready
							? "正在載入對話…"
							: current?.repoId
								? "輸入開發需求或接續指令…"
								: "輸入訊息…",
						loadEarlier: older ? () => action(loadOlder) : undefined,
						activity: activity.size ? agentActivity : undefined,
						turnActions,
						tools: composerTools,
						footer,
						introduction,
						planEchoId,
						approval: pendingPlan ? approval : undefined,
						planPreview: pendingPlan ? approval : route?.steps.length ? planPreview : undefined,
					}}
				/>
			</div>
			{#if route && current && (panelVisible || visitedFlow)}
				<aside class="inspector" hidden={!panelVisible} aria-label="對話工具面板">
					<div class="panel-head">
						<div>
							<InspectIcon />
							<h2>{phone || orca ? views.find((v) => v.id === tab)?.label : chatLabels.details}</h2>
						</div>
						{#if wide}
							<button
								aria-label={expanded ? "並排顯示" : "展開面板"}
								title={expanded ? "並排顯示" : "展開面板"}
								onclick={() => (expanded = !expanded)}
								>{#if expanded}<Shrink />{:else}<Expand />{/if}</button
							>
						{/if}
						<button aria-label="關閉面板" title="關閉面板" onclick={() => switchView("chat")}
							><Close /></button
						>
					</div>
					{#if !orca}<nav aria-label="工作階段檢視" class="views">
							{#each views as v}{#if v.id !== "chat"}<button
										type="button"
										aria-pressed={tab === v.id}
										aria-label={v.label}
										onclick={() => switchView(v.id)}
										>{v.id === "board"
											? "看板"
											: v.id === "workflow"
												? "流程"
												: v.id === "changes"
													? "變更"
													: "驗證"}</button
									>{/if}{/each}
						</nav>{/if}
					{#each views as v}{#if !phone && v.id === tab}<h3 class="sr-only">
								{v.label}
							</h3>{/if}{/each}
					<div bind:this={boardPanel} class="board scrollbar-custom min-h-0 flex-1 overflow-auto">
						<div class="content mx-auto grid max-w-6xl gap-3">
							{#if visitedFlow}
								<div hidden={tab !== "workflow"} class="min-w-0">
									{#key sid}<ScrapyardWorkflow
											{sid}
											{api}
											active={tab === "workflow"}
											compact={split || phone}
											target={focusedTask}
											reuse={reusePlan}
											busy={working || sending}
											project={current.repoId}
											revision={workflowRevision}
											openBoard={() => switchView("board")}
										/>{/key}
								</div>
							{/if}
							{#if tab === "verification"}
								{#key sid}<ScrapyardVerification
										{sid}
										repo={current.repoId}
										{route}
										checkpoint={checkpoints[0]?.sha}
										{api}
										changes={() => switchView("changes")}
									/>{/key}
							{:else if tab === "board"}
								<button class="tools" onclick={() => switchView("workflow")}
									><FlowIcon />工作流程與預排指引</button
								>
								<div class="lanes">
									{#each lanes as lane}<section>
											<h3>
												<span class="sy-state" data-tone={workflowState(lane).tone}
													>{workflowState(lane).label}</span
												>
												<small>{route.steps.filter((t) => t.status === lane).length}</small>
												{#if live === "offline"}<a
														href={base +
															"/workspaces/login" +
															(sid ? "?session=" + sid + (orca ? "&surface=orca" : "") : "")}
														>重新登入</a
													>{/if}
											</h3>
											{#each route.steps.filter((t) => t.status === lane) as task}<article>
													<b
														><button
															class="step-link"
															title="查看節點與預排指引"
															onclick={() => jumpToStep(task.id)}>{task.title}</button
														></b
													>{#if task.verification}<p>
															{task.verification}
														</p>{/if}{#if task.error}<p>{task.error}</p>{/if}
												</article>{/each}
										</section>{/each}
								</div>
								<details data-workspace-section="runs">
									<summary>Agent 執行紀錄 · {route.agentRuns.length}</summary>
									{#each route.agentRuns as run (run.id)}<article>
											<b>{run.role}</b> · {workflowState(run.status).label} · {run.modelId}
										</article>{/each}
								</details>
								<details>
									<summary>隔離工作區</summary><code>{current.worktreePath}</code>
									<p>工作階段 <code>{sid}</code></p>
								</details>
								{#key sid}
									{#if workbench}<ScrapyardOperations
											{sid}
											{ide}
											state={workbench}
											mode={route.workflowMode}
											status={route.status}
											blocked={route.steps.some((s) => s.status === "BLOCKED")}
											{operate}
										/>{/if}
									<ScrapyardDiagnostics id={sid} />
								{/key}
							{:else if route && tab === "changes"}
								<h2>Checkpoint 差異與逐行評論</h2>
								{#if checkpoints.length}
									<div class="tools">
										<label
											>Checkpoint<select
												disabled={working}
												value={sha}
												onchange={(e) => action(() => selectSha(e.currentTarget.value, true))}
												>{#each checkpoints as c}<option
														value={c.sha}
														title={c.label + " · " + c.sha}
														>{checkpointLabel(c.label)} · {c.sha.slice(0, 8)}</option
													>{/each}</select
											></label
										>
										{#if files.length}<label class="desktop-files"
												>檔案<select
													disabled={working}
													value={file}
													onchange={(e) => chooseFile(e.currentTarget.value)}
													>{#each files as f}<option>{f}</option>{/each}</select
												></label
											>
											<button
												type="button"
												class="mobile-files"
												disabled={working}
												onclick={() => (showFiles = true)}
												aria-haspopup="dialog"
												aria-label="選擇變更檔案"
											>
												<FilesIcon /><span>{file}</span><small
													>{files.indexOf(file) + 1} / {files.length}</small
												><ChevronDown />
											</button>
											{#if showFiles}
												<MobileDiffReviewFilesSheet
													{files}
													current={file}
													inset={keyboardInset}
													onselect={chooseFile}
													onclose={() => (showFiles = false)}
												/>
											{/if}
										{/if}
									</div>
									{#if receipt}<p role="status">{receipt}</p>{/if}
									{#if view}
										<ScrapyardReview
											{view}
											{notes}
											busy={working}
											bind:draft={anchor}
											bind:selected={selectedNotes}
											onsave={() => action(comment)}
											onsend={(content, noteSeqs) => action(() => sendReview(content, noteSeqs))}
										/>
									{:else if !files.length}<p>這個 checkpoint 沒有可審查的檔案變更。</p>{/if}
								{:else}<p>Agent 產生 checkpoint 後，這裡會顯示 diff。</p>{/if}
							{/if}
						</div>
					</div>
				</aside>
			{/if}
		</div>
		{#if terminalOpen && current?.repoId}
			{#key sid + "/" + route?.planSeq}
				<WorktreeTerminal
					{sid}
					{api}
					{route}
					archived={!!current.archived}
					close={() => (terminalOpen = false)}
				/>
			{/key}
		{/if}
		{#if route && current}
			{#key sid}
				<MobileHomeTabBar
					active={tab}
					repo={current.repoId}
					inset={keyboardInset}
					pending={pendingDecisions({
						status: route.status,
						pendingToolApprovals: workbench?.approvals.length,
					})}
					blocked={route.steps.filter((step) => step.status === "BLOCKED").length}
					runs={route.agentRuns.length}
					onselect={switchView}
					onshortcut={openShortcut}
				/>
			{/key}
		{/if}
	</main>
</ChatLayout>

<style>
	.outcome button {
		margin-left: 0.75rem;
		text-decoration: underline;
		text-underline-offset: 0.2rem;
		padding-block: 0.25rem;
	}
	.chat-pane:not([hidden]) {
		display: grid;
	}
	.chat-pane :global(form:has(textarea:focus-visible)) {
		outline: 2px solid var(--sy-accent);
		outline-offset: 2px;
	}
	.chat-pane :global(textarea:focus-visible) {
		outline: none;
	}

	.workspace-header {
		display: flex;
		align-items: center;
		flex: none;
		gap: 1rem;
		min-height: 62px;
		padding: 8px 24px;
		border-bottom: 1px solid color-mix(in srgb, var(--sy-border) 44%, transparent);
	}
	.identity {
		flex: 1;
		min-width: 0;
	}
	.identity h1,
	.identity span {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.identity h1 {
		font-size: 16px;
		font-weight: 650;
		line-height: 1.5;
	}
	.identity span {
		color: var(--sy-muted);
		font-size: 12px;
	}
	.identity :global(svg) {
		display: inline-block;
		vertical-align: -2px;
		margin-right: 6px;
		width: 14px;
		height: 14px;
	}
	.inspect-trigger {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
		padding: 8px 12px;
		border-radius: 9px;
		font-size: 14px;
		font-weight: 550;
	}
	.inspect-trigger :global(svg) {
		width: 17px;
		height: 17px;
	}
	.inspect-trigger:hover,
	.inspect-trigger[aria-pressed="true"] {
		background: var(--soft);
		color: var(--sy-accent);
	}
	.views {
		display: flex;
		gap: 4px;
		flex: none;
		padding: 0 14px;
		border-bottom: 1px solid var(--divider);
	}
	.workspace-header .sync-status {
		margin-left: auto;
		order: 2;
		white-space: nowrap;
	}
	.archived-note {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 1em;
		color: var(--sy-muted);
		font-size: 13px;
		min-height: 38px;
		background: color-mix(in srgb, var(--sy-border) 15%, transparent);
	}
	.archived-note button {
		color: var(--sy-accent);
		font-weight: 600;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	@media (min-width: 768px) and (max-width: 1023px) {
		.workspace-header {
			gap: 6px;
			padding: 8px 15px;
		}
		.workspace-header .sync-status {
			font-size: 0;
		}

		.workspace-header.with-views .identity {
			max-width: 40%;
			padding-right: 8px;
		}
	}
	.mobile-files {
		display: none;
	}
	.connection-dot {
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 50%;
		background: var(--sy-attention, #805b10);
	}
	.connection-dot[data-live="online"] {
		background: var(--sy-success, #20744e);
	}
	.connection-dot[data-live="offline"] {
		background: var(--sy-error, #a83532);
	}
	.views button,
	.project-chip,
	.suggestion {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
	}
	.views button {
		min-height: 2.7rem;
		padding: 0 0.65rem;
		border-bottom: 2px solid transparent;
		color: var(--color-gray-500);
		font-size: 0.82rem;
	}
	.views button[aria-pressed="true"] {
		border-color: var(--sy-accent);
		color: var(--sy-accent);
		font-weight: 600;
	}
	.views button:hover,
	.suggestion:hover,
	.project-chip:hover {
		background: var(--color-gray-100);
	}
	:global(.dark) :is(.views button, .suggestion, .project-chip):hover {
		background: var(--color-gray-800);
	}

	.project-chip :global(svg),
	.suggestion :global(svg) {
		width: 1rem;
		height: 1rem;
		flex-shrink: 0;
	}
	.project-chip,
	.suggestion {
		max-width: 100%;
		border: 1px solid var(--color-gray-200);
		border-radius: 999px;
		background: white;
		color: var(--color-gray-600);
		padding: 0.22rem 0.65rem;
	}
	.suggestion {
		padding: 0.44rem 0.82rem;
		font-size: 0.82rem;
	}
	:global(.dark) :is(.suggestion, .project-chip) {
		border-color: var(--color-gray-700);
		background: var(--color-gray-800);
		color: var(--color-gray-300);
	}
	.board {
		--panel: white;
		--edge: var(--color-gray-200);
		--wash: var(--color-gray-50);
	}
	:global(.dark) .board {
		--panel: var(--color-gray-900);
		--edge: var(--color-gray-700);
		--wash: var(--color-gray-800);
		color-scheme: dark;
	}
	.board h2 {
		font-size: 1.15rem;
		font-weight: 650;
	}
	.board h3,
	.board summary {
		font-weight: 600;
	}
	.board summary {
		cursor: pointer;
	}
	.board details {
		border-bottom: 1px solid var(--edge);
		padding: 0.5rem 0;
	}
	.board code {
		font-family: ui-monospace, monospace;
		overflow-wrap: anywhere;
	}
	.board label {
		display: grid;
		min-width: 0;
		gap: 0.25rem;
	}
	.board :is(button, select),
	.decisions button {
		max-width: 100%;
		border: 1px solid var(--edge, var(--sy-border));
		border-radius: 0.5rem;
		padding: 0.32rem 0.65rem;
		background: var(--panel, transparent);
		color: inherit;
	}
	.board button:disabled,
	.project-chip:disabled,
	.decisions button:disabled {
		opacity: 0.5;
	}
	.tools {
		display: flex;
		gap: 0.75rem;
		flex-wrap: wrap;
		font-size: 0.85rem;
	}
	.lanes {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr));
		gap: 0.65rem;
	}
	.lanes section {
		background: var(--wash);
		padding: 0.8rem;
		min-height: 6rem;
		border: 1px solid var(--edge);
		border-radius: 0.85rem;
	}
	.lanes h3 {
		display: flex;
		align-items: center;
		justify-content: space-between;
		font-size: 0.85rem;
	}
	.lanes small {
		color: var(--sy-muted);
	}
	.lanes article {
		margin-top: 0.65rem;
		border-radius: 0.6rem;
		border: 1px solid var(--edge);
		padding: 0.7rem;
		background: var(--panel);
		overflow-wrap: anywhere;
	}
	.lanes article p {
		margin-top: 0.3rem;
		font-size: 0.8rem;
		color: var(--sy-muted);
	}
	.decision,
	.outcome {
		border-left: 2px solid var(--sy-attention);
		background: color-mix(in srgb, var(--sy-attention) 8%, transparent);
		padding: 0.45rem 0.8rem;
		margin-top: 0.45rem;
		font-size: 0.83rem;
	}
	.outcome {
		border-color: var(--sy-muted);
		background: transparent;
	}
	.decision button {
		margin: 0.25rem 0.35rem 0 0;
	}
	@media (max-width: 767px) {
		.workspace-header,
		.board label.desktop-files {
			display: none;
		}
		.board .mobile-files {
			display: flex;
			align-items: center;
			width: 100%;
			gap: 0.55rem;
			min-height: 44px;
			text-align: left;
		}
		.mobile-files span {
			flex: 1;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
		.mobile-files small {
			color: var(--sy-muted);
		}
		.mobile-files :global(svg) {
			flex: none;
			width: 1.1rem;
			height: 1.1rem;
		}
		.board > div,
		.tools,
		.tools label {
			min-width: 0;
			max-width: 100%;
			grid-template-columns: minmax(0, 1fr);
		}
		.tools label {
			width: 100%;
		}
		.board select {
			min-height: 44px;
			min-width: 0;
		}
		.lanes {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.lanes section {
			min-height: 4rem;
			padding: 0.7rem;
		}
		.lanes article {
			font-size: 0.87rem;
			padding: 0.55rem;
		}
		.board summary {
			min-height: 44px;
			line-height: 44px;
		}
	}

	.chat-pane :global(form:has(textarea)) {
		border: 1px solid color-mix(in srgb, var(--sy-border) 78%, transparent);
		background: var(--sy-canvas);
		border-radius: 19px;
		box-shadow: 0 2px 6px #072a1a08;
	}
	.chat-pane :global(form button[aria-label="送出"]) {
		height: 36px;
		width: 36px;
		right: 10px;
		bottom: 8px;
		box-shadow: none;
	}
	.chat-pane :global(form button[aria-label="送出"]:enabled) {
		background: #146e5e !important;
		color: white !important;
	}
	.chat-pane :global(form button[aria-label="送出"]:enabled:hover) {
		background: #0e594a !important;
	}
	.joined {
		display: grid;
		grid-template-columns: minmax(0, auto) auto auto;
		gap: 6px;
		align-items: center;
		justify-content: center;
		padding: 8px 14px;
		font-size: 13px;
		background: color-mix(in srgb, var(--sy-accent) 9%, var(--sy-canvas));
		color: var(--sy-text);
		overflow-wrap: anywhere;
	}
	@media (max-width: 520px) {
		.joined {
			grid-template-columns: 1fr auto;
			gap: 0;
			padding: 6px 14px;
		}
		.joined > button:first-of-type {
			grid-column: 1;
			justify-self: start;
			padding-left: 0;
		}
		.joined > button:last-of-type {
			grid-row: 1/3;
			grid-column: 2;
			font-size: 20px;
			min-width: 36px;
			min-height: 36px;
		}
	}
	.joined button {
		font-weight: 600;
		color: var(--sy-accent);
		padding: 3px 6px;
	}
	.chat-pane .project-chip {
		border-color: transparent;
		box-shadow: none;
		min-height: 32px;
		border-radius: 8px;
	}
	.chat-pane .improvement-link {
		flex-shrink: 0;
		margin-inline-start: auto;
		font-weight: 600;
		color: var(--sy-accent);
		background: var(--soft);
		white-space: nowrap;
	}
	.chat-pane .improvement-link:hover {
		background: color-mix(in srgb, var(--sy-accent) 16%, var(--sy-canvas));
	}
	@container (max-width: 385px) {
		.chat-pane :is(.improvement-link, .compact) :global(svg) {
			display: none;
		}
	}
	@container (max-width: 350px) {
		.chat-pane .project-chip.compact,
		.chat-pane .project-chip.improvement-link {
			padding-inline: 2px;
		}
	}
	@media (max-width: 400px) {
		.chat-pane .project-chip {
			padding-inline: 0.38rem;
		}
	}
	.chat-pane .utility {
		padding: 7px;
	}
	.chat-pane .utility :global(svg) {
		height: 18px;
		width: 18px;
	}
	.sy-output {
		padding: 0.2rem clamp(0.85rem, 2vw, 1.5rem);
		border-bottom: 1px solid var(--divider);
	}
	.deck {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		min-width: 0;
	}
	main {
		--tool-width: clamp(378px, 30.4vw, 500px);
		--divider: color-mix(in srgb, var(--sy-border) 50%, transparent);
		--soft: color-mix(in srgb, var(--sy-accent) 9%, var(--sy-canvas));
	}
	.split .deck {
		display: grid;
		grid-template-columns: minmax(0, 1fr) var(--tool-width);
		grid-template-rows: auto minmax(0, 1fr);
	}
	.split .chat-pane {
		grid-column: 1;
		grid-row: 2;
	}
	.chat-pane {
		min-width: 0;
		container-type: inline-size;
	}
	.split .decisions {
		grid-column: 1;
		grid-row: 1;
		padding: 0 18px;
	}
	.inspector:not([hidden]) {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		flex: 1;
	}
	.split .inspector {
		grid-column: 2;
		grid-row: 1/-1;
		border-left: 1px solid var(--divider);
	}
	.panel-head,
	.panel-head > div,
	.command-trigger,
	.plan-line,
	.plan-preview button {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.panel-head {
		padding: 12px 18px 6px;
		gap: 3px;
	}
	.panel-head > div {
		margin-right: auto;
	}
	.panel-head h2 {
		font-weight: 660;
		font-size: 16px;
	}
	.panel-head button {
		padding: 8px;
		border-radius: 7px;
		color: var(--sy-muted);
	}
	.panel-head button:hover,
	.command-trigger:hover,
	.plan-preview button:hover {
		background: var(--soft);
		color: var(--sy-accent);
	}
	.panel-head :global(svg),
	.command-trigger :global(svg),
	.plan-line :global(svg),
	.plan-preview :global(svg),
	.plan-card :global(svg),
	.composer-menu :global(svg) {
		width: 16px;
		height: 16px;
		flex-shrink: 0;
	}
	.command-trigger {
		border: 1px solid var(--divider);
		border-radius: 8px;
		padding: 7px 11px;
		font-size: 13px;
		margin-left: auto;
		white-space: nowrap;
	}
	.command-trigger kbd {
		font-size: 11px;
		font-family: inherit;
		color: var(--sy-muted);
	}
	.workspace-header .sync-status {
		order: 0;
		margin-left: 0;
	}
	.workspace-header.with-views .identity {
		flex: 1;
		min-width: 0;
		max-width: none;
		padding-right: 0;
		border: 0;
	}
	.workspace-header.with-views {
		padding-right: 16px;
	}
	@media (max-width: 767px) {
		.inspector .views {
			display: none;
		}
	}
	.views button {
		justify-content: center;
		flex: 1;
		white-space: nowrap;
	}
	.content {
		padding: 14px 26px 32px;
		grid-template-columns: minmax(0, 1fr);
	}
	.split .content {
		padding: 0 18px 24px;
	}
	.split .lanes {
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
	}
	.split .lanes section {
		min-height: 0;
		padding: 0.65rem;
	}
	.split .board article {
		padding: 0.4rem;
		font-size: 13px;
	}
	.split .tools,
	.split .tools label,
	.split .tools select {
		width: 100%;
		min-width: 0;
	}
	.split .board {
		font-size: 14px;
		overflow-wrap: anywhere;
	}
	.composer-menu {
		position: fixed;
		inset: auto;
		margin: 0;
		max-height: 45dvh;
		overflow: auto;
		width: min(204px, 95vw);
		background: var(--sy-canvas);
		color: inherit;
		padding: 6px;
		border: 1px solid var(--sy-border);
		border-radius: 14px;
		box-shadow: 0 8px 32px #0002;
	}
	.composer-menu button {
		display: flex;
		width: 100%;
		gap: 10px;
		align-items: center;
		padding: 10px;
		border-radius: 9px;
		font-size: 14px;
	}
	.composer-menu button:hover,
	.plan-card li button:hover {
		background: var(--soft);
	}
	.plan-card {
		border-radius: 16px;
		border: 1px solid color-mix(in srgb, var(--sy-border) 70%, transparent);
		background: color-mix(in srgb, var(--sy-border) 7%, var(--sy-canvas));
		padding: 18px 20px;
		max-width: 33rem;
		margin: 0;
		width: 100%;
		overflow-wrap: anywhere;
	}
	.plan-card h2,
	.plan-card button,
	.decide {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.plan-card h2 {
		font-size: 14px;
		color: var(--sy-attention);
		font-weight: 600;
	}
	.plan-card h2 span {
		width: 9px;
		height: 9px;
		background: var(--sy-attention);
		border-radius: 100%;
	}
	.plan-card li,
	.plan-card details,
	.plan-card > p {
		margin-top: 14px;
	}
	.plan-card li button {
		font-weight: 550;
		text-align: left;
		font-size: 16px;
		align-items: baseline;
	}
	.plan-card li span {
		display: inline-grid;
		place-items: center;
		background: var(--soft);
		border-radius: 7px;
		min-width: 23px;
		height: 23px;
		font-size: 12px;
		color: var(--sy-muted);
	}
	.plan-card li p {
		font-size: 13px;
		margin: 5px 0 0 31px;
		color: var(--sy-muted);
	}
	.plan-card summary {
		cursor: pointer;
	}
	.decide {
		margin-top: 18px;
		flex-wrap: wrap;
	}
	.decide button {
		font-weight: 550;
		font-size: 14px;
		border: 1px solid var(--sy-border);
		border-radius: 10px;
		padding: 9px 13px;
	}
	.decide button:disabled {
		opacity: 0.5;
	}
	.decide .approve {
		font-weight: 650;
		background: var(--sy-accent);
		color: var(--sy-canvas);
		border-color: transparent;
	}
	.plan-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 4px 8px;
	}
	.plan-heading .guide {
		min-height: 32px;
		font-size: 13px;
		color: var(--sy-muted);
		border: 0;
		margin-left: auto;
		padding-inline: 0;
	}
	.plan-heading .guide:hover,
	.decide button:hover {
		filter: brightness(0.92);
		text-decoration: underline;
	}
	main .step-link {
		border: 0;
		text-align: left;
		padding: 0;
		background: none;
		margin: 0;
	}
	main .step-link:hover {
		color: var(--sy-accent);
		text-decoration: underline;
	}
	.plan-preview {
		padding: 0 6px 14px;
		max-width: 44rem;
		margin: auto;
	}
	.plan-line {
		font-size: 13px;
		font-weight: 600;
		color: var(--sy-accent);
	}
	.plan-preview h2 {
		font-size: 22px;
		font-weight: 660;
		line-height: 1.45;
		margin: 10px 0 20px;
		overflow-wrap: anywhere;
	}
	.plan-preview p {
		font-size: 14px;
		font-weight: 600;
	}
	.plan-preview ol {
		display: grid;
		gap: 3px;
		margin: 6px -8px;
	}
	.plan-preview button {
		width: 100%;
		align-items: flex-start;
		gap: 12px;
		padding: 10px 8px;
		border-radius: 9px;
		text-align: left;
		font-size: 15px;
		overflow-wrap: anywhere;
	}
	.plan-preview .mark {
		display: grid;
		place-items: center;
		border-radius: 50%;
		background: var(--soft);
		color: var(--sy-accent);
		width: 29px;
		height: 29px;
		flex: none;
	}
	.plan-preview small {
		display: block;
		font-size: 14px;
		color: var(--sy-muted);
		margin-top: 3px;
	}
	@container (max-width:615px) {
		.chat-pane .project-chip {
			padding-inline: 6px;
		}
	}
	@media (max-width: 1280px) {
		.command-trigger kbd {
			display: none;
		}
		.workspace-header .sync-status {
			font-size: 0;
		}
	}
	@media (max-width: 1023px) {
		.workspace-header.with-views .identity {
			min-width: 0;
		}
		.workspace-header .command-trigger span {
			display: none;
		}
	}
	@media (max-width: 767px) {
		.content {
			padding: 6px 14px 24px;
		}
		.panel-head {
			padding: 6px 14px;
		}
		.decisions {
			padding-inline: 12px;
		}
		.plan-preview {
			padding-inline: 0;
		}
		.plan-preview h2 {
			font-size: 19px;
		}
	}
	.plan-card.standalone {
		margin-inline: auto;
	}
	@media (max-width: 767px) {
		.plan-card {
			padding: 10px 14px 14px;
		}
		.plan-card li {
			margin-top: 10px;
		}
		.decide button {
			justify-content: center;
			flex: 1;
			white-space: nowrap;
			padding: 10px 6px;
		}
		.decide {
			margin-top: 12px;
			gap: 8px;
		}
		.plan-heading .guide {
			font-size: 12px;
			color: var(--sy-accent);
		}
		.panel-head {
			border-bottom: 1px solid var(--divider);
			margin-bottom: 8px;
		}
	}
</style>
