// Scrapyard integration, Apache-2.0.
import { error } from "@sveltejs/kit";
import { harness } from "#lib/server/scrapyard";
import type { RequestHandler } from "./$types";

const uuid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const read = new RegExp(
	"^sessions/" +
		uuid +
		`(?:/(?:task-route|checkpoints|review|activity|messages|workbench|diagnostics|draft|side-chats(?:/${uuid})?))?$`,
);
const write = new RegExp(
	"^sessions/" +
		uuid +
		`/(?:approval|act|pause|continue|stop|chat|organize|branch|draft|side-chats|repository|review/comments|steer|retry|answer-now|thinking(?:/more)?|compact|ultracode|queue|fork|git/land|node/sync|goals/revise|goals/verify|approvals/${uuid}|evolution/(?:propose|${uuid}/(?:replay|apply)))$`,
);
const route: RequestHandler = async ({ request, params, url, locals }) => {
	const path = params.resource;
	if (
		request.method === "GET"
			? ![
					"models",
					"sessions",
					"workspace/updates",
					"workspace/projects",
					"workspace/tasks",
					"workspace/integrations",
				].includes(path) && !read.test(path)
			: request.method === "DELETE"
				? !new RegExp("^sessions/" + uuid + "/queue$").test(path)
				: path !== "sessions" &&
					path !== "workspace/tasks" &&
					path !== "workspace/integrations" &&
					!/^workspace\/projects\/(groups|sync|open|verify)$/.test(path) &&
					!write.test(path)
	)
		error(404, "Unknown workspace operation");
	if (request.method !== "GET" && request.headers.get("origin") !== url.origin)
		error(403, "Invalid origin");
	const response = await harness(locals, path + url.search, {
		method: request.method,
		...(path === "workspace/updates" || path.endsWith("/diagnostics")
			? { signal: request.signal }
			: {}),
		body: request.method === "POST" ? await request.text() : undefined,
	});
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
