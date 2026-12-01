# GEO value funnel

The current three-page basic report retains the knowledge responses, five-query matrix,
competitor quotes and three priorities. Added percentage, scenario count and response
coverage derive from the same validated results and add no AI requests.

The funnel state is shared by `/api/geo-funnel` (authenticated SendPulse API blocks)
and the private `/geo/:reportToken` Telegram in-app page. The bot creates the session;
a public report link alone cannot create an expanded scan. PDF delivery is bound to
one Telegram recipient. Repeated starts resume the same state.

## Journey

1. Basic PDF and evidence.
2. Select one service, or tap Other and type its name in the chat. Selection starts one durable scan immediately; no WebApp confirmation is required.
3. Three unbranded questions to ChatGPT, Claude, Gemini and Perplexity. The bot acknowledges the start, then edits one progress photo with completed-query counts and actual elapsed time. That photo becomes the final result automatically. The in-app page also shows an elapsed timer and progress bar.
4. Business goal, SEO status, implementation team.
5. Personalized three-step plan, with evidence and explicit verification limits.
6. Request a discussion with Vitalii or a GEO proposal; confirm the final request in the private in-app page. No automatic appointment.

`stop` pauses the current series and retains report access. Opening a stopped session
does not resume it. No legacy subscriber broadcast is part of this change.

## Configuration

- `GEO_FUNNEL_ENABLED=true`: enable only after the new SendPulse copy is tested.
- `GEO_TEST_TELEGRAM_IDS`: owner test contacts, excluded from CRM and ad conversions.
- `GEO_MAX_AUDITS_PER_DAY=10`: global paid-scan cap, one audit per original report.
- `GEO_CRM_CONTEXT_WEBHOOK`, `GEO_CRM_CONTEXT_SECRET`: authenticated Make endpoint.
- Optional `OTTERLY_API_KEY`, `OTTERLY_WORKSPACE_ID`: read existing monitoring.

Each expanded scan uses at most one query-planning call, 12 provider responses and
three evidence-extraction calls. The worker never retries an interrupted paid scan
silently. Missing responses are excluded from the recommendation denominator and
remain visible as coverage gaps. Claude's search mode remains explicit in evidence.

The optional Otterly adapter reads matching existing domain/service monitoring for
seven calendar days. It never creates prompts, recurring subscriptions or audits.
Its mentions/citations remain separate from validated recommendation scores. Missing
keys or monitoring are labeled; no result is fabricated. The connected ChatGPT
plugin does not supply the backend's server API key.

## CRM

The existing initial lead intake and owner assignment are preserved. Context after
service selection and plan completion, and explicit consultation/proposal requests,
are stored in a durable outbox. Make looks up an exact phone match and adds a note to
that existing card. It never creates a new card. Confirmed JSON `{ok:true,crm_id}` is
required before marking delivered. An initial CRM card that has not appeared yet is looked up again at one-minute intervals, at most five attempts, without creating another lead. Ambiguous mutation failures become `needs_review` rather
than duplicate comments. Requests remain durable for reconciliation.

## Release / rollback

Keep the original SendPulse flow `6b0954b61d2fcbf006071e57` as rollback.
New copy: `6b0d7e7963744437a507da1a`. Switch `SENDPULSE_FLOW_ID` only after an
end-to-end test on the owner's contact. Never replace Telegram's SendPulse webhook.
Disable `GEO_FUNNEL_ENABLED` and restore the old flow ID to stop new entries;
stored reports and the additive database tables remain intact.

Validation: `npm test`, including real Express HTTP handlers against PGlite,
authenticated recipient checks, stale revisions, restart persistence, paid-scan
idempotency, local geography, stop behavior, escaped content, cross-origin writes,
and ambiguous CRM delivery. Progress notifications use the existing Telegram bot token and preserve the SendPulse webhook. They stop on opt-out, edit a persisted message ID across restarts, and never repeat an ambiguous initial send. No Make polling is added.

# GEO v4 — Make-only conversation (2026-12-01)

## Service audit: locked panel and PDF (2026-12-01 update)

Make scenario 10266738 has three delivery branches: normal SendPulse cards, panel edits, and service PDFs. `GEO_PANEL_SYNC_ENABLED` enables removal of the previous inline keyboards and a waiting message with no buttons. The same photo is updated about every 30 seconds. Make calls a one-use backend relay; the existing Telegram token stays on the server and its bot identity must be `TopMarketingsbot` before any edit. No Telegram webhook or SendPulse editor is changed. Late or repeated clicks stay inert on the server while the audit or PDF delivery is pending.

`GEO_AUDIT_PDF_ENABLED` delivers the completed audit from `/geo/:token/audit.pdf`. The three-page service PDF is cached in `geo_funnel_jobs.pdf`, separately from the basic PDF. It covers three queries, four AI systems, recommendation counts, coverage, competitors and priorities. Brand knowledge is explicitly not re-assessed. A Make-triggered sendDocument must return a Telegram message id before the state advances to the review offer. Ambiguous sends require review and are not replayed automatically.

Forecast and ChatGPT Ads cards explain their concrete use and show named actions. The forecast button opens the calculator directly through a private material link; that click suspends GEO marketing. ChatGPT Ads links to the approved pilot document. These links cannot open another offer during an active GEO audit. Site/contact prefill into the calculator remains separate work.

The older native-flow limitations below describe the pre-update fallback when these switches are off.

`GEO_FUNNEL_VERSION=4` selects the updated conversation for new report sessions. Existing sessions keep their previous state and are not enrolled in a historical broadcast. `GEO_V4_TEST_CHAT_IDS` enables the protected `ownerTestReset` request for explicitly allow-listed QA recipients only. Tests do not write to CRM.

The existing SendPulse flow `6b0d7e7963744437a507da1a` remains the native entry. Its three dynamic buttons page longer menus, so all business needs remain available. The basic PDF and recipient guard stay unchanged. New conversations start with a short report guide; custom service input launches one durable audit. During the audit every transition is ignored, including the native stop button. The completed audit leads directly to the GEO review/proposal; the old SEO/team questionnaire and browser confirmation are not used in v4.

Manual choices advance immediately. Silence creates one reminder at +3 minutes and a different unseen offer at +10 minutes: forecast, ChatGPT Ads, practical checklist, then services by need. `geo_dispatch` persists the event and revision. The backend wakes Make only for an actual event; Make does not poll or sleep. Make checks the SendPulse subscription/pause, asks the backend to claim the still-current event, then starts the existing flow at its open-state API block. Claims are single-use. Ambiguous sends are not automatically replayed. All proactive marketing stops after 10 messages, 120 minutes, the same calendar day or 21:00 Kyiv. No next-day catch-up is queued. Manager requests, opt-out and actual audit processing suppress marketing.

Make scenario: `10266738`. Set `GEO_DISPATCH_WEBHOOK` privately in Render. Owner QA: `10266840`. Keep the SendPulse HTTP credential in Make; no SendPulse tokens or personal contacts belong in Git.

Known native-flow limits without the SendPulse editor: its fixed WebApp/stop rows cannot be hidden through the public API; audit clicks are inert rather than visually disabled. The Make Telegram connection currently belongs to the separate Sales bot, so it must not be used to edit this bot's messages. The calculator opens the working Forecast URL and suspends GEO marketing; cross-product prefill/history and automated resume after a Forecast result require a separate authenticated handoff and are not claimed as implemented here. Generic callback buttons in old SendPulse messages use the contact's current revision, so users should continue from the latest card.

Rollback: set `GEO_FUNNEL_VERSION=1` for new entries and unset `GEO_DISPATCH_WEBHOOK` to stop the new dispatcher. Existing reports, paid audit jobs, CRM records and source conversion attribution remain stored.

