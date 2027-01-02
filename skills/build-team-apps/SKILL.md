---
name: build-team-apps
description:
  Make or change a Team App or the desktop. Use when someone asks how to build
  an App, change how an App looks or works, customize Tourtois, the dashboard or
  the launcher, or get back to the default desktop.
---

# Build Team Apps

An App is a tool the Team opens in a browser and Agents can call. If a page with
its own link would do, load the `publish-pages` skill instead.

## Pick the smallest change

- **Their own desktop**: no code. Under **Layout**, **Edit launcher** pins,
  shows or hides Apps, and **Tiled** or **Floating** arranges windows. Hiding an
  App leaves it installed.
- **Change an App, or make a new one**: fork an App with `gitTeam`.
- **The desktop for everyone**: fork Tourtois, only when the owner asks to
  customize their desktop.
- **A project of their own**: push it to a project in the Team's Bonsai. Then
  make it an App, as below.

## Forks and projects

A `gitTeam` fork is already an App, and its repository is named after its App ID
(`app_…`). Never call `BONSAI.apps.register` for it: publish it, run it, then
accept it, as below.

A Bonsai project becomes an App only with the Team owner's say. You may call
`BONSAI.apps.register`: the owner gets an approval card. Approving it only
registers the project. The owner still builds and installs it, from step 2. If
the call is refused, do not retry. The owner can do all of it themselves:

1. In **Bonsai**, open the project, then **More**, **Repository settings**.
2. Choose **Make this an App**, then **Build and install**. That opens **App
   releases** with the project chosen.
3. Choose a **Build Computer**, then **Build current revision**.
4. Under **Install "…"?**, read what it may do and choose **Install**.

Give these steps, never only "ask a Team owner". If the person you are talking
with is the owner, say "you can do this in **Bonsai** → **More** → **Repository
settings**" and the steps that follow.

## Fork, build and accept

Discover and describe the `gitTeam` operations before using them: inside
`execute`, `forage.describe({ path: "gitTeam.fork" })` shows the inputs of one.
List templates and choose the smallest App that fits the request. Tourtois is
the desktop shell: a counter or ordinary App must not inherit the `shell` role
or `team.shell` capability. Inspect the chosen template and keep only the
capabilities the new App needs.

Fork once and keep its returned App and repository identities. An
`approval_pending` result means stop this turn and wait for the owner's answer;
it does not mean the fork or publication succeeded. A one-time fork approval
creates that fork, without granting standing Publish Apps permission.

Clone by App ID to ask for source access. If that asks for approval, wait for
the opened result, then clone its returned repository by name. That source grant
covers listing, reading and pushing this fork. If granting it would broaden
access to another repository, ask the owner to review Team Git in Settings; do
not create more forks or claim access was revoked.

Edit and build on the attached Computer using the template's maintained build
command. Commit and push source, upload each built object, then publish the
candidate using its pushed source revision. A published Release is not an
installed App: run it privately, inspect its UI or methods, then accept it for
the Team. Run, method calls and acceptance may ask the owner for their own
captured approval. Keep the returned installation and authority version for
updates. `update_waiting` means the update asks for more access: the current
version keeps running until the owner answers in the App's permissions.

A public address is a separate owner decision. See the `publish-pages` skill.

An App's backend cannot make its own outgoing requests. It reaches things only
through the permissions it was granted, so say that before promising data from
another website.

## The desktop

A shell has the Team's full access from the signed-in browser, so only the owner
chooses one, and only one they trust. `gitTeam.setDashboard` shows an App as the
Team desktop. `gitTeam.resetDashboard` returns to Tourtois and keeps the fork
and its source. It does not undo a Release the Team accepted for Tourtois
itself; that is restored in the App's settings.

Restoring an earlier Release does not undo changes to the App's saved data.
