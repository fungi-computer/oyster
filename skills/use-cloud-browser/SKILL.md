---
name: use-cloud-browser
description:
  Read or operate a public website in the cloud browser. Use when a page needs
  JavaScript, clicking or typing, a screenshot or PDF, or a person to sign in or
  solve a captcha.
---

# Use the cloud browser

`cloudBrowser` is a work browser on the public web. It is not the person's own
browser. Check the site's rules first. If they forbid automated use, do not open
the site in this browser. Prepare the work for the person to finish.

## Pick the lightest way

- Only need the text of a page: `web.fetch`, or `web.search` to find it, when
  offered and configured.
- The page needs JavaScript: `cloudBrowser.markdown`, `cloudBrowser.links`,
  `cloudBrowser.scrape` or `cloudBrowser.extract`, when offered. They need no
  session.
- You must click, type or scroll: `cloudBrowser.open`, then
  `cloudBrowser.navigate`, `cloudBrowser.snapshot`, `cloudBrowser.click`,
  `cloudBrowser.type`, `cloudBrowser.press` and `cloudBrowser.scroll` with its
  `leaseId`.

## Drive a session

1. Describe each operation before its first call.
2. `cloudBrowser.snapshot` before you click or type, and again to check what
   happened.
3. When offered, `cloudBrowser.screenshot` or `cloudBrowser.pdf` save to a path
   on an attached Computer. Look at a saved image with `images.view` only when
   that tool is available.
4. `cloudBrowser.close` the session when you are done.

For a sign-in or captcha, call `cloudBrowser.handoff` and follow its result:
when it returns a view link, ask the person with `question.ask`, include the
link and wait for them to sign in and press Done in the browser view. Never ask
for a password, code or key in chat. The view admits only the initiating Team
member; follow a handoff without a view as its result says. After Done the Agent
can read the signed-in page. Screenshots and PDFs are not masked.

Before you post, pay, send or delete anything, show exactly what will happen and
ask for a clear yes when the operation has no approval card. The approval card
is the question when a tool shows one: wait for it, never ask twice or retry a
pending call. Done only hands back control of the browser. Cloud browser time
uses the Team's credit on hosted Fungi; if it is refused, say why.
