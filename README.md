# Job tracker

A private list of every job application: the posting link, the details, which CV went out,
and whether they came back. One page, no build step, no framework, no tracking.

Store: Supabase (Postgres + Auth). Host: GitHub Pages.

- **Live site:** https://amirahussein156-coder.github.io/job-tracker-site/
- **Files:** `index.html` · `styles.css` · `app.js` · `config.js` · `supabase/schema.sql`

If `config.js` is ever emptied again the site shows a **"Not connected yet"** card rather
than pretending to save.

---

## Setup, in five steps

1. **Create the project.** <https://supabase.com/dashboard> → *New project*. Any region near
   you, free plan is enough. Wait for it to finish provisioning.

2. **Create the table.** Open **SQL Editor** → *New query*, paste all of
   `supabase/schema.sql`, press **Run**. It creates the `applications` table, the status
   type, the `updated_at` trigger and the Row Level Security policy.

3. **Copy the two values.** **Project Settings → API**:
   - **Project URL** → looks like `https://abcdefghijklmnop.supabase.co`
   - **anon public** key → the long string starting `eyJ…`

4. **Paste them into `config.js`** (the only file with config in it):

   ```js
   window.JOB_TRACKER_CONFIG = {
     SUPABASE_URL: "https://abcdefghijklmnop.supabase.co",
     SUPABASE_ANON_KEY: "eyJhbGciOi…"
   };
   ```

   Commit. GitHub Pages redeploys on its own within about a minute.

5. **Allow the site as a sign-in destination.** In Supabase: **Authentication → URL
   Configuration**
   - **Site URL:** `https://amirahussein156-coder.github.io/job-tracker-site/`
   - **Redirect URLs:** add the same address.

   Without this the email link sends you to `localhost:3000` and the sign-in fails.

Reload the site: the setup card is replaced by the email sign-in.

## Signing in

Type your email, press *Send sign-in link*, open the link in the same browser. First use
creates the account; after that the same email gets you back in. No password is stored
anywhere.

Only the signed-in account can read or write the rows: the policy in `schema.sql` compares
each row's `user_id` to `auth.uid()`. The anon key in `config.js` is public by design — it
identifies the project, it does not grant access. Never put the `service_role` key in this
repo; it bypasses every policy.

## The three applications from 27 Dec

Smart Return, ThinqHub and iVoiceUp are already in the table — they were inserted straight
into the Supabase project, not from a file in this repo, so no company names live here.

## Using it

- **Add application** — company and role are required, everything else is optional.
- **Edit in place** — click any cell and type. It saves when you leave the field; a green
  edge means it landed, a red one means it did not and the old value is back.
- **Status** — the dropdown in each row: Applied, Replied, Interview, Rejected, No answer.
- **Sort** — newest first, oldest first, by status, by company.
- **Filter** — search across company, role, notes, CV and reference; the second box narrows
  to one status.
- **Delete** — the ✕ at the end of a row, with a confirmation.

## If something does not work

| What you see | What it means |
| --- | --- |
| "Not connected yet" card | `config.js` is still empty, or the edit has not redeployed yet. |
| "Could not send the link" | Wrong URL/key, or the email is rate-limited. |
| No email arrives | Supabase's built-in sender is rate-limited (a few messages an hour) and can be filtered as spam. Check spam, wait an hour, or add your own SMTP under **Authentication → Emails**. |
| Link opens `localhost:3000` | Step 5 is missing: set **Site URL** in *Authentication → URL Configuration*. |
| "relation public.applications does not exist" | Step 2 has not run. |
| Rows save but vanish on reload | Signed in as a different user than the rows belong to — the policy hides them. |
| Everything empty right after sign-in | The account is new. Add a row. |

## Notes

- The app talks to your project over plain `fetch` — no Supabase library, no CDN, so there
  is no third-party request on the page at all.
- `updated_at` is maintained by the database trigger, not by the browser.
- `<meta name="robots" content="noindex">` keeps the page out of search engines; the data
  itself is behind the sign-in regardless.

## A note on this repository being public

GitHub Pages needs a public repository on the free plan, so this repo is public. Nothing
personal is in it: no company names, no applications, no notes. The only key here is the
Supabase **anon** key, which is designed to be public — Row Level Security means it can read
nothing without a signed-in user.
