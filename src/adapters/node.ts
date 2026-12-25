// zceaai — the Node host. The floor: no account, no card, no network of bindings.
// Runs the TS directly (Node 24+ strips types); no build step.

import { createServer } from "node:http";
import { handleRequest } from "../shared/app.ts";

const PORT = Number(process.env.PORT ?? 8787);

const host = {
  env: process.env as unknown as Record<string, unknown>,
  fetch: (url: string, init?: any) => fetch(url, init),
  now: () => Date.now(),
};

const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks).toString("utf8");
  const path = req.url ?? "/";
  // Node lowercases header names already; flatten the string[] cases so the
  // shared route table sees one plain Record<string,string>.
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers[key] = value;
    else if (Array.isArray(value)) headers[key] = value.join(", ");
  }
  const out = await handleRequest(host, req.method ?? "GET", path, body, headers);
  res.writeHead(out.status, out.headers);
  res.end(out.body);
});

server.listen(PORT, () => {
  console.log(`zceaai node host listening on http://127.0.0.1:${PORT}`);
});