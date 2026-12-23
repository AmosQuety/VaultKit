export interface PushMessage {
  title: string;
  body?: string | null;
  data?: Record<string, unknown>;
}

/** Delivers push notifications. The default sends through Expo's push API. */
export interface Notifier {
  push(tokens: string[], message: PushMessage): Promise<void>;
}

export const noopNotifier: Notifier = { async push() {} };

export function createExpoNotifier(accessToken: string, fetchImpl: typeof fetch = fetch): Notifier {
  return {
    async push(tokens, message) {
      const valid = tokens.filter((t) => /^Expo(nent)?PushToken\[.+\]$/.test(t));
      if (valid.length === 0) return;
      const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
      if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
      // Expo accepts up to 100 messages per request.
      for (let i = 0; i < valid.length; i += 100) {
        const batch = valid.slice(i, i + 100).map((to) => ({ to, title: message.title, body: message.body ?? undefined, data: message.data ?? {}, sound: 'default' }));
        try {
          await fetchImpl('https://exp.host/--/api/v2/push/send', { method: 'POST', headers, body: JSON.stringify(batch) });
        } catch (err) {
          console.warn('[push] Expo push failed:', (err as Error).message);
        }
      }
    }
  };
}
