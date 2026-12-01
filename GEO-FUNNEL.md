# GEO conversation v5 — short funnel, 2026-12-01

Native UI v6 uses SendPulse flow `6b0f029506269758a9048ed8`, with separate
0/1/2/3-button cards and no delayed keyboard replacement. See
`GEO-NATIVE-UI-REPLACEMENT.md` and the sanitized saved-provider contract
`sendpulse-geo-v6.json`. The business state remains conversation v5.

The basic three-page PDF is unchanged: brand knowledge, recommendation matrix,
competitors and priorities remain. Recommendation rate is a sample proportion,
not population brand awareness. Missing provider responses remain coverage gaps.

## Current journey

| Event | Visible next action | Timing |
|---|---|---|
| Basic PDF delivered | One guide card: service analysis / discuss task | Immediately |
| Discuss task | GEO/SEO / marketing performance / other | Immediately |
| Topic selected | Existing CRM card receives the topic; manager confirmation | Immediately, no extra questionnaire |
| Other topic | One free-text answer then manager confirmation | Immediately |
| Service analysis | Two detected directions + custom service | Immediately |
| Selected or typed service | No buttons; real progress and typing | About 2–3 minutes, depends on AI responses |
| Completed audit | PDF file, then one audit/strategy CTA | Only after Telegram confirms the file |
| No action on an offer for 10 minutes | Direct ChatGPT Ads offer | Relative to the current step |
| Still no action for another 10 minutes | Direct forecast/calculator URL | Then the GEO series ends |
| Started question left unanswered | One contextual reminder | +5 minutes, at most one per conversation |

The four reminder variants cover service selection, custom service, task selection
and custom task. Each explains why answering is useful. They are alternatives,
not four messages sent to the same person. There are three commercial next steps:
audit/strategy, ChatGPT Ads evaluation, forecast. There is no services catalogue,
"other opportunities" submenu, checklist, day-later follow-up or forced survey.

Manager handoff, stop/unsubscribe, provider pause and active analysis suppress
marketing. At most three automatic messages (one contextual reminder and two
alternative offers) in 120 minutes on the same Kyiv calendar day, before 21:00.
After a delayed wake-up only the next relevant message is eligible, never a burst.
The intervals are a starting hypothesis, not an experimentally established optimum.

Opening the forecast URL pauses GEO marketing. The existing forecast page and its
PDF-to-the-same-bot delivery are reused; no extra GEO resume or cross-product
prefill is claimed. Opening the ChatGPT pilot restarts the quiet interval so that
reading the material is not treated as continued silence. Ads availability is
checked for the business and geography; no guaranteed results are promised.

## Implementation

`GEO_FUNNEL_VERSION=4` remains the storage/transport selector. New sessions have
`flowVersion:5`; `geo-short.js` owns their state, copy and timing. Existing unstopped
v4 sessions switch on their next non-status interaction; stale legacy choices only
show the new start. Stopped/manager sessions do not resume. Existing audits finish
before migration. No old subscribers are enrolled in a new historical broadcast.

Make scenario `10266738` is the event-driven dispatcher with three branches:
SendPulse card, panel edit, audit PDF. The backend schedules real events; Make has
no empty polling or Sleep modules. `short:offer` / `short:reminder` event identities
cannot be blocked by obsolete events at the same revision. Claim revalidates the
current step, elapsed time, recipient token and subscription immediately before send.

The existing native SendPulse flow `6b0d7e7963744437a507da1a` supplies callbacks and
free text. A Make-authorized one-use server relay replaces its keyboard with the
current 0/1/2/3 actions and clears earlier cards. No SendPulse editor or Telegram
webhook change is used. The native fixed layout can briefly appear before the
relay edit (normally a few seconds); the server ignores all audit actions from the
moment the audit begins. This is not an atomic native SendPulse layout change.

An edited waiting card is recognized by its persisted Telegram message id even
after its WebApp button is removed. Progress updates about every 30 seconds reuse
that card. Each Make-authorized progress event starts/refreshes a bounded server
heartbeat: Telegram typing every four seconds, stopping when the audit/PDF state
or revision changes. The bot identity is verified as `TopMarketingsbot` first.
No four-second Make runs or second Telegram connection are added.

## PDF and lead integrity

One durable paid audit per original report, global daily budget and no automatic
replay of interrupted AI requests. Audit PDF is cached separately from the basic
PDF in `geo_funnel_jobs.pdf`. A successful Telegram `sendDocument` message id is
required before the strategy card. Ambiguous file sends become `needs_review` and
are not automatically replayed. Failed audits explicitly retain the basic report;
they never claim that a new PDF exists.

A manager request writes one durable consultation outbox entry with site, phone,
topic, goal and selected service. Existing Make CRM integration updates the initial
Keepin card rather than making a second lead. Meetings require time coordination.
Owner QA uses the allow-listed chat and `isTest`, excluding CRM and conversions.

## Validation and rollout

Run `node --test --test-concurrency=2 test/*.test.js`. Coverage includes both task
branches, custom service, paid-scan deduplication, stale messages, paused/opt-out
recipients, three-message timing cap, ordered Ads/forecast offers, PDF receipt,
keyboard cleanup and typing stop. Owner QA scenario `10266840` remains inactive
outside tests. Never publish credentials or recipient bearer tokens in this repo.

Rollback: revert the v5 commit while preserving the database and cached reports;
remove `GEO_DISPATCH_WEBHOOK` to halt proactive events if necessary. Do not replay
ambiguous delivery attempts or restore historical subscriber broadcasts.

## Research used for the initial design

- Jakob Nielsen, **Progressive Disclosure** (NN/g): show the few important choices
  first and expose specialized actions on request.
  https://www.nngroup.com/articles/progressive-disclosure/
- Stanford Behavior Design Lab, **Fogg Behavior Model**: motivation, ability and a
  prompt must come together. Increasing prompt volume alone is not the model.
  https://behaviordesign.stanford.edu/resources/fogg-behavior-model
- Intercom, **User onboarding strategies that work — and mistakes to avoid**:
  contextual follow-up should depend on actions/inaction, not just elapsed signup
  time. These are product onboarding lessons, not a Telegram ten-minute experiment.
  https://www.intercom.com/blog/strategies-for-onboarding-new-users
- SendPulse, **Use chatbot builder elements**: response capture, pause, typing,
  filters and flow controls. This documents mechanics, not optimal conversion timing.
  https://sendpulse.com/knowledge-base/chatbot/flow-elements
- SendPulse Ukraine, **From Telegram Club to Scaled Business** (public case webinar):
  relevant implementation material on Telegram automation and segmentation. Its
  reported club revenue is not a qualified-lead benchmark for an agency funnel.
  https://www.youtube.com/watch?v=Mu85n9pQz1A

Assess success by qualified manager requests and held meetings per 100 delivered
reports. Supporting metrics: task/service completion, confirmed deep PDF delivery,
Ads requests, forecast opens, unsubscribe/block rate. The current state/dispatch
records support implementation QA; joined CRM meeting reporting is separate work.

## 2026-12-01 follow-up: visible native keyboard limitation

The owner observed the fixed placeholder rows before Make corrected the keyboard.
The native UI still requires the dedicated-block replacement described in
`GEO-NATIVE-UI-REPLACEMENT.md`; it must not be described as an atomic completed fix.
The prior question is now left visible while a non-audit next card is missing.
An active audit still clears old actions immediately and rejects late clicks.

ChatGPT Ads uses a new prominent knot-logo card, the current public service page,
and one automatic copy of the existing agency/pilot presentation. Claim-before-send
protects against repeated PDFs after an ambiguous acknowledgement. Forecast copy
covers Google Ads, Meta Ads/Facebook/Instagram or both and opens the canonical
`services.topmarketing.com.ua/kpi-calculator/` URL. Public material metadata is in
`GEO-CONTENT-MANIFEST.json`; the original presentation is unchanged.
