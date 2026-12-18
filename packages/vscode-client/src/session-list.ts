import {
  chatLabels,
  conversationHeading,
  pendingDecisions,
  workflowState,
} from "@scrapyard/client/presentation";
import type { ConversationListItem, SideChatSummary } from "@scrapyard/protocol";
import * as vscode from "vscode";

type Entry = ConversationListItem | SideChatSummary;
export class SessionList implements vscode.TreeDataProvider<Entry> {
  private readonly changes = new vscode.EventEmitter<void>();
  private archivedOnly = false;
  readonly onDidChangeTreeData = this.changes.event;

  constructor(
    private readonly list: () => Promise<ConversationListItem[]>,
    private readonly selected: () => string | null,
    private readonly children: (sessionId: string) => SideChatSummary[] = () => [],
  ) {}

  getChildren(parent?: Entry) {
    if (!parent)
      return this.list().then((sessions) =>
        sessions.filter((s) =>
          this.archivedOnly ? s.archived : !s.archived || pendingDecisions(s) > 0,
        ),
      );
    return "sideId" in parent ? [] : this.children(parent.id);
  }

  async showArchived(only: boolean) {
    await vscode.commands.executeCommand("setContext", "scrapyard.archivedOnly", only);
    this.archivedOnly = only;
    this.refresh();
  }

  getTreeItem(session: Entry) {
    if ("sideId" in session) {
      const child = new vscode.TreeItem(session.title);
      child.id = session.sessionId + "/" + session.sideId;
      child.description = "側邊對話";
      child.iconPath = new vscode.ThemeIcon("comment-discussion");
      child.command = {
        command: "scrapyard.openSideChat",
        title: "開啟側邊對話",
        arguments: [session.sessionId, session.sideId],
      };
      return child;
    }
    const current = session.id === this.selected();
    const item = new vscode.TreeItem(conversationHeading(session.title));
    item.id = session.id;
    item.contextValue = session.archived ? "scrapyardArchivedSession" : "scrapyardSession";
    if (this.children(session.id).length)
      item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
    const pending = pendingDecisions(session);
    const status = pending
      ? `${workflowState("WAITING_APPROVAL").label} (${pending})`
      : workflowState(session.status).label;
    item.description = [
      session.repoId || "一般對話",
      session.repoId || pending ? status : "",
      session.archived ? chatLabels.archived : "",
    ]
      .filter(Boolean)
      .join(" · ");
    item.iconPath = new vscode.ThemeIcon(
      pending ? "bell" : current ? "comment-discussion" : "comment",
    );
    item.tooltip = [
      session.title,
      current ? "目前的對話" : "",
      item.description,
      session.repoId ? workflowState(session.workflowMode).label : "",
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
