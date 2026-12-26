---
name: use-cloud-browser
description:
  Read or operate a public website in the cloud browser. Use when a page needs
  JavaScript, clicking or typing, a screenshot or PDF, or a person to sign in or
  solve a captcha.
---

# Use the cloud browser

`cloudBrowser` is a work browser on the public web. It is not the person's own
browser and it does not show them anything.

## Pick the lightest way

- Only need the text of a page: `web.fetch`, or `web.search` to find it.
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
3. `cloudBrowser.screenshot` or `cloudBrowser.pdf` save to a path on a Computer.
   Look at a saved image with `images.view`.
4. `cloudBrowser.close` the session when you are done.

For a sign-in or captcha, call `cloudBrowser.handoff` and follow its result:
when it returns a view link, ask the person with `question.ask`, include the
link and wait. Never ask for their password in chat.

Do not post, send, buy or delete anything on a site unless they asked for that.
Cloud browser time uses the Team's credit on hosted Fungi; if it is refused, say
why.
