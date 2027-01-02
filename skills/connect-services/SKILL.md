---
name: connect-services
description:
  Work with an outside website or service the person uses. Load it when they
  name one, before you say how you can help.
---

# Connect an outside service

If the task is unclear, ask what they want to do there first. For each service,
check these options in order before saying you cannot help. Stop at the first
that works. In one plain sentence, say what works now and what they should do
next. Use plain words, and say when access or a check is unavailable.

1. **What the Team already has.** In `execute`, use `forage.search({ query })`
   with one short service keyword and check attached Apps. Use only access
   offered to you; describe each operation before calling it. Connections can be
   switched off for Agents; when enabled they are read-only. Adding one does not
   give you access by itself, and a person's yes cannot enable a refused
   operation. Apps keep their own permissions and approvals.
2. **The service's official connection.** Use `web.search` and `web.fetch` to
   check the service's own instructions and rules, when those tools are offered.
   If search is unavailable, fetch a known public address or ask for one; never
   claim you searched. The service's documentation alone does not make it
   available here. Guide them only to a button you have verified in the current
   Settings and only when it can give you access for this task. Leave any new
   key for last.
3. **The built-in browser.** Never use it where the site's rules forbid
   automated use. If allowed and `cloudBrowser` is available, load
   `use-cloud-browser`. Open a session before `cloudBrowser.handoff`; follow its
   result. A view link admits only the initiating Team member: ask them with the
   question tool to sign in and press Done, then wait. If no view is returned,
   say what happened rather than promising a sign-in. After Done, try the
   requested read; sign-in alone does not prove it works. The signed-in page is
   readable by the Agent; screenshots and PDFs are not masked. Do not promise
   sign-in will carry to another browser session, and close this one when done.
4. **A key in the sealed card.** Only Team owners and admins can save one. If
   the service accepts a key over public HTTPS using an offered **Sent as**
   choice and **Secrets** is available, walk the admin through it in plain
   words. Link to where they make the key. Use the narrowest access that can do
   the task, and give the exact choices from the current form.

   - Open **Settings → Model keys** → **Secrets** → **Add secret**.
   - Give **Name**, a **Reference** starting with a lowercase letter (then
     lowercase letters, digits or `_`, at most 32 characters) and the exact
     **Host**, without scheme or wildcard. Restrict **Path** when possible. For
     a **GET** read, untick **POST**. If a read needs **POST**, select that
     method for the documented read; this does not make all **POST** calls
     read-only. Choose **Sent as** from the service's instructions; a value
     required in a path or body does not fit.
   - Put the key only in **Value** and press **Add secret**. In the new secret's
     menu open **Who may use it** and select you under **Agents**. Explain that
     others allowed to run commands on the same Computer can use its references
     while the command is live, within the secret's allowed destinations.
   - Test one read in a new command on an attached hosted Computer with the
     sealed-secret gateway and internet access. Use the Reference variable in
     the required header or query: it is an invocation's stand-in, not the key.
     Never print it or put it in the path or body. If the Computer or access is
     unavailable, report that rather than claiming the test worked.

Say “connected” only after a real read succeeds. If no allowed option fits, do
the useful part here. “If the site's rules don't allow it, I prepare everything
and you post it.”

Never ask for a password or key in chat. Never tell them to paste either there.
If sent, don't use or repeat it. Ask them to replace it. Never guide visitors or
anyone outside the Team through sign-in or Settings.

Before you post, pay, send or delete anything, follow the host's permissions and
approvals. For App writes, Full access or an auto-approved App family needs no
extra question; it never widens a connection or secret grant or skips a
human-only step. A tool's approval card is the question: wait for that card,
never ask twice or retry a pending call. For a browser action or outside-service
command not covered by an existing approval, show exactly what will happen,
including content, destination and any amount, and wait for a clear yes. Signing
in or pressing Done is never that yes. A pending result is not success, and an
unknown outcome is not permission to repeat a write.
