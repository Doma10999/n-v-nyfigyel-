import webPush from "web-push";
import { validPushEndpoint } from "./alert-policy.mjs";

const alertEnvNames = [
  "NF_ALERTS_ENABLED", "NF_PUSH_ENABLED", "NF_FIREBASE_DATABASE_URL", "NF_FIREBASE_API_KEY", "NF_ALERT_USER",
  "NF_ALERT_PASSWORD", "NF_VAPID_SUBJECT", "NF_VAPID_PUBLIC_KEY", "NF_VAPID_PRIVATE_KEY",
  "NF_MAIL_RELAY_URL", "NF_MAIL_RELAY_SECRET"
];

export function alertEnvironment() {
  return Object.fromEntries(alertEnvNames.map(name => [name, Netlify.env.get(name)]));
}

export function pushConfigured(env) {
  return (env.NF_PUSH_ENABLED ?? env.NF_ALERTS_ENABLED) === "true" && Boolean(
    env.NF_FIREBASE_DATABASE_URL && env.NF_FIREBASE_API_KEY && env.NF_ALERT_USER && env.NF_ALERT_PASSWORD &&
    env.NF_VAPID_PUBLIC_KEY && env.NF_VAPID_PRIVATE_KEY && env.NF_VAPID_SUBJECT
  );
}

export function expiredSubscription(subscription, now) {
  return !validPushEndpoint(subscription?.endpoint) ||
    (subscription.expiresAt > 0 && subscription.expiresAt <= now);
}

export async function sendBrowserPush(env, subscription, message, now) {
  if (expiredSubscription(subscription, now)) return "expired";
  try {
    await webPush.sendNotification(subscription, JSON.stringify({
      ...message, url: "/", timestamp: now
    }), {
      TTL: message.type === "test" ? 300 : 3600,
      urgency: message.type === "battery_critical" ? "high" : "normal",
      timeout: 5000,
      vapidDetails: {
        subject: env.NF_VAPID_SUBJECT,
        publicKey: env.NF_VAPID_PUBLIC_KEY,
        privateKey: env.NF_VAPID_PRIVATE_KEY
      }
    });
    return "sent";
  } catch (error) {
    if (error.statusCode === 404 || error.statusCode === 410) return "expired";
    console.warn("Push kézbesítési hiba", error.statusCode || "network");
    return "failed";
  }
}
