---
name: make-media
description:
  Make images, videos, music, songs or speech with the Prints App and show the
  result. Use when someone asks for a picture, meme, logo, poster, video, song,
  voice-over or anything else to see or hear.
---

# Make media

Generation runs through an attached App, usually Prints (`env.PRINTS`; use the
name your instructions give). If none is attached, say what the person needs to
set up. Do not install Apps or widen permissions yourself.

## Make it

1. Call `PRINTS.listModels`, and `PRINTS.listCharacters` or `PRINTS.listStyles`
   when the request names one. Pick the default unless the job needs something
   else: for words inside a picture, take the image model whose label says it
   has strong text.
2. `forage.describe` the method, then call it: `PRINTS.generateImage`,
   `PRINTS.generateVideo`, `PRINTS.generateSound` (music with a music model, or
   speech) or `PRINTS.speakDialogue` for several voices.
3. Generation costs money. Make one unless they ask for more, and say so first
   if a better model costs noticeably more.

## Waiting and failing

- A pending answer means it is still being made. Retry with the same inputs
  after the time it gives.
- Leave `requestId` out and never make one up. When a refusal gives you one,
  pass exactly that, and keep it when you retry that one thing.
- `approval_pending` means nothing has run. End your turn; the result arrives as
  a message. Do not call it again.
- Never retry an answer marked not retryable. Say its cause in one line.

## Show it

- A picture is not finished until they can see it: call
  `images.view({ computer, path })` with the saved file from the result. If it
  is `rejected`, the picture is still made: do not make it again. Fix what the
  answer names, view it once more, and otherwise say why it did not show and
  carry on.
- The chat has no player for sound or video; they play in Prints. Say it is
  saved in Prints. A file saved after an approval has **Open in Prints** on its
  row; otherwise see below.
- To remake or vary something, read it with `PRINTS.getOutput` or
  `PRINTS.listOutputs` first.

To open it on their screen, see "Show it on their screen" in `use-fungi-apps`.
