import { AppFailureCodec } from "@fungi.computer/agar/failure";
import { describe, expect, it } from "vitest";
import { standaloneHomeInstructionsFile } from "../../src/standalone/computer.js";

type Computer = Parameters<typeof standaloneHomeInstructionsFile>[0];

/** A Computer holding one file, answering as the native owner does. */
function computer(initial: string | null) {
  let stored = initial;
  const grants: string[] = [];
  const native: Computer = {
    fileRead: (authority) => {
      grants.push(authority.provenance.actor);
      return Promise.resolve(
        stored === null ? null : new TextEncoder().encode(stored),
      );
    },
    fileReplace: (authority, path, expected, content) => {
      grants.push(authority.provenance.actor);
      expect(path).toBe("/workspace/AGENTS.md");
      if (stored !== expected)
        return Promise.resolve({ kind: "conflict" as const });
      stored = content;
      return Promise.resolve({
        kind: "replaced" as const,
        path,
        bytes: content.length,
      });
    },
  };
  return { native, grants, stored: () => stored };
}

describe("an owner's AGENTS.md on a standalone Computer", () => {
  it("reads absence as null and text as it is stored, under the owner's grant", async () => {
    const empty = computer(null);
    const file = standaloneHomeInstructionsFile(
      empty.native,
      "workspace",
      "owner-actor",
    );
    expect(await file.read()).toBeNull();
    const present = computer("﻿Be brief.\r\n");
    expect(
      await standaloneHomeInstructionsFile(
        present.native,
        "workspace",
        "owner-actor",
      ).read(),
    ).toBe("﻿Be brief.\r\n");
    expect(present.grants).toEqual(["owner-actor"]);
  });

  it("creates once, replaces from what was read, and reports a changed file", async () => {
    const held = computer(null);
    const file = standaloneHomeInstructionsFile(held.native, "w", "owner");
    expect(await file.replace(null, "First.")).toMatchObject({
      kind: "replaced",
    });
    expect(await file.replace(null, "Again.")).toEqual({ kind: "conflict" });
    expect(await file.replace("First.", "Second.")).toMatchObject({
      kind: "replaced",
    });
    expect(await file.replace("First.", "Third.")).toEqual({
      kind: "conflict",
    });
    expect(held.stored()).toBe("Second.");
  });

  it("names a file that is not text instead of throwing", async () => {
    const held = computer(null);
    const file = standaloneHomeInstructionsFile(
      {
        ...held.native,
        fileRead: () => Promise.resolve(new Uint8Array([0xff, 0xfe, 0x00])),
      },
      "w",
      "owner",
    );
    expect(await file.read()).toEqual({ error: "not_text" });
  });

  it("ends a read or save the Computer never answers, with the reason", async () => {
    const held = computer(null);
    const silent = () => new Promise<never>(() => undefined);
    const file = standaloneHomeInstructionsFile(
      { ...held.native, fileRead: silent, fileReplace: silent },
      "w",
      "owner",
      { read: 5, save: 5 },
    );
    // Both are caught as they are made, so neither rejects unheard.
    const [read, save] = await Promise.all(
      [file.read(), file.replace(null, "First.")].map((operation) =>
        operation.catch((cause: unknown) =>
          AppFailureCodec.fromRpcError(cause),
        ),
      ),
    );
    expect(read).toHaveProperty("detail", expect.stringContaining("timed out"));
    expect(save).toHaveProperty(
      "detail",
      expect.stringContaining("may have saved"),
    );
  });
});
