# Concrete SendPulse UI replacement — ready for owner review

Date: 2026-12-01. Bot: TopMarketingsbot. Native flow: 6b0d7e7963744437a507da1a.

## Observed defect

The single Message block 66efafb7-3d26-4b41-8cd4-89e59bcc3e0a always emits three
callback rows, a fixed WebApp row, and a fixed stop row. Its dynamic labels cannot
remove rows. The Make relay edits that message after delivery; the owner observed
those placeholder buttons before the edit. Provider logs confirmed the subsequent
zero-button audit panel, so this is an initial-render problem, not a missing lock.

The current API and Make SendPulse app expose listing/running flows, not editing
their blocks. The verified public OpenAPI is:
https://sendpulse.com/swagger/telegram/?lang=en
The owner previously restricted changes to Make and excluded the SendPulse editor.
That restriction must be changed explicitly before implementing this native layout.
Do not replace Telegram's SendPulse webhook or move other product flows.

## Exact replacement to implement after authorization

Replace the universal photo/three-button block with a router keyed on geoStep and
these dedicated native Message blocks. Add a string contact variable geo_step and
map the existing API response geoStep into it in the open/choice/text API blocks.
The existing API state machine, recipient guard, audit job and Make dispatcher stay.

| geoStep | Message | Native buttons | Free-text capture |
|---|---|---|---|
| basic | Existing report guide | Analysis / Discuss task | No |
| service | Select one service | Up to two detected services / Type another | Yes, service name |
| custom | Type one service name | None | Yes, service name |
| need | Choose task topic | GEO/SEO / Marketing performance / Other | No |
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

The server relay is already compatible with dedicated 0/1/2/3-button blocks. It
recognizes the current action by label/callback rather than requiring three native
buttons. Audit/PDF pending still rejects every old action immediately. Outside an
audit it leaves the previous question visible until the next message exists, then
normalizes the current keyboard and clears the previous one.

## Implementation and acceptance

1. Save a rollback copy of the native flow; edit only the GEO UI and its router.
2. Keep API URLs, private headers, document delivery, CRM and all other flows.
3. Update the source-block recognition if the edited native flow generates new ids.
4. Test only the owner's contact: basic -> service -> custom text -> waiting -> PDF
   -> one strategy CTA. Verify the absence of placeholder rows from the first frame.
5. Verify discussion/other task, automatic presentation, forecast URL, stop, stale
   actions, no duplicate paid jobs, no duplicate CRM request and no marketing during
   analysis or after handoff. Keep the owner test excluded from CRM/conversions.
6. Publish the edited native flow only after the owner's UI test succeeds. Runtime
   integrations and future sends continue through Make.
