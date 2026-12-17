import { workflowState } from "@scrapyard/client/presentation";
import type { ConversationListItem } from "@scrapyard/protocol";
import * as vscode from "vscode";

export class SessionList implements vscode.TreeDataProvider<ConversationListItem> {
  private readonly changes = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changes.event;

  constructor(
    private readonly list: () => Promise<ConversationListItem[]>,
    private readonly selected: () => string | null,
  ) {}

  getChildren(parent?: ConversationListItem) {
    return parent ? [] : this.list();
  }

  getTreeItem(session: ConversationListItem) {
    const current = session.id === this.selected();
    const item = new vscode.TreeItem(session.title);
    item.id = session.id;
    const pending =
      (session.pendingToolApprovals ?? 0) + Number(session.status === "WAITING_APPROVAL");
    const status = pending
      ? `${workflowState("WAITING_APPROVAL").label} (${pending})`
      : workflowState(session.status).label;
    item.description = session.repoId ? `${session.repoId} · ${status}` : "一般對話";
    item.iconPath = new vscode.ThemeIcon(
      pending ? "bell" : current ? "comment-discussion" : "comment",
    );
    item.tooltip = [
      session.title,
      current ? "目前的對話" : "",
      session.repoId || "一般對話",
      session.repoId ? `${workflowState(session.workflowMode).label} · ${status}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    item.command = {
      command: "scrapyard.attachSession",
      title: "開啟對話",
      arguments: [session.id],
    };
    return item;
  }

  refresh() {
    this.changes.fire();
  }
  dispose() {
    this.changes.dispose();
  }
}
