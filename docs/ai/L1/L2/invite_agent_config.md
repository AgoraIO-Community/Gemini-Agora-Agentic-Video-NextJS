> **When to Read This:** Load this document when you are changing the agent's prompt, voice, VAD behavior, model selection, or wiring a bring-your-own-key (BYOK) provider.

# Invite Agent Config

## Where It Lives

All of the managed agent configuration is built in `app/api/invite-agent/route.ts`. The route receives `{ requester_id, channel_name }` from `LandingPage`, constructs an `Agent` from `agora-agents`, and starts a session bound to the requester's RTC channel.

## Top-Level Constants

| Constant            | Default                                              | Purpose                                                   |
| ------------------- | ---------------------------------------------------- | --------------------------------------------------------- |
| `ADA_PROMPT`        | Long-form instructions for "Ada", an Agora assistant | The system prompt for the LLM.                            |
| `GREETING`          | Friendly first line                                   | Spoken on session start unless `NEXT_AGENT_GREETING` set. |

`NEXT_AGENT_GREETING` overrides `GREETING` at runtime. `ADA_PROMPT` has no env override — edit the constant.

## The Agent Builder Chain

`createClient()` in `lib/rtc-agent.ts` builds an `AgoraClient` from the Agora app ID and certificate. The v3 SDK uses the global host, `https://agents.api.agora.io`, by default. Gemini STT and the Gemini LLM are BYOK with `NEXT_GOOGLE_API_KEY`; MiniMax TTS is Agora-managed and needs no key.

```ts
const client = createClient();
const googleApiKey = requireEnv('NEXT_GOOGLE_API_KEY');

const agent = new Agent({
  client,
  instructions: agentInstructions, // ADA_PROMPT plus the formatted video context
  greeting: GREETING,
  // Flat v3 turn detection.
  turnDetection: {
    language: 'en-US',
    speechThreshold: 0.5,
    startOfSpeech: { type: 'vad', interruptDurationMs: 160, prefixPaddingMs: 300 },
    endOfSpeech: { type: 'vad', silenceDurationMs: 480 },
  },
})
  .withStt(new GeminiSTT({
    apiKey: googleApiKey,
    model: GeminiSTTModels.Transcribe35Live, // 'gemini-3.5-transcribe-live'
    languageHints: ['en-US'],
    customVocabulary: ['Agora', 'Gemini'],
    wordTimestamp: false,
  }))
  .withLlm(new Gemini({
    apiKey: googleApiKey,
    model: 'gemini-3.6-flash',
    failureMessage: 'Please wait a moment.',
    maxHistory: 15,
  }))
  .withTts(new MiniMaxTTS({
    model: 'speech-2.6-turbo',
    voiceId: 'English_captivating_female1',
  }));
```

On the wire, Gemini stages send `model` at the top level and the key as `credential: { mode: 'byok', fields: { api_key } }`. MiniMax sends `credential: { mode: 'managed' }`, `params.model: 'speech-2.6-turbo'`, and `params.voice_setting.voice_id`.

## Video Context

When the request includes `video_analysis`, the route validates it with `videoAnalysisSchema` and appends a `VIDEO CONTEXT` block (summary, timestamped moments, and detailed context) to `ADA_PROMPT`. v3 rejects instructions that contain angle-bracket tags, and the analysis is model output, so `formatVideoContext` replaces `<` and `>` with `‹` and `›`. The analysis is sent once at start; this demo does not update the context of a running session.

## Session Options

`createSession` takes the session options object. `session.start()` is called separately and returns the session ID, which the route returns as `agent_id`.

```ts
const session = agent.createSession({
  channel: channel_name,
  agentUid,
  remoteUids: [requester_id],
  idleTimeout: 30,
  maxDuration: 3600,
  audioScenario: 'chorus',
  debug: false,
});
const agentId = await session.start();
```

| Option          | Effect                                                                               |
| --------------- | ------------------------------------------------------------------------------------ |
| `channel`       | The RTC channel name the agent joins (at most 64 bytes).                             |
| `agentUid`      | The UID the agent occupies in the channel — must match `NEXT_PUBLIC_AGENT_UID`.      |
| `remoteUids`    | Restricts the agent to the requester's UID (at most 2147483647).                     |
| `idleTimeout`   | Seconds of silence before the session ends.                                          |
| `maxDuration`   | Hard ceiling on session length in seconds, mirrors the 1-hour RTC token.             |
| `audioScenario` | Transport audio profile; `chorus` suits the web client.                              |
| `debug`         | Logs Agora REST API calls, including the video context, when `true`.                 |

## Editing Each Surface

### Change the prompt

Edit `ADA_PROMPT`. Keep it concise; very long prompts amplify Gemini LLM latency.

### Change the greeting

Either edit `GREETING` (changes everyone) or set `NEXT_AGENT_GREETING` in `.env.local` / Vercel (changes the deployment only).

### Change VAD behavior

Edit `turnDetection.startOfSpeech` and `turnDetection.endOfSpeech`. Keep the flat v3 shape; do **not** reintroduce the nested `config` / `vad_config` objects.

### Swap the STT model

The default is `GeminiSTT` (`gemini-3.5-transcribe-live`) with `NEXT_GOOGLE_API_KEY`. Replace the provider constructor only when intentionally changing providers.

Gemini custom vocabulary and word timestamps are incompatible. Keep `wordTimestamp: false` explicit whenever `customVocabulary` is configured; the SDK rejects `wordTimestamp: true` with a custom vocabulary.

### Swap the LLM

The default is `Gemini` model `gemini-3.6-flash`, reusing `NEXT_GOOGLE_API_KEY`.

### Swap the TTS

The default is Agora-managed `MiniMaxTTS` with model `speech-2.6-turbo` (hyphens and dots, not `speech_2_6_turbo`) and voice `English_captivating_female1`. It needs no vendor key. Replace the constructor only when intentionally selecting another provider.

## Response Contract

On success the route returns `AgentResponse`:

```json
{
  "agent_id": "string",
  "create_ts": 1700000000,
  "state": "running"
}
```

`agent_id` is what `LandingPage` later passes to `/api/stop-conversation`.

## Verification

`scripts/verify-api-contracts.ts` mocks `fetch` and asserts:

- Missing `channel_name` or `requester_id` → `400`; RTC limits → `400` before any request.
- The request goes to the v3 ephemeral sessions URL with BYOK Gemini STT 3.5 and LLM, managed MiniMax `speech-2.6-turbo`, and flat turn detection.
- With `video_analysis`, the instructions contain the video context with angle brackets neutralized.
- Success → `200` with `agent_id`, `create_ts`, `state`.
- Stop success, already stopped (404/409), and failure.

After editing this file, run:

```bash
pnpm run verify:api
pnpm run typecheck
```

## Failure Modes

| Symptom                                                | Cause                                                          |
| ------------------------------------------------------ | -------------------------------------------------------------- |
| `400 channel_name and requester_id are required`       | Browser sent an empty body or wrong field names.               |
| `500 Agora credentials are not set`                    | `NEXT_AGORA_APP_CERTIFICATE` missing in env.                   |
| Agent joins but only says "Please wait a moment."      | `NEXT_GOOGLE_API_KEY` missing, invalid, or out of credits.     |
| Agent state stuck on `IDLE`                            | RTM client not subscribed yet.                                 |
| `verify:api` fails on the route                        | New required field added without updating the harness.         |

## See Also

- [Back to Workflows](../05_workflows.md)
- [Back to Interfaces](../06_interfaces.md)
- [Token Model](token_model.md)
