import { jsonRpcRequestSchema } from "@scrapyard/protocol";
import { acpFrameLimit, acpPaths } from "@scrapyard/protocol/acp";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { OpenAiCompatibilityGateway } from "../http/openai-gateway.js";
import type { Services } from "../services.js";
import { AcpAccess } from "./access.js";
import { AcpAdapter } from "./adapter.js";

export function registerAcp(
  instance: FastifyInstance,
  services: Services,
  gateway: OpenAiCompatibilityGateway,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const auth = new AcpAccess(services.store.database);
  const busy = new Set<string>();
  app.post(acpPaths.pair, async (_req, res) =>
    res.header("cache-control", "no-store").send(auth.start()),
  );
  app.post(
    acpPaths.redeem,
    { schema: { body: z.strictObject({ proof: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }) } },
    async (req, res) => {
      const result = auth.redeem(req.body.proof);
      return res
        .header("cache-control", "no-store")
        .code(result.state === "approved" ? 200 : result.state === "pending" ? 202 : 410)
        .send(result);
    },
  );
  app.delete(acpPaths.device, async (req, res) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ") || !auth.revoke(header.slice(7)))
      return res.code(401).send({ error: "unauthorized" });
    return res.code(204).send();
  });

  app.get(acpPaths.socket, { websocket: true }, (socket) => {
    let token = "";
    let adapter: AcpAdapter | undefined;
    const timeout = setTimeout(() => socket.close(1008, "Pair first"), 5000);
    socket.on("close", () => clearTimeout(timeout));
    socket.on("error", () => socket.terminate());
    const valid = () => socket.readyState === 1 && !!auth.get(token);
    const send = (data: unknown) => {
      if (!valid()) {
        socket.close(1008, "Pair first");
        return;
      }
      if (socket.bufferedAmount > 4 * 1024 * 1024) {
        socket.close(1013, "Slow receiver");
        return;
      }
      socket.send(JSON.stringify(data));
    };
    socket.on("message", (raw, binary) => {
      if (binary || !Buffer.isBuffer(raw) || raw.length > acpFrameLimit) {
        socket.close(1009);
        return;
      }
      let value: unknown;
      try {
        value = JSON.parse(raw.toString());
      } catch {
        socket.close(1007);
        return;
      }
      if (!adapter) {
        const hello = z.strictObject({ token: z.string() }).safeParse(value);
        token = hello.success ? hello.data.token : "";
        const grant = auth.get(token);
        if (!grant) {
          socket.close(1008, "Pair first");
          return;
        }
        clearTimeout(timeout);
        adapter = new AcpAdapter(services, gateway, grant, send, busy, valid);
        send({ ready: true });
        return;
      }
      if (!valid()) {
        socket.close(1008, "Pair first");
        return;
      }
      const cancel = z
        .object({
          jsonrpc: z.literal("2.0"),
          method: z.literal("session/cancel"),
          params: z.object({ sessionId: z.string().uuid() }),
          id: z.undefined().optional(),
        })
        .safeParse(value);
      if (cancel.success) {
        adapter.cancel(cancel.data.params.sessionId);
        return;
      }
      const request = jsonRpcRequestSchema.safeParse(value);
      if (!request.success) {
        send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
        return;
      }
      void adapter.handle(request.data).then(send);
    });
  });
}
