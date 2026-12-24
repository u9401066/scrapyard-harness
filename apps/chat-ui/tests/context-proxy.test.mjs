// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";

process.env.SCRAPYARD_URL = "http://harness.test";
const { GET, POST } = await import(
	"../src/scrapyard/routes/workspaces/api/[...resource]/+server.ts"
);
const sessionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
function request(operation, method = "GET", origin = "https://ui.test") {
	const resource = operation.startsWith("workspace/")
		? operation
		: `sessions/${sessionId}/${operation}`;
	const url = new URL(`/workspaces/api/${resource}`, "https://ui.test");
	return {
		request: new Request(url, { method, headers: { origin } }),
		url,
		params: { resource },
		locals: { scrapyardDevice: `sydw_${"a".repeat(43)}` },
	};
}

test("project navigation accepts only paired reads of the narrow membership projection", async (t) => {
	const resource = "workspace/projects/navigation";
	const read = (method = "GET") => request(resource, method);
	const rows = [
		{ id: crypto.randomUUID(), name: "Store", repoIds: ["web", "api"], sessionIds: [sessionId] },
	];
	let backend = Response.json(rows);
	const mock = t.mock.method(globalThis, "fetch", async () => backend);
	const response = await GET(read());
	assert.deepEqual(await response.json(), rows);
	assert.match(response.headers.get("cache-control"), /private, no-store/);
	assert.equal(String(mock.mock.calls[0].arguments[0]), "http://harness.test/v1/" + resource);
	backend = Response.json([{ ...rows[0], objective: "PRIVATE" }]);
	const invalid = await GET(read());
	assert.equal(invalid.status, 502);
	assert.doesNotMatch(await invalid.text(), /PRIVATE/);
	backend = Response.json({ error: "PRIVATE" }, { status: 401 });
	const denied = await GET(read());
	assert.equal(denied.status, 401);
	assert.doesNotMatch(await denied.text(), /PRIVATE/);
	await assert.rejects(GET({ ...read(), locals: {} }), { status: 401 });
	await assert.rejects(POST(read("POST")), { status: 404 });
	await assert.rejects(GET({ ...read(), params: { resource: resource + "/raw" } }), {
		status: 404,
	});
	assert.equal(mock.mock.callCount(), 3);
});

test("[context.proxy] exposes only validated statistics and scoped compact receipts to the Web", async (t) => {
	const report = {
		sessionId,
		pending: false,
		totals: { auto: 1, manual: 2, overflow: 0, repair: 3 },
	};
	let backend = Response.json(report);
	const mock = t.mock.method(globalThis, "fetch", async () => backend);
	const read = await GET(request("context"));
	assert.equal(
		String(mock.mock.calls[0].arguments[0]),
		`http://harness.test/v1/sessions/${sessionId}/context`,
	);
	assert.match(read.headers.get("cache-control"), /private, no-store/);
	assert.deepEqual(await read.json(), report);
	for (const queued of [true, false]) {
		backend = Response.json({ sessionId, queued, rendered: "PRIVATE", changedFiles: ["PRIVATE"] });
		const receipt = await POST(request("compact", "POST"));
		assert.deepEqual(await receipt.json(), { sessionId, queued });
		assert.match(receipt.headers.get("cache-control"), /private, no-store/);
	}
	backend = Response.json({ sessionId, queued: true, requestSeq: 17, rendered: "private" });
	assert.deepEqual(await (await POST(request("compact", "POST"))).json(), {
		sessionId,
		queued: true,
		requestSeq: 17,
	});
	backend = Response.json({ ...report, policy: { version: 1, profile: "compact", inherit: true } });
	assert.equal((await POST(request("context-policy", "POST"))).status, 200);
	await assert.rejects(POST(request("context-policy", "POST", "https://other.test")), {
		status: 403,
	});
	for (const invalid of [
		{ ...report, privateText: "PRIVATE" },
		{ ...report, sessionId: crypto.randomUUID() },
	]) {
		backend = Response.json(invalid);
		const response = await GET(request("context"));
		assert.equal(response.status, 502);
		assert.doesNotMatch(await response.text(), /PRIVATE/);
	}
	backend = Response.json({ sessionId, rendered: "PRIVATE" });
	assert.equal((await POST(request("compact", "POST"))).status, 502);
	backend = Response.json({ error: "PRIVATE" }, { status: 401 });
	const denied = await GET(request("context"));
	assert.equal(denied.status, 401);
	assert.doesNotMatch(await denied.text(), /PRIVATE/);
	const calls = mock.mock.callCount();
	await assert.rejects(GET({ ...request("context"), locals: {} }), { status: 401 });
	await assert.rejects(GET(request("context/raw")), { status: 404 });
	await assert.rejects(POST(request("context", "POST")), { status: 404 });
	await assert.rejects(GET(request("compact")), { status: 404 });
	await assert.rejects(POST(request("compact", "POST", "https://other.test")), { status: 403 });
	assert.equal(mock.mock.callCount(), calls);
});

test("[recipes.proxy] requires the same origin and returns only the requested recipe book", async (t) => {
	const book = {
		sessionId,
		revision: "a".repeat(64),
		catalog: "b".repeat(64),
		items: [],
		controls: [],
		roles: [],
		minimalTools: [],
		current: {
			disabled: [],
			strategy: "inherit",
			profile: "balanced",
			editor: "auto",
			minimal: false,
		},
	};
	let backend = Response.json(book);
	const proxy = (origin = "https://ui.test") => {
		const req = request("", "POST", origin);
		req.params.resource = "workspace/recipes";
		req.url = new URL("/workspaces/api/workspace/recipes", req.url);
		req.request = new Request(req.url, {
			method: "POST",
			headers: { origin },
			body: JSON.stringify({ sessionId, action: "list" }),
		});
		return POST(req);
	};
	const mock = t.mock.method(globalThis, "fetch", async () => backend);
	await assert.rejects(proxy("https://other.test"), { status: 403 });
	assert.equal(mock.mock.callCount(), 0);
	const response = await proxy();
	assert.match(response.headers.get("cache-control"), /private, no-store/);
	assert.deepEqual(await response.json(), book);
	for (const invalid of [
		{ ...book, privateText: "PRIVATE" },
		{ ...book, sessionId: crypto.randomUUID() },
	]) {
		backend = Response.json(invalid);
		const denied = await proxy();
		assert.equal(denied.status, 502);
		assert.doesNotMatch(await denied.text(), /PRIVATE/);
	}
	backend = Response.json({ error: "PRIVATE" }, { status: 409 });
	const conflict = await proxy();
	assert.equal(conflict.status, 409);
	assert.doesNotMatch(await conflict.text(), /PRIVATE/);
});

test("terminal probes cannot forward commands, cross-origin requests, or another session's logs", async (t) => {
	const submit = (operation, payload, origin = "https://ui.test") => {
		const event = request(operation, "POST", origin);
		event.request = new Request(event.url, {
			method: "POST",
			headers: { origin },
			body: JSON.stringify(payload),
		});
		return POST(event);
	};
	const probe = { probe: "runtime", planSeq: 3 };
	const result = { sessionId, ...probe, node: "v24.1.0", durationMs: 9 };
	const backend = t.mock.method(globalThis, "fetch", async () => Response.json(result));
	await assert.rejects(submit("terminal/exec", {}), (e) => e.status === 404);
	await assert.rejects(
		submit("terminal/inspect", { ...probe, command: "node" }),
		(e) => e.status === 400,
	);
	await assert.rejects(
		submit("terminal/inspect", probe, "https://other.test"),
		(e) => e.status === 403,
	);
	assert.equal(backend.mock.callCount(), 0);
	assert.deepEqual(await (await submit("terminal/inspect", probe)).json(), result);
	for (const extra of [
		{ planSeq: 4 },
		{ sessionId: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee" },
		{ logPath: "private" },
	]) {
		backend.mock.mockImplementation(async () => Response.json({ ...result, ...extra }));
		const rejected = await submit("terminal/inspect", probe);
		assert.equal(rejected.status, 502);
		assert.doesNotMatch(await rejected.text(), /private|v24/);
	}
});

test("IDE fleet rejects extra data, selectors and non-device reads without echoing backend content", async (t) => {
	const load = () => request("workspace/nodes");
	const row = { sessionId, presence: { viewers: 1, remoteViewers: 0, node: null } };
	let data = { sessions: [row] };
	const mock = t.mock.method(globalThis, "fetch", async () => Response.json(data));
	const res = await GET(load());
	assert.deepEqual(await res.json(), data);
	assert.match(res.headers.get("cache-control"), /private, no-store/);
	for (const sessions of [
		[row, row],
		[{ ...row, host: "PRIVATE" }],
		[{ ...row, presence: { ...row.presence, root: "PRIVATE" } }],
	]) {
		data = { sessions };
		const bad = await GET(load());
		assert.equal(bad.status, 502);
		assert.doesNotMatch(await bad.text(), /PRIVATE/);
	}
	const q = load();
	q.url.search = "?session=other";
	await assert.rejects(GET(q), { status: 400 });
	await assert.rejects(GET({ ...load(), locals: {} }), { status: 401 });
	await assert.rejects(POST(request("workspace/nodes", "POST")), { status: 404 });
	assert.equal(mock.mock.callCount(), 4);
});
