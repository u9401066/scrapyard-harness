export function renderMonitorHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Scrapyard Harness — Remote Monitor</title>
  <style>
    :root {
      --bg: #0d1117; --panel: #161b22; --border: #30363d; --text: #e6edf3;
      --muted: #8b949e; --accent: #58a6ff; --ok: #3fb950; --warn: #d29922; --err: #f85149;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); }
    header { display: flex; align-items: center; justify-content: space-between; padding: 12px 20px; border-bottom: 1px solid var(--border); background: var(--panel); gap: 12px; flex-wrap: wrap; }
    header h1 { margin: 0; font-size: 16px; letter-spacing: 0.3px; }
    .controls { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    input, select, button { background: #0d1117; color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: 13px; }
    button { cursor: pointer; background: #21262d; }
    button.primary { background: #1f6feb; border-color: #388bfd; }
    button:hover { filter: brightness(1.12); }
    button:disabled { opacity: 0.55; cursor: default; }
    main { display: grid; grid-template-columns: 320px 1fr; height: calc(100vh - 57px); }
    aside { border-right: 1px solid var(--border); padding: 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
    section { padding: 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; }
    .card { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
    .card h2 { margin: 0 0 10px 0; font-size: 13px; text-transform: uppercase; color: var(--muted); letter-spacing: 0.6px; }
    .session-item { padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; cursor: pointer; margin-bottom: 6px; }
    .session-item.active { border-color: var(--accent); background: rgba(88,166,255,0.08); }
    .badge { display: inline-block; padding: 2px 6px; border-radius: 10px; font-size: 11px; border: 1px solid var(--border); margin-right: 4px; }
    .badge.ok { border-color: var(--ok); color: var(--ok); }
    .badge.warn { border-color: var(--warn); color: var(--warn); }
    .badge.err { border-color: var(--err); color: var(--err); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .events { max-height: 44vh; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
    .event-row { padding: 6px 8px; border-left: 3px solid var(--border); background: #0d1117; border-radius: 4px; }
    .event-row.VSCODE { border-left-color: var(--accent); }
    .event-row.OPEN_WEBUI { border-left-color: var(--ok); }
    .step-row { padding: 8px; border: 1px solid var(--border); border-radius: 6px; margin-bottom: 6px; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .grow { flex: 1; min-width: 180px; }
    pre { margin: 4px 0 0 0; white-space: pre-wrap; word-break: break-word; color: var(--muted); }
    @media (max-width: 860px) { main { grid-template-columns: 1fr; height: auto; } aside { border-right: none; border-bottom: 1px solid var(--border); } }
  </style>
</head>
<body>
  <header>
    <h1>Scrapyard Harness · Live Remote Monitor</h1>
    <form id="connectionForm" class="controls">
      <input id="token" type="password" aria-label="API token" placeholder="API token" />
      <button id="refreshBtn" type="submit">Refresh</button>
      <span id="wsState" class="badge warn">WS: idle</span>
    </form>
  </header>
  <main>
    <aside>
      <div class="card">
        <h2>New Session</h2>
        <div class="row">
          <select id="repoSelect" class="grow" aria-label="Repository" disabled></select>
          <button id="createBtn" class="primary" disabled>Create</button>
        </div>
        <div id="createStatus" role="status">Loading repositories…</div>
      </div>
      <div class="card">
        <h2>Sessions</h2>
        <div id="sessionList" class="mono">Loading...</div>
      </div>
      <div class="card">
        <h2>Connected VS Code Nodes</h2>
        <div id="nodeList" class="mono">None attached</div>
      </div>
      <div class="card">
        <h2>Manifest Evolution</h2>
        <div class="row" style="margin-bottom:8px">
          <button id="proposeBtn">Propose</button>
          <button id="refreshProposalsBtn">Refresh</button>
        </div>
        <div id="proposalList" class="mono">No proposals yet.</div>
      </div>
    </aside>
    <section>
      <div class="card">
        <h2>Session Control</h2>
        <div id="sessionMeta" class="mono" style="margin-bottom:6px;color:var(--muted)">Select a session on the left.</div>
        <div id="controlBadges" class="mono" style="margin-bottom:10px"></div>
        <div class="row" style="margin-bottom:8px">
          <input id="planInput" class="grow" placeholder="Plan objective (PLAN mode)..." />
          <button id="planBtn">Plan</button>
          <button id="approveBtn" class="primary">Approve</button>
          <select id="profileSelect" title="Execution profile">
            <option value="adaptive">adaptive</option>
            <option value="fast">fast</option>
            <option value="thorough">thorough</option>
            <option value="harness2">Harness² (4 × k executions)</option>
          </select>
          <button id="actBtn" class="primary">Run ACT</button>
          <button id="ultracodeBtn">UltraCode</button>
        </div>
        <div class="row" style="margin-bottom:8px">
          <button id="pauseBtn">Pause</button>
          <button id="continueBtn" class="primary">Continue</button>
          <button id="stopBtn">Stop</button>
          <button id="retryBtn">Retry Blocked</button>
          <button id="answerNowBtn" class="primary">⚡ Answer Now</button>
          <select id="thinkingSelect" title="Thinking level">
            <option value="off">Think: off</option>
            <option value="low">Think: low</option>
            <option value="medium" selected>Think: medium</option>
            <option value="high">Think: high</option>
            <option value="max">Think: max</option>
          </select>
          <button id="moreThinkingBtn">More Thinking +</button>
          <button id="compactBtn">Compact</button>
        </div>
        <div class="row" style="margin-bottom:8px">
          <input id="steerInput" class="grow" placeholder="Steer active session immediately..." />
          <button id="steerBtn">Steer</button>
          <button id="forkBtn">Fork</button>
          <button id="landBtn">Land Branch</button>
          <button id="syncBtn">Sync to VS Code</button>
        </div>
        <div class="row" style="margin-bottom:6px">
          <input id="queueInput" class="grow" placeholder="Queue follow-up prompt (runs after current task)..." />
          <button id="queueBtn">Queue</button>
          <button id="clearQueueBtn">Clear Queue</button>
        </div>
        <div id="queueList" class="mono" style="color:var(--muted);font-size:12px">Queue empty.</div>
      </div>
      <div class="card">
        <h2>Pending Interactive Approvals</h2>
        <div id="approvalList" class="mono">No pending approvals.</div>
      </div>
      <div class="card">
        <h2>Living Multi-Goals</h2>
        <div class="row" style="margin-bottom:8px">
          <input id="goalInput" class="grow" placeholder="Add a sub-goal (simplified spec)..." />
          <select id="goalVerifierSelect" title="Specialist verifier agent">
            <option value="verifier">verifier</option>
            <option value="test-verifier">test-verifier</option>
            <option value="security-verifier">security-verifier</option>
          </select>
          <button id="addGoalBtn">Add Goal</button>
          <button id="verifyGoalsBtn" class="primary">Verify Goals</button>
        </div>
        <div id="goalList" class="mono">No living goals yet.</div>
      </div>
      <div class="card">
        <h2>Live Reasoning &amp; Terminal Stream</h2>
        <div id="liveDeltaStream" class="events mono">Waiting for live reasoning / terminal stream...</div>
      </div>
      <div class="card">
        <h2>Task Route &amp; Agent Runs</h2>
        <div id="taskRoute" class="mono">No session selected.</div>
      </div>
      <div class="card">
        <h2>Live Event Stream (VS Code + WebUI + Agents)</h2>
        <div id="eventStream" class="events mono">Waiting for events...</div>
      </div>
    </section>
  </main>
  <script>
    const state = { sessionId: null, ws: null, rpcId: 1, events: [], deltas: [], creating: false, overviewRequest: 0 };
    const $ = (id) => document.getElementById(id);

    function headers(body) {
      const h = body == null ? {} : { "content-type": "application/json" };
      const t = $("token").value.trim();
      if (t) h.authorization = "Bearer " + t;
      return h;
    }

    async function api(path, options = {}) {
      const res = await fetch(path, { ...options, headers: { ...headers(options.body), ...(options.headers || {}) } });
      if (res.status === 401) throw new Error("Enter a valid API token above and press Refresh.");
      const text = await res.text();
      if (!res.ok) throw new Error(res.status + ": " + text);
      return text ? JSON.parse(text) : null;
    }

    function esc(s) {
      return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    }

    async function loadOverview(notice = "") {
      const request = ++state.overviewRequest;
      const select = $("repoSelect");
      const selectedRepo = select.value;
      select.disabled = true;
      $("createBtn").disabled = true;
      let models, sessions;
      try {
        [models, sessions] = await Promise.all([api("/v1/models"), api("/v1/sessions")]);
      } catch (error) {
        if (request !== state.overviewRequest) return;
        select.innerHTML = "";
        $("createStatus").textContent = [notice, error.message].filter(Boolean).join(" ");
        $("sessionList").textContent = "Session list unavailable.";
        return;
      }
      if (request !== state.overviewRequest) return;
      const repos = (models.data || []).map((m) => m.id.replace(/^scrapyard\\//, "").replace(/ \\(remote\\)$/, ""));
      $("repoSelect").innerHTML = repos.length
        ? repos.map((r) => '<option value="' + esc(r) + '">' + esc(r) + "</option>").join("")
        : '<option value="">No repos registered</option>';
      if (repos.includes(selectedRepo)) select.value = selectedRepo;
      select.disabled = !repos.length;
      $("createBtn").disabled = state.creating || !repos.length;
      $("createStatus").textContent = notice || (repos.length ? "" : "Register a Git repository on the server, then press Refresh.");
      $("sessionList").innerHTML = sessions.length
        ? sessions.map((s) =>
            '<div class="session-item ' + (s.id === state.sessionId ? "active" : "") + '" data-id="' + esc(s.id) + '">' +
            '<div><strong>' + esc(s.repoId) + '</strong> <span class="badge">' + esc(s.workflowMode) + '</span><span class="badge">' + esc(s.status) + '</span></div>' +
            '<div style="color:var(--muted);font-size:11px">' + esc(s.id) + "</div></div>"
          ).join("")
        : "No sessions yet.";
      for (const el of document.querySelectorAll(".session-item")) {
        el.onclick = () => attachSession(el.dataset.id);
      }
      if (!state.sessionId && sessions.length > 0) {
        attachSession(sessions[0].id);
      }
      await loadProposals();
    }

    async function loadProposals() {
      try {
        const proposals = await api("/v1/evolution/proposals");
        $("proposalList").innerHTML = proposals.length
          ? proposals.slice(0, 6).map((p) =>
              '<div class="step-row"><div><span class="badge ' + (p.status === "verified" || p.status === "applied" ? "ok" : p.status === "rejected" ? "err" : "warn") + '">' + esc(p.status) + '</span> ' + esc(p.title) + '</div>' +
              '<div class="row" style="margin-top:6px">' +
              (p.status === "proposed" ? '<button data-replay="' + esc(p.id) + '">Replay</button>' : "") +
              (p.status === "verified" ? '<button class="primary" data-apply="' + esc(p.id) + '">Apply</button>' : "") +
              '</div></div>'
            ).join("")
          : "No proposals yet.";
        for (const el of document.querySelectorAll("[data-replay]")) {
          el.onclick = async () => {
            try { await api("/v1/evolution/proposals/" + el.dataset.replay + "/replay", { method: "POST" }); await loadProposals(); } catch (e) { alert(e.message); }
          };
        }
        for (const el of document.querySelectorAll("[data-apply]")) {
          el.onclick = async () => {
            try { await api("/v1/evolution/proposals/" + el.dataset.apply + "/apply", { method: "POST", body: JSON.stringify({ approved: true }) }); await loadProposals(); } catch (e) { alert(e.message); }
          };
        }
      } catch (e) {
        $("proposalList").textContent = String(e);
      }
    }

    async function refreshNodes() {
      if (!state.sessionId) return;
      try {
        const nodes = await api("/v1/sessions/" + state.sessionId + "/nodes");
        $("nodeList").innerHTML = nodes.length
          ? nodes.map((n) => '<div><span class="badge ok">VS Code</span> ' + esc(n.nodeId) + "</div>").join("")
          : "No VS Code node attached to this session.";
      } catch (e) {
        $("nodeList").textContent = String(e);
      }
    }

    function renderTaskRoute(route) {
      if (!route || route.sessionId !== state.sessionId) return;
      state.planSeq = route.planSeq;
      $("approveBtn").disabled = !route.planSeq || route.status !== "WAITING_APPROVAL";
      $("sessionMeta").innerHTML =
        'Session <strong>' + esc(route.sessionId) + '</strong> · Mode: <span class="badge">' + esc(route.workflowMode) +
        '</span> · Status: <span class="badge">' + esc(route.status) + '</span>' +
        (route.objective ? " · " + esc(route.objective) : "");
      const steps = (route.steps || []).map((step) =>
        '<div class="step-row"><div><span class="badge ' +
        (step.status === "DONE" ? "ok" : step.status === "BLOCKED" ? "err" : "warn") + '">' + esc(step.status) +
        '</span> <strong>' + esc(step.title) + '</strong></div>' +
        '<div style="color:var(--muted);font-size:11px">Verify: ' + esc(step.verification || "n/a") +
        (step.error ? " | Error: " + esc(step.error) : "") + "</div></div>"
      ).join("");
      const runs = (route.agentRuns || []).slice(-8).map((r) =>
        '<span class="badge ' + (r.status === "completed" ? "ok" : r.status === "failed" ? "err" : "warn") + '">' +
        esc(r.role) + ":" + esc(r.status) + " (" + r.wallTimeMs + "ms)</span>"
      ).join(" ");
      $("taskRoute").innerHTML = (steps || "<div>No planned tasks yet.</div>") + '<div style="margin-top:8px">' + runs + "</div>";
    }

    function renderGoals(goals) {
      $("goalList").innerHTML = (goals && goals.length)
        ? goals.map((g) =>
            '<div class="step-row"><div><span class="badge ' +
            (g.status === "VERIFIED" ? "ok" : g.status === "SUPERSEDED" ? "err" : "warn") + '">' + esc(g.status) +
            '</span> <span class="badge">r' + esc(g.revision) + '</span> <span class="badge">' + esc(g.verifierAgent) + '</span> ' +
            '<strong>' + esc(g.title) + '</strong></div>' +
            '<div style="color:var(--muted);font-size:11px">Criteria: ' + esc((g.acceptanceCriteria || []).join("; ") || "n/a") +
            (g.verificationNote ? " | Note: " + esc(g.verificationNote) : "") + '</div></div>'
          ).join("")
        : "No living goals yet.";
    }

    function renderApprovals(approvals) {
      $("approvalList").innerHTML = (approvals && approvals.length)
        ? approvals.map((a) =>
            '<div class="step-row"><div><span class="badge warn">' + esc(a.tool) + '</span> ' + esc(a.summary) + '</div>' +
            '<div class="row" style="margin-top:6px">' +
            '<button class="primary" data-approval-ok="' + esc(a.id) + '">Approve</button>' +
            '<button data-approval-no="' + esc(a.id) + '">Reject</button></div></div>'
          ).join("")
        : "No pending approvals.";
      for (const el of document.querySelectorAll("[data-approval-ok]")) {
        el.onclick = async () => {
          try { await api("/v1/sessions/" + state.sessionId + "/approvals/" + el.dataset.approvalOk, { method: "POST", body: JSON.stringify({ approved: true }) }); await refreshGoalsAndApprovals(); } catch (e) { alert(e.message); }
        };
      }
      for (const el of document.querySelectorAll("[data-approval-no]")) {
        el.onclick = async () => {
          try { await api("/v1/sessions/" + state.sessionId + "/approvals/" + el.dataset.approvalNo, { method: "POST", body: JSON.stringify({ approved: false }) }); await refreshGoalsAndApprovals(); } catch (e) { alert(e.message); }
        };
      }
    }

    async function refreshGoalsAndApprovals() {
      if (!state.sessionId) return;
      try {
        const [goals, approvals] = await Promise.all([
          api("/v1/sessions/" + state.sessionId + "/goals").catch(() => []),
          api("/v1/sessions/" + state.sessionId + "/approvals").catch(() => []),
        ]);
        renderGoals(goals);
        renderApprovals((approvals || []).filter((a) => a.status === "pending"));
      } catch {}
    }

    function renderEvents() {
      const rows = state.events.slice(-60).reverse().map((ev) =>
        '<div class="event-row ' + esc(ev.sourceClient) + '">' +
        '<div><strong>#' + ev.sessionSeq + ' ' + esc(ev.eventType) + '</strong> <span class="badge">' + esc(ev.sourceClient) + '</span> ' +
        '<span style="color:var(--muted)">' + new Date(ev.createdAt).toLocaleTimeString() + '</span></div>' +
        '<pre>' + esc(JSON.stringify(ev.payload)).slice(0, 600) + '</pre></div>'
      ).join("");
      $("eventStream").innerHTML = rows || "No events yet.";
    }

    function renderDeltas() {
      const rows = state.deltas.slice(-80).map((d) => {
        const badgeClass = d.kind === "reasoning.assist" ? "warn" : d.kind === "terminal.delta" ? "ok" : "";
        const label = d.kind === "reasoning.delta" ? "THINK" : d.kind === "terminal.delta" ? (d.stream || "TERM").toUpperCase() : d.kind === "reasoning.assist" ? "ASSIST" : "TEXT";
        return '<div class="event-row"><span class="badge ' + badgeClass + '">' + esc(label) + '</span> ' + esc(d.chunk) + '</div>';
      }).join("");
      $("liveDeltaStream").innerHTML = rows || "Waiting for live reasoning / terminal stream...";
    }

    function renderControls(ctrl) {
      if (!ctrl) return;
      state.controls = ctrl;
      $("thinkingSelect").value = ctrl.thinkingLevel || "medium";
      $("ultracodeBtn").className = ctrl.ultracode ? "primary" : "";
      const badges = [
        ctrl.paused ? '<span class="badge warn">PAUSED</span>' : '<span class="badge ok">ACTIVE</span>',
        '<span class="badge">THINK: ' + esc(ctrl.thinkingLevel) + (ctrl.thinkingBudgetBoostChars ? ' (+' + ctrl.thinkingBudgetBoostChars + ')' : '') + '</span>',
        ctrl.ultracode ? '<span class="badge ok">ULTRACODE</span>' : '',
        ctrl.queuedCount ? '<span class="badge warn">QUEUE: ' + ctrl.queuedCount + '</span>' : '',
      ].filter(Boolean).join(" ");
      $("controlBadges").innerHTML = badges;
    }

    function renderQueue(items) {
      $("queueList").innerHTML = (items && items.length)
        ? items.map((q, idx) => '<div>' + (idx + 1) + '. ' + esc(q.content) + '</div>').join("")
        : "Queue empty.";
    }

    async function refreshControls() {
      if (!state.sessionId) return;
      try {
        const [ctrl, queue] = await Promise.all([
          api("/v1/sessions/" + state.sessionId + "/controls").catch(() => null),
          api("/v1/sessions/" + state.sessionId + "/queue").catch(() => []),
        ]);
        if (ctrl) renderControls(ctrl);
        renderQueue(queue || []);
      } catch {}
    }

    function attachSession(id) {
      state.sessionId = id;
      state.events = [];
      state.deltas = [];
      renderDeltas();
      for (const el of document.querySelectorAll(".session-item")) {
        el.classList.toggle("active", el.dataset.id === id);
      }
      if (state.ws) { try { state.ws.close(); } catch {} }
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const token = $("token").value.trim();
      const wsUrl = proto + "//" + location.host + "/v1/ws" + (token ? "?token=" + encodeURIComponent(token) : "");
      const ws = new WebSocket(wsUrl);
      state.ws = ws;
      $("wsState").textContent = "WS: connecting";
      ws.onopen = () => {
        $("wsState").textContent = "WS: live";
        $("wsState").className = "badge ok";
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: state.rpcId++, method: "session.attach", params: { sessionId: id, watchNodes: true } }));
      };
      ws.onclose = () => {
        if (state.ws !== ws) return;
        $("wsState").textContent = "WS: closed";
        $("wsState").className = "badge warn";
      };
      ws.onmessage = (msg) => {
        if (state.ws !== ws) return;
        const data = JSON.parse(msg.data);
        if (data.result && data.result.taskRoute) {
          renderTaskRoute(data.result.taskRoute);
          if (data.result.controls) renderControls(data.result.controls);
          renderQueue(data.result.queuedPrompts || []);
          renderGoals(data.result.goals || []);
          renderApprovals(data.result.pendingApprovals || []);
          state.events = data.result.events || [];
          state.deltas = data.result.recentDeltas || [];
          renderEvents();
          renderDeltas();
          refreshNodes();
        } else if (data.event === "node.changed") {
          refreshNodes();
        } else if (data.event === "stream.delta" && data.payload) {
          state.deltas.push(data.payload);
          if (state.deltas.length > 120) state.deltas.shift();
          renderDeltas();
        } else if (data.event === "event.stream" && data.payload) {
          if (data.payload.event) state.events.push(data.payload.event);
          if (data.payload.taskRoute) renderTaskRoute(data.payload.taskRoute);
          renderEvents();
          const et = data.payload.event && data.payload.event.eventType;
          if (et === "NODE_ACTIVITY") refreshNodes();
          if (et && (et.startsWith("GOAL_") || et.startsWith("APPROVAL_"))) refreshGoalsAndApprovals();
          if (et && (et.startsWith("SESSION_") || et.startsWith("PROMPT_") || et === "THINKING_UPDATED" || et === "ULTRACODE_ENABLED" || et === "ANSWER_NOW_REQUESTED")) refreshControls();
        }
      };
      refreshNodes();
      refreshGoalsAndApprovals();
      refreshControls();
    }

    $("connectionForm").onsubmit = (event) => { event.preventDefault(); return loadOverview(); };
    $("refreshProposalsBtn").onclick = () => loadProposals().catch((e) => alert(e.message));
    $("addGoalBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const title = $("goalInput").value.trim();
        if (!title) return;
        await api("/v1/sessions/" + state.sessionId + "/goals", {
          method: "POST",
          body: JSON.stringify({ goals: [{ title, verifierAgent: $("goalVerifierSelect").value }], syncTasks: true }),
        });
        $("goalInput").value = "";
        await refreshGoalsAndApprovals();
      } catch (e) { alert(e.message); }
    };
    $("verifyGoalsBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const results = await api("/v1/sessions/" + state.sessionId + "/goals/verify", { method: "POST", body: JSON.stringify({}) });
        alert("Verified " + results.length + " sub-goal(s).");
        await refreshGoalsAndApprovals();
      } catch (e) { alert(e.message); }
    };
    $("proposeBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const prop = await api("/v1/sessions/" + state.sessionId + "/evolution/propose", { method: "POST" });
        alert(prop ? "Proposed: " + prop.title : "No evolution change recommended yet.");
        await loadProposals();
      } catch (e) { alert(e.message); }
    };
    $("createBtn").onclick = async () => {
      const repoId = $("repoSelect").value;
      if (state.creating || !repoId) return;
      state.creating = true;
      $("createBtn").disabled = true;
      $("createStatus").textContent = "Creating session…";
      try {
        const created = await api("/v1/sessions", { method: "POST", body: JSON.stringify({ repoId }) });
        attachSession(created.id);
        await loadOverview("Created session " + created.id + ".");
      } catch (e) {
        $("createStatus").textContent = e.message;
      } finally {
        state.creating = false;
        $("createBtn").disabled = $("repoSelect").disabled;
      }
    };
    $("planBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        await api("/v1/sessions/" + state.sessionId + "/plan", { method: "POST", body: JSON.stringify({ objective: $("planInput").value.trim() }) });
        $("planInput").value = "";
      } catch (e) { alert(e.message); }
    };
    $("approveBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        await api("/v1/sessions/" + state.sessionId + "/approval", { method: "POST", body: JSON.stringify({ approved: true,planSeq:state.planSeq }) });
      } catch (e) { alert(e.message); }
    };
    $("actBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        await api("/v1/sessions/" + state.sessionId + "/act", { method: "POST", body: JSON.stringify({ profile: $("profileSelect").value }) });
      } catch (e) { alert(e.message); }
    };
    $("stopBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        await api("/v1/sessions/" + state.sessionId + "/stop", { method: "POST" });
        await refreshControls();
      } catch (e) { alert(e.message); }
    };
    $("pauseBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        renderControls(await api("/v1/sessions/" + state.sessionId + "/pause", { method: "POST", body: JSON.stringify({}) }));
      } catch (e) { alert(e.message); }
    };
    $("continueBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        await api("/v1/sessions/" + state.sessionId + "/continue", { method: "POST", body: JSON.stringify({}) });
        await refreshControls();
      } catch (e) { alert(e.message); }
    };
    $("retryBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const res = await api("/v1/sessions/" + state.sessionId + "/retry", { method: "POST", body: JSON.stringify({ bumpThinking: true, execute: true }) });
        alert("Retried " + (res.retriedTaskIds || []).length + " blocked task(s).");
        await refreshControls();
      } catch (e) { alert(e.message); }
    };
    $("answerNowBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        renderControls(await api("/v1/sessions/" + state.sessionId + "/answer-now", { method: "POST", body: JSON.stringify({}) }));
      } catch (e) { alert(e.message); }
    };
    $("thinkingSelect").onchange = async () => {
      try {
        if (!state.sessionId) return;
        renderControls(await api("/v1/sessions/" + state.sessionId + "/thinking", { method: "POST", body: JSON.stringify({ level: $("thinkingSelect").value }) }));
      } catch (e) { alert(e.message); }
    };
    $("moreThinkingBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        renderControls(await api("/v1/sessions/" + state.sessionId + "/thinking/more", { method: "POST", body: JSON.stringify({}) }));
      } catch (e) { alert(e.message); }
    };
    $("ultracodeBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const nextEnabled = !(state.controls && state.controls.ultracode);
        const res = await api("/v1/sessions/" + state.sessionId + "/ultracode", { method: "POST", body: JSON.stringify({ enabled: nextEnabled }) });
        if (res.controls) renderControls(res.controls);
      } catch (e) { alert(e.message); }
    };
    $("compactBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const res = await api("/v1/sessions/" + state.sessionId + "/compact", { method: "POST" });
        alert("Compacted working state (" + (res.changedFiles || []).length + " changed files).");
      } catch (e) { alert(e.message); }
    };
    $("queueBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const content = $("queueInput").value.trim();
        if (!content) return;
        await api("/v1/sessions/" + state.sessionId + "/queue", { method: "POST", body: JSON.stringify({ content, sourceClient: "OPEN_WEBUI" }) });
        $("queueInput").value = "";
        await refreshControls();
      } catch (e) { alert(e.message); }
    };
    $("clearQueueBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        await api("/v1/sessions/" + state.sessionId + "/queue", { method: "DELETE" });
        await refreshControls();
      } catch (e) { alert(e.message); }
    };
    $("forkBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const forked = await api("/v1/sessions/" + state.sessionId + "/fork", { method: "POST", body: JSON.stringify({}) });
        await loadOverview();
        attachSession(forked.id);
      } catch (e) { alert(e.message); }
    };
    $("landBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const res = await api("/v1/sessions/" + state.sessionId + "/git/land", { method: "POST", body: JSON.stringify({}) });
        alert("Landed onto branch " + res.branchName + " (" + res.filesChanged + " files)");
      } catch (e) { alert(e.message); }
    };
    $("syncBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const res = await api("/v1/sessions/" + state.sessionId + "/node/sync", { method: "POST" });
        alert(res.synced ? "Synced " + res.bytes + " bytes to VS Code." : "No pending diff to sync.");
      } catch (e) { alert(e.message); }
    };
    $("steerBtn").onclick = async () => {
      try {
        if (!state.sessionId) return;
        const content = $("steerInput").value.trim();
        if (!content) return;
        await api("/v1/sessions/" + state.sessionId + "/steer", { method: "POST", body: JSON.stringify({ content, sourceClient: "OPEN_WEBUI" }) });
        $("steerInput").value = "";
      } catch (e) { alert(e.message); }
    };

    loadOverview();
  </script>
</body>
</html>`;
}
