import { sha256 } from "./activation.js";

const toggle = document.getElementById("pushToggle");
const test = document.getElementById("pushTest");
const status = document.getElementById("pushStatus");
const topics = document.getElementById("pushTopics");
const topicInputs = [...topics.querySelectorAll("input")];
const storageKey = "noveny-v2-push-device";
let settings;
let loading;
let detaching = false;

function devicePreference(uid) {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved?.uid === uid && /^[a-f0-9]{64}$/.test(saved.id)) return saved.id;
  } catch {}
  return null;
}

function rememberDevice(uid, id) {
  try {
    if (id) localStorage.setItem(storageKey, JSON.stringify({ uid, id }));
    else if (devicePreference(uid)) localStorage.removeItem(storageKey);
  } catch {}
}

function databaseRef(uid, id) {
  return window.__ref(window.__db, `v2/users/${uid}/pushSubscriptions/${id}`);
}

function setControls(message) {
  const enabled = Boolean(settings?.id);
  toggle.textContent = enabled ? "Kikapcsolás ezen az eszközön" : "Bekapcsolás ezen az eszközön";
  toggle.hidden = !settings;
  test.hidden = !enabled;
  topics.hidden = !enabled;
  status.textContent = message || (enabled
    ? "Ezen az eszközön be vannak kapcsolva a push-értesítések."
    : "Kapcsold be minden eszközödön, amelyiken jelzést szeretnél kapni.");
}

function keyBytes(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
}

function matchesKey(subscription, key) {
  const current = new Uint8Array(subscription?.options?.applicationServerKey || []);
  return current.length === key.length && current.every((byte, index) => byte === key[index]);
}

function usableSubscription(subscription, key) {
  return matchesKey(subscription, key) && (!subscription.expirationTime || subscription.expirationTime > Date.now());
}

function isCurrent(uid) {
  return !detaching && window.__auth?.currentUser?.uid === uid;
}

async function registerDevice(current) {
  const { uid, worker, key, localId } = current;
  let subscription = current.subscription;
  if (subscription && (!current.owned || !usableSubscription(subscription, key))) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ||= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys, expirationTime } = subscription.toJSON();
  const id = await sha256(endpoint);
  if (!isCurrent(uid)) return;
  rememberDevice(uid, id);
  Object.assign(current, { subscription, owned: true, localId: id });
  await window.__set(databaseRef(uid, id), { endpoint, keys, expiresAt: expirationTime || 0 });
  if (isCurrent(uid)) current.id = id;
  if (localId && localId !== id) void window.__set(databaseRef(uid, localId), null).catch(() => {});
}

async function loadSettings(user) {
  settings = null;
  toggle.hidden = test.hidden = topics.hidden = true;
  if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    status.textContent = "iPhone-on és iPaden a főképernyőre telepített appban kapcsolhatod be. Más eszközön használj push-értesítést támogató böngészőt.";
    return;
  }
  if (Notification.permission === "denied") {
    status.textContent = "Engedélyezd az értesítéseket az eszközöd böngésző- vagy alkalmazásbeállításaiban.";
    return;
  }

  status.textContent = "Push-értesítések betöltése…";
  try {
    const { uid } = user;
    const response = await fetch("/.netlify/functions/push-key", { signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error("push unavailable");
    const key = keyBytes((await response.json()).key);
    if (key.length !== 65 || key[0] !== 4) throw new Error("invalid push key");
    const worker = await navigator.serviceWorker.getRegistration() || await navigator.serviceWorker.register("/service-worker.js");
    const activeWorker = worker.active ? worker : await navigator.serviceWorker.ready;
    const subscription = await activeWorker.pushManager.getSubscription();
    const id = subscription ? await sha256(subscription.endpoint) : null;
    const localId = devicePreference(uid);
    const [saved, preferences] = await Promise.all([
      id && window.__get(databaseRef(uid, id)),
      window.__get(window.__ref(window.__db, `v2/users/${uid}/pushTopics`))
    ]);
    if (!isCurrent(uid)) return;
    const owned = saved?.exists() || (id && id === localId);
    const current = { uid, worker: activeWorker, key, subscription, owned, localId: owned ? id : localId, id: null };
    settings = current;
    for (const input of topicInputs) input.checked = preferences.val()?.[input.dataset.topic] !== false;
    if (Notification.permission === "granted" && saved?.exists() && usableSubscription(subscription, key)) {
      current.id = id;
      rememberDevice(uid, id);
    } else if (Notification.permission === "granted" && current.localId) {
      try {
        await registerDevice(current);
      } catch {
        if (isCurrent(uid)) setControls("Koppints a bekapcsolásra az eszköz újracsatlakoztatásához.");
        return;
      }
    }
    if (isCurrent(uid)) setControls();
  } catch {
    if (isCurrent(user.uid)) setControls("A push-szolgáltatás most nem érhető el. Próbáld újra később.");
  }
}

function syncSettings() {
  const user = window.__auth?.currentUser;
  if (!user || loading || detaching || toggle.disabled || test.disabled) return;
  loading = loadSettings(user).finally(() => { loading = null; });
}

window.__detachPushForSession = async () => {
  const user = window.__auth?.currentUser;
  if (!user || !("serviceWorker" in navigator)) return;
  detaching = true;
  const { uid } = user;
  try {
    const worker = await navigator.serviceWorker.getRegistration();
    const subscription = await worker?.pushManager?.getSubscription();
    const id = subscription && await sha256(subscription.endpoint);
    const savedIds = new Set([id, devicePreference(uid)].filter(Boolean));
    const deletions = Promise.allSettled([...savedIds].map(entry => window.__set(databaseRef(uid, entry), null)));
    const detached = subscription && (await subscription.unsubscribe() || !await worker.pushManager.getSubscription());
    const removed = await Promise.race([
      deletions.then(results => results.every(result => result.status === "fulfilled")),
      new Promise(resolve => setTimeout(() => resolve(false), 1500))
    ]);
    if (!detached && !removed) throw new Error("push unsubscribe failed");
    rememberDevice(uid, null);
    if (settings?.uid === uid) Object.assign(settings, { id: null, localId: null, subscription: null, owned: false });
  } finally {
    detaching = false;
  }
};

toggle.addEventListener("click", async () => {
  const current = settings;
  if (!current || !isCurrent(current.uid)) return;
  toggle.disabled = test.disabled = true;
  try {
    if (current.id) await window.__detachPushForSession();
    else await registerDevice(current);
    if (isCurrent(current.uid)) setControls();
  } catch {
    const message = Notification.permission === "denied"
      ? "Engedélyezd az értesítéseket az eszközöd böngésző- vagy alkalmazásbeállításaiban."
      : "A módosítás megszakadt. Ellenőrizd a kapcsolatot, majd próbáld újra.";
    if (isCurrent(current.uid)) setControls(message);
  } finally {
    toggle.disabled = test.disabled = false;
  }
});

test.addEventListener("click", async () => {
  const current = settings;
  const user = window.__auth?.currentUser;
  if (!current?.id || current.uid !== user?.uid) return;
  toggle.disabled = test.disabled = true;
  status.textContent = "Tesztértesítés küldése…";
  try {
    const response = await fetch("/.netlify/functions/push-test", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify({ uid: user.uid, id: current.id }),
      signal: AbortSignal.timeout(12000)
    });
    if (!isCurrent(current.uid)) return;
    if (response.status === 404 || response.status === 410) {
      await window.__detachPushForSession();
      setControls("Az eszközt újra kell csatlakoztatni. Kapcsold be a push-értesítéseket.");
    } else if (response.ok) {
      status.textContent = "A tesztet elküldtük. Nézd meg az eszközöd értesítéseit.";
    } else {
      throw new Error("push test failed");
    }
  } catch {
    if (isCurrent(current.uid)) status.textContent = "A teszt most nem küldhető el. Próbáld újra később.";
  } finally {
    toggle.disabled = test.disabled = false;
  }
});

for (const input of topicInputs) {
  input.addEventListener("change", async () => {
    const user = window.__auth?.currentUser;
    if (!user || settings?.uid !== user.uid) return;
    const prefs = Object.fromEntries(topicInputs.map(box => [box.dataset.topic, box.checked]));
    for (const box of topicInputs) box.disabled = true;
    try {
      await window.__update(window.__ref(window.__db, `v2/users/${user.uid}/pushTopics`), prefs);
    } catch {
      input.checked = !input.checked;
      status.textContent = "A jelzéstípus mentése megszakadt.";
    } finally {
      for (const box of topicInputs) box.disabled = false;
    }
  });
}

window.addEventListener("notification-settings-open", syncSettings);
window.addEventListener("app-content-ready", syncSettings);
window.addEventListener("online", syncSettings);
syncSettings();
