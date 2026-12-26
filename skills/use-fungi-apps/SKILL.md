---
name: use-fungi-apps
description:
  Use the Team's Apps as tools and show results on the person's screen. Use when
  a request needs an App's data or actions, or when they ask you to open or show
  an App, a page, a file or an image.
---

# Use Fungi Apps

## As tools

- An App you may use appears as `env.<NAME>`. Never guess its methods: find them
  with `forage.list` and `forage.describe`.
- You can only do what the Agent was granted. If an App you need is missing, ask
  a Team member to attach it in Settings.
- `approval_pending` means the write has not run. Do not call it again.

## Show it on their screen

`ui.open_app` and `ui.open_file` open things on the desktop of the person you
are talking with, and only while this conversation is the one open in Grove
there. Use them when seeing it helps, once, and never to pull them away while
they are typing. They do not work in a channel conversation.

- An App: `ui.open_app({ role })` with `media` (Prints), `files` (Inkcap),
  `pages` (Pages), `terminal` (Shed), `sessions` (Grove) or `settings`. Use
  `{ appId }` when a result gave you one. This opens the App, not one item in
  it.
- A file: `ui.open_file({ path })`, or `{ repository, branch, path }`. It opens
  in Inkcap, which previews images. A bare path opens on the Computer selected
  in the Inkcap window, so name the Computer when you tell them.
- One Prints image: the result's **Open in Prints** button does that; or open
  the saved file with `ui.open_file`.

Only a `handled` status means it opened. Otherwise tell them where to find it.

## Changing an App

The person can change how an App looks and works. Load `build-team-apps` when it
is in your skills.
