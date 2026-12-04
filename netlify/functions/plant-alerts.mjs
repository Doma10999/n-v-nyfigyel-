import { alertsForDevice } from "../alert-policy.mjs";
import { alertEnvironment, expiredSubscription, pushConfigured, sendBrowserPush } from "../push-delivery.mjs";

export const config = { schedule: "*/10 * * * *" };
let token;
let tokenExpiresAt = 0;

async function authToken(env) {
  if (token && Date.now() < tokenExpiresAt) return token;
  const url = new URL("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword");
  url.searchParams.set("key", env.NF_FIREBASE_API_KEY);
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: env.NF_ALERT_USER, password: env.NF_ALERT_PASSWORD, returnSecureToken: true }),
    signal: AbortSignal.timeout(5500)
  });
  if (!response.ok) throw new Error(`Firebase Auth HTTP ${response.status}`);
  const payload = await response.json();
  token = payload.idToken;
  tokenExpiresAt = Date.now() + (Number(payload.expiresIn) - 300) * 1000;
  return token;
}

async function database(env, path, method = "GET", value, headers = {}) {
  const url = new URL(`/v2/${path}.json`, env.NF_FIREBASE_DATABASE_URL);
  url.searchParams.set("auth", await authToken(env));
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: value === undefined ? undefined : JSON.stringify(value),
    signal: AbortSignal.timeout(4500)
  });
  if (response.status === 401) token = null;
  return response;
}

async function acquireLease(env, now) {
  const current = await database(env, "alertState/lease", "GET", undefined, { "X-Firebase-ETag": "true" });
  if (!current.ok) throw new Error(`Értesítési zár HTTP ${current.status}`);
  const tag = current.headers.get("etag");
  if (!tag || Number(await current.json()) > now) return false;
  const result = await database(env, "alertState/lease", "PUT", now + 45000, { "if-match": tag });
  if (result.status === 412) return false;
  if (!result.ok) throw new Error(`Értesítési zár HTTP ${result.status}`);
  return true;
}

async function readJson(response) {
  if (!response.ok) throw new Error(`Értesítési adatok HTTP ${response.status}`);
  return await response.json() || {};
}

async function sendMail(env, email, alert) {
  const url = new URL(env.NF_MAIL_RELAY_URL);
  if (url.protocol !== "https:" || url.hostname !== "script.google.com" || !/^\/macros\/s\/[a-z0-9_-]+\/exec$/i.test(url.pathname)) {
    throw new Error("A levelező végpont címe hibás.");
  }
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret: env.NF_MAIL_RELAY_SECRET, email, type: alert.type, body: alert.body }),
    signal: AbortSignal.timeout(7500)
  });
  if (!response.ok || !(await response.json()).ok) throw new Error("Az e-mail-küldő visszautasította az üzenetet.");
}

function isDue(alert, lastSent, now) {
  return alert.dueSince ? lastSent < alert.dueSince : now - lastSent >= alert.cooldown;
}

function deliveryJobs(env, users, state, now) {
  const jobs = [];
  const pushReady = pushConfigured(env);
  const mailReady = env.NF_ALERTS_ENABLED === "true" && env.NF_MAIL_RELAY_URL && env.NF_MAIL_RELAY_SECRET;
  for (const [uid, user] of Object.entries(users)) {
    const subscriptions = [];
    if (pushReady) {
      for (const [id, subscription] of Object.entries(user.pushSubscriptions || {})) {
        const recipient = `${uid}/${id}`;
        if (expiredSubscription(subscription, now)) {
          jobs.push({ recipient, deliver: () => "expired" });
        } else {
          subscriptions.push({ id, recipient, subscription });
        }
      }
    }

    for (const [id, device] of Object.entries(user.devices || {})) {
      for (const alert of alertsForDevice(device, now)) {
        const emailAt = state.sent?.[uid]?.[id]?.[alert.type]?.email || 0;
        if (mailReady && alert.email && device.emailAlerts && user.notificationEmail && isDue(alert, emailAt, now)) {
          jobs.push({
            key: `sent/${uid}/${id}/${alert.type}/email`,
            deliver: async () => { await sendMail(env, user.notificationEmail, alert); return "sent"; }
          });
        }
        if (user.pushTopics?.[alert.topic] === false) continue;

        for (const { id: subscriptionId, recipient, subscription } of subscriptions) {
          const last = state.pushSent?.[uid]?.[subscriptionId]?.[id]?.[alert.type] || 0;
          if (!isDue(alert, last, now)) continue;
          jobs.push({
            key: `pushSent/${recipient}/${id}/${alert.type}`,
            recipient,
            deliver: () => sendBrowserPush(env, subscription, {
              title: alert.title, body: alert.body, type: alert.type, tag: `${alert.type}-${id}`
            }, now)
          });
        }
      }
    }
  }
  return jobs;
}

export default async () => {
  const env = alertEnvironment();
  if (env.NF_ALERTS_ENABLED !== "true" && env.NF_PUSH_ENABLED !== "true") return new Response(null, { status: 204 });
  if (!pushConfigured(env) && !(env.NF_ALERTS_ENABLED === "true" && env.NF_MAIL_RELAY_URL && env.NF_MAIL_RELAY_SECRET)) {
    console.error("A Növényfigyelő értesítési beállítása hiányos.");
    return new Response(null, { status: 503 });
  }
  const now = Date.now();
  try {
    if (!await acquireLease(env, now)) return new Response(null, { status: 204 });
    const [users, state] = await Promise.all([
      database(env, "users").then(readJson),
      database(env, "alertState").then(readJson)
    ]);
    const jobs = deliveryJobs(env, users, state, now);
    const expired = new Set();
    const sent = { email: 0, push: 0 };
    let failed = 0;
    let processed = 0;
    for (let i = 0; i < jobs.length && Date.now() - now < 15000; i += 12) {
      const batch = jobs.slice(i, i + 12).filter(job => !expired.has(job.recipient));
      const outcomes = await Promise.allSettled(batch.map(async job => job.deliver()));
      const updates = {};
      const removals = new Set();
      for (const [index, outcome] of outcomes.entries()) {
        const { key, recipient } = batch[index];
        if (outcome.value === "sent") {
          updates[key] = Date.now();
          sent[recipient ? "push" : "email"]++;
        } else if (outcome.value === "expired") {
          expired.add(recipient);
          removals.add(recipient);
        } else {
          failed++;
        }
      }
      for (const recipient of removals) {
        const prefix = `pushSent/${recipient}`;
        for (const key of Object.keys(updates)) if (key.startsWith(prefix + "/")) delete updates[key];
        updates[prefix] = null;
      }
      const removalsDone = Promise.allSettled([...removals].map(async recipient => {
        const [uid, id] = recipient.split("/");
        const result = await database(env, `users/${uid}/pushSubscriptions/${id}`, "DELETE");
        if (!result.ok) throw new Error(`Push törlés HTTP ${result.status}`);
      }));
      if (Object.keys(updates).length) {
        const saved = await database(env, "alertState", "PATCH", updates);
        if (!saved.ok) throw new Error(`Értesítési időbélyeg HTTP ${saved.status}`);
      }
      failed += (await removalsDone).filter(result => result.status === "rejected").length;
      processed = Math.min(i + 12, jobs.length);
    }
    console.info("Növényfigyelő értesítések", { sent, failed, expired: expired.size, pending: jobs.length - processed });
    return new Response(null, { status: 204 });
  } catch (error) {
    console.error("Növényfigyelő értesítési futás megszakadt", String(error.message).split("\n")[0].slice(0, 120));
    return new Response(null, { status: 502 });
  }
};
