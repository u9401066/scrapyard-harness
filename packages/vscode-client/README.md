# Scrapyard Harness

Open **Scrapyard** in the Activity Bar. The native conversation list shows the
same sessions as the Web client. Click a title to resume, or use **+** to
start a chat. A bell and count identify sessions waiting for plan or tool approval.
Open the session to review each decision. The conversation, composer and task
progress appear below the list.

The extension uses `ws://127.0.0.1:8080/v1/ws` on the extension host by
default, including a Remote SSH host. To select a different server, run
**Scrapyard: Connect to Harness** once. It requests a token if the server
requires one and saves it in VS Code SecretStorage for that endpoint.

Use **Scrapyard: Plan Task** to generate a plan. Review it in the **Scrapyard Task Route** view before using **Scrapyard: Approve Plan** and **Scrapyard: Run ACT**.

After attaching, **Scrapyard: Open Session in Web Workspace** opens the same
session in the integrated Web client. Set `scrapyard.webUrl` when the UI
uses a different hostname or port. The link carries only the session UUID.

Messages and task status appear live beside the editor. Use the repository
action in the conversation header to attach a project after starting a chat.
On a trusted extension host running Harness locally, the project picker can
also clone a repository using VS Code's Git provider.

Opening a registered session worktree in a trusted window attaches that window
as its coding node. Other windows can join the chat. Closing either client
leaves the server session running. On a browser's first visit, use the VS Code
or Insiders link and approve the matching code. On a different machine, enter
the code with **Scrapyard: Approve Web Browser**. The browser opens the
requested conversation automatically and remembers the authorization.

Use **加入選取程式碼** to put a selection from the linked, trusted worktree in
the draft. **程式碼變更** opens an immutable checkpoint in VS Code's diff
editor. **診斷紀錄** shows recent event types on demand. A new remote event
preserves the draft, editor focus, scroll position and expanded code blocks.
