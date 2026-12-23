// Scrapyard integration, Apache-2.0. Harness owns device grants and conversations.
import { error, type RequestEvent, redirect } from "@sveltejs/kit";

const origin = process.env.SCRAPYARD_URL || "http://127.0.0.1:8080";

// Only this explicitly published address may cross the pairing boundary.
export function publicIdeUrl(value: string | undefined): string | null {
	if (!value || !URL.canParse(value)) return null;
	const url = new URL(value);
	const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (
		(url.protocol !== "wss:" && !(loopback && url.protocol === "ws:")) ||
		url.pathname !== "/v1/ws" ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		return null;
	return url.origin + "/v1/ws";
}
const cookie = "scrapyard_access";
const pairCookie = "scrapyard_pair";
const devicePattern = /^sydw_[A-Za-z0-9_-]{43}$/;
const proofPattern = /^([A-F0-9]{10})\.([A-Za-z0-9_-]{43})$/;
const sessionPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

function orcaTarget(url: URL) {
	return (
		url.pathname === "/orca" ||
		(["/workspaces/pair", "/workspaces/login"].includes(url.pathname) &&
			url.searchParams.get("surface") === "orca")
	);
}
function destination(url: URL) {
	return (orcaTarget(url) ? "/orca" : "/workspaces") + targetQuery(url, false);
}
function targetQuery(url: URL, pairing = true) {
	const id =
		url.searchParams.get("session") ?? url.pathname.match(/^\/conversation\/([^/]+)$/)?.[1];
	const query = new URLSearchParams();
	if (id && sessionPattern.test(id)) query.set("session", id);
	const view = url.searchParams.get("view");
	if (
		view &&
		["workflow", "tasks", "glimmer", "changes", "board", "verification", "promote"].includes(view)
	)
		query.set("view", view);
	if (url.searchParams.get("view") === "settings") {
		query.set("view", "settings");
		const section = url.searchParams.get("section");
		if (
			section &&
			[
				"plugins",
				"mcp",
				"skills",
				"hooks",
				"agents",
				"appearance",
				"assembly",
				"lab",
				"recipes",
			].includes(section)
		)
			query.set("section", section);
	}
	if (view === "projects") {
		query.set("view", "projects");
		const project = url.searchParams.get("project");
		if (project && sessionPattern.test(project)) query.set("project", project);
	}
	if (pairing && orcaTarget(url)) query.set("surface", "orca");
	return query.size ? "?" + query.toString() : "";
}

function backend(path: string, init?: RequestInit) {
	return fetch(new URL("/v1/" + path, origin), { ...init, redirect: "error" });
}

function authHeaders(token: string) {
	return { authorization: "Bearer " + token };
}

function remember(event: RequestEvent, token: string, expiresAt: number) {
	if (!devicePattern.test(token) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())
		error(502, "Invalid browser authorization");
	event.cookies.set(cookie, token, {
		path: "/",
		httpOnly: true,
		secure: event.url.protocol === "https:",
		sameSite: "strict",
		expires: new Date(expiresAt),
	});
}

export function requireOrigin({ request, url }: RequestEvent) {
	if (request.headers.get("origin") !== url.origin) error(403, "Invalid origin");
}

export async function workspaceGate(event: RequestEvent): Promise<Response | undefined> {
	const path = event.url.pathname;
	const device = event.cookies.get(cookie);
	const pairing = path === "/workspaces/pair" || path === "/workspaces/login";
	if (path === "/workspaces/logout" || (pairing && event.request.method === "POST")) return;
	if (path.startsWith("/workspaces/api/")) {
		if (!device || !devicePattern.test(device))
			return Response.json(
				{ error: "請連線至工作區" },
				{ status: 401, headers: { "cache-control": "no-store" } },
			);
		event.locals.scrapyardDevice = device;
		return;
	}
	if (device && devicePattern.test(device)) {
		const result = await backend("web/device", { headers: authHeaders(device) });
		if (result.ok) {
			const { expiresAt } = await result.json();
			remember(event, device, expiresAt);
			event.locals.scrapyardDevice = device;
			if (pairing) redirect(303, destination(event.url));
			return;
		}
		if (result.status !== 401) error(503, "無法連到 Harness，請稍後重試。");
		event.cookies.delete(cookie, { path: "/" });
	}
	if (!pairing) redirect(303, "/workspaces/pair" + targetQuery(event.url));
}

export async function pairingPage(event: RequestEvent) {
	event.setHeaders({ "cache-control": "private, no-store", "referrer-policy": "no-referrer" });
	let pending = event.cookies.get(pairCookie)?.match(proofPattern);
	if (!pending) {
		const response = await backend("web/pair", { method: "POST" });
		if (!response.ok) error(503, "目前無法建立配對，請稍後重試。");
		const { code, proof } = await response.json();
		const value = code + "." + proof;
		pending = value.match(proofPattern);
		if (!pending) error(502, "Invalid device challenge");
		event.cookies.set(pairCookie, value, {
			path: "/workspaces",
			httpOnly: true,
			secure: event.url.protocol === "https:",
			sameSite: "strict",
			maxAge: 300,
		});
	}
	return { code: pending[1], query: targetQuery(event.url) };
}

export async function authorizeBrowser(event: RequestEvent) {
	requireOrigin(event);
	const form = await event.request.formData();
	const query = targetQuery(event.url);
	const token = form.get("token");
	let result: Response;
	if (typeof token === "string" && token.length > 0) {
		if (token.length > 1024) return { state: "invalidToken" };
		result = await backend("web/device", { method: "POST", headers: authHeaders(token) });
		if (result.status === 401) return { state: "invalidToken" };
	} else {
		// A second tab may already have redeemed this browser's proof.
		const device = event.cookies.get(cookie);
		if (device && devicePattern.test(device)) {
			const check = await backend("web/device", { headers: authHeaders(device) });
			if (check.ok) redirect(303, destination(event.url));
			if (check.status !== 401) error(503, "Harness is unavailable");
		}
		const pending = event.cookies.get(pairCookie)?.match(proofPattern);
		if (!pending || form.get("restart") === "1") {
			event.cookies.delete(pairCookie, { path: "/workspaces" });
			if (form.get("restart") === "1") redirect(303, "/workspaces/pair" + query);
			return { state: "expired" };
		}
		result = await backend("web/redeem", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ proof: pending[2] }),
		});
		if (result.status === 202) return { state: "pending" };
		if (result.status === 410) return { state: "expired" };
	}
	if (!result.ok) error(503, "無法連到 Harness，請稍後重試。");
	const grant = await result.json();
	remember(event, grant.token, grant.expiresAt);
	event.cookies.delete(pairCookie, { path: "/workspaces" });
	redirect(303, destination(event.url));
}

export async function forgetBrowser(event: RequestEvent) {
	requireOrigin(event);
	const token = event.cookies.get(cookie);
	if (token && devicePattern.test(token)) {
		const res = await backend("web/device", { method: "DELETE", headers: authHeaders(token) });
		if (!res.ok) error(503, "登出失敗，請稍後重試。");
	}
	event.cookies.delete(cookie, { path: "/" });
	event.cookies.delete(pairCookie, { path: "/workspaces" });
	return redirect(303, "/workspaces/pair");
}

export async function harness(
	locals: App.Locals | undefined,
	path: string,
	init: RequestInit = {},
) {
	const token = locals?.scrapyardDevice;
	if (!token || !devicePattern.test(token)) error(401, "Sign in to Scrapyard");
	return backend(path, {
		...init,
		headers: { ...authHeaders(token), "content-type": "application/json" },
	});
}
