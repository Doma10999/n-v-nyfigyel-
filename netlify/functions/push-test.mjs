import { alertEnvironment, pushConfigured, sendBrowserPush } from "../push-delivery.mjs";

export const config = {
  rateLimit: { windowLimit: 12, windowSize: 60, aggregateBy: ["ip", "domain"] }
};

const headers = { "Cache-Control": "no-store" };

export default async (request) => {
  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  const auth = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_.-]{1,5000})$/i);
  if (!auth) return new Response(null, { status: 401, headers });
  const data = await request.json().catch(() => null);
  if (typeof data?.uid !== "string" || !/^[\w-]{1,128}$/.test(data.uid) ||
      typeof data.id !== "string" || !/^[a-f0-9]{64}$/.test(data.id)) {
    return new Response(null, { status: 400, headers });
  }
  const env = alertEnvironment();
  if (!pushConfigured(env)) return new Response(null, { status: 503, headers });

  try {
    // Firebase ellenőrzi a fiók azonosítóját és a feliratkozás olvasási jogosultságát.
    const url = new URL(`/v2/users/${data.uid}/pushSubscriptions/${data.id}.json`, env.NF_FIREBASE_DATABASE_URL);
    url.searchParams.set("auth", auth[1]);
    const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (response.status === 401 || response.status === 403) return new Response(null, { status: 403, headers });
    if (!response.ok) return new Response(null, { status: 502, headers });
    const subscription = await response.json();
    if (!subscription) return new Response(null, { status: 404, headers });

    const result = await sendBrowserPush(env, subscription, {
      type: "test", tag: "novenyfigyelo-test", title: "Növényfigyelő · Tesztértesítés",
      body: "Ezen az eszközön megérkeznek a Növényfigyelő push értesítései."
    }, Date.now());
    const status = { sent: 204, expired: 410, failed: 502 };
    return new Response(null, { status: status[result], headers });
  } catch {
    return new Response(null, { status: 502, headers });
  }
};
