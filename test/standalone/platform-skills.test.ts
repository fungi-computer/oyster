import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { setupPromptText } from "@fungi.computer/agar/inbox";
import {
  admitSkill,
  newSkillAdmission,
  parseSkill,
} from "@fungi.computer/shiitake-extensions/skills/discovery";
import { Questions } from "@fungi.computer/shiitake-extensions/question";
import { questionAskInput } from "@fungi.computer/shiitake-extensions/question/ask-input";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { seedStarterHome } from "../../src/starter-agent.js";
import { platformSkillFiles } from "../../src/platform-skills.generated.js";
import { standalonePlatformSkills } from "../../src/standalone/computer-skill-source.js";
import { renderPlatformSkills } from "../../scripts/platform-skills.mjs";

describe("the built-in skill bundle", () => {
  it("is what the generator would write from skills/ now", async () => {
    const committed = await readFile(
      join(import.meta.dirname, "../../src/platform-skills.generated.ts"),
      "utf8",
    );
    expect(await renderPlatformSkills()).toBe(committed);
  });

  it("ships example question cards the question tool accepts", async () => {
    // Every shipped skill, every fenced example, whatever its language tag: a
    // card the tool refuses is a failed script in a new person's chat.
    const fences = platformSkillFiles
      .flatMap(({ path, content }) =>
        [...content.matchAll(/```[a-z]*\n([\s\S]*?)```/gu)].map(([, code]) => ({
          path,
          code: code ?? "",
        })),
      )
      .filter(({ code }) => code.includes("env.question.ask"));
    // The name card's example refers to values the Agent binds first.
    const names = {
      currentName: "Shiitake",
      firstSuggestion: "Moss",
      secondSuggestion: "Fern",
    };
    const asked: { questions: unknown }[] = [];
    const env = {
      question: {
        ask: (call: { questions: unknown }) => {
          asked.push(call);
          return Promise.resolve({ status: "answered" });
        },
      },
    };
    for (const { code } of fences)
      await runInNewContext(`(async () => {\n${code}\n})()`, {
        env,
        ...names,
      });
    // All four starter interviews and the name card; every mention of the
    // call in a skill sits in a fence this test ran.
    expect(asked.length).toBeGreaterThanOrEqual(5);
    expect(asked).toEqual(
      expect.arrayContaining(
        ["first_thing", "install_target", "media_style", "project_access"].map(
          (id) => ({ questions: [expect.objectContaining({ id })] }),
        ),
      ),
    );
    const mentions = platformSkillFiles.reduce(
      (count, { content }) =>
        count + (content.match(/env\.question\.ask\(/gu) ?? []).length,
      0,
    );
    expect(asked.length).toBe(mentions);
    for (const call of asked) {
      // The tool's own input first (strict objects, the id rule, limits), then
      // the contract the owner decodes.
      const parsed = questionAskInput.parse(call);
      expect(() =>
        Schema.decodeUnknownSync(Questions)(parsed.questions),
      ).not.toThrow();
    }
  });

  it("refuses a card the tool would refuse", () => {
    const card = {
      id: "setup_interview",
      header: "Your goal",
      question: "What should I help with?",
      options: [
        { label: "One", description: "First." },
        { label: "Two", description: "Second." },
      ],
    };
    expect(questionAskInput.safeParse({ questions: [card] }).success).toBe(
      true,
    );
    for (const bad of [
      { ...card, header: "Getting started" },
      { ...card, id: "SetupGoal" },
      { ...card, extra: true },
      { ...card, question: "   " },
      { ...card, options: [card.options[0], card.options[0]] },
      {
        ...card,
        options: [{ ...card.options[0], value: "x" }, card.options[1]],
      },
    ])
      expect(questionAskInput.safeParse({ questions: [bad] }).success).toBe(
        false,
      );
    expect(
      questionAskInput.safeParse({ questions: [card, card] }).success,
    ).toBe(false);
  });

  it("opens the first starter with its line and card, before any read or plan", async () => {
    const raw =
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? "";
    const section = raw.slice(
      raw.indexOf(`## The first starter: ${setupPromptText}`),
      raw.indexOf("## Start and resume"),
    );
    const card = [...section.matchAll(/```js\n([\s\S]*?)```/gu)].map(
      ([, code]) => code ?? "",
    );
    expect(card).toHaveLength(1);
    let asked: { questions: unknown } | undefined;
    const goalAfter = async (
      status: string,
      setup?: Readonly<{ complete: () => void }>,
    ) => {
      let goal: unknown;
      await runInNewContext(`(async () => {\n${card[0] ?? ""}\n})()`, {
        env: {
          setup,
          question: {
            ask: (call: { questions: unknown }) => {
              asked = call;
              return { status };
            },
          },
          goal: {
            get_goal: () => null,
            create_goal: (call: { objective: string; label: string }) => {
              goal = call;
            },
          },
        },
      });
      return goal;
    };
    // A declined or expired card arms nothing.
    for (const status of ["declined", "expired"])
      expect(await goalAfter(status)).toBeUndefined();
    for (const status of ["answered", "parked"]) {
      // With no receipt to ask for, the answer arms the goal in the same call.
      expect(await goalAfter(status)).toMatchObject({ label: "Setup" });
      // A host with a receipt arms it itself, so the card never does.
      expect(
        await goalAfter(status, { complete: () => undefined }),
      ).toBeUndefined();
    }
    // The tool's own schema accepts it, and the words are the approved ones.
    expect(questionAskInput.safeParse(asked).success).toBe(true);
    expect(asked).toEqual({
      questions: [
        {
          id: "first_thing",
          header: "First thing",
          question:
            "You bring the dumb idea, I've got the hands. What are we making first?",
          options: [
            {
              label: "Make a meme",
              description:
                "Tap and I'll pick something dumb, or type who it's about.",
            },
            {
              label: "Make a theme song",
              description: "30 seconds. For you, your dog, your group chat.",
            },
            {
              label: "Make a weird little website",
              description: "One page with its own link.",
            },
            {
              label: "Surprise me",
              description: "I'll make something. You judge it.",
            },
          ],
        },
      ],
    });
    const text = section.replace(/\s+/gu, " ");
    // The skill must name the very prompt Grove sends.
    expect(text).toContain(
      `When their first message is \`${setupPromptText}\``,
    );
    expect(text).toContain(
      "A tap, or a typed answer that names something to make, is the yes",
    );
    expect(text).toContain(
      'a typed answer that picks Oyster, code or a media style gets that starter\'s one card from step 1, whose answer is the yes in place of "Do it?", so setup still asks at most three cards',
    );
    expect(text).toContain("before listing files, showing a plan");
    expect(text).toContain("write no reply text before or after it");
    expect(text).toContain("Never a text file or a note");
    // A Site publishes its own folder, never the Agent's instructions.
    expect(text).toContain('source: { kind: "static"');
    expect(text).toContain('path: "site" }');
    // The first result buys no extra card.
    expect(text).toContain("no favorite");
    // The short list of calls names the receipt, so cleanup is not the end.
    expect(text).toContain(
      "then the cleanup, `await env.setup.complete({})` and finish",
    );
    expect(text).toContain("Leave `visibility` out unless they ask");
    // A failed publish is said, not checked by listing, and links nowhere.
    expect(text).toContain("Do not call `sites.list` or `sites.get`");
    // A song is asked for once; its saved file arrives as a message.
    expect(text).toContain("Never call it again");
    expect(text).toContain('press "Open in Prints" on that row');
    expect(text).toContain('No "Do it?" card and no second question');
    expect(text).toContain("`settings.durationSeconds: 30`");
    expect(text).toContain('the image model whose label says "strong text"');
    expect(text).toContain("Typed text wins over the four choices");
    expect(raw).not.toContain("Set me up");
  });

  it("caps setup at three question cards and says which three, so the chip's promise holds", () => {
    const setup = platformSkillFiles.find(
      ({ path }) => path === "setup-fungi/SKILL.md",
    );
    const text = (setup?.content ?? "").replace(/\s+/gu, " ");
    expect(text).toContain(
      "Ask at most 3 ordinary `question.ask` cards in the whole setup",
    );
    expect(text).toContain("(1) one interview card");
    expect(text).toContain('(2) the "Do it?" plan card');
    expect(text).toContain("(3) the name offer");
    expect(text).toContain("Never add a fourth");
    expect(text).toContain(
      "A widget has its own approval card, at most one per offered widget, and never a question as well",
    );
    // No step reopens the interview with a follow-up card.
    expect(text).not.toContain("at most 1 follow-up card");
  });

  it("tells setup exactly what to do after the widget approval: one line, no retry, the finish call by its path", () => {
    const text = (
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? ""
    ).replace(/\s+/gu, " ");
    expect(text).toContain(
      "An `approval_pending` result waits for its ordinary approval update",
    );
    expect(text).toContain("make no file edit except the cleanup below");
    expect(text).toContain("skip the patch when the section is already gone");
    expect(text).toContain("you never retry it");
    expect(text).toContain("by exactly `await env.setup.complete({})`");
    expect(text).toContain("never search or list with `forage` to find it");
  });

  it("holds only well-formed skills: each folder has a SKILL.md that parses and is admitted without a diagnostic", () => {
    const folders = new Set(
      platformSkillFiles.map(({ path }) => path.slice(0, path.indexOf("/"))),
    );
    const state = newSkillAdmission();
    for (const folder of folders) {
      const file = platformSkillFiles.find(
        ({ path }) => path === `${folder}/SKILL.md`,
      );
      expect(file, `${folder} has a SKILL.md`).toBeDefined();
      const { metadata } = parseSkill(file?.content ?? "", folder);
      admitSkill(state, {
        metadata,
        directoryName: folder,
        skillPath: `${folder}/SKILL.md`,
        location: `${folder}/SKILL.md`,
        displayLocation: `${folder}/SKILL.md`,
        origin: { kind: "platform" },
      });
    }
    expect(state.diagnostics).toEqual([]);
    expect(state.skills.map(({ name }) => name).sort()).toEqual(
      [...folders].sort(),
    );
    expect(new Set(state.skills.map(({ name }) => name)).size).toBe(
      state.skills.length,
    );
  });

  it("names no retained API, keeps each description under the prompt limit and states the override rule", () => {
    const retained =
      /sandbox_|dashboard\.promote|project_create|local_|Restart Agent|workspace: "memory"/u;
    for (const { path, content } of platformSkillFiles)
      expect(content, path).not.toMatch(retained);
    for (const { path, content } of platformSkillFiles) {
      if (!path.endsWith("/SKILL.md")) continue;
      const { metadata } = parseSkill(content, path.split("/")[0] ?? "");
      expect(metadata.description.length, path).toBeLessThan(512);
    }
    const computing = platformSkillFiles.find(
      ({ path }) => path === "fungible-computing/SKILL.md",
    );
    expect(computing?.content).toContain(".agents/skills/debug-fungi/SKILL.md");
    expect(computing?.content).toContain("`skill.load` returns yours");
  });

  it("ships the page and Team App skills, with the gitTeam steps in one place", () => {
    const text = (name: string) =>
      (
        platformSkillFiles.find(({ path }) => path === `${name}/SKILL.md`)
          ?.content ?? ""
      ).replace(/\s+/gu, " ");
    // The owner's question, and the two limits a page must be told about.
    expect(text("publish-pages")).toContain("Was that an app or a page?");
    expect(text("publish-pages")).toContain(
      "Load anything from other websites",
    );
    expect(text("publish-pages")).toContain("Make outgoing requests");
    expect(text("publish-pages")).toContain('path: "sites.publish"');
    expect(text("build-team-apps")).toContain("`gitTeam.resetDashboard`");
    // Standalone Oyster has no gitTeam, so the skill it lists never names it.
    expect(text("fungible-computing")).not.toContain("gitTeam");
  });

  it("lists on a self-hosted Oyster only the skills whose tools it has", () => {
    const hubOnly = ["publish-pages", "build-team-apps"];
    const listed = standalonePlatformSkills({ cloudBrowser: true });
    for (const name of hubOnly) expect(listed).not.toContain(name);
    expect(listed).toContain("use-cloud-browser");
    expect(standalonePlatformSkills({ cloudBrowser: false })).not.toContain(
      "use-cloud-browser",
    );
    const shipped = new Set(
      platformSkillFiles.map(({ path }) => path.split("/")[0]),
    );
    for (const name of listed) expect(shipped).toContain(name);
  });

  it("ships setup-fungi: at most 3 ordinary cards, propose then act, then hand off once", () => {
    const setup = platformSkillFiles.find(
      ({ path }) => path === "setup-fungi/SKILL.md",
    );
    const raw = setup?.content ?? "";
    const text = raw.replace(/\s+/gu, " ");
    expect(parseSkill(raw, "setup-fungi").metadata.name).toBe("setup-fungi");
    expect(text).toContain("at most 3 ordinary `question.ask` cards");
    expect(text).toContain('"Do it", "Change something", "Skip"');
    expect(text).toContain('Delete the "First conversation" section');
    // Setup ends by rewriting the Agent's own part of its instructions.
    const prose = text.replace(/\s+/gu, " ");
    expect(prose).toContain(
      'rewrite the "About my person and how we work (mine to rewrite)" section',
    );
    expect(prose).toContain(
      'Keep "House rules (keep)" and every line your person wrote exactly as they are',
    );
    expect(prose).toContain("save it without a card or a question");
    expect(text).toContain("call `setup.complete()` once");
    // GitHub connections are off, so setup offers no connection.
    expect(text).toContain("never offer it");
    expect(text).not.toContain("`gitTeam.clone`");
    expect(text.indexOf("First result")).toBeLessThan(
      text.indexOf("call `setup.complete()`"),
    );
    expect(text).not.toMatch(/Shed|Trellis|Bonsai/u);
  });

  it("ends setup with a one-time naming offer that renames only when the person picks a name", () => {
    const text = (
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? ""
    ).replace(/\s+/gu, " ");
    const finish = text.slice(text.indexOf("5. Finish."));
    const offer = finish.slice(finish.indexOf("Offer a name"));
    // The Agent may already have been renamed: the first option names its own name.
    expect(offer).toContain("Keep <your name>");
    expect(offer).not.toContain("Keep Shiitake");
    expect(offer).toContain("two names you suggest");
    expect(offer).toContain("free text");
    expect(offer).toContain("await env.self.rename({name})");
    expect(offer).toMatch(/only when they pick a new name/iu);
    // Levi: an option that lets them type their own answer is fine.
    expect(offer).not.toMatch(/add no option that only means/u);
    // Called directly: a forage lookup of a hidden tool reads as "absent".
    expect(offer).toMatch(/do not look it up first/u);
    expect(offer).toMatch(/If `env.self` is missing or the call is refused/u);
    // Once, and before the hand-off.
    expect(finish.split("Offer a name")).toHaveLength(2);
    expect(finish.indexOf("Offer a name")).toBeLessThan(
      finish.indexOf("call `setup.complete()`"),
    );
  });

  it("makes the two offers a required checklist the Agent may not end its turn before", () => {
    const text = (
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? ""
    ).replace(/\s+/gu, " ");
    const finish = text.slice(text.indexOf("5. Finish."));
    expect(finish).toMatch(
      /^5\. Finish\. Do every item below, in order\. Do not end your turn before the name offer and the dashboard offer have each been asked, failed, or skipped/u,
    );
    // A blocked setup step does not cancel the offers; an answered card is final.
    expect(finish).toMatch(/Even if part of setup is blocked/u);
    expect(finish).toMatch(/do not ask it again in text/u);
    expect(finish).toContain("Offer a name, once (required)");
    // The name card is answered before anything else: never the non-blocking
    // `continue` mode, which let an Agent carry on to the dashboard unanswered.
    expect(finish).toMatch(
      /Wait for their pick: call `question.ask` without `mode`, never `mode: "continue"`/u,
    );
    expect(finish).toMatch(/make no dashboard call until they have picked/u);
    // A new name is applied straight away, before any other call.
    expect(finish).toMatch(
      /the moment they pick a new name, your very next call is `await env\.self\.rename\(\{name\}\)`/u,
    );
    // A repeat of step 5 (after a failure, say) never asks or renames twice.
    expect(finish).toMatch(
      /at most once in the whole conversation, even if you run step 5 again/u,
    );
    expect(text).toMatch(
      /never ask it again, not even after an empty or interrupted turn/u,
    );
    // Decisions are cards, a name is never settled silently, and several files are one approval.
    expect(text).toContain(
      'Every multiple-choice question uses the existing Decision card, `question.ask`, including task-specific choices and "Do it?".',
    );
    expect(text).toContain(
      "Put the whole question and its options in the card, then wait for its answer.",
    );
    expect(text).toMatch(
      /Never settle it yourself by saying you keep your name/u,
    );
    expect(text).toMatch(
      /several in one direct `apply_patch` tool call with Add File blocks/u,
    );
    // One media attempt for the whole setup; failures cannot create a retry card.
    expect(text).toContain(
      "at most ONE sample attempt across images, videos and music",
    );
    expect(text).toContain("Never retry, switch models, or try another medium");
    expect(text).toContain(
      "A failed, denied or expired generation spends that attempt",
    );
    expect(text).toContain(
      "shows it is cheap and the approved plan includes it",
    );
    expect(text).toMatch(/never shell heredocs inside `execute`/u);
    expect(text).toContain(
      "Put the entire name question and its options inside that card",
    );
    expect(text).toContain("return await env.question.ask");
    expect(text).toContain("Keep the two calls together");
    // Home's AGENTS.md is listed before it is read, so a fresh Computer shows no red error.
    const start = text.slice(
      text.indexOf("## Start and resume"),
      text.indexOf("## Rules"),
    );
    expect(start).toContain("before file discovery or goal calls");
    expect(start.indexOf("rename/Keep handling")).toBeLessThan(
      start.indexOf("First list"),
    );
    expect(start).toContain('files.list({path: "."})');
    expect(start).toContain('using `path: "AGENTS.md"`');
    expect(start).toContain("only when no goal is current");
    expect(start).toContain("env.goal.create_goal");
    expect(start).toContain(
      "keep it active while any required offer is pending",
    );
    // A failed build never ends setup, and `unknown` is not yet a failure.
    expect(text).toMatch(/never ends setup: say what failed in one line/u);
    expect(text).toMatch(/`unknown` means it may still be running/u);
    // The Keep option names the Agent's real name from its instructions.
    expect(text).toMatch(
      /where your name is the one in your instructions \("Your name is …"\), copied verbatim and never guessed/u,
    );
    // Music is offered, and words in a picture go to the model that draws them.
    expect(text).toContain("`PRINTS.generateSound`");
    expect(text).toContain("an audio model whose `audio.mode` is `music`");
    expect(text).toContain('the image model whose label says "strong text"');
    // The one price setup may state, so it agrees with the host's guidance.
    expect(text).toContain("One exception, which wins over this rule");
    // A Prints setup points at the methods and does not send the Agent hunting.
    expect(text).toMatch(/`PRINTS\.setFavorite`.*`PRINTS\.listFavorites`/u);
    expect(text).toMatch(
      /no method lets you choose it, so do not search for one/u,
    );
    expect(finish).toContain('Offer "Add to your dashboard" (required)');
    // The layout's format number is not its revision.
    expect(finish).toContain("`basedOn`, which is the `memberRevision`");
    expect(finish).toContain("or a rename already succeeded");
    expect(finish).toContain(
      "wait on that same card instead of issuing a replacement",
    );
    expect(finish).toContain(
      "save the settled name (including Keep) in setup progress",
    );
    expect(text).toContain("immediately enter step 5 in this turn");
    expect(finish).toContain(
      "Its absence never skips the name card or widget approval",
    );
  });

  it("offers dashboard widgets only for what was set up, places one through the approval card, and never the hidden Apps", () => {
    const text = (
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? ""
    ).replace(/\s+/gu, " ");
    const finish = text.slice(text.indexOf("5. Finish."));
    const offer = finish.slice(
      finish.indexOf("Offer"),
      finish.indexOf("Delete the"),
    );
    const dashboard = offer.slice(offer.indexOf("Add to your dashboard") - 80);
    expect(dashboard).toContain("Add to your dashboard");
    for (const widget of [
      "Grove Inbox",
      "Inkcap Recent Files",
      "Prints Recent Outputs",
    ])
      expect(dashboard).toContain(widget);
    expect(dashboard).toContain("await env.TOURTOIS.widgets.available({})");
    expect(dashboard).toContain("await env.TOURTOIS.layout.get({})");
    expect(dashboard).toContain(
      "await env.TOURTOIS.layout.place(<that exact input>)",
    );
    expect(dashboard).toMatch(/basedOn/u);
    // The write's own approval card is the only question.
    expect(dashboard).toMatch(/The call itself is the offer/u);
    expect(dashboard).toMatch(/Never ask first\s+with `question\.ask`/u);
    expect(dashboard).not.toContain("approves:");
    expect(dashboard).toMatch(/move on without asking\s+again/u);
    // A refused or failed dashboard lookup settles the offer; setup still completes.
    expect(dashboard).toMatch(
      /A refused or failed\s+`widgets\.available`[^]*?also settles the offer: do\s+not retry it, do not wait for dashboard access, and carry on to the\s+cleanup and the finish step below, so `setup\.complete` is still called/u,
    );
    expect(dashboard).toMatch(/at most 2 matching widgets/u);
    expect(dashboard).toMatch(/Skip a widget only when a required parameter/u);
    // Every required parameter is passed, so the person never approves a doomed call.
    expect(dashboard).toMatch(
      /pass every key the widget lists as required in `params`, for example `params: \{ computer: <id> \}`/u,
    );
    expect(dashboard).toMatch(/Never call `layout\.place` without them/u);
    // No clear match is never a reason to skip: the most generally useful one is offered.
    expect(dashboard).toMatch(
      /If no widget clearly matches what you did, offer the most generally useful one: Inbox first, then Recent Files/u,
    );
    expect(dashboard).toMatch(
      /Skip the offer only when `widgets.available` returns nothing but the launcher/u,
    );
    expect(dashboard).not.toMatch(/If none match, skip the offer/u);
    // A widget already on the dashboard is never offered again.
    expect(dashboard).toMatch(/Skip a widget whose `placed` is true/u);
    expect(dashboard).toMatch(/every matching widget is already placed/u);
    // A Computer parameter is filled in, not a reason to skip, when the choice is clear.
    expect(dashboard).toMatch(
      /parameter is a Computer and the Team has exactly one, use the id/u,
    );
    expect(dashboard).toMatch(
      /Skip a widget whose required Computer you cannot fill because the Team has none, or more than one/u,
    );
    expect(dashboard).toMatch(/the id from your\s+instructions/u);
    expect(dashboard).toMatch(/If `env.TOURTOIS` is missing/u);
    expect(finish.indexOf("Add to your dashboard")).toBeLessThan(
      finish.indexOf("Delete the"),
    );
    expect(finish.indexOf("Offer a name")).toBeLessThan(
      finish.indexOf("Add to your dashboard"),
    );
    // The offers are not a tour: nothing before step 5 mentions the dashboard.
    expect(text.slice(0, text.indexOf("5. Finish."))).not.toMatch(
      /dashboard/iu,
    );
  });

  it("makes the name offer a card and the widget card the only approval", () => {
    const text = (
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? ""
    ).replace(/\s+/gu, " ");
    expect(text).toMatch(
      /Ask the name only as a `question\.ask` card, never in plain text/u,
    );
    expect(text).toMatch(
      /Never say there is no dashboard offer before you have called `await env\.TOURTOIS\.widgets\.available\(\{\}\)`/u,
    );
    expect(text).toMatch(
      /The call itself is the offer: the member gets a card that shows the exact change/u,
    );
  });

  it("counts cards, never asks the person's own name, and allows a type-it option", () => {
    const text = (
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? ""
    ).replace(/\s+/gu, " ");
    expect(text).toMatch(
      /Ask at most 3 ordinary `question.ask` cards in the whole setup.*\(2\) the "Do it\?" plan card and \(3\) the name offer/u,
    );
    expect(text).toMatch(/Do not ask for the person's own name/u);
    expect(text).not.toMatch(/never add an option that only means/u);
    expect(text).not.toMatch(/count against the 3 questions/u);
  });

  it("makes the upgrade optional and completes setup without ending credit", () => {
    const text =
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? "";
    expect(text).toContain("env.setup.complete({})");
    // The cleanup step says it is not the end of setup.
    expect(text.replace(/\s+/gu, " ")).toContain(
      "where `env.setup` exists your next call is `setup.complete`",
    );
    expect(text).toContain(
      "You can explore Pro in Settings whenever you want.",
    );
    expect(text).toContain("It never ends invite credit");
    expect(text).toContain("even when the person declines the upgrade offer");
    expect(text).not.toContain("To keep going with me, start Pro");
  });
});

it("gives setup the seeded house rules word for word, so it never invents any", async () => {
  let seeded = "";
  await seedStarterHome((content) => {
    seeded = content;
    return Promise.resolve();
  });
  const collapse = (value: string) => value.replace(/\s+/gu, " ").trim();
  const rules = seeded.slice(
    seeded.indexOf("## House rules (keep)"),
    seeded.indexOf("## About my person and how we work"),
  );
  expect(rules).toContain("Never save another person's private details.");
  const skill = collapse(
    platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
      ?.content ?? "",
  );
  expect(skill).toContain(collapse(rules));
  expect(skill).toContain("add no rule of your own");
});
