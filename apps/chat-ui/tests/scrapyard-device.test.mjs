// Device tests for the Scrapyard adapter, independent of the upstream MongoDB test fixtures.
import assert from "node:assert/strict";
import { test } from "node:test";

process.env.SCRAPYARD_URL = "http://harness.test";
const { pairingPage, workspaceGate } = await import("../src/lib/server/scrapyard.ts");

function request(path) {
	const url = new URL(path, "https://ui.test");
	const cookies = new Map();
	return {
		url,
		request: new Request(url),
		locals: {},
		setHeaders() {},
		cookies: {
			get: (name) => cookies.get(name)?.value,
			set: (name, value, options) => cookies.set(name, { value, options }),
			delete: (name) => cookies.delete(name),
		},
		saved: cookies,
	};
}

test("a reload keeps the pending code while only its HttpOnly cookie holds the proof", async (t) => {
	const e = request("/workspaces/pair?session=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
	const proof = "f".repeat(43),
		code = "0123456789";
	const api = t.mock.method(globalThis, "fetch", async () => Response.json({ code, proof }));
	assert.deepEqual(await pairingPage(e), { code, query: e.url.search });
	assert.deepEqual(await pairingPage(e), { code, query: e.url.search });
	assert.equal(api.mock.callCount(), 1);
	assert.deepEqual(e.saved.get("scrapyard_pair").options, {
		path: "/workspaces",
		secure: true,
		httpOnly: true,
		sameSite: "strict",
		maxAge: 300,
	});
});

test("the workspace reuses a scoped device credential after a new frontend request", async (t) => {
	const e = request("/workspaces"),
		device = "sydw_" + "a".repeat(43);
	e.cookies.set("scrapyard_access", device, {});
	const expiry = Date.now() + 365 * 86400000;
	const health = t.mock.method(globalThis, "fetch", async (url, init) => {
		assert.equal(String(url), "http://harness.test/v1/web/device");
		assert.equal(init.headers.authorization, "Bearer " + device);
		return Response.json({ expiresAt: expiry });
	});
	assert.equal(await workspaceGate(e), undefined);
	assert.equal(e.locals.scrapyardDevice, device);
	assert.equal(e.saved.get("scrapyard_access").options.expires.getTime(), expiry);
	const api = request("/workspaces/api/sessions");
	api.cookies.set("scrapyard_access", "obsolete-login-or-user-supplied-server-key", {});
	assert.equal((await workspaceGate(api)).status, 401);
	assert.equal(health.mock.callCount(), 1);
});

test("pairing retains allowed workspace views and a validated session target", async () => {
	for (const [query, target] of [
		["?view=workflow&approved=true", "?view=workflow"],
		["?view=changes&file=private", "?view=changes"],
		["?view=board&action=act", "?view=board"],
		["?view=tasks&redirect=https://example.invalid", "?view=tasks"],
		["?session=malformed&view=elsewhere", ""],
		[
			"?view=tasks&session=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
			"?session=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee&view=tasks",
		],
	]) {
		await assert.rejects(workspaceGate(request("/workspaces" + query)), {
			status: 303,
			location: "/workspaces/pair" + target,
		});
	}
});

test("only advertises a configured IDE endpoint without secrets or an alternate path", async () => {
	const { publicIdeUrl } = await import("../src/lib/server/scrapyard.ts");
	assert.equal(publicIdeUrl("wss://example.org:3080/v1/ws"), "wss://example.org:3080/v1/ws");
	assert.equal(publicIdeUrl("ws://127.0.0.1:8080/v1/ws"), "ws://127.0.0.1:8080/v1/ws");
	for (const url of [
		"wss://user:pass@example.org/v1/ws",
		"wss://example.org/v1/ws?token=bad",
		"https://example.org/v1/ws",
		"wss://example.org/v1/elsewhere",
		"wss://example.org/v1/ws#payload",
		"bad-url",
		undefined,
	])
		assert.equal(publicIdeUrl(url), null);
});

test("pairing requires the exact browser-facing origin, including its port", async () => {
	const { requireOrigin } = await import("../src/lib/server/scrapyard.ts");
	const url = new URL("https://edge.example:3080/workspaces/pair");
	const check = (origin) =>
		requireOrigin({ url, request: new Request(url, { method: "POST", headers: { origin } }) });
	assert.doesNotThrow(() => check(url.origin));
	for (const origin of [
		"https://lan.example:3080",
		"https://edge.example",
		"http://edge.example:3080",
		"null",
	])
		assert.throws(() => check(origin), { status: 403 });
});

test("pairing preserves only known settings targets, never mutations or arbitrary query data", async () => {
	for (const [raw, safe] of [
		["assembly", "&section=assembly"],
		["lab", "&section=lab"],
		["recipes", "&section=recipes"],
		["skills", "&section=skills"],
		["agents", "&section=agents"],
		["../plugins", ""],
	]) {
		await assert.rejects(
			workspaceGate(
				request("/workspaces?view=settings&section=" + raw + "&approved=true&action=set-plugin"),
			),
			{
				status: 303,
				location: "/workspaces/pair?view=settings" + safe,
			},
		);
	}
});

test("project links return to both shells without forwarding source actions or credentials", async () => {
	const project = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
	for (const shell of ["/orca", "/workspaces"]) {
		for (const key of [project, "invalid"]) {
			await assert.rejects(
				workspaceGate(
					request(
						shell + "?view=projects&project=" + key + "&action=publish&proof=private&approved=true",
					),
				),
				{
					status: 303,
					location:
						"/workspaces/pair?view=projects" +
						(key === project ? "&project=" + project : "") +
						(shell === "/orca" ? "&surface=orca" : ""),
				},
			);
		}
	}
});

test("Orca pairing restores only the requested session and approved view, never an action or URL", async (t) => {
	const sid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
	const start = request(
		"/orca?session=" + sid + "&view=workflow&action=act&next=https://example.invalid",
	);
	await assert.rejects(
		workspaceGate(start),
		(e) =>
			e.status === 303 &&
			e.location === "/workspaces/pair?session=" + sid + "&view=workflow&surface=orca",
	);
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({ expiresAt: Date.now() + 86400000 }),
	);
	for (const [surface, target] of [
		["orca", "/orca"],
		["https://example.invalid", "/workspaces"],
	]) {
		const event = request("/workspaces/pair?session=" + sid + "&view=workflow&surface=" + surface);
		event.cookies.set("scrapyard_access", "sydw_" + "a".repeat(43), {});
		await assert.rejects(
			workspaceGate(event),
			(e) => e.status === 303 && e.location === target + "?session=" + sid + "&view=workflow",
		);
	}
});

test("Orca installer refuses tampering and symlinks before any script can be sent", async (t) => {
	const { mkdtempSync, rmSync, writeFileSync, symlinkSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { readRenderer } = await import("../src/lib/server/orca.ts");
	const base = mkdtempSync(join(tmpdir(), "orca-pins-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	writeFileSync(join(base, "LICENSE"), "unverified");
	assert.throws(() => readRenderer(base), /Unverified/);
	symlinkSync(base, join(base, "link"));
	assert.throws(() => readRenderer(join(base, "link")), /Invalid/);
});
