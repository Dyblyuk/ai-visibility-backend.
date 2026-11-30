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
