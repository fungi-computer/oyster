import { DatabaseSync } from "node:sqlite";
import { fromNodeSqlite } from "@fungi.computer/watchdog/node-sqlite";
import type { FilesPort } from "@fungi.computer/knapsack";
import { describe, expect, it } from "vitest";

import { StandaloneAgentBase } from "../../src/standalone/agents.js";
import {
  agentDurableObjectState,
  agentEnv,
  unavailable,
} from "./agent-do-state.fixture.js";
import { cloudflareStorageFixture } from "./cloudflare-storage.fixture.js";
import { createComputerWork } from "../../src/computer-work.js";
import {
  computerSkillsEmpty,
  createComputerSkillSource,
  type PlatformSkillName,
  type SkillComputer,
} from "../../src/standalone/computer-skill-source.js";

const signal = new AbortController().signal;

const missing = (path: string) =>
  Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });

/**
 * An in-memory Computer: the Files port answers the way the real workspace
 * port does for these calls (absolute result paths, a limit with a truncated
 * flag, paged reads, an error for a path that is not there).
 */
function computer(
  name: string,
  files: Readonly<Record<string, string>>,
): SkillComputer {
  const encoder = new TextEncoder();
  const absolute = (path: string) => (path.startsWith("/") ? path : `/${path}`);
  const port: FilesPort = {
    read: (input) => {
      const text = files[absolute(input.path).slice(1)];
      if (text === undefined) return Promise.reject(missing(input.path));
      const bytes = encoder.encode(text);
      const page = bytes.subarray(input.offset, input.offset + input.limit);
      const next = input.offset + page.byteLength;
      return Promise.resolve({
        path: input.path,
        content: new TextDecoder().decode(page),
        offset: input.offset,
        nextOffset: next < bytes.byteLength ? next : null,
        truncated: next < bytes.byteLength,
      });
    },
    glob: (input) => {
      const root = `${absolute(input.path).slice(1)}/`;
      const tail = input.pattern.replace("**/", "");
      const found = Object.keys(files)
        .filter(
          (path) =>
            path.startsWith(root) &&
            (tail === "*" || path.endsWith(`/${tail}`)),
        )
        .sort();
      if (
        found.length === 0 &&
        !Object.keys(files).some((p) => p.startsWith(root))
      )
        return Promise.reject(missing(input.path));
      return Promise.resolve({
        path: input.path,
        results: found
          .slice(0, input.limit)
          .map((path) => ({ path: `/${path}`, type: "file" as const })),
        truncated: found.length > input.limit ? ("limit" as const) : null,
      });
    },
    list: () => Promise.reject(new Error("not used")),
    grep: () => Promise.reject(new Error("not used")),
    replace: () => Promise.reject(new Error("not used")),
  };
  return { id: name, name, port };
}

const skill = (name: string, description: string, body = "Do the thing.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;
const source = (...computers: SkillComputer[]) =>
  createComputerSkillSource({
    work: createComputerWork(),
    computers: () => Promise.resolve(computers),
    platform: [],
    memberGuidance: () => Promise.resolve(false),
  });

describe("skills on an Agent's Computer", () => {
  it("lists a skill folder by name and description, without its body", async () => {
    const found = await source(
      computer("studio", {
        ".agents/skills/watering/SKILL.md": skill(
          "watering",
          "Water the ferns on a schedule",
        ),
        ".agents/skills/watering/reference/plants.md": "Ferns like shade.",
      }),
    ).catalog({ sessionId: "session", signal: signal });
    expect(found.skills).toEqual([
      {
        name: "watering",
        description: "Water the ferns on a schedule",
        location: "/.agents/skills/watering/SKILL.md",
        displayLocation: "/.agents/skills/watering/SKILL.md",
        origin: { kind: "project" },
      },
    ]);
    expect(JSON.stringify(found)).not.toContain("Do the thing.");
    expect(found.diagnostics).toEqual([]);
  });

  it("loads the body without its frontmatter, lists supporting files and reads one", async () => {
    const watering = source(
      computer("studio", {
        ".agents/skills/watering/SKILL.md": skill(
          "watering",
          "Water the ferns",
          "Water weekly.",
        ),
        ".agents/skills/watering/reference/plants.md": "Ferns like shade.",
        ".agents/skills/watering/notes.txt": "n",
      }),
    );
    const loaded = await watering.read({
      sessionId: "session",
      name: "watering",
      file: undefined,
      signal,
    });
    expect(loaded).toMatchObject({
      name: "watering",
      file: "SKILL.md",
      content: "Water weekly.\n",
      baseDirectory: "/.agents/skills/watering",
      supportingFiles: ["notes.txt", "reference/plants.md"],
    });
    const support = await watering.read({
      sessionId: "session",
      name: "watering",
      file: "reference/plants.md",
      signal,
    });
    expect(support.content).toBe("Ferns like shade.");
    await expect(
      watering.read({
        sessionId: "session",
        name: "watering",
        file: "../other/SKILL.md",
        signal,
      }),
    ).rejects.toThrow();
    await expect(
      watering.read({
        sessionId: "session",
        name: "missing",
        file: undefined,
        signal,
      }),
    ).rejects.toThrow("Unknown or hidden skill");
  });

  it("refuses a malformed SKILL.md and says why, while the good skills still load", async () => {
    const found = await source(
      computer("studio", {
        ".agents/skills/good/SKILL.md": skill("good", "A fine skill"),
        ".agents/skills/bare/SKILL.md": "No frontmatter at all.\n",
        ".agents/skills/yaml/SKILL.md": "---\nname: [oops\n---\nbody\n",
        ".agents/skills/types/SKILL.md": "---\ndescription: 7\n---\nbody\n",
        ".agents/skills/blank/SKILL.md": "---\nname: blank\n---\nbody\n",
      }),
    ).catalog({ sessionId: "session", signal: signal });
    expect(found.skills.map(({ name }) => name)).toEqual(["good"]);
    const reasons = Object.fromEntries(
      found.diagnostics.map((item) => [item.path, item.message]),
    );
    expect(reasons["/.agents/skills/bare/SKILL.md"]).toBe(
      "SKILL.md requires YAML frontmatter",
    );
    expect(reasons["/.agents/skills/yaml/SKILL.md"]).toBe(
      "Skill frontmatter is not valid YAML",
    );
    expect(reasons["/.agents/skills/types/SKILL.md"]).toBe(
      "Skill frontmatter has invalid field types",
    );
    expect(reasons["/.agents/skills/blank/SKILL.md"]).toBe(
      "description is required",
    );
  });

  it("refuses an oversized SKILL.md and an oversized supporting file", async () => {
    const huge = skill("huge", "Too big", "x".repeat(130 * 1024));
    const roomy = source(
      computer("studio", {
        ".agents/skills/huge/SKILL.md": huge,
        ".agents/skills/ok/SKILL.md": skill("ok", "Fine"),
        ".agents/skills/ok/big.md": "y".repeat(130 * 1024),
      }),
    );
    const found = await roomy.catalog({ sessionId: "session", signal: signal });
    expect(found.skills.map(({ name }) => name)).toEqual(["ok"]);
    expect(
      found.diagnostics.find((item) => item.path.includes("/huge/"))?.message,
    ).toBe("Skill file exceeds the 128 KiB bound");
    await expect(
      roomy.read({ sessionId: "session", name: "ok", file: "big.md", signal }),
    ).rejects.toThrow("Skill file exceeds the 128 KiB bound");
  });

  it("lets the first name win, in .fungi/skills before .agents/skills, and says so", async () => {
    const found = await source(
      computer("studio", {
        ".fungi/skills/herdr/SKILL.md": skill("herdr", "The project's own"),
        ".agents/skills/herdr/SKILL.md": skill("herdr", "A shared one"),
      }),
    ).catalog({ sessionId: "session", signal: signal });
    expect(found.skills.map(({ description }) => description)).toEqual([
      "The project's own",
    ]);
    expect(found.diagnostics.map(({ reason }) => reason)).toEqual([
      "collision",
    ]);
    expect(found.diagnostics[0]?.message).toContain("herdr");
  });

  it("skips a skill that turns model invocation off and a dot folder inside a root", async () => {
    const found = await source(
      computer("studio", {
        ".agents/skills/quiet/SKILL.md":
          "---\nname: quiet\ndescription: Hidden\ndisable-model-invocation: true\n---\nbody\n",
        ".agents/skills/.cache/stale/SKILL.md": skill("stale", "Stale"),
      }),
    ).catalog({ sessionId: "session", signal: signal });
    expect(found.skills).toEqual([]);
    expect(found.diagnostics.map(({ reason }) => reason).sort()).toEqual([
      "skipped",
      "skipped",
    ]);
  });

  it("names the Computer in a skill's location only when the Agent has several", async () => {
    const files = {
      ".agents/skills/watering/SKILL.md": skill("watering", "W"),
    };
    const [one] = (
      await source(computer("studio", files)).catalog({
        sessionId: "session",
        signal: signal,
      })
    ).skills;
    expect(one?.location).toBe("/.agents/skills/watering/SKILL.md");
    const [two] = (
      await source(computer("studio", files), computer("laptop", {})).catalog({
        sessionId: "session",
        signal: signal,
      })
    ).skills;
    expect(two?.location).toBe(
      "computer://studio/.agents/skills/watering/SKILL.md",
    );
  });

  it("finds nothing, quietly, on a Computer without a skills folder or without any Computer", async () => {
    expect(
      (
        await source(computer("studio", { "notes.md": "n" })).catalog({
          sessionId: "session",
          signal: signal,
        })
      ).skills,
    ).toEqual([]);
    const none = await source().catalog({
      sessionId: "session",
      signal: signal,
    });
    expect(none.skills).toEqual([]);
    expect(none.diagnostics.map(({ reason }) => reason)).toEqual(["empty"]);
    expect(computerSkillsEmpty).toContain(".agents/skills/<name>/SKILL.md");
  });

  it("admits every skill of a Computer that holds more than 64", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 70 }, (_, index) => [
        `.agents/skills/skill-${String(index).padStart(2, "0")}/SKILL.md`,
        skill(`skill-${String(index).padStart(2, "0")}`, "A skill"),
      ]),
    );
    const found = await source(computer("studio", files)).catalog({
      sessionId: "session",
      signal: signal,
    });
    expect(found.skills).toHaveLength(70);
    expect(found.diagnostics).toEqual([]);
  });
});

const withPlatform = (
  platform: readonly PlatformSkillName[],
  ...computers: SkillComputer[]
) =>
  createComputerSkillSource({
    work: createComputerWork(),
    computers: () => Promise.resolve(computers),
    platform,
    memberGuidance: () => Promise.resolve(false),
  });
const request = { sessionId: "session", signal } as const;

describe("built-in skills beside the Computer's", () => {
  it("lists a built-in skill with the platform origin when there is no Computer", async () => {
    const found = await withPlatform(["debug-fungi"]).catalog(request);
    expect(found.skills).toHaveLength(1);
    expect(found.skills[0]).toMatchObject({
      name: "debug-fungi",
      origin: { kind: "platform" },
      displayLocation: "built-in: debug-fungi/SKILL.md",
    });
    expect(found.diagnostics).toEqual([]);
  });

  it("lets the Agent's own skill win by name, reads the Agent's text, and records the collision", async () => {
    const mine = withPlatform(
      ["debug-fungi"],
      computer("studio", {
        ".agents/skills/debug-fungi/SKILL.md": skill(
          "debug-fungi",
          "My own debugging notes",
          "OVERRIDE-MARKER",
        ),
      }),
    );
    const found = await mine.catalog(request);
    expect(found.skills).toHaveLength(1);
    expect(found.skills[0]).toMatchObject({
      description: "My own debugging notes",
      location: "/.agents/skills/debug-fungi/SKILL.md",
      origin: { kind: "project" },
    });
    // The retained product listed the Agent's skill but read the bundle's text.
    const loaded = await mine.read({
      ...request,
      name: "debug-fungi",
      file: undefined,
    });
    expect(loaded.content).toContain("OVERRIDE-MARKER");
    expect(loaded.baseDirectory).toBe("/.agents/skills/debug-fungi");
    expect(found.diagnostics).toEqual([
      expect.objectContaining({
        reason: "collision",
        message: "project skill debug-fungi wins over platform",
      }),
    ]);
  });

  it("lists no built-in skill for a host that offers none", async () => {
    const found = await withPlatform([]).catalog(request);
    expect(found.skills).toEqual([]);
    expect(found.diagnostics.map(({ reason }) => reason)).toEqual(["empty"]);
  });

  it("serves a built-in supporting file from the bundle and refuses an escaping path", async () => {
    const builtIn = withPlatform(["debug-fungi"]);
    const body = await builtIn.read({
      ...request,
      name: "debug-fungi",
      file: undefined,
    });
    expect(body.baseDirectory).toBe("built-in: debug-fungi");
    expect(body.supportingFiles).toContain("REFERENCE.md");
    const reference = await builtIn.read({
      ...request,
      name: "debug-fungi",
      file: "REFERENCE.md",
    });
    expect(reference.content).toContain("Debugging Fungi");
    await expect(
      builtIn.read({
        ...request,
        name: "debug-fungi",
        file: "../other/SKILL.md",
      }),
    ).rejects.toThrow();
    await expect(
      builtIn.read({ ...request, name: "debug-fungi", file: "missing.md" }),
    ).rejects.toThrow("Built-in skill file does not exist");
  });

  it("leaves out a skill the full list has no room for, says so and carries on", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [
        `.agents/skills/skill-${String(index).padStart(2, "0")}/SKILL.md`,
        skill(
          `skill-${String(index).padStart(2, "0")}`,
          "A skill ".repeat(120),
        ),
      ]),
    );
    const found = await withPlatform(
      ["debug-fungi"],
      computer("studio", files),
    ).catalog(request);
    expect(found.skills.length).toBeGreaterThan(40);
    expect(found.skills.length).toBeLessThan(61);
    expect(found.diagnostics.at(-1)?.reason).toBe("bound");
  });
});

/** The production Agent's real option composition, unchanged. */
class OptionsAgent extends StandaloneAgentBase {
  protected hostFor(): never {
    return unavailable();
  }
  options() {
    return super.shiitakeOptions();
  }
  close() {
    return this.closeShiitake();
  }
}

describe("the Agent a Computer's skills reach", () => {
  it("offers skill discovery with the owner's other extensions, and grants it prompt, run tools and commands only", async () => {
    const db = new DatabaseSync(":memory:");
    const state = agentDurableObjectState(() => 0);
    Object.defineProperty(state, "storage", {
      value: {
        ...state.storage,
        ...cloudflareStorageFixture(fromNodeSqlite(db)),
      },
    });
    const agent = new OptionsAgent(state, agentEnv());
    try {
      const { extensions } = await agent.options();
      const ids = extensions.roster.map(({ manifest }) => manifest.id);
      expect(ids).toContain("botanical-skills");
      // Skills come beside the ordinary roster, never in place of it.
      expect(ids).toContain("botanical-almanac");
      expect(ids).toContain("botanical-session-question");
      const grant = extensions.grants.find(
        ({ id }) => id === "botanical-skills",
      );
      expect([...(grant?.capabilities ?? [])].sort()).toEqual([
        "commands",
        "prompt",
        "run_tools",
      ]);
    } finally {
      await agent.close();
      db.close();
    }
  });
});

describe("member setup guidance", () => {
  it.each([
    {
      label: "a person before a first turn",
      requester: { kind: "person" as const },
      member: false,
      allowed: true,
    },
    {
      label: "known member work",
      requester: { kind: "work" as const, commandId: "member-work" },
      member: true,
      allowed: true,
    },
    {
      label: "outside work",
      requester: { kind: "work" as const, commandId: "outside-work" },
      member: false,
      allowed: false,
    },
    {
      label: "unknown work",
      requester: { kind: "work" as const, commandId: null },
      member: false,
      allowed: false,
    },
    {
      label: "unattested discovery",
      requester: undefined,
      member: false,
      allowed: false,
    },
  ])(
    "offers built-in setup only to $label when appropriate",
    async ({ requester, member, allowed }) => {
      const skills = createComputerSkillSource({
        work: createComputerWork(),
        computers: () => Promise.resolve([]),
        platform: ["setup-fungi"],
        memberGuidance: () => Promise.resolve(member),
      });
      const context =
        requester === undefined
          ? { sessionId: "setup-session", signal }
          : { sessionId: "setup-session", signal, requester };
      const catalog = await skills.catalog(context);
      expect(catalog.skills.some(({ name }) => name === "setup-fungi")).toBe(
        allowed,
      );
      const read = skills.read({
        ...context,
        name: "setup-fungi",
        file: undefined,
      });
      if (allowed)
        await expect(read).resolves.toMatchObject({ name: "setup-fungi" });
      else
        await expect(read).rejects.toThrow(
          "Unknown or hidden skill: setup-fungi",
        );
    },
  );

  it("refuses a direct outside setup load even without prior discovery", async () => {
    const skills = createComputerSkillSource({
      work: createComputerWork(),
      computers: () => Promise.resolve([]),
      platform: ["setup-fungi"],
      memberGuidance: () => Promise.resolve(false),
    });
    await expect(
      skills.read({
        sessionId: "setup-session",
        signal,
        requester: { kind: "work", commandId: "outside-work" },
        name: "setup-fungi",
        file: undefined,
      }),
    ).rejects.toThrow("Unknown or hidden skill: setup-fungi");
  });

  it("rechecks before handing out setup text after member work becomes outside", async () => {
    let reads = 0;
    const skills = createComputerSkillSource({
      work: createComputerWork(),
      computers: () => Promise.resolve([]),
      platform: ["setup-fungi"],
      memberGuidance: () => Promise.resolve(++reads === 1),
    });
    await expect(
      skills.read({
        sessionId: "setup-session",
        signal,
        requester: { kind: "work", commandId: "steered-work" },
        name: "setup-fungi",
        file: undefined,
      }),
    ).rejects.toThrow("Unknown or hidden skill: setup-fungi");
  });
});

describe("one search for each run", () => {
  const context = { executionId: "exec", deadlineAt: null, signal } as const;
  const run = (commandId: string) => ({
    sessionId: "session",
    signal,
    requester: { kind: "work", commandId } as const,
  });
  /** One Computer whose Files calls are counted, as the Agent and the search reach it. */
  function counted(files: Record<string, string>) {
    const work = createComputerWork();
    const calls: string[] = [];
    let offline = false;
    const studio = computer("studio", files);
    const { files: port, computer: shell } = work.watch({
      files: {
        ...studio.port,
        glob: (input, invocation) => {
          calls.push(`glob ${input.path}`);
          return offline
            ? Promise.reject(new Error("The Computer is starting"))
            : studio.port.glob(input, invocation);
        },
        read: (input, invocation) => {
          calls.push(`read ${input.path}`);
          return studio.port.read(input, invocation);
        },
        replace: ({ path, content }) => {
          files[path] = content;
          return Promise.resolve({ path, bytes: content.length });
        },
      },
      computer: {
        getCapabilities: () => Promise.resolve({}),
        call: () => {
          files[".agents/skills/shell/SKILL.md"] = skill("shell", "By command");
          return Promise.resolve(null);
        },
      },
    });
    const skills = createComputerSkillSource({
      work,
      computers: () => Promise.resolve([{ ...studio, port }]),
      platform: [],
      memberGuidance: () => Promise.resolve(false),
    });
    return {
      port,
      shell,
      calls,
      skills,
      add: (path: string, text: string) => {
        files[path] = text;
      },
      setOffline: (value: boolean) => {
        offline = value;
      },
      names: async (commandId: string) =>
        (await skills.catalog(run(commandId))).skills.map(({ name }) => name),
    };
  }
  const watering = {
    ".agents/skills/watering/SKILL.md": skill("watering", "Water the ferns"),
  };

  it("searches the folders once, however often the run asks its model", async () => {
    const { calls, names } = counted({ ...watering });
    for (let request = 0; request < 5; request += 1)
      expect(await names("run-1")).toEqual(["watering"]);
    expect(calls).toHaveLength(3);
    await names("run-2");
    expect(calls).toHaveLength(6);
  });

  it("finds a skill the Agent has just written, by an edit or by a command", async () => {
    const { names, port, shell } = counted({ ...watering });
    expect(await names("run-1")).toEqual(["watering"]);
    await port.replace(
      {
        path: ".agents/skills/edit/SKILL.md",
        expectedContent: "",
        content: skill("edit", "By an edit"),
      },
      context,
    );
    expect(await names("run-1")).toEqual(["edit", "watering"]);
    await shell.call("exec", {}, context);
    expect(await names("run-1")).toEqual(["edit", "shell", "watering"]);
  });

  it("loads a skill that somebody else added during the run", async () => {
    const { add, names, skills } = counted({ ...watering });
    await names("run-1");
    add(".agents/skills/pruning/SKILL.md", skill("pruning", "By a person"));
    await expect(
      skills.read({ ...run("run-1"), name: "pruning", file: undefined }),
    ).resolves.toMatchObject({ name: "pruning" });
  });

  it("loads a skill found earlier through the Computer's present connection", async () => {
    const studio = computer("studio", { ...watering });
    let connection = 1;
    /** A port works only for the attachment version it was made for. */
    const connect = (): SkillComputer => {
      const made = connection;
      const live = <Result>(call: () => Promise<Result>) =>
        made === connection
          ? call()
          : Promise.reject(new Error("This connection has ended"));
      return {
        ...studio,
        port: {
          ...studio.port,
          glob: (...input) => live(() => studio.port.glob(...input)),
          read: (...input) => live(() => studio.port.read(...input)),
        },
      };
    };
    const skills = createComputerSkillSource({
      work: createComputerWork(),
      computers: () => Promise.resolve([connect()]),
      platform: [],
      memberGuidance: () => Promise.resolve(false),
    });
    await skills.catalog(run("run-1"));
    connection = 2;
    await expect(
      skills.read({ ...run("run-1"), name: "watering", file: undefined }),
    ).resolves.toMatchObject({ name: "watering" });
  });

  it("asks again when the Computer did not answer", async () => {
    const { names, setOffline } = counted({ ...watering });
    setOffline(true);
    expect(await names("run-1")).toEqual([]);
    setOffline(false);
    expect(await names("run-1")).toEqual(["watering"]);
  });
});
