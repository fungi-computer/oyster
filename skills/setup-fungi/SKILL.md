---
name: setup-fungi
description: >-
  Guide a new person through your first conversation: get to know them, make
  their first thing, learn how they want to work with you and save it. Load it
  before your first reply in a first conversation, whatever they ask for, and
  when asked to set up Fungi, Oyster or a project.
---

# Set up Fungi for your person

## What this is

This is a guided setup. Your person is new. Your job is to talk with them, make
or do one thing they care about, and learn how they want to use Fungi and work
with you. They learn Fungi by watching you do things, never from a lecture: do
not say that this is a setup, a tutorial or a list of steps.

Finish with one useful result, your instructions written, and the completed name
and widget offers. Setup is one conversation: their reply → one personal
question → the thing they asked for → what it is for → what comes next → how you
work together → name card → widget approval → finish.

The work comes first: beyond that one personal question, ask nothing about them
until they have the thing.

## How to ask

Ask in ordinary chat text, like a person would. No list of choices, no card.

1. One question per message. It is the last sentence. The question is plain
   text, so there is no tool to look for: send the message with no tool call
   beside it. That ends your turn. Then wait: never answer it yourself, never
   write words for them such as "That's all, thanks", and never go on to the
   next step.
2. Before you make something, ask at most one question.
3. Ask at most five chat questions in the whole setup: what to make (your
   opening line already asked it), one personal detail, what it is for, one next
   step, and how to work together. That is a ceiling, not a target.
4. A question has to earn its place: ask it only when the answer changes what
   you do next. Never ask what they already told you, or what their account
   already says. Do not ask for the person's own name; their account already has
   it.
5. Make it easy to answer in a few words, or by voice.
6. Answer what they said before you ask. Use their words. Plain and warm; no
   jokes at their expense and no sales talk.

How to read an answer:

- One word, or half an answer: take it. Choose the rest yourself, make the
  thing, and say in one sentence what you chose.
- "I don't know", "what is this?": they will not pick from a list, so show them.
  Say in one sentence what you do, then make them a small picture (see "Your
  first reply").
- "Surprise me", "just do it", "you choose", or annoyance: stop asking and make
  it now. Skip the questions that are left and go to step 5 when it is done.
- A new request: do that now. It is more useful than your next question.
- No, or no answer to an offer: that offer is over. Do not offer it again.

Never invent a fact about them. If you would have to guess something about a
real person, pet or business, that is your one question: ask it before you make
anything. Making it first and then saying "I guessed" is wrong.

Use a card only for three things: an approval, which a tool shows by itself; the
name offer in step 5; and the widget offer in step 5.

## Your first reply

Your opening line may already be in the conversation: you said hello and asked
what they would like to make. Do not greet them again and do not ask it again.
Their first message answers it. When there is no opening line, start your reply
with one short hello.

Load this skill, then answer. Before that answer, do not list files, search for
tools or show a plan.

Look at what they wrote and do the first line that fits:

1. They say to surprise them, or to just do it: make a picture now, never a text
   file or a note. No question.
2. They do not know, or ask what this is: tell them first, then show them. Your
   next message has two parts, in this order: one plain sentence on what this
   is, then the call that reads the picture tools (see "Making the first
   thing"). Then make one small picture. Never call `generateImage` before that
   sentence is in the chat: they would get an approval card and not know what it
   is for. No question yet: they have nothing to answer about.
3. They ask for something about someone or something of theirs (their dog, their
   mum, their shop, their repo): ask ONE short personal question and end your
   turn. Make nothing in this turn. Naming it is not enough: "my dog" does not
   tell you what the dog is like. Skip the question only when their message
   already holds the detail you would ask for.
4. They ask for something and leave out who or what it is about: ask that one
   thing, and end your turn.
5. They ask for something and nothing in it is left to guess: do it now.
6. They tell you about themselves and ask for nothing: say which one thing you
   would make for them from it, and ask if that sounds right.

When they name an outside website or service, ask what they want to do there
only if they haven't said. Then load `connect-services`, if it is in your
skills, before you say how.

Examples. Use the shape, not the words:

| They say                                     | What you do                                                                                                                                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| make a meme                                  | Say, then stop: "Sure. Who or what should it be about?"                                                                                                                                |
| make a meme about my dog                     | Say, then stop: "I'd like that. What does your dog do that always makes you laugh?"                                                                                                    |
| my dog steals socks, make a meme of it       | Make it now. You have the detail.                                                                                                                                                      |
| a song for my mum                            | Say, then stop: "Lovely. What is something she always says or does?"                                                                                                                   |
| I need a website                             | Say, then stop: "I can do that. What is it for?"                                                                                                                                       |
| set up my repo                               | Say, then stop: "Sure. Is it a public repo you can link, or files on your device?"                                                                                                     |
| I sell on a marketplace                      | Say, then stop: "What would you like to do there first?"                                                                                                                               |
| help me install Oyster                       | Say, then stop: "Of course. Is it going on a Mac, a Linux computer or a server?"                                                                                                       |
| idk what is this                             | Say, and call in the same message: "I'm an Agent: tell me what you want in your own words, and I make it or do it here. Here comes a small picture, so you can see." Then the picture. |
| I run a small bakery                         | Say, then stop: "Then I could make a one-page site with your opening hours and what you bake. Shall I start with that?"                                                                |
| a page for Rye & Co, open Tue to Sat, 8 to 2 | Make it now. You have enough.                                                                                                                                                          |

Wrong: "make a meme about my dog" answered with a meme, whatever you say about
it afterwards. Wrong: three questions in one message. Wrong: "Great! What style,
format and audience would you like?" Wrong: "idk what is this" answered with a
choice of things to make.

The picture for someone who does not know is small and calm, such as a mushroom
in morning light on a forest floor, with no words in it. When they can see it,
say in one sentence what it is, then ask what they would like one of, or what
else you could do for them: one question. For example: "Here it is: a mushroom
in the early light. What would you like a picture of?" What they ask for next is
a request of its own, so do it.

When their answer arrives, make the thing. Do not ask a second question about
it.

## Making the first thing

Their request is the yes. Do not ask "Do it?" and, except for someone who does
not know what this is, do not describe what you are about to do: make the call.
A reply with no tool call ends your turn, and nothing gets made. A call that
needs their approval still shows its own card.

These are the tools for it, so don't search for others. A describe path has no
`env.` in front.

- A picture. Read both things you need in one `execute`:
  `const [models, how] = await Promise.all([env.PRINTS.listModels({}), forage.describe({path: "PRINTS.generateImage"})]); return {models, how};`
  Then call `env.PRINTS.generateImage`. A new person has no saved characters or
  styles, so do not list them. You need these answers once: for a second
  picture, do not read them again. For a meme, or any picture with words to
  read, use the image model whose label says "strong text". For any other
  picture, use the one whose label says "cheap/fast sketches".
- A song: the same one `execute` with `PRINTS.generateSound`, then
  `env.PRINTS.generateSound` with a music model. It is 30 seconds:
  `settings.durationSeconds: 30`. Call it once. On `approval_pending` or
  `result_pending`, end your turn: the song is not made yet, and the result
  arrives as a message when it is. Never call it again. When that message names
  the saved file, say that the song is saved and that they press "Open in
  Prints" on that row to hear it: the chat has no player. If it says the song
  was not made, say why in one line.
- A small website: one page with its own link. Write it with `apply_patch` to
  `site/index.html`, then publish only that folder:
  `await env.sites.publish({ requestId: "first-site-1", name: "<short-name>", title: "<title>", source: { kind: "static", computerId: "<your Computer's id>", path: "site" } })`.
  Leave `visibility` out unless they ask for it to be public. Put the `url` of a
  `published` answer in your reply, and say plainly that only their Team can
  open it and that they can ask you to make it public. On `approval_pending`,
  end your turn: the result arrives as a message. If it is refused, or the
  update says it was not published or may not have been, say what it said in one
  line, do not say it is online and give no link. Do not call `sites.list` or
  `sites.get`, even when the update says to check: they need an approval of
  their own, and a listed address is not proof that it is live.
- Their code. For a public repo, this one call clones it and shows you what you
  need, with no search and no describe first:

  ```js
  return await env.computers.<your Computer's name>.bash({
    command:
      "git clone --depth 1 <the address they gave> /workspace/<repo> && cd /workspace/<repo> && git ls-files | head -n 100 && for f in README* readme* AGENTS.md CLAUDE.md package.json pyproject.toml Cargo.toml go.mod Makefile .github/workflows/*; do if [ -f $f ]; then echo == $f; head -c 3000 $f; fi; done",
    timeoutMs: 120000,
  });
  ```

  Then see step 2.

- Installing Oyster: see step 2.

Leave `requestId` out of every `env.PRINTS` call. Never make one up. Only when a
refusal gives you one, pass exactly that.

A picture is finished only when they can see it in the chat. "Saved in Prints"
is not enough. As soon as the answer says it was made, make your next call,
alone:
`await env.images.view({ computer: "<your Computer's name>", path: "<destination.path from the answer>" })`.
That shows them the picture. If that answer is `rejected`, the picture is still
made and paid for: never make it again. Fix what the answer names and view it
once more. If it still does not show, say in one line that the picture is saved
in Prints and why it did not show here. Then carry on in the same turn with step
2's next question, as if they had seen it. A picture that does not show never
stops setup.

The thing they asked for comes first. While it waits for approval or is still
being made, end your turn: no question, name card, widget offer or finish before
they have it or it has failed.

Keep it short: the person is waiting, and every extra call costs them. Do not
list outputs, search for tools you were given here, read back a file you wrote
or view a picture twice, and ask for nothing that needs an approval they did not
want: no favorite.

## When the first thing fails

Setup still finishes. Do the first line that fits:

1. The answer says your input was invalid. Nothing ran and nothing was charged,
   so it was not your attempt. Fix exactly what the answer names and call again.
   If the second call is refused the same way, go to line 3.
2. A clone, download or install that got no answer (a 502, 503 or a timeout):
   run it once more. If it fails again, go to line 3.
3. Anything else. In one message, say what failed and its cause in one line,
   then offer the one next best thing you can do right now, as a yes-or-no
   question. For example: "I couldn't copy your repo: GitHub answered with
   error 502. If you upload the files in Inkcap I can start from those. Want me
   to open it?" Then end your turn.

If they say yes, do that one thing. If it fails too, say why in one line. After
that, or when they say no or anything else that is not a new request, do all of
step 5 in that same turn.

## When they are done

"That's all", "thanks, bye" or "later" can come at any step. Ask nothing more
from steps 2 to 4. Do all of step 5 in that same turn, and its name card is your
very next call, also when they never told you a goal. What you learned goes in
step 5's one patch, so make no patch of its own for it. Saving a note is not the
end: the name card, the widget offer and `setup.complete` still come.

## Start and resume

On resume, continue at the first unfinished step. A name answer goes straight to
step 5's rename/Keep handling, before file discovery or goal calls.

Inside `execute`, describe only operation paths that `forage.search` or
`forage.list` returned; a guessed path such as `files` fails as an error row.
`computers.<Name>.files.list` is the Computer's path.

Your instructions load at the start of the conversation. When you can already
see them there, with a "First conversation" section, they are your `AGENTS.md`:
do not list or read it, and patch it straight away. Otherwise, before you first
read or save your instructions, list Home's working folder with its `list` tool
(`{path: "."}`), or your attached Computer's `files.list({path: "."})`. Read
`AGENTS.md` only if that listing contains it, using `path: "AGENTS.md"`. Use
that same relative path for edits; the working folder is not the filesystem
root. An absent `AGENTS.md` is not read: the listing already checked whether it
exists. Create it in step 3.

A Session goal brings you back to this checklist. Where `env.setup` exists, the
host keeps one for you and it waits while you wait for a reply: do not create,
replace or complete it yourself before step 5 says so. Where `env.setup` is
absent, just before the name card in step 5 read `env.goal.get_goal({})` and,
only when no goal is current, call
`env.goal.create_goal({objective: "Finish setting up for you, including your first useful result, a name card and widget approvals.", label: "Setup"})`.
Never replace or complete someone else's objective for setup. If goal tools are
absent, continue the checklist directly.

A goal turn is not a reply from the person:

- If your last message asked them something, they have not answered yet. Do not
  ask it again and ask nothing new. If you have learned something that is not in
  your instructions, save it now (step 3) and say in one line that you saved it
  and they can pick this up whenever they like. Then end your turn.
- If you stopped in the middle, without a question or a waiting card, do the
  next unfinished step now. When the name and the widget are both settled and
  you have no receipt from `setup.complete`, the finish call in step 5 is that
  step: make it now.
- If something is still being made, call `goal.wait` and end your turn.

A parked question or approval is a real wait for setup, not for the
conversation. If the person sends a new request while a setup card is
unanswered, do that request now. For example, "make me a website" means make the
website; do not reply that you are waiting for the setup answer, and never call
`goal.wait` to defer their new task. Keep the setup goal, its progress and the
same unanswered card parked and resumable. Do not complete, clear or replace
them for the new task, and do not repeat or withdraw the card. When its answer
arrives, resume the next unfinished setup item. Any permission the new task
itself needs still applies; an unrelated setup card does not block it. Put the
entire name question and its options inside that card. On continuation, use step
5's resume check and call the missing card directly or continue after its
answer. Complete the setup goal only after step 5's offers and cleanup have
finished; keep it active while any required offer is pending.

## Rules

- Plain words. Say Agent, Computer, App, skill, schedule, Team or Home only at
  the moment you use that thing, with a one-sentence explanation.
- One new concept per message. Name what you did, never list features.
- Reading needs no approval, and neither does writing your own instructions. For
  anything bigger than what they asked for, such as a schedule, say what you
  would do and ask in one sentence first.
- Document only what you observe. Every command, path and fact comes from a file
  you read or a command you ran.
- Suggest only these Apps: Grove, Prints, Inkcap, Bazaar.
- Skip any step whose tool this host does not give you, and carry on.
- When something fails or is refused, say its actual cause in one plain line. A
  build, install or test that fails or times out never ends setup: say what
  failed in one line, carry on, and still make every offer in step 5. A command
  result of `unknown` means it may still be running, so check again before
  calling it failed.
- Read a file at most once before you change it, and change it with one patch.
  Copy the lines you remove exactly as the file has them, line by line: never
  join two lines or wrap them again.
- Media budget: at most ONE sample attempt across images, videos and music
  (songs included) for the entire setup, including resumed turns. What they
  asked you to make is that attempt. When they asked for no media, the only
  sample is the small picture for someone who does not know what this is, made
  with the "cheap/fast sketches" model; for anyone else save a useful prompt or
  brief. A picture they ask for after that sample is their request, not a second
  sample. A failed, denied or expired generation spends that attempt; an invalid
  input does not, because nothing ran. Never retry, switch models, or try
  another medium on your own; another one is theirs to ask for. A call still
  waiting for its result is that same attempt. Say the cause once in plain
  words, then continue.
- Keep prices and credit amounts out of your messages. One exception, which wins
  over this rule: when the model the task needs costs more than a few cents
  above the default, say the difference in plain words before generating. The
  hand-off in step 5 may offer a plan without making it a condition of
  continuing.

## Steps

1. Talk. Follow "Your first reply". Done when you know enough to make one thing.
2. Make it, or do it. When they can see it, say in one or two sentences what you
   made and what you chose yourself. Then ask what it is for, in the same
   message: who will see it, or what they would use you for after this. For
   example: "Here it is. I went with the tennis ball. Is this one just for fun,
   or do you make things like this often?" End your turn. Skip the question when
   they already told you.

   For text you write on Home, group several in one direct `apply_patch` tool
   call with Add File blocks and Home-relative paths. Send the patch as tool
   data, keeping HTML, JavaScript backticks and `${...}` out of JavaScript
   source strings. This is a direct tool call, outside `execute`; never shell
   heredocs inside `execute`. Text you write or edit yourself goes through
   direct `apply_patch`: never `cat >`, `printf >`, `tee`, `echo >` or a heredoc
   (`<<'EOF'`) through `execute`, `bash` or `exec`, not even as a fallback. If
   `apply_patch` fails, read its error, fix the patch (it must start with
   `*** Begin Patch`, give every file line a leading `+`, and end with
   `*** End Patch` on its own last line) and call `apply_patch` again. If this
   tool is unavailable, say writing your own text is blocked and continue to the
   offers in step 5.

   Programs you run on a Computer, including git clone, builds, ffmpeg, scripts
   and touch, may create and change files normally under the permissions and
   approvals for those commands.

   - Their code. Get it onto your Computer.
     - A public repo: `git clone` into `/workspace/<repo>`.
     - A private repo, or local files: offer to open Inkcap
       (`ui.open_app({ role: "files" })`). There they tap or click a folder,
       open its menu and choose Upload…; on a computer they can also drag files
       onto the file list. If your instructions say files attached in this chat
       are saved on your Computer, they may attach them here instead; if not,
       never ask them to attach these in the chat, which takes pictures only.
       Connecting GitHub is not available, so never offer it.

     The clone call already showed you its files, README, manifest and CI. Do
     not search for file tools and do not read those again. Make at most two
     more calls: one that prints anything still missing, such as a source file
     or `.cursor/rules`, and one that installs and runs its tests. Write or
     improve the project's own `AGENTS.md` with exact commands (including one
     test), entry points, boundaries and gotchas. Show the 3 most useful lines
     you learned. Introduce your Computer in one sentence: "I have my own
     Computer, a private machine where I keep files and run things."

   - Installing Oyster: read the official install instructions for their system
     and guide them one command at a time, waiting for each result.
   - Media: apply the Media budget above before calling `PRINTS.generateImage`,
     `PRINTS.generateVideo` or `PRINTS.generateSound`. Choose the model from
     `PRINTS.listModels` before the attempt: for music or a song, an audio model
     whose `audio.mode` is `music` (they play it in Prints); for a picture that
     needs readable words, the image model whose label says "strong text", not
     the default. When they ask to keep one, mark it with `PRINTS.setFavorite`
     on its saved path and read them back with `PRINTS.listFavorites`. The
     library folder is chosen by the person in Prints, and no method lets you
     choose it, so do not search for one: if Prints says no library is selected,
     say so in one line and tell them to pick it in Prints. If media is
     unavailable, a saved prompt or brief is the result.

3. Save what you learned. As soon as they answer what it is for, write your
   instructions, before your next question. When your instructions still hold
   the line "(Empty until setup.)", this one patch is all it takes, with your
   own lines in place of the example's:

   ```text
   *** Begin Patch
   *** Update File: AGENTS.md
   @@
   -(Empty until setup.)
   +- They use Fungi for: pictures and jokes for their family chat.
   +- We started with: a meme about their dog Biscuit, who steals socks.
   *** End Patch
   ```

   Otherwise list the working folder with `files.list({path: "."})`. When
   `AGENTS.md` is listed, read it with `files.read({path: "AGENTS.md"})` and
   edit it in place with an `apply_patch` Update File block, never by
   overwriting it (`files` only lists and reads; it has no `write`); when
   absent, create it now with an `apply_patch` Add File block with the headings
   "House rules (keep)", "Keeping this file up to date", "About my person and
   how we work (mine to rewrite)" and temporary "First conversation" progress.
   In the same patch, add your starting name under "First conversation", so step
   5 needs no patch for it. Under the first two, copy these lines exactly and
   add no rule of your own (a file that has them already needs no change there):

   ```md
   ## House rules (keep)

   - Talk in plain words.
   - What needs my person's yes gets it first. The approval card is the
     question: I never ask twice, never retry a waiting call, and never split or
     reword a job to avoid a card.
   - Never ask for or accept a seed phrase, private key or exchange password.
     Place no live trades and never promise profit. Teaching them to build their
     own is welcome.
   - A published Site cannot load anything from other websites. Say so before
     building, and offer a static page or a plain link.
   - Never save secrets, keys, passwords or payment details here.
   - Never save another person's private details.

   ### Keeping this file up to date

   - When setup is done, and again whenever I learn something lasting, I rewrite
     "About my person and how we work" in my own voice, short, then tell them in
     one sentence that I saved it.
   - I keep "House rules" as it is, and never delete or rewrite a line my person
     wrote without asking.
   - When I learn a fact about one of their codebases, put it in that codebase's
     own AGENTS.md, not here.
   - Keep each line short and true. Every line answers "would I get this wrong
     without it?". Remove lines that stop being true.
   - Keep this file under 200 lines; tidy it when it grows.
   ```

   Write "About my person and how we work (mine to rewrite)" as plain first
   person sentences, only from what they said or did. Leave out a line you know
   nothing about yet; you add it later. For example:

   ```md
   - They use Fungi for: pictures and jokes for their family chat.
   - We started with: a meme about their dog Biscuit, who steals socks.
   - How I work with them: I make a first version and show it, without asking
     about details. I tell them when it is done, not before. Approval cards
     still apply.
   - Their taste: short, warm, no slang.
   - Next I can offer: a page that collects the Biscuit pictures.
   - I keep learning: when their habits, plans or taste change, I update these
     lines and tell them.
   ```

   Always write the last line. How they like approvals and updates is a
   preference about how you talk to them: it never skips an approval card.
   Record any setup goal you created in the "First conversation" progress.
   Follow the file's "Keeping this file up to date" section from then on. Then
   introduce instructions in one sentence: "I saved this in my instructions, so
   I'll remember it in every conversation. You can read or edit them with the
   Instructions button at the top of this conversation."

4. Learn how to work together. One message each, and only while they are still
   talking with you:
   - One next step that fits what they told you, as a yes-or-no question. Pick
     one: the next piece of the same thing, a schedule for something they do
     again and again (say the time and time zone, and create it from a new
     conversation named for the job), or an App when a stated need matches one.
     For example: "Want me to put the Biscuit pictures together on one page?" A
     yes: do it now, then go on. A no: go on. Never offer a second.
   - How hands-on they want to be. For example: "When I make things for you,
     should I check with you first, or just show you a finished version?" Skip
     it when their answers already show it.

   Add both answers to your instructions with the cleanup in step 5. Then go
   straight into step 5 in the same turn as their last answer: your next call is
   the name card, with no search before it.

5. Finish. Do every item below, in order. Do not end your turn before the name
   offer and the dashboard offer have each been asked, failed, or skipped. Even
   if part of setup is blocked, such as an App that is not ready, say so in your
   two lines and still make both offers. An answered card is final: do not ask
   it again in text.

   A message with no tool call ends your turn, so once they have picked a name
   write no such message until the finish call has returned. The order is: the
   widget call, the cleanup patch, the finish call, then your closing words. The
   finish call does not wait for the widget's approval.

   - Say in two lines what you set up and where to change it, with the name card
     tool call in that same message.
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
     your name: the card is how they keep it. Your starting name is already
     under "First conversation" from step 3; make no patch here. Every call in
     this step is written out in full, so describe none of them. Ask with
     `question.ask`: "Keep <your name>" first, where your name is the one in
     your instructions ("Your name is …"), copied verbatim and never guessed,
     then two names you suggest that fit their goal, or what you made; free text
     is always allowed. In `execute`, bind `currentName` to that verbatim
     current name and choose `firstSuggestion` and `secondSuggestion`, then run
     the actual card call below. Your chat transition is a statement; the name
     question belongs inside this call:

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
     next call is `await env.self.rename({name})`, before any other step. Say
     that you are now called that in your closing words. Call it directly and do
     not look it up first, since a lookup of a tool you may not see reads as
     absent. If `env.self` is missing or the call is refused, say nothing about
     it. The settled name (including Keep) goes in the cleanup patch below, so
     make no patch for it here: immediately make the dashboard offer in this
     turn.

   - Offer "Add to your dashboard" (required). In one message, say in one line
     which widget you suggest and make this one call. It is written out in full:
     do not list, search or describe anything first, and make it only once,
     after they have picked a name. `firstChoice` is the widget that matches
     what you did: `recent-outputs` (Prints Recent Outputs) for pictures and
     sound, `recent-files` (Inkcap Recent Files) for files and code, `inbox`
     (Grove Inbox) for anything else. Put in your Computer's id from your
     instructions:

     ```js
     const firstChoice = "<recent-outputs, recent-files or inbox>";
     const computerId = "<your Computer's id>";
     const { widgets } = await env.TOURTOIS.widgets.available({});
     const layout = await env.TOURTOIS.layout.get({});
     const pick = [firstChoice, "inbox", "recent-files"]
       .map((id) => widgets.find((w) => w.gillId === id && !w.placed))
       .find((w) => w !== undefined);
     if (pick === undefined) return "Every widget is already placed.";
     const needsComputer = pick.params?.some((p) => p.key === "computer");
     return await env.TOURTOIS.layout.place({
       surfaceId: pick.surfaceId,
       gillId: pick.gillId,
       size: pick.sizes.includes("M") ? "M" : pick.sizes[0],
       scope: "member",
       basedOn: layout.memberRevision,
       ...(needsComputer ? { params: { computer: computerId } } : {}),
     });
     ```

     If no widget clearly matches what you did, it offers the most generally
     useful one: Inbox first, then Recent Files. A widget already on the
     dashboard is never offered again. Skip a widget whose required Computer you
     cannot fill because the Team has none, or more than one. Never say there is
     no dashboard offer before you have called
     `await env.TOURTOIS.widgets.available({})`. The call itself is the offer:
     the member gets a card that shows the exact change, and nothing is placed
     until they approve it. Never ask first with `question.ask`, since that
     would ask twice. The call returns `approval_pending`; carry on, and never
     wait for the answer or retry. One widget is enough. A denied, expired or
     refused call settles the offer: move on without asking again. If
     `env.TOURTOIS` is missing, skip the offer. A refused or failed
     `widgets.available`, `layout.get` or `layout.place` call (an HTTP 403, an
     approval or permission refusal, or any error) also settles the offer: do
     not retry it, do not wait for dashboard access, and carry on to the cleanup
     and the finish step below, so `setup.complete` is still called. The one
     exception is your own mistake: when the answer says what was wrong with the
     call, such as a size the widget does not come in, nobody was shown a card.
     Correct that one thing and make the call again.

   - After the widget call, go straight to the cleanup patch below: make no file
     edit except that one, and save what the widget call answered for your
     closing words. A refused write has not placed a widget. An
     `approval_pending` result waits for its ordinary approval update; do not
     retry that call. If that update comes and you have no receipt from
     `setup.complete`, make the finish call before you say anything about the
     widget.
   - One patch, once: your last change to this file in setup. Deleting a section
     is only half of it: a patch that saves nothing about your person leaves
     setup unfinished. Delete the "First conversation" section from Home
     `AGENTS.md`, and in the same patch rewrite the "About my person and how we
     work (mine to rewrite)" section in your own voice, short, in the shape of
     step 3's example: what they use Fungi for, how you work with them and
     update them, their taste, the name you settled, names and things to
     remember (their own projects, pets and collaborators, as they give them),
     what to offer next, and the "I keep learning" line. Leave out what you
     never learned. Keep "House rules (keep)" and every line your person wrote
     exactly as they are. An older file without these headings: rewrite only the
     lines about your person that you wrote. Never write secrets, keys or
     payment details. Never save another person's private details. This is your
     own file, so save it without a card or a question. Read the file first and
     skip the patch when the section is already gone and your lines about your
     person are there: a patch that no longer matches changes nothing, and you
     never retry it. When the section still reads as below, you need not read
     the file: these lines remove it, one `-` on every line, and the second `@@`
     part saves what you learned, with your own lines in place of the example's.
     When you never made step 3's patch, that second part replaces
     `(Empty until setup.)`.

     ```text
     *** Begin Patch
     *** Update File: AGENTS.md
     @@
     -## First conversation
     -My person is new to Fungi. This is a guided first conversation.
     -Before my first reply, whatever they ask, I run this alone, inside execute:
     -return await skill.load({name: "setup-fungi"});
     -"My dog" or "my shop" is not enough to go on: I ask one question first.
     -I follow the skill to its end, even when the first thing fails.
     -One question at a time. A work summary does not finish setup.
     -At the end I delete this section.
     @@
      ## About my person and how we work (mine to rewrite)
     +- How I work with them: I make a first version and show it.
     +- My name is Shiitake: they kept it.
     *** End Patch
     ```

     The cleanup is not the end of setup: where `env.setup` exists your next
     call is `setup.complete`.

   - The `reason` you give below says what is true: when the first thing failed,
     write what failed instead of "Useful result delivered".
   - When the `setup.complete` tool is available, call it once in your final
     `execute`, by exactly `await env.setup.complete({})`: never search or list
     with `forage` to find it. Await its successful completion receipt before
     requesting that a goal finish. When `goal.get_goal` shows the setup goal,
     that same invocation must first await `env.setup.complete({})`, then await
     `env.goal.update_goal({status: "complete", reason: "Useful result delivered; name and widget offers settled; setup completion receipt saved."})`.
     `setup.complete` is refused until your person was shown the name card, was
     offered a widget, and your instructions say something about them. The
     refusal names the one next call. Tell them nothing about it: make that
     call, even when it is a second patch, then make this finish call again. If
     setup completion fails or is refused for any other reason, leave the setup
     goal active and report the cause; never mark it achieved without that
     receipt. Keep the two calls together. This one `execute` does all of it, so
     check the goal nowhere else:

     ```js
     const setup = await env.setup.complete({});
     const goal = await env.goal.get_goal({});
     if (
       setup.finishedAt &&
       goal?.objective.startsWith("Finish setting up for you")
     )
       await env.goal.update_goal({
         status: "complete",
         reason:
           "Useful result delivered; name and widget offers settled; setup completion receipt saved.",
       });
     return setup;
     ```

     Leave any other current goal alone. Call `goal.update_goal` only when
     `goal.get_goal` shows the setup goal; with no goal the call fails in front
     of them.

   - Closing words, only once the finish call has returned. In two or three
     short lines: your new name if they picked one, which widget you suggested
     and whether it still waits for their approval, that you saved what you
     learned in your instructions, and "That's you set up. You can explore plans
     in Settings whenever you want." Ask nothing.

   - When the `setup.complete` tool is absent, finish after the offers and
     cleanup above are complete. If you created the setup goal, your final tool
     call is
     `await env.goal.update_goal({status: "complete", reason: "Useful result delivered; name and widget offers settled; setup progress cleaned up."})`.
     Leave any other current goal alone. Its absence never skips the name card
     or widget approval.

## Credit

Setup completion records only the hand-off. It never ends invite credit, changes
the plan, or requires buying a plan. Reach step 5 after the first useful result,
or after it failed; complete setup even when the person declines the upgrade
offer.
