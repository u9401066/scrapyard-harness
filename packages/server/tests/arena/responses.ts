// SPDX-License-Identifier: Apache-2.0
// Protocol preflight only. Does not start a CLI, execute a model's tool or grant workspace access.
import { z } from "zod";
import { localFetch } from "../../src/local-network.js";
import { endpoint } from "./bridge.js";
import { checkCatalog } from "./probe.js";

const call = z.object({
  type: z.literal("function_call"),
  name: z.literal("read_file"),
  call_id: z.string().min(1).max(256),
  arguments: z.string().max(256),
});
const completed = z.object({
  type: z.literal("response.completed"),
  response: z.object({
    output: z.array(z.unknown()),
    usage: z.object({
      input_tokens: z.number().int().positive(),
      output_tokens: z.number().int().positive().max(256),
    }),
  }),
});
export function completedResponse(raw: string) {
  const events = raw
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((s) => s && s !== "[DONE]")
    .map((s) => JSON.parse(s));
  if (events.some((e) => ["error", "response.failed", "response.incomplete"].includes(e.type)))
    throw Error("Check adapter response status");
  const finals = events.filter((e) => e.type === "response.completed");
  if (finals.length !== 1) throw Error("Check adapter completion");
  return completed.parse(finals[0]).response;
}
export function syntheticRead(output: unknown[]) {
  const calls = output.filter(
    (v) => typeof v === "object" && v !== null && "type" in v && v.type === "function_call",
  );
  if (calls.length !== 1) throw Error("Check adapter tool count");
  const item = call.parse(calls[0]);
  z.strictObject({ path: z.literal("index.ts") }).parse(JSON.parse(item.arguments));
  return item;
}
export async function responsesProbe(base: string, model: string) {
  await checkCatalog(base, model);
  const url = endpoint(base);
  const input: unknown[] = [
    {
      role: "user",
      content:
        "Call read_file for index.ts. Afterwards output only the value of the flag constant.",
    },
  ];
  const tools = [
    {
      type: "function",
      name: "read_file",
      description: "Read a workspace file.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  ];
  async function step() {
    const response = await localFetch(`${url}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        input,
        tools,
        stream: true,
        store: false,
        max_output_tokens: 256,
      }),
      signal: AbortSignal.timeout(35000),
    });
    if (!response.ok || !response.body) throw Error("Check adapter Responses support");
    let bytes = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 1048576) throw Error("Check adapter response size");
      chunks.push(Buffer.from(chunk));
    }
    return completedResponse(Buffer.concat(chunks).toString("utf8"));
  }
  const first = await step();
  const item = syntheticRead(first.output);
  input.push(item, {
    type: "function_call_output",
    call_id: item.call_id,
    output: 'export const flag = "OCHRE217";',
  });
  const second = await step();
  const message = z.object({
    type: z.literal("message"),
    role: z.literal("assistant"),
    content: z.array(z.object({ type: z.literal("output_text"), text: z.string() })),
  });
  const replies = second.output.flatMap((value) => {
    const parsed = message.safeParse(value);
    return parsed.success ? parsed.data.content.map((x) => x.text) : [];
  });
  const ok =
    replies.join("").trim() === "OCHRE217" &&
    !second.output.some(
      (x) => typeof x === "object" && x !== null && "type" in x && x.type === "function_call",
    );
  console.log("Responses protocol only", {
    nativeTool: true,
    roundTrip: ok,
    input: first.usage.input_tokens + second.usage.input_tokens,
    output: first.usage.output_tokens + second.usage.output_tokens,
  });
  if (!ok) throw Error("Check adapter tool return");
}
