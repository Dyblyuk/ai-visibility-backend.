# SendPulse native UI v6 — implemented

Date: 2026-12-01. Bot: TopMarketingsbot. New native flow: 6b0f029506269758a9048ed8.
Rollback flow: 6b0d7e7963744437a507da1a (preserved unchanged).

## Observed defect

The single Message block 66efafb7-3d26-4b41-8cd4-89e59bcc3e0a always emits three
callback rows, a fixed WebApp row, and a fixed stop row. Its dynamic labels cannot
remove rows. The Make relay edits that message after delivery; the owner observed
those placeholder buttons before the edit. Provider logs confirmed the subsequent
zero-button audit panel, so this is an initial-render problem, not a missing lock.

The current API and Make SendPulse app expose listing/running flows, not editing
their blocks. The verified public OpenAPI is:
https://sendpulse.com/swagger/telegram/?lang=en
The owner explicitly authorized the editor for this fix. The direct SendPulse
integration verified the bot, saved flow name and status. Its tool set has no
block-edit operation, so the isolated flow copy was built in the editor. Telegram's
SendPulse webhook, credentials and other product flows remain unchanged.

## Native layout

Replace the universal photo/three-button block with a router keyed on geoStep and
these dedicated native Message blocks. Add a string contact variable geo_step and
map the existing API response geoStep into it in the open API block. Choice/text
APIs route back through open before the filter. A saved provider export with no
private headers or recipient data is in `sendpulse-geo-v6.json`.
The existing API state machine, recipient guard, audit job and Make dispatcher stay.

| geoStep | Message | Native buttons | Free-text capture |
|---|---|---|---|
| basic | Existing report guide | Analysis / Discuss task | No |
| service | Select one service | Two detected services / Type another | Yes, service name |
| custom | Type one service name | None | Yes, service name |
| need | Choose task topic | GEO/SEO / Marketing performance / Other | Yes, task text |
| needfree | Describe task/question | None | Yes, task text |
| audit | Preparing analysis, actual progress | None | No continuation or other offer |
| offer | Explain audit/strategy discussion | Discuss audit and strategy | No |
| chatgpt | ChatGPT Ads image + value | Current service page / Evaluate for me | No |
| forecast | Google + Meta forecast | Open forecast calculator | No |
| request_ok | Request saved, manager next step | None | No |
| closed | Series stopped | None | No |

No “wait”, “wait for PDF” or other placeholder buttons. No fixed WebApp or stop rows
on the waiting or confirmation blocks. Preserve the existing system stop command.
The service selection API starts the scan; the waiting block does not continue to a
menu. Only a confirmed audit-PDF receipt allows the subsequent strategy card.

When fewer than two services are detected, the native route opens the text-input
card directly; there are no empty suggestion or wait buttons. The relay recognizes
new cards by the verified contact, exact flow/block and event time or a persisted
message id. It preserves the keyboard already rendered by v6, clears old GEO
buttons, and updates only the audit's progress caption. Audit/PDF pending rejects
every old action immediately. Outside an audit, the previous question remains
until the next native card exists.

## Implementation and acceptance

1. Save a rollback copy of the native flow; edit only the GEO UI and its router.
2. Keep API URLs, private headers, document delivery, CRM and all other flows.
3. Update the source-block recognition if the edited native flow generates new ids.
4. Test only the owner's contact: basic -> service -> custom text -> waiting -> PDF
   -> one strategy CTA. Verify the absence of placeholder rows from the first frame.
5. Verify discussion/other task, automatic presentation, forecast URL, stop, stale
   actions, no duplicate paid jobs, no duplicate CRM request and no marketing during
   analysis or after handoff. Keep the owner test excluded from CRM/conversions.
6. Runtime integrations and future sends continue through Make. The rollout
   selector is `GEO_NATIVE_FLOW_ID`; `SENDPULSE_FLOW_ID` controls fresh report links.
   Both must point to v6 after verification. The old flow remains a rollback.

## Observed owner acceptance, 2026-12-01

The owner used the real Telegram buttons: guide (2 actions) -> service (2 services
plus custom) -> Orthopedics/Traumatology -> waiting (0 actions) -> confirmed audit
PDF -> strategy card (1 action) -> request confirmation (0 actions). The actual
PDF sender returned a confirmed success at 17:55:02Z and the strategy card followed
at 17:55:04Z. The test contact stays excluded from CRM/conversion creation.
The 104-check suite passed before rollout. Follow-up regression checks cover
persisting successful old-keyboard cleanup after a caption failure, sharing cleanup
across the same recipient's sessions, and starting typing before history cleanup.
