# Roadmap: one workflow, labels as lenses

**Status, 13 November 2026:** steps 1 to 6 are built and live. Next is Part 2, other email providers (planned below). What's left of the first part is under "Later", plus the few items marked *later* in the steps.

_Written 12 November 2026 (fifth pass)._

## The idea in one line

**One workflow with one set of statuses. A card is a piece of work and can hold several email threads. A label is a lens on the workflow, not a place of its own. Clients and projects are just labels.**

## The words

| Word | Meaning |
|---|---|
| **Workflow** | The set of statuses a piece of work moves through. There is one main workflow. Replaces "workspace". |
| **Status** | One step in a workflow, shown as a column (To do, WIP, Waiting, Blocked, Done). |
| **Card** | One piece of work. Holds one or more email threads, or none, plus notes, tasks, links and a summary. |
| **Label** | A Gmail label. Says what a card is about. Used to filter and get around. |
| **Client, project** | Not things in the app. Each is just a label, and so just a view of the workflow. |

## Why the current model loses things

Today every label has its own statuses, and one email can sit in a different status under each of its labels. That mixes up two separate questions:

- **Where is this up to?** (new, doing, waiting, done)
- **What is this about?** (which client, which topic)

Statuses answer the first. Labels answer the second. Giving every label its own statuses means "where is this up to?" has a different answer depending on where you stand, and you have to visit every label to see your work.

The fix is to keep the two apart: **one answer to "where is this up to?", and labels only for "what is this about?"**

## How it works

### The workflow

- There is one main workflow. Its first column is your **Inbox**, live from Gmail. The rest are your statuses: To do, WIP, Waiting, Blocked, Done. You can rename, add and reorder them.
- **A card is in one status, full stop.** It is the same wherever you look at it from.

### Cards

A card is one piece of work (one stream), not one email. Real work does not stay in one thread: someone starts a fresh email to tidy up, other people write in separately, a decision is made and a new thread starts from it, and some of it happens off email altogether.

- A card starts as one email, with no extra effort: drag an email into a status and that is the card.
- **More threads can be added to a card.** Drop a new email onto an existing card, or choose "Add to a card" in the email panel. The card keeps its status, notes, tasks and links.
- Opening a card shows its threads newest first. Older or superseded threads stay attached but folded away.
- A reply on any of its threads counts as a reply on the card.
- **A summary sits at the top of the card**: where things stand and what was decided. When a long conversation is replaced by a fresh thread, the summary is what carries over.
- A card has a title you can change. It starts as the first email's subject.
- A card needs no email at all. Calls, meetings and things said in person go in as notes.
- Adding a thread to a card gives it the card's labels in Gmail, so Gmail stays in step.
- When a new email looks like it belongs to an existing card (same people, same label), the app offers that card first.

### Labels

- The label tree stays in the sidebar, exactly as now. It is still how you get around.
- Clicking a label shows **the same workflow, the same statuses, narrowed to that label's cards**. Click "Clients/JR" and you see what is in play for JR and where each thing is up to. A parent label includes its sub-labels.
- The first column in that view lists the label's other mail from Gmail, so you can pull an old email onto the workflow.
- Clicking a label never creates anything.
- Cards show their labels as coloured tags, so the unfiltered workflow is readable at a glance.

### Clients and projects

Neither is a thing in the app. **A client is a label and a project is a sub-label** (`Clients/JR/Lease renewal`), which is how the Gmail account is already organised. Nothing is ever done to a client or a project itself. They only filter what belongs to them, and they all use the same workflow.

The app knows nothing about "clients" or "projects". It only knows labels and sub-labels, so the same rules work for any label tree.

- **Any label** shows the workflow narrowed to its cards.
- **A label with sub-labels** shows **one row per sub-label**: statuses across the top, sub-labels down the side. Cards that carry only the parent label sit in a "General" row. So a client shows a row per project.
- **A new project** is a new sub-label, made from the sidebar or from a card.
- A **card** is one piece of work with one status. A job with parts that move separately (one waiting, one done, one not started) is several cards with the same label.
- Small steps inside one piece of work are **tasks** on the card, not more cards.
- Labels you are working in a lot can be **pinned** to the top of the sidebar. Unpin them when the work is over.

### What Gmail owns and what the app owns

- Gmail owns the mail and the labels. The app applies and removes labels in Gmail, as now.
- The app owns which status a card is in. Changing a label in Gmail does not move a card out of its status.

### What you would see

- **Sidebar:** Workflow, My tasks, then pinned labels (a few), then the label tree.
- **Every day:** open the workflow. Work down the Inbox column: drag to a status, or archive what needs nothing.
- **"What's happening with JR?":** click the label. Same statuses, only JR's cards.
- **Something grows:** more emails go onto the card. If it splits into parts that move separately, make a card for each part under one label and pin the label.
- **It ends:** the cards reach Done and you unpin the label.

## What changes in the code

Less than it sounds, because the label page and the workflow component stay.

- `prisma/schema.prisma`: `Placement` becomes unique per email (today it is unique per workspace and email). In step 2, a card can hold several Gmail threads: a new table lists the threads on each card, and the card gains a title and a summary. `Workspace` stays, but only for the main workflow (the Inbox one) and, until you fold them in, for old label workspaces that already have statuses. `Email` gains a saved copy of its label ids so filtering is instant, and so tickets with no email can carry labels too. `Placement` gains the date the card was put there.
- `src/lib/board.ts`: `ensureWorkspace` stops creating a workspace for every label opened.
- `src/app/(app)/l/[labelId]/page.tsx`: a label opens the main workflow with that label as the filter.
- `src/components/LabelBoard.tsx`: takes an optional label filter. The first column hides threads that are already in a status.
- `src/app/actions.ts`: `setEmailLabels` stops deleting placements when a label is removed.
- `src/components/EmailPanel.tsx`: "Workspaces" becomes "Labels". "Make this its own workspace" becomes "New label for this card".
- Kept as they are: statuses and status templates (called lanes in the code today), reopen on reply, tickets, notes, tasks, links, the activity log, themes.

## Steps

Each step is one pull request that leaves the app working and better than before.

### Step 0: protect the data (skipped)

Not needed: nothing was in live use, so step 1 simply clears the old label workspaces.

### Step 1: one workflow, labels as lenses (done)

This is the whole change of model in one go.

- A card can be in only one status.
- Labels with no statuses of their own stop being workspaces. Their empty workspace rows are deleted.
- Clicking such a label opens the main workflow filtered to it.
- All old label workspaces are cleared (nothing was in live use). Emails' notes, tasks and links are kept.
- The main workflow starts with To do, WIP, Waiting, Blocked and Done if it has no statuses. Waiting and Done reopen on a reply.
- Label ids are saved on each card and refreshed from Gmail in the background.
- The reopen-on-reply rule now has one status to act on, so a reply always brings a card back to the same place.

Done when: a card shows the same status from every label, and opening a label creates nothing.

### Step 2: a card holds a whole stream (done, except the two drag items marked *later*)

- Add a thread to an existing card: pick "Add to another card" in the email panel, which lists likely cards first (same label, same people). *Later:* drop an Inbox email onto a card.
- The card panel shows all its threads, newest open, the rest folded. Each has "Open in Gmail".
- *Later:* add several at once: tick emails in the Inbox column, then drop them on a card or make one new card from them.
- From inside a card, "Add an email" searches your mail for older threads that belong with it.
- Take a thread off a card again if it was added by mistake. It becomes its own card.
- A card title you can edit, and a summary at the top of the card.
- New replies, reopen on reply and unread marks work across all of a card's threads.
- Adding a thread applies the card's labels to it in Gmail.
- Each existing card carries over as a card with one thread. Nothing is lost.

Done when: a case that has moved across three email threads is one card with one status, one task list and one summary.

### Step 3: pinned labels and splitting cards (done, except the quick label picker)

- **Rows per sub-label:** a label with sub-labels shows one row for each, across the same statuses. Dragging a card to another row swaps its sub-label in Gmail.
- **Pick the label when a card is made:** dragging an email into a row gives it that sub-label, and emails picked up in a label's view already carry it. *Later:* a quick label picker on the unfiltered workflow.
- **Statuses flow down the labels** (2026-11-30, at the user's request): labels can customise the statuses they inherit. A card still has one status; one a label adds sits inside a status above it.
- **Recent** (added at the user's request): the first column switches between "To triage" and "Recent", which is labelled mail not yet in a status, newest first, with cards already in a status marked. A label's first column includes its sub-labels' emails.
- **Pin a label** to the top of the sidebar, with a count of its cards that are not finished.
- **New label for this card** in the card panel (a nested label, as now), for when one card turns into several.
- **Split a card:** "Split off" moves a thread off a card into its own card, in the same status, keeping its labels.

Done when: the top of the sidebar shows only the labels you are working in.

### Step 4: a faster inbox (done)

The point of this step is that the Inbox column can actually be emptied.

- **Archive** on each Inbox card (one click, and the `e` key), for mail that needs nothing. Number keys send the selected card to a status.
- **A status can be marked as finished** (Done). Cards that land there are archived in Gmail, and drop off the workflow after two weeks. They can still be found through their label and through search.
- **Age on cards:** "waiting 6 days". Cards that have sat too long in a waiting status are highlighted, so nothing rots quietly.
- **Counts** on each status and on the Inbox.

Done when: you can get the Inbox column to empty, and stale waiting cards are obvious.

### Step 5: phone (done)

- One status at a time, with tabs along the top and swipe between them.
- On a phone, every card has a "Move to…" menu, and Inbox cards an Archive button, so nothing needs press-and-drag. (Swipe gestures were dropped: they clash with swiping between statuses.)
- Pinned labels and the label tree in the slide-in menu, as now.

### Step 6: tidy the edges (done)

- The dashboard becomes **Today**: due tasks, new replies, stale waiting cards, recent activity. The per-workspace panel goes, because the workflow already shows it.
- README and demo data rewritten around the workflow, lenses and one pinned label with several cards.
- The word "workspace" removed from the app.

### Step 7: meetings from Google Calendar (done)

_Added 18 November 2026._

- A card's **Meetings** section: link an upcoming event from your Google Calendar (events with people from the card's emails listed first), or create a new one, optionally inviting people from the card.
- Linking puts "Meeting: …" at the top of the card's tasks with the event's time, so it's the next action on Today and in the calendar view.
- Opening the card checks Calendar: a moved meeting moves its task, a deleted one shows as cancelled.
- Needs the `calendar.events` permission. Accounts that signed in before this see "Connect it", which signs in again.

## Part 2: other email providers (planned, not started)

_Added 13 November 2026._

**Goal:** stop relying on Gmail. Any mailbox that speaks IMAP (iCloud, Fastmail, a work or custom-domain server, Outlook, and Gmail itself) feeds the same workflow, several accounts at once.

### What has to change, and why

- **Labels become the app's own.** IMAP has folders, not labels: an email sits in one folder. So labels move into the app's database, where an email can carry several, nested as now. For a Gmail account they can still be kept in step with Gmail's labels; for any other account they live only in the app.
- **The app keeps its own copy of the mail.** IMAP is too slow to ask on every page load, and the app can't hold a connection open to hear about new mail. A sync job checks each account every few minutes, saves new and changed messages to the database, and the board reads from there. That also gives fast search over everything.
- **The app builds the threads.** IMAP has no conversations, so replies are grouped using each email's reply headers (Message-ID, In-Reply-To, References), falling back to subject.
- **Each account signs in its own way.** iCloud, Fastmail and most others use an app password, stored encrypted. Outlook and Gmail need OAuth sign-in (Microsoft and Google no longer accept passwords).
- **Archive and Trash** become "move to that account's Archive / Trash folder", found from the folder flags the server reports.
- **Gmail-only extras go**, or work only for Gmail accounts: the Primary / Promotions tabs, and Gmail's search operators.

### Steps

Each step leaves the app working, Gmail included, before the next starts.

1. **A mail provider interface.** Everything the app asks of a mailbox (list, read a thread, archive, trash, search) goes through one interface. Gmail becomes the first implementation. No visible change.
2. **The app's own labels.** Labels, nesting and colours are stored in the app. Existing Gmail labels are imported, and Gmail stays in step both ways. The sidebar, lenses, rows and pins work from the app's labels.
3. **Accounts.** An Account table, so one person can connect several mailboxes. Credentials are encrypted with a key held in Vercel's environment variables, never in the database in plain text.
4. **The mail store and sync.** Messages and threads saved in Postgres, synced every few minutes by a scheduled job (only what changed since last time), with threading built from the headers. The board, Recent, search and Today read from the store.
5. **IMAP accounts.** "Add an account" in Settings, with presets for iCloud and Fastmail plus host, port and app password for anything else. Archive, trash, read/unread and "done" all work on IMAP.
6. **Outlook.** Microsoft OAuth sign-in for Outlook.com and Microsoft 365 over IMAP. Microsoft's own API is the alternative if IMAP proves unreliable there.
7. **One workflow, several accounts.** One Inbox across all accounts. Each card shows which account it's from, and each account is also a lens in the sidebar.

### Rough size

The biggest pieces of work so far. Steps 1 to 3 are a few days. Steps 4 and 5 are the bulk: a couple of weeks between them, because sync and threading have many edge cases. Steps 6 and 7 are a few days each.

### Decisions to confirm

| Decision | Default |
|---|---|
| Which providers first? | Whichever you use. iCloud and Fastmail are the easiest (app passwords). Outlook needs OAuth. |
| Labels for Gmail accounts: kept in step with Gmail, or app-only? | Kept in step, so Gmail's own apps still show them. |
| How often to check for new mail? | Every 5 minutes, plus straight away when a page opens. |
| How far back to sync on first connect? | 12 months (older mail is found through search, live). |
| Can the app send mail? | Drafts only, and only when you press Send (30 December 2026). Agents can't. |

## Part 3: matters (probably not needed: labels first)

_Written 23 December 2026. Grouping under a label is built; nothing else here is agreed. Come back to it once the board by next step has been in use for a while._

**The problem.** Some tickets become massive. They start as one piece of work, gather lots of messages under a client, and end up as the heading for other pieces of work. The name then misleads: a ticket named after one thing has several others under it, with only one next step and one "waiting on" between them. The example to test this against is **ticket #67**, the most complicated piece of work on the board.

**The right level.** This app is for long-running correspondence: who owes what, since when, and what to do next. It isn't for running complex projects, so no plans, dependencies, stages within stages or progress charts. The test for anything added here: does it help answer one of those three questions? If not, it belongs in a document. A big piece of work is understood from the sum of its tickets, so the app should make that sum easy to **read**, not add another thing to **manage**.

**Built, 23 December 2026: Group under a label.** From a card's ⋮ menu, or straight after splitting one, name a label and tick the cards that belong. The label is made under the client's, takes its place on those cards, and its board and Summary show the sum. Cards split off later get it too. Claude has the same as `group_cards`. So each connection has one job: **link** for another email about the same piece of work, a **label** for different pieces that belong together, **related** for a card that only bears on another. The shared background (who's who, decisions, things to watch) still sits on one of the cards.

**If that falls short, the smallest step** is a short brief on a label, shown at the top of its Summary. Only go further, to the full idea below, if that isn't enough either.

**The full idea.** Put a **matter** above the tickets. Nothing is turned into anything else: a ticket stays as it is and is added to a matter.

| Word | Meaning |
|---|---|
| **Label** | Who or what it's about, such as the client |
| **Matter** | The whole thing, usually long-running. Holds several tickets |
| **Ticket** | One piece of work, with its own emails, tasks and next step |

- **A matter holds** a name, brief, decisions, notes, files, key dates and the other side's reference. It has no emails: those stay on tickets.
- **A ticket is in one matter or none**, and there are no matters inside matters. Most tickets would never need one.
- **Splitting a ticket** in a matter keeps the pieces in it. Splitting one that isn't could offer to put both in a matter.

**Lanes move up a level.** Next step works out whose move a ticket is, so its lanes (Not started, Active, Waiting) repeat that by hand and are barely used now. A matter is different: its tickets say whose move it is, but not where the whole thing has got to. So a matter shows two things:

- **Its stage**, set by hand by moving it between lanes. First guess: Opening, Under way, Awaiting decision, Blocked, Closed. Closed says how it ended (finished, cancelled, dropped).
- **What's happening underneath**, worked out: how many tickets are to chase, with me or with them, and how long since anything moved.

Tickets would keep Done, which export and filing use, and the board could gain Columns by: Matter. Per-label lanes, lanes inside lanes and templates could then go.

This would change two earlier decisions: that a project is only a label, and that tickets have lanes.

**To notice in the meantime**

- When next step puts a ticket in the wrong column, and why.
- Any time the lists (Columns by: List) are still needed, and what for.
- Emails that cover several tickets at once, and how often.
- What the honest answer is to "where's that got to?" for a big piece of work. Those answers are probably the lanes.

**To discuss**

1. Did the sub-label do the job for #67? If not, what was missing: somewhere for the shared background, a stage, or something else?
2. If a matter is still wanted: what is the matter called, which tickets does it split into, and what stage is it at? If the only name that fits is the client's, the label already does the job and #67 only needs splitting.
3. Is "matter" the right word, or "case"? Matter doesn't look like "card" and can't be confused with the other side's own case.
4. Can a matter have tasks of its own, or do they always go on a ticket?
5. Where does an email about several tickets go: a general ticket in the matter, or shown on each?
6. Which lanes, and does anything in the present lists need a new home before they go?

**If it goes ahead, a likely order:** the matter's page and adding tickets to it; the matters board; Today, Calendar, Chase and Claude's tools; then retiring ticket lanes, last because it's the hardest to undo.

## Part 4: cases live in Margo (built, 29 December 2026)

Margo now keeps clients' cases, so the app no longer holds a second copy. **Margo holds the case**: background, the full position, decisions, risks, things to watch, incidents and dated events. **A card holds the correspondence**: emails and chats, who it's waiting on and when to chase, the user's own tasks (Today and Chase need them), and a line or two on where the conversation is.

- **A card links to its Margo cases**: several if need be, as one concern can be a case for each of two clients. It's an ordinary link whose address is a Margo case (`src/lib/margo.ts`), so merging, splitting and undo carry it. If Margo's addresses change, that file is the place to change.
- **On a linked card** the brief shows the case. Agents are held to 400 characters for where it's at.
- **Agents** are told to put case facts in Margo, and not to write notes for emails sent or checks that found nothing. `get_card` gives the newest five current notes, and the rest when asked.
- **Down to the essentials (every card, 29 December 2026):** decisions, things to watch, descriptions and the History section are gone, most having been added when Margo had no cases. Their text went into one note on each card (migration 0049; the old columns are kept, unused, as a backup). Documents and links are one list. An agent still sending the old fields is refused, not ignored.

**Still to do:** clear old notes from the cards that have a case, one card at a time, checking each is in Margo first.

## Later, only if needed

- **Its own statuses for one label**, if a job ever truly needs different steps. Left out on purpose: every project uses the same workflow today.
- **Start a new email or reply inside the app.** Drafts made in Gmail or by an agent can be checked, edited and sent from their card (30 December 2026, `src/lib/drafts.ts`); starting one is still done in Gmail, and so are attachments.
- **Work-in-progress limits** on statuses.
- **A saved Gmail search as a lens**, as well as labels (for example everything from one sender).

## Decisions to confirm

One choice has a default so work can start. It can be changed before its step.

| Decision | Default | Step |
|---|---|---|
| Does putting a card in a status archive it in Gmail? | Yes, any status (decided 18 Nov). Gmail's inbox means "not dealt with yet": a reply brings the card back to it, and opening the card in the app archives it again. | 4 |

## What was dropped from the first draft, and why

- **A separate "label view" list.** A label now shows the workflow itself, filtered. One screen to learn.
- **Boards with no label, merging boards, reordering and archiving boards.** Replaced by pinning a label.
- **Boards as a new thing in the database.** The existing workspace table does the job for the main workflow.
