// Drives the built stdio entry, not an in-process server: list, prepare, submit,
// read back the recorded decision, then a second process returns the seeded pending row.
// Requires `npm run build` first (dist/server/stdio.js).
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";

const ENTRY = fileURLToPath(new URL("../../dist/server/stdio.js", import.meta.url));
const REASON = "Sandbox renewal approved";

type Queue = { rows: Array<{ id: string; status: string; version: number }> };
type Prepared = { statement: string; nonce: string; requestVersion: number; decision: string; id: string };
type Recorded = { id: string; status: string; version: number; decision: string };
type Detail = { request: { id: string; status: string; version: number; decisionHistory: Array<{ decision: string; reason: string; fromVersion: number; toVersion: number }> } };

async function connect(): Promise<Client> {
  const cwd = mkdtempSync(join(tmpdir(), "approval-desk-reset-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRY],
    cwd,
    stderr: "pipe",
  });
  const client = new Client({ name: "decision-reset", version: "0.0.0" }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

describe("stdio decision read-back and restart seed", () => {
  it("has a built entry to test", () => {
    expect(existsSync(ENTRY), `missing ${ENTRY}; run npm run build`).toBe(true);
  });

  it("records one prepared decision and a fresh process returns the pending seed", async () => {
    const first = await connect();
    try {
      const listed = await first.callTool({ name: "list_approvals", arguments: { requesterId: "R02", status: "pending" } });
      const rows = (listed.structuredContent as Queue).rows;
      const seed = rows.find((row) => row.id === "REQ-104");
      expect(seed).toMatchObject({ id: "REQ-104", status: "pending", version: 3 });

      const prepared = await first.callTool({
        name: "prepare_decision",
        arguments: { id: "REQ-104", decision: "approve", reason: REASON },
      });
      const prep = prepared.structuredContent as Prepared;
      expect(prep).toMatchObject({ id: "REQ-104", decision: "approve", requestVersion: 3 });
      expect(prep.statement).toContain("REQ-104");
      expect(prep.statement).toContain("version=3");
      expect(prep.statement).toContain(REASON);
      expect(prep.nonce.length).toBeGreaterThan(0);

      const submitted = await first.callTool({
        name: "submit_decision",
        arguments: { id: prep.id, decision: prep.decision, nonce: prep.nonce, statement: prep.statement },
      });
      expect(submitted.isError).toBeFalsy();
      expect(submitted.structuredContent as Recorded).toMatchObject({
        id: "REQ-104",
        decision: "approve",
        status: "approved",
        version: 4,
      });

      const readBack = await first.callTool({ name: "get_approval", arguments: { id: "REQ-104" } });
      const detail = readBack.structuredContent as Detail;
      console.log(JSON.stringify({
        phase: "read-back",
        statement: prep.statement,
        nonce: prep.nonce,
        requestVersion: prep.requestVersion,
        submitted: submitted.structuredContent,
        readBack: detail.request,
      }));
      expect(detail.request).toMatchObject({ id: "REQ-104", status: "approved", version: 4 });
      expect(detail.request.decisionHistory).toEqual([
        expect.objectContaining({ decision: "approve", reason: REASON, fromVersion: 3, toVersion: 4 }),
      ]);
    } finally {
      await first.close();
    }

    const second = await connect();
    try {
      const again = await second.callTool({ name: "get_approval", arguments: { id: "REQ-104" } });
      const detail = again.structuredContent as Detail;
      console.log(JSON.stringify({ phase: "fresh-process-seed", request: detail.request }));
      expect(detail.request).toMatchObject({ id: "REQ-104", status: "pending", version: 3 });
      expect(detail.request.decisionHistory).toEqual([]);
    } finally {
      await second.close();
    }
  });
});
