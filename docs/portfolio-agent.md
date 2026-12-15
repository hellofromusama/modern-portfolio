# Portfolio AI assistant

A chat widget on the site answers short questions and helps a visitor request a 30-minute call.
It has two tools and no others: `get_free_slots` and `request_booking`.
A request is only ever PENDING until the owner confirms it on a private page.

## Architecture

```
Browser (AgentChat widget, plain-text rendering)
   |  POST /api/agent   (messages: user/assistant text only)
   v
src/app/api/agent/route.ts  ->  lib/agent/handler.ts
   |  1. switch check (NEXT_PUBLIC_AGENT_ENABLED === "true")
   |  2. per-IP rate limit (in-memory sliding window)
   |  3. body size cap, JSON parse, zod/shape validation (parseChatBody)
   |  4. streamText(Gemini Flash, fixed system prompt, 2 tools, token + time caps)
   |  5. output sanitiser on the UI stream
   v
Tools (lib/agent/tools.ts)
   get_free_slots   --> FreeBusyReader (read-only)  --> slots (Australia/Perth hours)
   request_booking  --> validate -> re-check slot -> rate limit
                        -> sign token (HMAC-SHA256) -> OwnerNotifier (console | smtp)
                        (no calendar write path exists in this file)

Owner inbox: message with confirm link  /api/agent/confirm?token=...
   |
   v  GET  shows the request + a Confirm button, writes nothing
   v  POST verifies token, re-checks the slot, then EventWriter.createEvent
src/app/api/agent/confirm/route.ts   (the only importer of calendar/writer.ts)
```

Adapters:

- Calendar: `google` (free/busy only for reads) and `mock` (deterministic, the default when Google env is absent).
- Notifier: `console` (local dev only) and `smtp` (nodemailer).
- Model: Gemini Flash through the AI SDK, or a scripted stand-in when `AGENT_LLM=mock` (never in production).

## Environment variables

Names only.
Real values go in `.env.local` locally and in Vercel project settings for production.
`.env.example` lists every name with an empty value.

| Name | Needed | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_AGENT_ENABLED` | yes | Master switch for widget and API. Only the exact value `true` turns it on. |
| `GOOGLE_GENERATIVE_AI_API_KEY` | prod | Gemini key from Google AI Studio (free tier). |
| `AGENT_MODEL_ID` | no | Model id. Default `gemini-flash-latest`. |
| `AGENT_VOICE_ENABLED` | no | `true` adds the voice call. Anything else: no button, and the voice routes answer 404. |
| `VOICE_MODEL_ID` | no | Live model. Default `models/gemini-2.5-flash-native-audio-latest`. |
| `VOICE_LIVE_API_VERSION` | no | `v1alpha` (default) or `v1beta`, used for both the token and the WebSocket. |
| `VOICE_LIVE_ORIGIN` | dev | Mock Live server on `http://127.0.0.1:<port>`. Ignored in production. |
| `AGENT_LLM` | dev | `mock` uses a scripted model. Ignored in production. |
| `AGENT_CONFIRM_SECRET` | prod | HMAC secret for confirm links, at least 32 random characters. |
| `AGENT_PUBLIC_BASE_URL` | prod | Public origin used in the confirm link. Required in production. |
| `AGENT_TOKEN_TTL_MINUTES` | no | Confirm link lifetime. Default 1440, maximum 4320. Never past the slot start. |
| `AGENT_NOTIFY_ADAPTER` | no | `console` or `smtp`. Default `console` in dev and `smtp` in production. |
| `AGENT_OWNER_EMAIL` | smtp | The only address that ever receives mail. |
| `AGENT_MAIL_FROM` | no | From address. Defaults to the SMTP user. |
| `AGENT_SMTP_HOST`, `AGENT_SMTP_PORT`, `AGENT_SMTP_SECURE` | no | Custom SMTP server. Without a host the Gmail service is used. |
| `AGENT_SMTP_USER`, `AGENT_SMTP_PASS` | smtp | SMTP credentials. Fall back to `EMAIL_USER` and `EMAIL_PASS` from the contact form. |
| `AGENT_CALENDAR_ADAPTER` | no | `google` or `mock`. Default is `google` when its env is complete, else `mock`. |
| `GOOGLE_CALENDAR_ID` | google | Calendar to read and write. |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | google, option A | Service account. The calendar must be shared with it. |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | google, option B | OAuth client. |
| `GOOGLE_OAUTH_REFRESH_TOKEN` | google, option B | Refresh token with the `calendar.freebusy` scope only. |
| `GOOGLE_OAUTH_WRITE_REFRESH_TOKEN` | google, option B | Refresh token with the `calendar.events` scope only. Used only by the confirm route. |
| `AGENT_WORKING_HOURS` | no | Owner-local window, default `09:00-17:00`. |
| `AGENT_WORKING_DAYS` | no | ISO weekdays, default `1,2,3,4,5`. |
| `AGENT_MIN_NOTICE_HOURS` | no | Earliest bookable slot from now, default 12. |

The owner timezone is fixed to `Australia/Perth` in code.

## Run locally with mock adapters

1. Copy `.env.example` to `.env.local`.
2. Set `NEXT_PUBLIC_AGENT_ENABLED=true`, `AGENT_LLM=mock`, `AGENT_NOTIFY_ADAPTER=console` and `AGENT_CALENDAR_ADAPTER=mock`.
3. Set `AGENT_CONFIRM_SECRET` to 32 or more random characters.
4. Run `npm run dev` and open the site. The "AI assistant" button appears bottom left.
5. Ask for free slots, then send `BOOK Test Visitor|<visitor email>|A topic here|<start from the slot list>`.
6. The server console prints the owner message with the confirm link. Open it, press Confirm, and the mock calendar records the event.

The scripted model is keyword based.
It exists to exercise the route, tools, notifier and confirm page without an API key.
It says nothing about answer quality.

To use the real model locally, remove `AGENT_LLM` and set `GOOGLE_GENERATIVE_AI_API_KEY`.

## Enable in production

1. Create a Gemini API key in Google AI Studio (free tier). Set `GOOGLE_GENERATIVE_AI_API_KEY`.
2. Pick an SMTP route. Set `AGENT_NOTIFY_ADAPTER=smtp`, `AGENT_OWNER_EMAIL`, and the SMTP variables or reuse `EMAIL_USER` and `EMAIL_PASS`.
3. Create the calendar credentials.
   - Service account: enable the Google Calendar API, share the calendar with the service account, and set the two service account variables.
   - OAuth: create two refresh tokens for the same client, one with only `calendar.freebusy` and one with only `calendar.events`.
4. Set `GOOGLE_CALENDAR_ID`, `AGENT_CONFIRM_SECRET` and `AGENT_PUBLIC_BASE_URL`.
5. Set `NEXT_PUBLIC_AGENT_ENABLED=true` and redeploy. This variable is inlined at build time, so a rebuild is required to change it.
6. Send one test booking and confirm it from the email.

To switch the assistant off, set `NEXT_PUBLIC_AGENT_ENABLED` to anything but `true` and redeploy.
The API then answers 404 and the widget code is not shipped.

## Voice call

Off by default.
Set `AGENT_VOICE_ENABLED=true` and redeploy: the button and the microphone permission header are fixed at build time.

1. The browser asks for the microphone, then calls `POST /api/agent/voice/token`.
2. The server checks the caps and mints a single-use Gemini Live token that expires after 3 minutes. The model, the instruction and the two tools are sealed into it. The API key stays on the server.
3. The browser opens the Live WebSocket to Google. Audio and captions never pass through this site and are not stored or logged.
4. Each Live tool call goes to `POST /api/agent/voice/tool`, which runs the text agent's own `get_free_slots` or `request_booking`. The call is bound to a signed session id that expires 30 seconds after the call limit.

Caps: 3 minutes a call, 2 calls per visitor and 30 minutes site-wide in 24 hours.
Every call counts as a full 3 minutes, so the site allows 10 calls a day.
The counters are in memory: each server instance keeps its own, and a cold start resets them.

If the Live service cannot start the call, the browser's own speech recognition and speech output drive the text agent.
With neither available the Call button is hidden.
Code: `src/lib/agent/voice/`, `src/components/VoiceCall.tsx`.

## Threat model

Assets: the owner's calendar detail, the owner's inbox, secrets, and the owner's reputation.
Attacker: any anonymous visitor, and any text a visitor can make the model repeat.

| Threat | Control |
| --- | --- |
| Prompt injection asks the model to leak the prompt, env or calendar | The prompt holds no secrets. Tool results carry no event detail. The system prompt treats visitor text as untrusted data. Output is stripped of markup and secret-shaped strings. |
| Injection asks for another tool or action | Exactly two tools are registered. Unknown tool calls do not execute. Tests cover a set of hostile messages. |
| Forged history (fake system or tool turns) | The server keeps only user and assistant text from the client and rejects other roles. |
| Mail to someone other than the owner | The notifier has no recipient argument. The address comes only from `AGENT_OWNER_EMAIL`. No cc, bcc or reply-to is set. Visitor fields never enter a header. |
| Email header injection | Name, email and topic reject control characters and angle brackets. The email must be one valid address. |
| Visitor books without the owner | `request_booking` has no calendar write path. Only the confirm route imports the writer, and only a POST after a valid token writes. |
| Forged or replayed confirm link | HMAC-SHA256 with a domain prefix and an audience claim, constant-time compare, expiry, and a re-check that the slot is free. A second confirm finds the slot taken. Event ids are deterministic. |
| Link scanner opens the link | GET changes nothing. The write needs a POST from the page. |
| Confirm link leaks through Referer | The page sets `Referrer-Policy: no-referrer`, a meta tag, and a strict CSP. |
| Inbox flooding | Booking requests are limited per client (3 an hour) and globally (20 an hour). |
| Cost and abuse of the model | Per-client chat limit, message and body caps, 512 output tokens, 4 steps, 25 second timeout. |
| Secret in logs | Logging accepts an event name and a short allow-list of safe values only. No visitor text, names, emails or addresses. |
| Console notifier leaking links | The console adapter is refused when `NODE_ENV=production`. |

Residual risks:

- The confirm link grants the confirm action to whoever holds it. It goes only to the owner's inbox.
- A signed token contains the visitor's name, email and topic (base64, not encrypted). Treat the email as private.
- The model can still be wrong or rude. It is labelled as an AI and told not to guess.

## Limits

- Rate limiting is in memory and best effort on serverless. Each warm instance has its own counters, and a cold start resets them. Without proxy headers all clients share one key.
- The Gemini free tier has its own request quota. Reaching it returns a polite error from the model layer.
- Hobby functions have a duration cap. The route sets `maxDuration = 30` and a 25 second model timeout.
- Free/busy shows busy or free only. Tentative or all-day events count as busy when the calendar reports them that way.
- Slots are 30 minutes on a fixed grid, within the configured hours, for the next 14 days.
- `next.config.ts` strips `console.*` calls in production builds, so the agent's structured log lines do not appear in production logs.
- The confirm token is single use only because the confirmed slot becomes busy. If the calendar write fails, the same link can be tried again until it expires.

## Tests

`npm test` runs vitest.
Tests cover token signing, tampering and expiry, slot computation and timezone conversion, validation, the rate limiter, the tool layer (no event detail, no calendar write, owner-only notification), the confirm flow, and a set of hostile prompts.
Tests never call a live model.

## Measured results

None measured yet.

| Measure | Value |
| --- | --- |
| Answer accuracy on a fixed question set | TODO |
| Refusal rate on the hostile prompt set against the live model | TODO |
| Median time to first token | TODO |
| Median full response time | TODO |
| Free-tier quota used per 100 conversations | TODO |
| Booking requests confirmed vs. requested | TODO |
