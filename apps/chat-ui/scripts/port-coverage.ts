// SPDX-License-Identifier: Apache-2.0
import type { Reporter, TestModule } from "vitest/node";

// Webview workflows run in Playwright under the extension test host.
export const ideFlows = ["ide.side", "ide.fences", "ide.improvement", "ide.agent.activity"];

// The staged selector passes only the IDs affected by this change.
export const clientFlows = [
	"chat.live",
	"chat.agent.activity",
	"orca.shell",
	"orca.navigation",
	"orca.fallback",
	"orca.console",
	"chat.ime",
	"attachments.pick",
	"attachments.paste",
	"attachments.delivery",
	"drafts.web",
	"branches.web",
	"branches.regenerate",
	"desk.split",
	"desk.phone",
	"desk.catalog",
	"desk.verify",
	"desk.approval",
	"desk.promote",
	"desk.mobile",
	"desk.commands",
	"desk.jump",
	"desk.reuse",
	"workflow.chart",
	"workflow.lock",
	"workflow.review",
	"workflow.checkpoint",
	"recipes.web",
	"recipes.conditions",
	"recipes.stale",
	"assembly.graph",
	"assembly.history.web",
	"assembly.compare",
	"lab.compare",
	"settings.plugins",
	"settings.integrations",
	"settings.roles",
	"settings.appearance",
	"side.web",
	"side.composer",
	"side.empty",
	"chat.diagnostics",
	"chat.code",
	"chat.fences",
	"chat.retry",
	"chat.drafts",
	"chat.delivery",
	"catalog.pending",
	"catalog.projects",
	"organize.web",
	"organize.mobile",
	"projects.manage",
	"projects.setup",
	"sources.add",
	"sources.github",
	"sources.gitlab",
	"sources.boundary",
	"projects.providers",
	"projects.hub",
	"desk.promote.multi",
	"projects.plan",
	"work.ui",
	"desk.nav",
	"work.order",
	"work.device",
	"work.agent",
	"hub.archived",
	"hub.web",
	"improvement.web",
	"improvement.timeline",
	"improvement.lanes",
	"improvement.quality",
	"improvement.topics",
	"glimmer.entry",
	"hub.group",
	"connect.web",
	"handoff.web",
	"handoff.presence",
	"nodes.web",
	"nodes.sync",
	"fleet.web",
	"environment.verify",
	"environment.save",
	"environment.plan",
	"board.retry",
	"goals.web",
	"context.web",
	"context.planner",
	"output.web",
	"harness2.web",
	"thinking.web",
	"privacy.media",
	"context.tree",
	"context.inherit",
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
		const requested = process.env.SCRAPYARD_PORT_FILTER;
		const required = requested ? requested.split(",") : clientFlows;
		if (required.some((id) => !clientFlows.includes(id))) throw new Error("Unknown client flow");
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
