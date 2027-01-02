import { Script } from "node:vm";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Knapsack, type FilesPort } from "@fungi.computer/knapsack";
import { describe, expect, it } from "vitest";
import { platformSkillFiles } from "../../src/platform-skills.generated.js";
import { run6Developer } from "./setup-run6.fixture.js";

const setup =
  platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
    ?.content ?? "";
const text = setup.replace(/\s+/gu, " ");

describe("run 6 developer file-writing guidance", () => {
  it("uses the advertised direct patch tool instead of the nonexistent write method", () => {
    expect(text).toContain("direct `apply_patch` tool");
    expect(text.indexOf("direct `apply_patch` tool")).toBeLessThan(
      text.indexOf("3. Save what you learned."),
    );
    expect(text).not.toContain("`files.write`");
    expect(text).toContain("An absent `AGENTS.md` is not read");
    expect(text).not.toContain(
      "your Computer is still finishing its first start",
    );
  });

  it("passes the run 6 template literal as patch data without compiling it as execute source", async () => {
    expect(
      () => new Script(`(async () => {\n${run6Developer.brokenExecute}\n})`),
    ).toThrow(SyntaxError);
    expect(run6Developer.listing.results.map(({ path }) => path)).not.toContain(
      "/workspace/AGENTS.md",
    );
    const received: string[] = [];
    const unused = (): never => {
      throw new Error("Unexpected Files operation");
    };
    const port: FilesPort = {
      read: unused,
      list: unused,
      glob: unused,
      grep: unused,
      replace: unused,
      patch: (input) => {
        received.push(input.patch);
        return Promise.resolve({
          status: "completed",
          exitCode: 0,
          stdout: "",
          stderr: "",
          truncated: false,
        });
      },
    };
    const { tools } = Knapsack.files({ port });
    expect(tools.map(({ descriptor }) => descriptor.name)).not.toContain(
      "write",
    );
    const patch = tools.find(
      ({ descriptor }) => descriptor.name === "apply_patch",
    );
    if (patch === undefined) throw new Error("Native patch tool missing");
    const prepared = await Effect.runPromise(
      patch.prepare({
        type: "toolCall",
        id: "run6-native-patch",
        name: "apply_patch",
        arguments: { patch: run6Developer.patch },
      }),
    );
    const events: unknown = await Effect.runPromise(
      Stream.runCollect(prepared.execute()),
    );
    expect(events).toMatchObject([
      { type: "result", result: { isError: false } },
    ]);
    expect(received).toEqual([run6Developer.patch]);
  });

  it("keeps authored text on apply_patch, even after a failed patch, without banning program output", () => {
    expect(text).toContain(
      "Text you write or edit yourself goes through direct `apply_patch`: never `cat >`, `printf >`, `tee`, `echo >` or a heredoc",
    );
    expect(text).toContain(
      "If `apply_patch` fails, read its error, fix the patch",
    );
    expect(text).toContain("end with `*** End Patch` on its own last line");
    const executeGuide =
      platformSkillFiles.find(({ path }) => path === "use-execute/SKILL.md")
        ?.content ?? "";
    for (const guide of [text, executeGuide.replace(/\s+/gu, " ")]) {
      expect(guide).toContain(
        "Programs you run on a Computer, including git clone, builds, ffmpeg, scripts and touch, may create and change files normally under the permissions and approvals for those commands.",
      );
    }
  });

  it("sends a person's files to Upload in Inkcap, never to the chat's picture button", () => {
    expect(text).toContain('`ui.open_app({ role: "files" })`');
    expect(text).toContain("its menu and choose Upload…");
    expect(text).toContain(
      "never ask them to attach these in the chat, which takes pictures only.",
    );
    // A host whose chat saves files says so, and only then may they attach.
    expect(text).toContain(
      "If your instructions say files attached in this chat are saved on your Computer",
    );
    expect(text).not.toContain("files you'd send me");
    expect(text).not.toContain("drop the files in Inkcap");
  });

  it("tells the Agent to describe only operations it found, so no guessed path errors in front of the person", () => {
    expect(text).toContain(
      "describe only operation paths that `forage.search` or `forage.list` returned",
    );
    expect(text.indexOf("describe only operation paths")).toBeLessThan(
      text.indexOf("list Home's working folder"),
    );
  });
});
