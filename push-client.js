import { sha256 } from "./activation.js";

const toggle = document.getElementById("pushToggle");
const test = document.getElementById("pushTest");
const repair = document.getElementById("pushRepair");
const status = document.getElementById("pushStatus");
const topics = document.getElementById("pushTopics");
const topicInputs = [...topics.querySelectorAll("input")];
const storageKey = "noveny-v2-push-device";
let settings;
let loading;
let detaching = false;
let registering;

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
  repair.hidden = !settings || Notification.permission !== "granted";
  topics.hidden = !enabled;
  status.dataset.state = enabled ? "subscribed" : "unsubscribed";
  status.textContent = message || (enabled
    ? "Ez a készülék fel van iratkozva. A tesztértesítéssel ellenőrizheted a megjelenést."
    : settings && Notification.permission === "granted"
      ? "Az értesítési engedély megvan, de ez a készülék nincs feliratkozva. Koppints a bekapcsolásra vagy az újracsatlakoztatásra."
      : "Kapcsold be minden készülékeden, amelyiken jelzést szeretnél kapni.");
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

function setBusy(busy) {
  toggle.disabled = test.disabled = repair.disabled = busy;
}

function pushError(error) {
  if (Notification.permission === "denied") return "Az értesítések le vannak tiltva. Engedélyezd őket a telefon böngésző- vagy alkalmazásbeállításaiban, majd nyisd meg újra ezt az oldalt.";
  if (error?.name === "NotAllowedError") return "A böngésző nem engedélyezte a feliratkozást. Koppints újra a bekapcsolásra, és engedélyezd az értesítéseket.";
  if (error?.code === "PERMISSION_DENIED" || error?.code === "permission-denied") return "A feliratkozást nem sikerült a fiókodhoz menteni. Jelentkezz be újra, majd próbáld meg ismét.";
  if (!navigator.onLine) return "Nincs internet. Csatlakozz, majd próbáld újra az értesítések bekapcsolását.";
  return "A push-kapcsolat nem jött létre. Koppints az újracsatlakoztatásra; a meglévő telefonos engedély önmagában még nem elég.";
}

async function registerDevice(current, { renew = false } = {}) {
  if (registering) return registering;
  const operation = (async () => {
    const { uid, worker, key, localId } = current;
    let subscription = await worker.pushManager.getSubscription();
    if (subscription && (renew || !current.owned || !usableSubscription(subscription, key))) {
      const removed = await subscription.unsubscribe();
      if (!removed && await worker.pushManager.getSubscription()) throw new Error("unsubscribe failed");
      current.id = null;
      current.subscription = null;
      subscription = null;
    }
    if (!subscription) current.id = null;
    subscription ||= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const { endpoint, keys, expirationTime } = subscription.toJSON();
    const id = await sha256(endpoint);
    if (!isCurrent(uid)) return;
    // Remember explicit opt-in even if the network write fails, so a later visit can repair it.
    rememberDevice(uid, id);
    Object.assign(current, { subscription, owned: true, localId: id });
    await window.__set(databaseRef(uid, id), { endpoint, keys, expiresAt: expirationTime || 0 });
    if (isCurrent(uid)) current.id = id;
    if (localId && localId !== id) void window.__set(databaseRef(uid, localId), null).catch(() => {});
  })();
  registering = operation;
  try { return await operation; }
  finally { if (registering === operation) registering = null; }
}

async function loadSettings(user) {
  settings = null;
  toggle.hidden = test.hidden = repair.hidden = topics.hidden = true;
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
      const savedValue = saved.val();
      const actual = subscription.toJSON();
      if (savedValue.endpoint !== actual.endpoint || savedValue.keys?.p256dh !== actual.keys?.p256dh || savedValue.keys?.auth !== actual.keys?.auth) {
        await registerDevice(current);
      } else {
        current.id = id;
        rememberDevice(uid, id);
      }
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
    if (registering) await Promise.race([registering.catch(() => {}), new Promise(resolve => setTimeout(resolve, 1500))]);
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
  setBusy(true);
  try {
    if (current.id) await window.__detachPushForSession();
    else {
      // Permission must be requested directly from the user's tap, before any network work.
      if (Notification.permission === "default" && await Notification.requestPermission() !== "granted") {
        setControls("Az értesítési engedély nem lett megadva. A bekapcsolás gombbal újra megpróbálhatod.");
        return;
      }
      await registerDevice(current);
    }
    if (isCurrent(current.uid)) setControls();
  } catch (error) {
    if (isCurrent(current.uid)) setControls(pushError(error));
  } finally {
    setBusy(false);
  }
});

repair.addEventListener("click", async () => {
  const current = settings;
  if (!current || !isCurrent(current.uid)) return;
  setBusy(true);
  status.textContent = "A készülék újracsatlakoztatása…";
  try {
    await registerDevice(current, { renew: true });
    if (isCurrent(current.uid)) setControls("A készülék push-kapcsolatát újramentettük. Most küldj tesztértesítést.");
  } catch (error) {
    if (isCurrent(current.uid)) setControls(pushError(error));
  } finally { setBusy(false); }
});

test.addEventListener("click", async () => {
  const current = settings;
  const user = window.__auth?.currentUser;
  if (!current?.id || current.uid !== user?.uid) return;
  setBusy(true);
  status.textContent = "Tesztértesítés küldése…";
  try {
    // Reconcile this browser with the server before testing; never detach the other devices.
    await registerDevice(current);
    let response, refreshToken = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!isCurrent(current.uid)) return;
      response = await fetch("/.netlify/functions/push-test", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken(refreshToken)}` },
        body: JSON.stringify({ uid: user.uid, id: current.id }),
        signal: AbortSignal.timeout(12000)
      });
      if (!isCurrent(current.uid)) return;
      if (response.ok || attempt) break;
      if (response.status === 404 || response.status === 410) {
        await registerDevice(current, { renew: response.status === 410 });
      } else if (response.status === 401 || response.status === 403) refreshToken = true;
      else break;
    }
    if (response.ok) {
      status.dataset.state = "test-accepted";
      status.textContent = "A push-szolgáltató átvette a tesztértesítést. Ha ezen a készüléken nem jelenik meg, ellenőrizd a telefon értesítési beállításait az alábbi útmutató szerint.";
    } else if (response.status === 401 || response.status === 403) {
      setControls("A fiók ellenőrzése nem sikerült. Jelentkezz be újra ezen a készüléken, majd küldj új tesztet.");
    } else if (response.status === 429) {
      setControls("Túl sok teszt indult. Várj egy percet, majd próbáld újra.");
    } else {
      setControls("A tesztet a push-szolgáltató nem vette át. Próbáld az újracsatlakoztatást, majd küldj új tesztet.");
    }
  } catch (error) {
    if (isCurrent(current.uid)) setControls(pushError(error));
  } finally { setBusy(false); }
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
window.addEventListener("focus", syncSettings);
document.addEventListener("visibilitychange", () => { if (!document.hidden) syncSettings(); });
syncSettings();
