// SPDX-License-Identifier: Apache-2.0
import type { Reporter, TestModule } from "vitest/node";

// Stable identities for the user flows in docs/client-ports.md. Renaming or
// moving a test is fine. Removing it must not turn the full run green.
const required = [
	"chat.live",
	"chat.diagnostics",
	"chat.code",
	"chat.retry",
	"chat.drafts",
	"catalog.pending",
	"mobile.shortcuts",
	"mobile.restore",
	"mobile.files",
	"mobile.keyboard",
	"mobile.drawer",
	"review.ranges",
	"review.batch",
	"review.limit",
];

export default class PortCoverage implements Reporter {
	onTestRunEnd(modules: readonly TestModule[]) {
		const remaining = new Set(required);
		for (const module of modules) {
			for (const test of module.children.allTests("passed")) {
				const id = /^\[([\w.]+)\] /.exec(test.name)?.[1];
				if (id) remaining.delete(id);
			}
		}
		if (remaining.size) {
			throw new Error(`Missing or non-passing client flows: ${[...remaining].join(", ")}`);
		}
		console.log(`Verified ${required.length} required client flows.`);
	}
}
