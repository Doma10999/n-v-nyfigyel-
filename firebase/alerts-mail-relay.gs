// Google Apps Script web app. Set the SHA-256 hex digest in NF_MAIL_RELAY_SECRET_SHA256.
function checkMailQuota() {
  return MailApp.getRemainingDailyQuota();
}

function doPost(event) {
  const result = { ok: false };
  try {
    const text = event.postData.contents;
    if (text.length > 1400) return relayResult_(result);
    const body = JSON.parse(text);
    const properties = PropertiesService.getScriptProperties();
    const digest = properties.getProperty("NF_MAIL_RELAY_SECRET_SHA256");
    const expected = digest || properties.getProperty("NF_MAIL_RELAY_SECRET");
    if (!/^[a-f0-9]{64}$/.test(expected || "") || typeof body.secret !== "string" ||
        !/^[a-f0-9]{64}$/.test(body.secret)) return relayResult_(result);
    const proof = digest ? Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, body.secret, Utilities.Charset.UTF_8)
      .map(function (byte) { return (byte & 255).toString(16).padStart(2, "0"); }).join("") : body.secret;
    if (!sameSecret_(proof, expected)) return relayResult_(result);
    if (typeof body.email !== "string" || body.email.length > 254 ||
        !/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(body.email) ||
        typeof body.body !== "string" || body.body.length > 480) return relayResult_(result);
    const subjects = {
      soil_low: "Szomjas a növényed!",
      battery_low: "Alacsony akkumulátorszint",
      battery_critical: "Kritikus akkumulátorszint",
      measurement_stale: "Rég érkezett mérés",
      air_bad: "Szellőztetés javasolt",
      mail_test: "Teszt e-mail"
    };
    if (!Object.prototype.hasOwnProperty.call(subjects, body.type) || MailApp.getRemainingDailyQuota() < 1) return relayResult_(result);

    MailApp.sendEmail({
      to: body.email,
      subject: "Növényfigyelő · " + subjects[body.type],
      body: body.body + "\n\nNövényfigyelő\nhttps://noveny-figyelo.netlify.app/",
      name: "Növényfigyelő"
    });
    result.ok = true;
  } catch (error) {
    console.warn("Növényfigyelő levélküldés sikertelen.");
  }
  return relayResult_(result);
}

function sameSecret_(left, right) {
  let mismatch = 0;
  for (let i = 0; i < right.length; i++) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
}

function relayResult_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
