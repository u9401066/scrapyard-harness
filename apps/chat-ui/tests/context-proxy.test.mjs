// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { test } from "node:test";

process.env.SCRAPYARD_URL = "http://harness.test";
const { GET, POST } = await import(
	"../src/scrapyard/routes/workspaces/api/[...resource]/+server.ts"
);
const sessionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
function request(operation, method = "GET", origin = "https://ui.test") {
	const resource = `sessions/${sessionId}/${operation}`;
	const url = new URL(`/workspaces/api/${resource}`, "https://ui.test");
	return {
		request: new Request(url, { method, headers: { origin } }),
		url,
		params: { resource },
		locals: { scrapyardDevice: `sydw_${"a".repeat(43)}` },
	};
}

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
