---
name: publish-pages
description:
  Put a page or website online from a Computer, or change who can open it.
  Answers "Was that an app or a page?" and how a Page or Site differs from an
  App. Use when someone asks for a live link, a website, something to share, or
  who can see what you made.
---

# Publish pages

When someone asks what you made, say which of the two it is and who can open it,
from the result you got back.

## Page or App

|              | Page (a Site)                             | App                                                 |
| ------------ | ----------------------------------------- | --------------------------------------------------- |
| What it is   | A built static folder, or one Worker      | A tool people open in a browser and Agents can call |
| Where it is  | Its own web address                       | In the Team                                         |
| Who opens it | The Team, anyone with a link, or everyone | People signed in to the Team                        |
| Team access  | None: no Team sign-in or Team data        | Only the permissions it asked for and was granted   |
| Saved data   | None on the server                        | Its backend can keep its own                        |
| You make it  | `sites`                                   | `gitTeam`: load the `build-team-apps` skill         |

"Page" and "Site" are the same thing. The Pages App lists them.

An App can also have a public address. Anyone can then open its screens, but its
saved data and backend stay with the Team, so a visitor gets the screens alone.
A person creates that address on **App releases**. With permission you can move
an existing one to another Release with `publishReleases.select`. For a public
page that also answers visitors from a server, publish a Site with a Worker.

## What a page cannot do

- Load anything from other websites: scripts, styles, fonts, images or data. Put
  every file it needs in the folder.
- Make outgoing requests from its Worker.

So no live prices, charts from another service or wallet buttons. Say that
before building, and offer what works: a static page, or a plain link out.

## Publish

1. Build on an attached Computer. Publish only the built folder, which holds
   `index.html`, or one bundled JavaScript Worker with a default `fetch`
   handler. Use relative asset URLs.
2. Inside `execute`, run `await forage.describe({ path: "sites.publish" })` and
   follow its inputs.
3. `approval_pending` means a Team owner has a card to answer. End your turn;
   nothing is live yet, and the result arrives as a message.
4. A refusal names its cause, such as a dotfile, a secret or a file type a Site
   does not serve. Fix that and publish again.
5. Give the address the result returned, and say who can open it. Never make up
   an address.

Publishing the same name again adds a new version: visitors see it at once, at
the same address, with the same people able to open it.

A Worker Site answers visitors only while the Team has a plan or credit. It
cannot redirect them: return the page itself or link to it.

## Who can open it

- **Only your Team** (`private`): the default for a new Site.
- **Unlisted** (`unlisted`): anyone with the share link. Treat the link like a
  password.
- **Public** (`public`): anyone with the address.

Asked to put it online or make it public, make it public and say so. Asked only
for a link to share, make it unlisted. Otherwise leave visibility out.

The Pages App also offers **Only me** to the person who asked for a page.
`sites` cannot set that; tell them to choose it there.

## Look after a page

`sites` also lists, reads, changes who can open, replaces an unlisted link and
deletes. Describe the operation before calling it. Deleting is for good: the
name and address cannot be used again, so do it only when asked to delete.
