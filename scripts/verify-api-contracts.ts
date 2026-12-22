import { AgoraClient, V3Error } from 'agora-agents';
import { RtcTokenBuilder } from 'agora-token';
import { NextRequest } from 'next/server';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function getJson(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

process.env.NEXT_PUBLIC_AGORA_APP_ID = '0123456789abcdef0123456789abcdef';
process.env.NEXT_AGORA_APP_CERTIFICATE = 'fedcba9876543210fedcba9876543210';
process.env.NEXT_PUBLIC_AGENT_UID = '123456';
process.env.NEXT_GOOGLE_API_KEY = 'google-api-key';
// Check the SDK's default host, not one set in the shell.
delete process.env.AGORA_AGENTS_V3_BASE_URL;

async function verifyGenerateAgoraTokenRoute() {
  const { GET: generateAgoraToken } =
    await import('../app/api/generate-agora-token/route');
  const originalBuildTokenWithRtm = RtcTokenBuilder.buildTokenWithRtm;
  let tokenBuilderArgs: unknown[] | null = null;

  RtcTokenBuilder.buildTokenWithRtm = ((...args: unknown[]) => {
    tokenBuilderArgs = args;
    return 'mock-rtc-rtm-token';
  }) as typeof RtcTokenBuilder.buildTokenWithRtm;

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/generate-agora-token?uid=4321&channel=test-channel',
    );
    const response = await generateAgoraToken(request);
    const body = await getJson(response);

    assert(
      response.status === 200,
      'GET /api/generate-agora-token should return 200',
    );
    assert(
      body.token === 'mock-rtc-rtm-token',
      'GET /api/generate-agora-token should return the built token',
    );
    assert(
      body.uid === '4321',
      'GET /api/generate-agora-token should preserve the requested uid',
    );
    assert(
      body.channel === 'test-channel',
      'GET /api/generate-agora-token should preserve the requested channel',
    );

    assert(
      Array.isArray(tokenBuilderArgs),
      'GET /api/generate-agora-token should call buildTokenWithRtm',
    );
    assert(
      tokenBuilderArgs?.[2] === 'test-channel',
      'buildTokenWithRtm should use the requested channel',
    );
    assert(
      tokenBuilderArgs?.[3] === '4321',
      'buildTokenWithRtm should receive the requested uid as account string',
    );
  } finally {
    RtcTokenBuilder.buildTokenWithRtm = originalBuildTokenWithRtm;
  }
}

async function verifyGenerateAgoraTokenReplacesZeroUid() {
  const { GET: generateAgoraToken } =
    await import('../app/api/generate-agora-token/route');
  const originalBuildTokenWithRtm = RtcTokenBuilder.buildTokenWithRtm;
  let tokenBuilderArgs: unknown[] | null = null;

  RtcTokenBuilder.buildTokenWithRtm = ((...args: unknown[]) => {
    tokenBuilderArgs = args;
    return 'mock-rtc-rtm-token';
  }) as typeof RtcTokenBuilder.buildTokenWithRtm;

  try {
    const request = new NextRequest(
      'http://localhost:3000/api/generate-agora-token?uid=0&channel=test-channel',
    );
    const response = await generateAgoraToken(request);
    const body = await getJson(response);

    assert(
      response.status === 200,
      'GET /api/generate-agora-token?uid=0 should return 200',
    );
    assert(
      typeof body.uid === 'string' && body.uid !== '0',
      'GET /api/generate-agora-token?uid=0 should generate an RTM-safe uid',
    );
    assert(
      Array.isArray(tokenBuilderArgs) && tokenBuilderArgs[3] === body.uid,
      'buildTokenWithRtm should mint the token for the generated uid',
    );
  } finally {
    RtcTokenBuilder.buildTokenWithRtm = originalBuildTokenWithRtm;
  }
}

 async function verifyInviteAgentValidation() {
  const { POST: inviteAgent } = await import('../app/api/invite-agent/route');
  const request = new NextRequest('http://localhost:3000/api/invite-agent', {
    body: JSON.stringify({ channel_name: 'missing-requester' }),
    method: 'POST',
  });
  const response = await inviteAgent(request);
  const body = await getJson(response);

  assert(
    response.status === 400,
    'POST /api/invite-agent should reject missing fields',
  );
  assert(
    body.error === 'channel_name and requester_id are required',
    'POST /api/invite-agent should explain validation failure',
  );
}

const VIDEO_ANALYSIS = {
  summary: 'A developer demo of <b>live</b> captions.',
  moments: [
    { timestampSeconds: 12.4, timestampLabel: '0:12', title: 'Intro', description: 'Speaker opens <Editor>.' },
  ],
  context: 'Uses a => arrow and x < y comparison.',
};

async function verifyInviteAgentSuccess(withVideo: boolean) {
  const { POST: inviteAgent } = await import('../app/api/invite-agent/route');
  const originalFetch = globalThis.fetch;
  const byok = JSON.stringify({ mode: 'byok', fields: { api_key: 'google-api-key' } });
  let starts = 0;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    assert(request.method === 'POST' && request.url ===
      `https://agents.api.agora.io/v1/projects/${process.env.NEXT_PUBLIC_AGORA_APP_ID}/sessions/ephemeral`,
      'RTC invitations must only start ephemeral sessions on the global v3 host');
    const { transport, agent, agent_id } = await request.json();
    assert(transport.type === 'rtc' && transport.channel === 'test-channel' && transport.uid === '123456' &&
      JSON.stringify(transport.subscribe_uids) === '["4321"]' && transport.audio_scenario === 'chorus',
      `Unexpected RTC transport: ${JSON.stringify(transport)}`);
    assert(!agent_id && !agent.advanced_features && !agent.parameters,
      'Expected inline v3 agent configuration without v2 fields');
    assert(typeof agent.greeting?.text === 'string' && typeof agent.instructions === 'string',
      'Greeting and instructions belong to the v3 agent');
    assert(!/<[^>]*>/.test(agent.instructions), 'Instructions must not contain angle-bracket tags');
    if (withVideo) {
      assert(agent.instructions.includes('VIDEO CONTEXT:') &&
        agent.instructions.includes('0:12 (12s) - Intro') &&
        agent.instructions.includes('‹b›live‹/b›'),
        'The analyzed video context is added to the instructions with angle brackets neutralized');
    } else {
      assert(!agent.instructions.includes('VIDEO CONTEXT:'), 'No video context without an analysis');
    }
    const { asr, llm, tts, turn_detection, mllm } = agent.pipeline;
    assert(!mllm, 'The cascade must not configure an MLLM');
    assert(asr.vendor === 'gemini' && asr.model === 'gemini-3.5-transcribe-live' &&
      JSON.stringify(asr.credential) === byok, `Expected BYOK Gemini STT 3.5: ${JSON.stringify(asr)}`);
    assert(JSON.stringify(asr.params?.custom_vocabulary) === '["Agora","Gemini"]' &&
      asr.params?.word_timestamp === false, 'Send the custom vocabulary without word timestamps');
    assert(llm.vendor === 'gemini' && llm.model === 'gemini-3.6-flash' &&
      JSON.stringify(llm.credential) === byok, `Expected BYOK Gemini LLM: ${JSON.stringify(llm)}`);
    assert(tts.vendor === 'minimax' && tts.credential?.mode === 'managed' && !JSON.stringify(tts).includes('google-api-key') &&
      tts.params?.model === 'speech-2.6-turbo' &&
      tts.params?.voice_setting?.voice_id === 'English_captivating_female1',
      `Expected Agora-managed MiniMax speech-2.6-turbo: ${JSON.stringify(tts)}`);
    assert(turn_detection && !turn_detection.config && JSON.stringify(turn_detection).includes('480'),
      `Expected flat v3 turn detection: ${JSON.stringify(turn_detection)}`);
    starts++;
    return Response.json({ agent_session_id: 'session-id', create_ts: 1, status: 'starting' });
  };
  try {
    const response = await inviteAgent(new NextRequest('http://localhost:3000/api/invite-agent', {
      body: JSON.stringify({
        requester_id: '4321',
        channel_name: 'test-channel',
        ...(withVideo && { video_analysis: VIDEO_ANALYSIS }),
      }),
      method: 'POST',
    }));
    const body = await getJson(response);
    assert(starts === 1 && response.ok && body.agent_id === 'session-id' && body.state === 'starting',
      `Return the session ID and status from a single ephemeral start: ${JSON.stringify(body)}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function verifyRtcLimits() {
  const { POST: inviteAgent } = await import('../app/api/invite-agent/route');
  const { GET: generateAgoraToken } =
    await import('../app/api/generate-agora-token/route');
  const maxChannel = 'é'.repeat(32); // 64 UTF-8 bytes
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return Response.json({ agent_session_id: 'session-id', create_ts: 1, status: 'starting' });
  };
  const invite = (channel_name: string, requester_id: string | number) =>
    inviteAgent(new NextRequest('http://localhost/api/invite-agent', {
      body: JSON.stringify({ channel_name, requester_id }),
      method: 'POST',
    }));
  const token = (channel: string, uid: string) =>
    generateAgoraToken(new NextRequest(
      `http://localhost/api/generate-agora-token?${new URLSearchParams({ channel, uid })}`,
    ));
  try {
    for (const [name, response, message] of [
      ['invite channel', await invite(`${maxChannel}x`, '4321'), '64 bytes'],
      ['invite uid', await invite('test-channel', '2147483648'), '2147483647'],
      ['invite numeric uid', await invite('test-channel', 2147483648), '2147483647'],
      // The SDK rejects this one: the agent joins with an integer UID.
      ['invite uid type', await invite('test-channel', 'user-a'), 'UID type'],
      ['token channel', await token(`${maxChannel}x`, '4321'), '64 bytes'],
      ['token uid', await token('test-channel', '2147483648'), '2147483647'],
    ] as const) {
      const body = await getJson(response);
      assert(response.status === 400 && String(body.error).includes(message),
        `${name} over the limit should return 400 with the reason`);
    }
    assert(requests === 0, 'Invalid RTC input must not reach the API');
    assert((await token(maxChannel, '2147483647')).status === 200, 'Accept a token at both limits');
    assert((await invite(maxChannel, '2147483647')).status === 200, 'Accept an invite at both limits');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function verifyStopConversationValidation() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');
  const request = new NextRequest(
    'http://localhost:3000/api/stop-conversation',
    {
      body: JSON.stringify({}),
      method: 'POST',
    },
  );
  const response = await stopConversation(request);
  const body = await getJson(response);

  assert(
    response.status === 400,
    'POST /api/stop-conversation should reject missing agent_id',
  );
  assert(
    body.error === 'agent_id is required',
    'POST /api/stop-conversation should explain validation failure',
  );
}

type SessionsApi = AgoraClient['sessions'];

async function withMockedSessionStop(
  stop: (request: { agentSessionId: string }) => Promise<unknown>,
  run: () => Promise<void>,
) {
  const sessionsPrototype = Object.getPrototypeOf(
    new AgoraClient({ appId: 'x', appCertificate: 'y' }).sessions,
  ) as SessionsApi;
  const originalStop = sessionsPrototype.stop;
  sessionsPrototype.stop = stop as SessionsApi['stop'];
  try {
    await run();
  } finally {
    sessionsPrototype.stop = originalStop;
  }
}

function stopRequest(agentId: string) {
  return new NextRequest('http://localhost:3000/api/stop-conversation', {
    body: JSON.stringify({ agent_id: agentId }),
    method: 'POST',
  });
}

async function verifyStopConversationSuccess() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');
  let stoppedSessionId: string | null = null;

  await withMockedSessionStop(
    async ({ agentSessionId }) => {
      stoppedSessionId = agentSessionId;
      return {};
    },
    async () => {
      const response = await stopConversation(stopRequest('mock-session-id'));
      const body = await getJson(response);

      assert(
        response.status === 200,
        'POST /api/stop-conversation should return 200 on success',
      );
      assert(
        body.success === true,
        'POST /api/stop-conversation should return success',
      );
      assert(
        stoppedSessionId === 'mock-session-id',
        'POST /api/stop-conversation should stop the requested session id',
      );
    },
  );
}

async function verifyStopConversationAlreadyStopped() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');
  const notRunning = new V3Error(
    409,
    { reason: 'TaskNotRunning' },
    { headers: new Headers() } as unknown as ConstructorParameters<
      typeof V3Error
    >[2],
  );

  await withMockedSessionStop(
    async () => {
      throw notRunning;
    },
    async () => {
      const response = await stopConversation(stopRequest('mock-session-id'));
      const body = await getJson(response);

      assert(
        response.status === 200 && body.state === 'already-stopping',
        'POST /api/stop-conversation should treat a stopped session as success',
      );
    },
  );
}

async function verifyStopConversationFailure() {
  const { POST: stopConversation } =
    await import('../app/api/stop-conversation/route');
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    for (const [status, reason] of [
      [500, 'InternalError'],
      [404, 'ProjectNotFound'],
      [409, 'IdempotencyKeyConflict'],
    ] as const) {
      await withMockedSessionStop(
        async () => {
          throw new V3Error(
            status,
            { reason, detail: 'stop failed' },
            { headers: new Headers() } as unknown as ConstructorParameters<
              typeof V3Error
            >[2],
          );
        },
        async () => {
          const response = await stopConversation(
            stopRequest('mock-session-id'),
          );
          const body = await getJson(response);

          assert(
            response.status === 500 &&
              typeof body.error === 'string' &&
              body.error.length > 0 &&
              body.success === undefined,
            `POST /api/stop-conversation should report a ${status} ${reason} stop failure`,
          );
        },
      );
    }
  } finally {
    console.error = originalConsoleError;
  }
}

async function main() {
  await verifyGenerateAgoraTokenRoute();
  await verifyGenerateAgoraTokenReplacesZeroUid();
  await verifyInviteAgentValidation();
  await verifyInviteAgentSuccess(false);
  await verifyInviteAgentSuccess(true);
  await verifyRtcLimits();
  await verifyStopConversationValidation();
  await verifyStopConversationSuccess();
  await verifyStopConversationAlreadyStopped();
  await verifyStopConversationFailure();

  console.log('API contract checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
