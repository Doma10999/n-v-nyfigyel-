import { alertEnvironment, pushConfigured } from "../push-delivery.mjs";

export default async () => {
  const env = alertEnvironment();
  const headers = { "Cache-Control": "no-store" };
  if (!pushConfigured(env)) return new Response(null, { status: 503, headers });
  return Response.json({ key: env.NF_VAPID_PUBLIC_KEY }, { headers });
};
