import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import {
  admitSkill,
  newSkillAdmission,
  parseSkill,
} from "@fungi.computer/shiitake-extensions/skills/discovery";
import { Questions } from "@fungi.computer/shiitake-extensions/question";
import { questionAskInput } from "@fungi.computer/shiitake-extensions/question/ask-input";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { seedStarterHome, starterOpener } from "../../src/starter-agent.js";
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
    // The name offer is setup's only card; every mention of the call in a
    // skill sits in a fence this test ran.
    expect(asked).toEqual(
      expect.arrayContaining([
        { questions: [expect.objectContaining({ id: "agent_name" })] },
      ]),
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

  const setupSkill =
    platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
      ?.content ?? "";
  const setupText = setupSkill.replace(/\s+/gu, " ");

  it("opens setup with one open question the person can answer in a few words", () => {
    // The Agent has said this line before it loads the skill, so the skill
    // never repeats it.
    expect(starterOpener.text.match(/\?/gu)).toHaveLength(1);
    expect(starterOpener.text.length).toBeLessThan(260);
    expect(setupText).toContain("Do not greet them again");
    expect(setupText).toContain(
      "When there is no opening line, start your reply with one short hello",
    );
    expect(setupText).not.toContain(starterOpener.text);
  });

  it("asks one personal question before a thing it knows nothing about, and none for a clear task", () => {
    const first = setupText.slice(
      setupText.indexOf("## Your first reply"),
      setupText.indexOf("## Making the first thing"),
    );
    expect(first).toContain(
      "ask ONE short personal question and end your turn. Make nothing in this turn",
    );
    // A real model took "about my dog" for enough and guessed the joke.
    expect(first).toContain("Naming it is not enough");
    expect(first).toContain(
      'Wrong: "make a meme about my dog" answered with a meme, whatever you say about it afterwards',
    );
    expect(first).toContain("nothing in it is left to guess: do it now");
    expect(setupText).toContain('saying "I guessed" is wrong');
    // Each example answer asks at most one thing.
    const examples = setupSkill
      .split("\n")
      .filter((line) => /^\| (?!They say|-)/u.test(line));
    expect(examples.length).toBeGreaterThanOrEqual(8);
    for (const line of examples)
      expect((line.match(/\?/gu) ?? []).length, line).toBeLessThanOrEqual(1);
    expect(setupText).toContain('"Surprise me", "just do it"');
    expect(setupText).toContain("stop asking and make it now");
  });

  it("shows someone lost one small picture at once, instead of a choice", () => {
    expect(setupText).toContain("they will not pick from a list, so show them");
    expect(setupText).toContain(
      "one plain sentence on what this is, then the call that reads the picture tools",
    );
    // A real model made the picture first and explained itself afterwards.
    expect(setupText).toContain(
      "Never call `generateImage` before that sentence is in the chat",
    );
    expect(setupText).toContain(
      'Wrong: "idk what is this" answered with a choice of things to make',
    );
    expect(setupText).toContain(
      'the only sample is the small picture for someone who does not know what this is, made with the "cheap/fast sketches" model',
    );
    expect(setupText).toContain(
      "A picture they ask for after that sample is their request",
    );
  });

  it("asks in chat, one question at a time, under a ceiling, and keeps cards for approvals, the name and the widget", () => {
    expect(setupText).toContain("One question per message");
    expect(setupText).toContain(
      "send the message with no tool call beside it. That ends your turn",
    );
    expect(setupText).toContain("never write words for them");
    expect(setupText).toContain("Then wait: never answer it yourself");
    expect(setupText).toContain("ask at most one question");
    expect(setupText).toContain(
      "Ask at most five chat questions in the whole setup",
    );
    expect(setupText).toContain("That is a ceiling, not a target");
    expect(setupText).toContain(
      "ask it only when the answer changes what you do next",
    );
    expect(setupText).toContain("Use a card only for three things");
    expect(setupText).toContain('Do not ask "Do it?"');
    expect(setupSkill.match(/env\.question\.ask\(/gu)).toHaveLength(1);
  });

  it("keeps the first thing's tools exact, so nothing is searched for or made twice", () => {
    const making = setupText.slice(
      setupText.indexOf("## Making the first thing"),
      setupText.indexOf("## Start and resume"),
    );
    // A Site publishes its own folder, never the Agent's instructions.
    expect(making).toContain('source: { kind: "static"');
    expect(making).toContain('path: "site" }');
    expect(making).toContain("Leave `visibility` out unless they ask");
    // A failed publish is said, not checked by listing, and links nowhere.
    expect(making).toContain("Do not call `sites.list` or `sites.get`");
    // A song is asked for once; its saved file arrives as a message.
    expect(making).toContain("Never call it again");
    expect(making).toContain('press "Open in Prints" on that row');
    expect(making).toContain("`settings.durationSeconds: 30`");
    expect(making).toContain('the image model whose label says "strong text"');
    // The first result buys no extra card.
    expect(making).toContain("no favorite");
  });

  it("carries on when a made picture does not show, without making it again", () => {
    const shown = setupText.slice(
      setupText.indexOf("A picture is finished only when"),
      setupText.indexOf("## When the first thing fails"),
    );
    expect(shown).toContain("never make it again");
    expect(shown).toContain("view it once more");
    expect(shown).toContain("carry on in the same turn");
    expect(shown).toContain("never stops setup");
  });

  it("finishes setup when the first thing fails or the person is done", () => {
    const failed = setupText.slice(
      setupText.indexOf("## When the first thing fails"),
      setupText.indexOf("## When they are done"),
    );
    expect(failed).toContain("Setup still finishes");
    expect(failed).toContain("say what failed and its cause in one line");
    expect(failed).toContain("offer the one next best thing");
    expect(failed).toContain("do all of step 5 in that same turn");
    // A call refused for its input ran nothing, so it may be fixed and sent.
    expect(failed).toContain("it was not your attempt");
    expect(setupText).toContain("an invalid input does not, because nothing");
    const done = setupText.slice(
      setupText.indexOf("## When they are done"),
      setupText.indexOf("## Start and resume"),
    );
    expect(done).toContain("Saving a note is not the end");
    expect(done).toContain("Do all of step 5 in that same turn");
    expect(done).toContain("goes in step 5's one patch");
    expect(setupText).toContain("write what failed instead of");
  });

  it("spends no turn on what the skill already says, and never makes up a request id", () => {
    expect(setupText).toContain("Leave `requestId` out of every");
    expect(setupText).toContain("Read both things you need in one `execute`");
    expect(setupText).toContain('forage.describe({path: "PRINTS.');
    expect(setupText).not.toContain('forage.describe({path: "env.');
    expect(setupText).toContain("describe none of them");
    expect(setupText).toContain("Read a file at most once");
    const media = platformSkillFiles.find(
      ({ path }) => path === "make-media/SKILL.md",
    )?.content;
    expect(media).toContain("Leave `requestId` out and never make one up");
  });

  it("reads a repo and runs its tests in a few calls, not one per file", () => {
    const making = setupText.slice(
      setupText.indexOf("## Making the first thing"),
      setupText.indexOf("## Start and resume"),
    );
    expect(making).toContain("this one call clones it and shows you what you");
    expect(making).toContain("git ls-files");
    expect(setupText).toContain("Make at most two more calls");
    expect(setupText).toContain("for a second picture, do not read them again");
  });

  it("does not repeat a question on a goal turn, because nobody has answered it", () => {
    const resume = setupText.slice(
      setupText.indexOf("## Start and resume"),
      setupText.indexOf("## Rules"),
    );
    expect(resume).toContain("A goal turn is not a reply from the person");
    expect(resume).toContain("Do not ask it again and ask nothing new");
    expect(resume).toContain("do the next unfinished step now");
    expect(resume).toContain("you have no receipt from `setup.complete`");
    // A host with a receipt keeps the goal itself.
    expect(resume).toContain("do not create, replace or complete it yourself");
  });

  it("saves plain first-person lines about the person, with a standing promise to keep learning", () => {
    for (const line of [
      "They use Fungi for:",
      "How I work with them:",
      "Approval cards still apply",
      "Their taste:",
      "I keep learning:",
    ])
      expect(setupText).toContain(line);
    expect(setupText).toContain("Always write the last line");
    expect(setupText).toContain("it never skips an approval card");
  });

  it("tells setup exactly what to do after the widget call: no words that end the turn, no retry, the finish call by its path", () => {
    const text = (
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? ""
    ).replace(/\s+/gu, " ");
    expect(text).toContain(
      "An `approval_pending` result waits for its ordinary approval update",
    );
    expect(text).toContain("make no file edit except that one");
    // Words on their own end a turn, and a turn that ended there never finished.
    expect(text).toContain(
      "once they have picked a name write no such message until the finish call has returned",
    );
    expect(text).toContain(
      "If that update comes and you have no receipt from `setup.complete`, make the finish call before you say anything about the widget",
    );
    expect(text).toContain(
      "Closing words, only once the finish call has returned",
    );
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
    const hubOnly = ["publish-pages", "build-team-apps", "connect-services"];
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

  it("checks each way into an outside service before asking for a key", () => {
    const text = (
      platformSkillFiles.find(
        ({ path }) => path === "connect-services/SKILL.md",
      )?.content ?? ""
    ).replace(/\s+/gu, " ");
    expect(
      [...text.matchAll(/\d\. \*\*([^*]+)\*\*/gu)].map((match) => match[1]),
    ).toEqual([
      "What the Team already has.",
      "The service's official connection.",
      "The built-in browser.",
      "A key in the sealed card.",
    ]);
    expect(text).toContain("Connections can be switched off for Agents");
    expect(text).toContain("when enabled they are read-only");
    expect(text).toContain("one plain sentence");
    expect(text).toContain("cloudBrowser.handoff");
    expect(text).toContain("press Done");
    expect(text).toContain("I prepare everything and you post it");
    expect(text).toContain(
      "Never use it where the site's rules forbid automated use",
    );
    expect(text).toContain("Before you post, pay, send or delete");
    expect(text).toContain("show exactly what");
    expect(text).toContain("wait for a clear yes");
    expect(text).toContain("a real read");
    expect(text).not.toMatch(/\b(?:API|MCP|OAuth)\b/iu);
    for (const label of [
      "Settings → Model keys",
      "**Secrets**",
      "**Add secret**",
      "**Name**",
      "**Reference**",
      "**Host**",
      "**GET**",
      "**POST**",
      "**Sent as**",
      "**Value**",
      "**Who may use it**",
      "**Agents**",
    ])
      expect(text).toContain(label);
    expect(text).toContain("Only Team owners and admins");
    expect(text).toContain("Never ask for a password or key in chat");
  });

  it("checks offered tools and Settings before promising a connection", () => {
    const text = (
      platformSkillFiles.find(
        ({ path }) => path === "connect-services/SKILL.md",
      )?.content ?? ""
    ).replace(/\s+/gu, " ");
    expect(text).toContain("describe each operation before calling it");
    expect(text).toContain("If search is unavailable");
    expect(text).toContain("a known public address");
    expect(text).toContain(
      "documentation alone does not make it available here",
    );
    expect(text).toContain("button you have verified in the current Settings");
    expect(text).toContain("If a read needs **POST**");
    expect(text).toContain("an attached hosted Computer");
    expect(text).toContain("the command is live");
    expect(text).toContain("Full access or an auto-approved App family");
    expect(text).toContain("stand-in, not the key");
    expect(text).toContain("If no view is returned");
    expect(text).toContain("only the initiating Team member");
    expect(text).not.toContain("I can check your orders once you sign in");
  });

  it("keeps browser handoff separate from permission to act", () => {
    const browser = platformSkillFiles
      .find(({ path }) => path === "use-cloud-browser/SKILL.md")
      ?.content.replace(/\s+/gu, " ");
    expect(browser).toContain("forbid automated use, do not open the site");
    expect(browser).toContain("sign in and press Done");
    expect(browser).toContain("ask for a clear yes");
    expect(browser).toContain("Done only hands back control");
    expect(browser).toContain("The approval card is the question");
    expect(browser).toContain("never ask twice");
    expect(browser).toContain("Screenshots and PDFs are not masked");
    expect(browser).toContain("only the initiating Team member");
    const setup = platformSkillFiles.find(
      ({ path }) => path === "setup-fungi/SKILL.md",
    )?.content;
    expect(setup).not.toContain("list items, answer buyers or track sales?");
  });

  it("ships setup-fungi: a guided conversation, one result, then one hand-off", () => {
    const setup = platformSkillFiles.find(
      ({ path }) => path === "setup-fungi/SKILL.md",
    );
    const raw = setup?.content ?? "";
    const text = raw.replace(/\s+/gu, " ");
    expect(parseSkill(raw, "setup-fungi").metadata.name).toBe("setup-fungi");
    expect(text).toContain("This is a guided setup");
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
    expect(text).toContain("call it once in your final `execute`");
    // GitHub connections are off, so setup offers no connection.
    expect(text).toContain("never offer it");
    expect(text).toContain("I sell on a marketplace");
    expect(text).toContain("load `connect-services`, if it is in your skills");
    expect(text).not.toContain("`gitTeam.clone`");
    expect(text.indexOf("2. Make it, or do it.")).toBeLessThan(
      text.indexOf("call it once in your final `execute`"),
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
      finish.indexOf("call it once in your final `execute`"),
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
    // A name is never settled silently, and several files are one approval.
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
      start.indexOf("list Home's working folder"),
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
    expect(finish).toContain("basedOn: layout.memberRevision");
    expect(finish).toContain("or a rename already succeeded");
    expect(finish).toContain(
      "wait on that same card instead of issuing a replacement",
    );
    expect(finish).toContain(
      "The settled name (including Keep) goes in the cleanup patch below",
    );
    expect(text).toContain(
      "go straight into step 5 in the same turn as their last answer",
    );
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
    // One call reads, picks and places, so no turn goes on looking it up.
    expect(dashboard).toContain("return await env.TOURTOIS.layout.place({");
    expect(dashboard).toContain(
      "do not list, search or describe anything first, and make it only once",
    );
    // The write's own approval card is the only question.
    expect(dashboard).toMatch(/The call itself is the offer/u);
    expect(dashboard).toMatch(/Never ask first\s+with `question\.ask`/u);
    expect(dashboard).not.toContain("approves:");
    expect(dashboard).toMatch(/move on without asking\s+again/u);
    // A refused or failed dashboard lookup settles the offer; setup still completes.
    expect(dashboard).toMatch(
      /A refused or failed\s+`widgets\.available`[^]*?also settles the offer: do\s+not retry it, do not wait for dashboard access, and carry on to the\s+cleanup and the finish step below, so `setup\.complete` is still called/u,
    );
    expect(dashboard).toContain("One widget is enough");
    // Its Computer is passed when it needs one, so nobody approves a doomed call.
    expect(dashboard).toContain(
      "needsComputer ? { params: { computer: computerId } } : {}",
    );
    // No clear match is never a reason to skip: the most generally useful one is offered.
    expect(dashboard).toContain(
      "If no widget clearly matches what you did, it offers the most generally useful one: Inbox first, then Recent Files",
    );
    expect(dashboard).not.toMatch(/If none match, skip the offer/u);
    // A widget already on the dashboard is never offered again.
    expect(dashboard).toContain("!w.placed");
    // A Computer parameter is filled in, not a reason to skip.
    expect(dashboard).toMatch(
      /Skip a widget whose required Computer you cannot fill because the Team has none, or more than one/u,
    );
    expect(dashboard).toContain("Computer's id from your instructions");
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

  it("never asks the person's own name, and allows a type-it option", () => {
    const text = (
      platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
        ?.content ?? ""
    ).replace(/\s+/gu, " ");
    expect(text).toMatch(/Do not ask for the person's own name/u);
    expect(text).not.toMatch(/never add an option that only means/u);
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
    expect(text.replace(/\s+/gu, " ")).toContain(
      "You can explore plans in Settings whenever you want.",
    );
    expect(text).toContain("It never ends invite credit");
    expect(text.replace(/\s+/gu, " ")).toContain(
      "even when the person declines the upgrade offer",
    );
    expect(text).not.toContain("To keep going with me, start");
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

it("gives setup patches that fit the seeded instructions line for line", async () => {
  let seeded = "";
  await seedStarterHome((content) => {
    seeded = content;
    return Promise.resolve();
  });
  const skill =
    platformSkillFiles.find(({ path }) => path === "setup-fungi/SKILL.md")
      ?.content ?? "";
  const patches = [
    ...skill.matchAll(/\*\*\* Begin Patch\n([\s\S]*?)\*\*\* End Patch/gu),
  ].map(([, body = ""]) =>
    body
      .split("\n")
      .map((line) => line.trimStart())
      .filter((line) => line.startsWith("-"))
      .map((line) => line.slice(1)),
  );
  expect(patches).toHaveLength(2);
  for (const removed of patches) {
    expect(removed.length).toBeGreaterThan(0);
    expect(seeded).toContain(`\n${removed.join("\n")}\n`);
  }
  // The cleanup removes the whole section.
  const section = seeded
    .slice(seeded.indexOf("## First conversation"))
    .split("\n\n")[0];
  expect(patches[1]?.join("\n")).toBe(section);
});
