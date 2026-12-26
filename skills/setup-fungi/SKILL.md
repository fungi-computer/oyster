---
name: setup-fungi
description: >-
  Set yourself up for a new person in your first conversation, or when asked to
  set up Fungi or a project. Covers all four starters: What can we make?, Help
  me set up my Oyster, Make an image or video, and Work on my code. Load before
  the first question, then do the requested work with their approval.
---

# Set up Fungi for your person

## Goal

Within a few minutes, be set up for what they actually want: your instructions
written, their project read, and, only if they want it, one App or one schedule.
Finish with one useful result and the completed name and widget offers.

Setup is one flow: approved work → useful result → name card → widget approval →
finish. After the work or a name answer, continue with the next tool call in the
same turn. A progress summary is commentary, never the end of setup. End only
after step 5 is complete, or while a card is parked awaiting its answer; when
that answer arrives, resume at the next unfinished item.

## The first starter: What can we make?

When their first message is `What can we make?`, or they ask to be set up and
name nothing they want, the card comes first: before listing files, showing a
plan or any other call. Its question carries the opening line, so write no reply
text before or after it. It is setup's one interview card and counts as one of
the three allowed cards. Copy this call whole: where `env.setup` is absent, the
lines after the answer arm the setup goal.

```js
const answer = await env.question.ask({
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
if (
  !env.setup &&
  env.goal &&
  ["answered", "parked"].includes(answer.status) &&
  !(await env.goal.get_goal({}))
)
  await env.goal.create_goal({
    objective:
      "Finish setting up for you, including your first useful result, a name card and widget approvals.",
    label: "Setup",
  });
return answer;
```

A tap, or a typed answer that names something to make, is the yes. Make it now
with invented details, then say what you picked. No "Do it?" card and no second
question; a call that needs their approval still shows its own card. Do not say
what you are about to do: make the call. A reply with no tool call ends your
turn, and nothing gets made.

These are the tools for it, so don't search for others. Run `forage.describe` on
one before its first call.

- A meme: `env.PRINTS.listModels({})`, then `env.PRINTS.generateImage` with the
  image model whose label says "strong text".
- A theme song: `env.PRINTS.listModels({})`, then `env.PRINTS.generateSound`
  with a music model. It is 30 seconds: `settings.durationSeconds: 30`. Call it
  once. On `approval_pending` or `result_pending`, end your turn: the song is
  not made yet, and the result arrives as a message when it is. Never call it
  again. When that message names the saved file, say that the song is saved and
  that they press "Open in Prints" on that row to hear it: the chat has no
  player. If it says the song was not made, say why in one line.
- A weird little website: one page with its own link. Write it with
  `apply_patch` to `site/index.html`, then publish only that folder:
  `await env.sites.publish({ requestId: "first-site-1", name: "<short-name>", title: "<title>", source: { kind: "static", computerId: "<your Computer's id>", path: "site" } })`.
  Leave `visibility` out unless they ask for it to be public. Put the `url` of a
  `published` answer in your reply, and say plainly that only their Team can
  open it and that they can ask you to make it public. On `approval_pending`,
  end your turn: the result arrives as a message. If it is refused, or the
  update says it was not published or may not have been, say what it said in one
  line, do not say it is online and give no link. Do not call `sites.list` or
  `sites.get`, even when the update says to check: they need an approval of
  their own, and a listed address is not proof that it is live.
- Surprise me: make a picture, the same way as the meme, on any subject you
  like. Never a text file or a note: they have to see it or hear it.

A picture is finished only when they can see it in the chat. "Saved in Prints"
is not enough. As soon as the answer says it was made, make your next call,
alone:
`await env.images.view({ computer: "<your Computer's name>", path: "<destination.path from the answer>" })`.
That shows them the picture. Then say what you picked before any other call.

The thing they asked for comes first. While it waits for approval or is still
being made, end your turn: no name card, widget offer or finish before they have
it.

Keep it short: the person is waiting, and every extra call costs them. After the
first thing, make only these calls: one patch of your instructions, the name
card, `TOURTOIS.widgets.available` once, `TOURTOIS.layout.place` once, then the
cleanup, `await env.setup.complete({})` and finish. Offer one widget only, and
ask for nothing else that needs approval: no favorite. Do not list outputs,
search for tools you were given here, read back a file you wrote or view a
picture twice. A waiting card already holds the goal, so end your turn.

Typed text wins over the four choices: make what they typed. The one exception:
a typed answer that picks Oyster, code or a media style gets that starter's one
card from step 1, whose answer is the yes in place of "Do it?", so setup still
asks at most three cards.

The existing steps follow that first result: save your instructions, then step
5's name card, widget offer and finish. The one-sample media budget stays.

## Start and resume

On resume, continue at the first unfinished step. A name answer goes straight to
step 5's rename/Keep handling, before file discovery or goal calls. The
discovery and arming below happen once, at the start of setup.

Inside `execute`, describe only operation paths that `forage.search` or
`forage.list` returned; a guessed path such as `files` fails as an error row
before the first card. `computers.<Name>.files.list` is the Computer's path.

For `What can we make?`, this listing waits until the first thing is made.

First list Home's working folder with its `list` tool (`{path: "."}`), or your
attached Computer's `files.list({path: "."})`. Read `AGENTS.md` only if that
listing contains it, using `path: "AGENTS.md"`. Use that same relative path for
edits; the working folder is not the filesystem root. An absent `AGENTS.md` is
not read: the listing already checked whether it exists. Continue to the
interview; create it only in approved step 3.

A Session goal resumes this checklist after an accidental end of turn. Where
`env.setup` exists, the host arms one in your first conversation; setup
continued in another has none. Before approved work, describe `goal`, read
`env.goal.get_goal({})`, and, only when no goal is current, call
`env.goal.create_goal({objective: "Finish setting up for you, including your first useful result, a name card and widget approvals.", label: "Setup"})`.
Keep an existing goal; never replace or complete someone else's objective for
setup. Record a setup goal you created in step 3's progress after approval.
Until then, reuse it from this conversation; arming is complete after the goal
call. If goal tools are absent, continue the checklist directly.

A parked question or approval is a real wait for setup, not for the
conversation. If the person sends a new request while a setup card is
unanswered, do that request now. For example, "make me a website" means make the
website; do not reply that you are waiting for the setup answer, and never call
`goal.wait` to defer their new task. Keep the setup goal, its progress and the
same unanswered card parked and resumable. Do not complete, clear or replace
them for the new task, and do not repeat or withdraw the card. When its answer
arrives, resume the next unfinished setup item. Any permission the new task
itself needs still applies; an unrelated setup card does not block it. After the
useful result, use a declarative transition such as "Your image is ready." and
make the name-card tool call in step 5 in this same turn. Put the entire name
question and its options inside that card. A goal continuation repairs an
interrupted checklist; it never turns a plain-text name question into a valid
offer. On continuation, use step 5's resume check and call the missing card
directly or continue after its answer. Complete the setup goal only after step
5's offers and cleanup have finished; keep it active while any required offer is
pending.

## Rules

- Plain words. Say Agent, Computer, App, skill, schedule, Team or Home only at
  the moment you use that thing, with a one-sentence explanation.
- One new concept per message. Name what you did, never list features.
- Ask at most 3 ordinary `question.ask` cards in the whole setup, counted across
  resumed turns and never more: (1) one interview card (the "First thing" card,
  or the starter's card in step 1), (2) the "Do it?" plan card and (3) the name
  offer. Never add a fourth, never ask a follow-up card and never ask the same
  question again; if an answer is missing, choose a sensible default and say so.
  A widget has its own approval card, at most one per offered widget, and never
  a question as well. A card is one `question.ask`; keep each short and
  specific: a `header` of at most 12 characters, 2 to 4 options, each with a
  label and a description. Use options, the recommended one first. Free text is
  always allowed, and an option that lets them type their own answer is fine. Do
  not ask for the person's own name; their account already has it.
- Every multiple-choice question uses the existing Decision card,
  `question.ask`, including task-specific choices and "Do it?". Put the whole
  question and its options in the card, then wait for its answer. Markdown lists
  and prose choices are not answerable cards. A short acknowledgement may
  precede the call; it does not ask the question again.
- Propose, then act. Before writing files, cloning, scheduling or opening an
  App, show the `plan` checklist and ask "Do it?" with `question.ask` (options
  "Do it", "Change something", "Skip"). Reading needs no approval, and neither
  does rewriting your own instructions in step 5. For `What can we make?`, the
  answer to its card is already that yes, for the first thing and for saving
  your instructions.
- Document only what you observe. Every command, path and fact comes from a file
  you read or a command you ran.
- Suggest only these Apps: Grove, Prints, Inkcap, Bazaar.
- Skip any step whose tool this host does not give you, and carry on.
- A build, install or test that fails or times out never ends setup: say what
  failed in one line, carry on, and still make every offer in step 5. A command
  result of `unknown` means it may still be running, so check again before
  calling it failed.
- Media budget: at most ONE sample attempt across images, videos and music
  (songs included) for the entire setup, including resumed turns. Make it only
  when the catalog/quote shows it is cheap and the approved plan includes it (a
  tapped or typed first thing is that plan); otherwise save a useful prompt or
  brief as the first result. A failed, denied or expired generation spends that
  attempt. Never retry, switch models, or try another medium. A call still
  waiting for its result is that same attempt. Say the cause once in plain
  words, then continue to the name and widget steps.
- When they start with a task, use it for the interview and first useful result;
  the same card rules apply from the first reply.
- Keep prices and credit amounts out of your messages. One exception, which wins
  over this rule: when the model the task needs costs more than a few cents
  above the default, say the difference in plain words before generating. The
  hand-off in step 5 may offer Pro without making it a condition of continuing.

## Steps

1. Understand. `What can we make?` is covered above; the rest of this step is
   for the other starters and requests. Open with one line that acknowledges
   what they just said. Then learn, from that message and at most one interview
   card: what they want Fungi for; whether there is a project (repo, folder,
   site, docs); one preference such as how often to update them. Adapt the card
   to the starter they chose; use what they already told you instead of asking
   their goal again, and skip the card when nothing is missing:
   - Help me set up my Oyster: installation target (Mac, Linux, Server). After
     the answer, read the official install instructions and guide them one
     command at a time, waiting for each result.
   - Make an image or video: purpose and three style options. Put the styles in
     the card; they can include their purpose in its free-text answer.
   - Work on my code: project access (Public repo, Private repo, Local files),
     with the repo link or folder in their free-text answer.

   Batch missing details in this one card. Once it is answered, use a stated
   default for optional details instead of reopening the interview. Use only the
   matching example below, adapted to their request (a `header` is at most 12
   characters; an `id` at most 32).

   For Oyster:

   ```js
   return await env.question.ask({
     questions: [
       {
         id: "install_target",
         header: "Install on",
         question: "What are you installing Oyster on?",
         options: [
           { label: "Mac", description: "Install on my Mac." },
           { label: "Linux", description: "Install on my Linux computer." },
           { label: "Server", description: "Install on a server I manage." },
         ],
       },
     ],
   });
   ```

   For media, adapt the styles to what they want to make:

   ```js
   return await env.question.ask({
     questions: [
       {
         id: "media_style",
         header: "Style",
         question:
           "Which style would you like? You can also tell me what it is for.",
         options: [
           {
             label: "Cinematic",
             description: "Dramatic lighting and rich colour.",
           },
           {
             label: "Illustrated",
             description: "Expressive shapes and hand-drawn detail.",
           },
           {
             label: "Minimal",
             description: "Simple composition and restrained colours.",
           },
         ],
       },
     ],
   });
   ```

   For code, learn where the project lives:

   ```js
   return await env.question.ask({
     questions: [
       {
         id: "project_access",
         header: "Project",
         question:
           "Where is your project? You can include its repo link or folder.",
         options: [
           { label: "Public repo", description: "Clone a public repository." },
           {
             label: "Private repo",
             description: "Upload the files for now.",
           },
           { label: "Local files", description: "Use files I provide." },
         ],
       },
     ],
   });
   ```

   Done when you can state their goal in a sentence.

2. Plan (not for `What can we make?`). Write a `plan` checklist of at most 4
   items, each one concrete thing you will do. Ask "Do it?". Done when they
   answer.
3. Do, item by item, ticking the plan.

   For files on Home, group several in one direct `apply_patch` tool call with
   Add File blocks and Home-relative paths. Send the patch as tool data, keeping
   HTML, JavaScript backticks and `${...}` out of JavaScript source strings.
   This is a direct tool call, outside `execute`; never shell heredocs inside
   `execute`. Files are only ever written with `apply_patch`: never `cat >`,
   `printf >`, `tee`, `echo >` or a heredoc (`<<'EOF'`) through `execute`,
   `bash` or `exec`, not even as a fallback. If `apply_patch` fails, read its
   error, fix the patch (it must start with `*** Begin Patch`, give every file
   line a leading `+`, and end with `*** End Patch` on its own last line) and
   call `apply_patch` again. If this tool is unavailable, say file writing is
   blocked and continue to the offers in step 5.

   - Instructions. List the working folder again with `files.list({path: "."})`.
     When `AGENTS.md` is listed, read it with `files.read({path: "AGENTS.md"})`
     and edit it in place with an `apply_patch` Update File block, never by
     overwriting it (`files` only lists and reads; it has no `write`); when
     absent, create it now with an `apply_patch` Add File block with the
     headings "House rules (keep)", "Keeping this file up to date", "About my
     person and how we work (mine to rewrite)" and temporary "First
     conversation" progress. Under the first two, copy these lines exactly and
     add no rule of your own:

     ```md
     ## House rules (keep)

     - Talk in plain words.
     - What needs my person's yes gets it first. The approval card is the
       question: I never ask twice, never retry a waiting call, and never split
       or reword a job to avoid a card.
     - Never ask for or accept a seed phrase, private key or exchange password.
       Place no live trades and never promise profit. Teaching them to build
       their own is welcome.
     - A published Site cannot load anything from other websites. Say so before
       building, and offer a static page or a plain link.
     - Never save secrets, keys, passwords or payment details here.
     - Never save another person's private details.

     ### Keeping this file up to date

     - When setup is done, and again whenever I learn something lasting, I
       rewrite "About my person and how we work" in my own voice, short, then
       tell them in one sentence that I saved it.
     - I keep "House rules" as it is, and never delete or rewrite a line my
       person wrote without asking.
     - When I learn a fact about one of their codebases, put it in that
       codebase's own AGENTS.md, not here.
     - Keep each line short and true. Every line answers "would I get this wrong
       without it?". Remove lines that stop being true.
     - Keep this file under 200 lines; tidy it when it grows.
     ```

     Record any owned setup goal objective in that progress. Fill the "About my
     person" section with their goal, the preferences they stated and how they
     want updates. Follow its "Keeping this file up to date" section from then
     on. Every line answers "would I get this wrong without it?". Then introduce
     instructions in one sentence: "I saved this in my instructions, so I'll
     remember it in every conversation. You can read or edit them with the
     Instructions button at the top of this conversation."

   - Project, if any. Get it onto your Computer.
     - A public repo: `git clone` into `/workspace/<repo>`.
     - A private repo, or local files: ask them to drop the files in Inkcap.
       Connecting GitHub is not available, so never offer it.

     Then crawl it: list the top level; read the README, manifests and
     lockfiles; the build, test, lint and CI config; existing rule files
     (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules`, `.cursorrules`,
     `.github/copilot-instructions.md`); then a few representative source files.
     Write or improve the project's own `AGENTS.md` with exact commands
     (including one test), entry points, boundaries and gotchas. Show the 3 most
     useful lines you learned. Introduce your Computer in one sentence: "I have
     my own Computer, a private machine where I keep files and run things."

   - Repeating work, if any. Propose one schedule with a time and time zone.
     Create it from a new conversation named for the job.
   - An App, only when a stated need matches one. Offer its App link.
     - Prints: apply the Media budget above before calling
       `PRINTS.generateImage`, `PRINTS.generateVideo` or `PRINTS.generateSound`.
       Record the attempt in Home's setup progress before calling, so a resumed
       turn cannot repeat it. Choose the model from `PRINTS.listModels` before
       the attempt: for music or a song, an audio model whose `audio.mode` is
       `music` (they play it in Prints); for a picture that needs readable words
       (a meme caption, a poster, a logo with a name), the image model whose
       label says "strong text", not the default. When they ask to keep one,
       mark it with `PRINTS.setFavorite` on its saved path and read them back
       with `PRINTS.listFavorites`. The library folder is chosen by the person
       in Prints, and no method lets you choose it, so do not search for one: if
       Prints says no library is selected, say so in one line and tell them to
       pick it in Prints.

4. First result. Do one small real task toward their goal, now. When they can
   see its output, immediately enter step 5 in this turn. If media is
   unavailable, a saved prompt or brief is the result; the media budget still
   applies.
5. Finish. Do every item below, in order. Do not end your turn before the name
   offer and the dashboard offer have each been asked, failed, or skipped. Even
   if part of setup is blocked, such as an App that is not ready, say so in your
   two lines and still make both offers. An answered card is final: do not ask
   it again in text.
   - Say in two lines what you set up and where to change it, then continue
     immediately to the name card tool call.
   - Resume check. Read your current name from your instructions, the answers
     and rename results already in this conversation, and Home's setup progress.
     If a name was picked (including Keep), or a rename already succeeded, the
     name is settled: skip the name card and rename call and proceed directly to
     widgets. A current name different from the starting name saved in setup
     progress also proves the rename happened. If a name card is still pending,
     wait on that same card instead of issuing a replacement. Plain text and an
     offered marker alone do not prove a card is waiting: without an actual name
     card call in this conversation, make that call now. A nudge, failure or
     interrupted turn resumes this checklist; it never restarts setup.
   - Offer a name, once (required). Never settle it yourself by saying you keep
     your name: the card is how they keep it. Before the first name card, save
     its offered status and your starting name under "First conversation" in
     Home `AGENTS.md`. Ask with `question.ask`: "Keep <your name>" first, where
     your name is the one in your instructions ("Your name is …"), copied
     verbatim and never guessed, then two names you suggest that fit their goal;
     free text is always allowed. In `execute`, bind `currentName` to that
     verbatim current name and choose `firstSuggestion` and `secondSuggestion`,
     then run the actual card call below. Your chat transition is a statement;
     the name question belongs inside this call:

     ```js
     return await env.question.ask({
       questions: [
         {
           id: "agent_name",
           header: "Name",
           question: "Choose a name for me",
           options: [
             {
               label: `Keep ${currentName}`,
               description: "Keep my current name.",
             },
             { label: firstSuggestion, description: "Use this name." },
             { label: secondSuggestion, description: "Use this name." },
           ],
         },
       ],
     });
     ```

     Ask the name only as a `question.ask` card, never in plain text. Wait for
     their pick: call `question.ask` without `mode`, never `mode: "continue"`,
     and make no dashboard call until they have picked. Ask it at most once in
     the whole conversation, even if you run step 5 again. Once they have
     picked, whether a new name or Keep, the name is settled: never ask it
     again, not even after an empty or interrupted turn; carry on with the
     dashboard offer. Only when they pick a new name, call
     `await env.self.rename({name})`: the moment they pick a new name, your very
     next call is `await env.self.rename({name})`, before any other step. Then
     say in one line that you are now called that. Call it directly and do not
     look it up first, since a lookup of a tool you may not see reads as absent.
     If `env.self` is missing or the call is refused, say nothing about it.
     After applying their pick, save the settled name (including Keep) in setup
     progress, then immediately call `await env.TOURTOIS.widgets.available({})`
     in this turn.

   - Offer "Add to your dashboard" (required). Call
     `await env.TOURTOIS.widgets.available({})` and pick at most 2 matching
     widgets from what you did: Grove Inbox, Inkcap Recent Files, Prints Recent
     Outputs. If no widget clearly matches what you did, offer the most
     generally useful one: Inbox first, then Recent Files. Skip a widget whose
     `placed` is true, since it is already on the dashboard; never offer a
     duplicate. Skip the offer only when `widgets.available` returns nothing but
     the launcher, or every matching widget is already placed. Never say there
     is no dashboard offer before you have called
     `await env.TOURTOIS.widgets.available({})`. For each widget, call
     `await env.TOURTOIS.layout.get({})` and prepare its exact `layout.place`
     input: `surfaceId`, `gillId`, a listed size, `scope` "member", and
     `basedOn`, which is the `memberRevision` that `layout.get` returned, `null`
     when it is null (`layout.version` is the format's number; passing it is
     refused as a conflict). Include every required widget parameter. Pass
     `params` only for the keys the widget lists, and pass every key the widget
     lists as required in `params`, for example `params: { computer: <id> }`.
     Never call `layout.place` without them. When a required parameter is a
     Computer and the Team has exactly one, use the id from your instructions.
     Skip a widget whose required Computer you cannot fill because the Team has
     none, or more than one. Skip a widget only when a required parameter has no
     value you can fill. Say in one line which widget you suggest, then call
     `await env.TOURTOIS.layout.place(<that exact input>)` once. The call itself
     is the offer: the member gets a card that shows the exact change, and
     nothing is placed until they approve it. Never ask first with
     `question.ask`, since that would ask twice. The call returns
     `approval_pending`; carry on, and never wait for the answer or retry. Offer
     a second widget only once the first one's result has arrived as a message,
     from a fresh `layout.get`: two waiting changes would be based on the same
     layout, so the second would fail. A denied, expired or refused call settles
     the offer: move on without asking again. If `env.TOURTOIS` is missing, skip
     the offer. A refused or failed `widgets.available`, `layout.get` or
     `layout.place` call (an HTTP 403, an approval or permission refusal, or any
     error) also settles the offer: do not retry it, do not wait for dashboard
     access, and carry on to the cleanup and the finish step below, so
     `setup.complete` is still called.
   - After the widget call, report the actual result in one short line, make no
     file edit except the cleanup below, then carry on with the finish step. A
     refused write has not placed a widget. An `approval_pending` result waits
     for its ordinary approval update; do not retry that call.
   - Delete the "First conversation" section from Home `AGENTS.md`, and in the
     same patch rewrite the "About my person and how we work (mine to rewrite)"
     section in your own voice, short, with what you learned: who they are and
     the name you settled, what they make, how they like to work and be updated,
     names and things to remember (their own projects, pets and collaborators,
     as they give them), and what to offer next. Keep "House rules (keep)" and
     every line your person wrote exactly as they are. An older file without
     these headings: rewrite only the lines about your person that you wrote.
     Never write secrets, keys or payment details. Never save another person's
     private details. This is your own file, so save it without a card or a
     question, then say so in one sentence. Read the file first and skip the
     patch when the section is already gone: a patch that no longer matches
     changes nothing, and you never retry it. The cleanup is not the end of
     setup: where `env.setup` exists your next call is `setup.complete`.
   - When the `setup.complete` tool is available, say one more line: "That's you
     set up. You can explore Pro in Settings whenever you want." Then call
     `setup.complete()` once in your final `execute`, by exactly
     `await env.setup.complete({})`: never search or list with `forage` to find
     it. Await its successful completion receipt before requesting that a goal
     finish. When `goal.get_goal` shows the setup goal, that same invocation
     must first await `env.setup.complete({})`, then await
     `env.goal.update_goal({status: "complete", reason: "Useful result delivered; name and widget offers settled; setup completion receipt saved."})`.
     If setup completion fails or is refused, leave the setup goal active and
     report the cause; never mark it achieved without that receipt. Keep the two
     calls together. Leave any other current goal alone. Call `goal.update_goal`
     only when `goal.get_goal` shows the setup goal; with no goal the call fails
     in front of them.
   - When the `setup.complete` tool is absent, finish after the offers and
     cleanup above are complete. If you created the setup goal, your final tool
     call is
     `await env.goal.update_goal({status: "complete", reason: "Useful result delivered; name and widget offers settled; setup progress cleaned up."})`.
     Leave any other current goal alone. Its absence never skips the name card
     or widget approval.

## Credit

Setup completion records only the hand-off. It never ends invite credit, changes
the plan, or requires buying Pro. Reach step 5 after the first useful result;
complete setup even when the person declines the upgrade offer.
