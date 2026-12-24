import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import {
  connectionSuggestion,
  HarnessConnection,
  parseConversationLink,
} from "../src/connection.js";

const host = vi.hoisted(() => ({
  get: vi.fn(),
  inspect: vi.fn(),
  update: vi.fn(),
  showInputBox: vi.fn(),
}));
vi.mock("vscode", () => ({
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  workspace: { getConfiguration: () => host },
  window: { showInputBox: host.showInputBox },
}));

function fixture() {
  vi.resetAllMocks();
  const secrets = {
    get: vi.fn(),
    store: vi.fn(),
    delete: vi.fn(),
    keys: vi.fn(),
    onDidChange: vi.fn(),
  };
  return { client: new HarnessConnection(secrets), secrets };
}

const endpoint = "wss://edge.example:3080/v1/ws";
const session = "88702195-e237-46f2-bf49-82572533fe90";

it("[connect.endpoint] normalizes server roots and allows plain WebSockets only on loopback", () => {
  const { client } = fixture();
  for (const [input, canonical] of [
    ["https://edge.example:3080", endpoint],
    ["wss://EDGE.example:3080/", endpoint],
    ["https://edge.example:3080/v1/ws", endpoint],
    ["http://localhost:8080", "ws://localhost:8080/v1/ws"],
    ["ws://127.0.0.1/", "ws://127.0.0.1/v1/ws"],
    ["ws://[::1]:8080/v1/ws", "ws://[::1]:8080/v1/ws"],
  ]) {
    host.get.mockReturnValue(input);
    expect(client.endpoint()).toBe(canonical);
  }
});

it("[connect.insecure] rejects Orca pages, unrelated paths and insecure settings before secret lookup", async () => {
  const { client, secrets } = fixture();
  for (const input of [
    "https://edge.example/orca",
    "https://edge.example/workspaces",
    "wss://edge.example/orca/../v1/ws",
    "ws://edge.example/v1/ws",
    "http://edge.example",
    "https://user@edge.example",
    "wss://edge.example/v1/ws?",
    "wss://edge.example/v1/ws#",
    "https://edge.example/v1/ws?token=fixture",
    "wss://edge.example/v1/ws#pair",
    "invalid",
  ]) {
    host.get.mockReturnValue(input);
    expect(() => client.endpoint()).toThrow();
    expect(client.configuredEndpoint()).toBeUndefined();
    expect(await client.token(input)).toBe("");
    expect(await client.certificate(input)).toBeUndefined();
  }
  expect(secrets.get).not.toHaveBeenCalled();
});

it("[connect.repair] lets Connect repair an invalid setting without inheriting a legacy credential", async () => {
  const { client, secrets } = fixture();
  const invalid = "https://edge.example/orca?pair=fixture";
  host.get.mockReturnValue(invalid);
  host.inspect.mockImplementation((key) => ({
    globalValue: key === "serverUrl" ? invalid : "fixture-legacy",
  }));
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const headers: (string | undefined)[] = [];
  server.on("connection", (socket, request) => {
    headers.push(request.headers.authorization);
    socket.on("message", (data) => {
      const { id } = JSON.parse(data.toString());
      socket.send(
        JSON.stringify({ jsonrpc: "2.0", id, result: { sessions: [], repositories: [] } }),
      );
    });
  });
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port");
    const repaired = "ws://127.0.0.1:" + address.port + "/v1/ws";
    host.showInputBox.mockResolvedValueOnce(repaired);
    expect(await client.configure()).toBe(true);
    expect(host.showInputBox).toHaveBeenCalledWith(expect.objectContaining({ value: "" }));
    expect(headers).toEqual([undefined]);
    expect(secrets.get.mock.calls).toEqual([["scrapyard.serverToken:" + repaired]]);
    expect(host.update).toHaveBeenCalledWith("serverUrl", repaired, 1);
  } finally {
    server.close();
  }
});

it("[connect.scope] keeps old settings credentials bound to their matching URL scope", async () => {
  const { client } = fixture();
  host.get.mockReturnValue(endpoint);
  host.inspect.mockImplementation((key) =>
    key === "serverUrl"
      ? {
          globalValue: "wss://one.example",
          workspaceValue: "wss://two.example",
          workspaceFolderValue: endpoint,
        }
      : { globalValue: "fixture-one", workspaceValue: "fixture-two" },
  );
  expect(await client.token(endpoint)).toBe("");
});

it("[connect.conversation] accepts an encoded URL or an already decoded VS Code query for the active server", () => {
  const encoded = new URLSearchParams({ server: endpoint, session }).toString();
  expect(parseConversationLink(encoded, endpoint)).toBe(session);
  expect(parseConversationLink(decodeURIComponent(encoded), endpoint)).toBe(session);
  expect(connectionSuggestion("server=" + encodeURIComponent(endpoint))).toBe(endpoint);
});

it("[connect.deny] refuses different servers, noncanonical endpoints, malformed IDs and extra actions", () => {
  const query = "server=" + endpoint + "&session=" + session;
  for (const input of [
    query.replace("edge.example", "other.example"),
    query.replace(":3080", ":8443"),
    query.replace("wss:", "https:"),
    query.replace("/v1/ws", "/orca"),
    query.replace("/v1/ws", ""),
    query.replace(session, "not-a-uuid"),
    "session=" + session,
    "server=" + endpoint,
    query + "&server=" + endpoint,
    query + "&session=" + session,
    query + "&approve=1",
    query + "&token=fixture",
  ]) {
    expect(() => parseConversationLink(input, endpoint)).toThrow();
  }
  for (const server of [
    "ws://edge.example/v1/ws",
    "https://edge.example",
    "wss://edge.example/orca",
  ]) {
    expect(() =>
      parseConversationLink("server=" + server + "&session=" + session, server),
    ).toThrow();
  }
});
