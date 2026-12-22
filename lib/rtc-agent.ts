import { AgoraClient } from 'agora-agents';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

// Area is optional. The v3 SDK defaults to the global host, https://agents.api.agora.io.
export function createClient() {
  return new AgoraClient({
    appId: requireEnv('NEXT_PUBLIC_AGORA_APP_ID'),
    appCertificate: requireEnv('NEXT_AGORA_APP_CERTIFICATE'),
  });
}
