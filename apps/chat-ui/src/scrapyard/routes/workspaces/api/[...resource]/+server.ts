// Scrapyard integration, Apache-2.0.

import {
	assemblyHistorySchema,
	assemblyQuerySchema,
	contextReportSchema,
	ideCheckRequestSchema,
	ideCheckResultSchema,
	ideFleetSchema,
	ideSyncRequestSchema,
	projectNavigationSchema,
	recipeBookSchema,
	recipeRequestSchema,
	workflowBoardSchema,
	workflowRequestSchema,
	worktreeInspectionSchema,
	worktreeProbeSchema,
} from "@scrapyard/protocol";
import { error } from "@sveltejs/kit";
import { harness } from "#lib/server/scrapyard.ts";
import type { RequestHandler } from "./$types";

const uuid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const read = new RegExp(
	"^sessions/" +
		uuid +
		`(?:/(?:task-route|checkpoints|review|activity|messages|workbench|controls|context|diagnostics|draft|side-chats(?:/${uuid})?))?$`,
);
const write = new RegExp(
	"^sessions/" +
		uuid +
		`/(?:approval|act|pause|continue|stop|chat|organize|branch|draft|side-chats|repository|review/comments|steer|retry|answer-now|thinking(?:/more)?|compact|context-policy|ultracode|queue|fork|git/land|terminal/inspect|node/(?:check|sync)|goals/revise|goals/verify|approvals/${uuid}|evolution/(?:propose|${uuid}/(?:replay|apply)))$`,
);
const route: RequestHandler = async ({ request, params, url, locals }) => {
	const path = params.resource;
	if (
		request.method === "GET"
			? ![
					"models",
					"sessions",
					"workspace/updates",
					"workspace/nodes",
					"workspace/projects",
					"workspace/projects/navigation",
					"workspace/tasks",
					"workspace/integrations",
				].includes(path) && !read.test(path)
			: request.method === "DELETE"
				? !new RegExp("^sessions/" + uuid + "/queue$").test(path)
				: path !== "sessions" &&
					path !== "workspace/tasks" &&
					path !== "workspace/integrations" &&
					path !== "workspace/recipes" &&
					path !== "workspace/assembly" &&
					path !== "workspace/workflow" &&
					!/^workspace\/projects\/(groups|sync|open|verify|source|work|github)$/.test(path) &&
					!write.test(path)
	)
		error(404, "Unknown workspace operation");
	if (request.method !== "GET" && request.headers.get("origin") !== url.origin)
		error(403, "Invalid origin");
	const headers = { "cache-control": "private, no-store, no-transform" };
	const body = request.method === "POST" ? await request.text() : undefined;
	if (path === "workspace/nodes" && url.search) error(400, "節點清單不接受查詢參數");
	const checking = path.endsWith("/node/check");
	const syncing = path.endsWith("/node/sync");
	let target: string | undefined;
	if (checking || syncing) {
		const schema = checking ? ideCheckRequestSchema : ideSyncRequestSchema;
		const input = schema.safeParse(await new Response(body).json().catch(() => null));
		if (!input.success || url.search) error(400, "無效的 IDE 請求");
		target = input.data.target;
	}
	const inspection = path.endsWith("/terminal/inspect");
	const probe = inspection
		? worktreeProbeSchema.safeParse(await new Response(body).json().catch(() => null)).data
		: undefined;
	if (inspection && !probe) error(400, "未知的工作樹檢查");
	const workflow = path === "workspace/workflow";
	const history = path === "workspace/assembly";
	const recipeFailure = (status: number) =>
		Response.json(
			{ error: history ? "無法確認組裝紀錄" : workflow ? "無法確認流程狀態" : "無法確認配方狀態" },
			{ status, headers },
		);
	let expectedSession: string | undefined;
	if (history || workflow || path === "workspace/recipes") {
		let value: unknown;
		try {
			value = JSON.parse(body ?? "");
		} catch {
			return recipeFailure(400);
		}
		const parsed = (
			history ? assemblyQuerySchema : workflow ? workflowRequestSchema : recipeRequestSchema
		).safeParse(value);
		if (!parsed.success) return recipeFailure(400);
		expectedSession = parsed.data.sessionId;
	}
	const response = await harness(locals, path + url.search, {
		method: request.method,
		...(path === "workspace/updates" || path.endsWith("/diagnostics")
			? { signal: request.signal }
			: {}),
		body,
	});
	if (path === "workspace/nodes") {
		const report = response.ok
			? ideFleetSchema.safeParse(await response.json().catch(() => null))
			: undefined;
		return report?.success
			? Response.json(report.data, { headers })
			: Response.json(
					{ error: "無法核對 IDE 節點狀態" },
					{ status: response.status >= 400 ? response.status : 502, headers },
				);
	}
	if (checking || syncing) {
		const failure = () =>
			Response.json(
				{
					error: checking
						? "無法確認 IDE 診斷結果。請確認節點、語言與連線狀態。"
						: "尚未確認工作樹同步結果，請先在所選 IDE 檢查變更。",
				},
				{ status: response.status >= 400 ? response.status : 502, headers },
			);
		if (!response.ok) return failure();
		const value = await response.json().catch(() => null);
		if (checking) {
			const report = ideCheckResultSchema.safeParse(value);
			if (!report.success || (target && report.data.key !== target)) return failure();
			return Response.json(report.data, { headers });
		}
		if (typeof value?.synced !== "boolean" || !Number.isSafeInteger(value.bytes) || value.bytes < 0)
			return failure();
		return Response.json(
			{ synced: value.synced, bytes: value.bytes, current: value.current === true },
			{ headers },
		);
	}
	if (path === "workspace/projects/navigation") {
		const rows = response.ok
			? projectNavigationSchema.safeParse(await response.json().catch(() => null)).data
			: undefined;
		return rows
			? Response.json(rows, { headers })
			: Response.json(
					{ error: "專案清單暫時無法使用" },
					{ status: response.status >= 400 ? response.status : 502, headers },
				);
	}
	if (probe) {
		const result = response.ok
			? worktreeInspectionSchema.safeParse(await response.json().catch(() => null)).data
			: undefined;
		if (
			!result ||
			result.sessionId !== path.split("/")[1] ||
			result.probe !== probe.probe ||
			result.planSeq !== probe.planSeq
		)
			return Response.json(
				{ error: "目前無法檢查，請確認計畫核准與工作樹狀態。" },
				{ status: response.status >= 400 ? response.status : 502, headers },
			);
		return Response.json(result, { headers });
	}
	if (expectedSession) {
		if (!response.ok) return recipeFailure(response.status >= 400 ? response.status : 502);
		const result = (
			history ? assemblyHistorySchema : workflow ? workflowBoardSchema : recipeBookSchema
		).safeParse(await response.json().catch(() => null));
		return result.success && result.data.sessionId === expectedSession
			? Response.json(result.data, { headers })
			: recipeFailure(502);
	}
	if (path.endsWith("/compact") || path.endsWith("/context") || path.endsWith("/context-policy")) {
		// Keep worktree paths, rendered projections and backend error payloads off the wire.
		const failure = (status: number) =>
			Response.json({ error: "無法取得上下文狀態" }, { status, headers });
		if (!response.ok) return failure(response.status >= 400 ? response.status : 502);
		const data = await response.json().catch(() => null);
		if (data?.sessionId !== path.split("/")[1]) return failure(502);
		if (path.endsWith("/compact")) {
			return typeof data.queued === "boolean"
				? Response.json(
						{
							sessionId: data.sessionId,
							queued: data.queued,
							...(data.queued && Number.isSafeInteger(data.requestSeq) && data.requestSeq > 0
								? { requestSeq: data.requestSeq }
								: {}),
						},
						{ headers },
					)
				: failure(502);
		}
		const report = contextReportSchema.safeParse(data);
		return report.success ? Response.json(report.data, { headers }) : failure(502);
	}
	return new Response(response.body, {
		status: response.status,
		headers: {
			"content-type": response.headers.get("content-type") ?? "application/json",
			"cache-control": "private, no-store, no-transform",
			"x-accel-buffering": "no",
		},
	});
};
export const GET = route;
export const POST = route;

export const DELETE = route;
