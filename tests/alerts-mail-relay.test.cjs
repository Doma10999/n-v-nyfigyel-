const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const source = readFileSync(resolve(__dirname, "../firebase/alerts-mail-relay.gs"), "utf8");

test("mail relay authenticates before sending and accepts plant warnings", () => {
  const secret = "01".repeat(32);
  const sha256 = value => createHash("sha256").update(value).digest();
  const messages = [];
  const relay = {
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: key => key === "NF_MAIL_RELAY_SECRET_SHA256" ? sha256(secret).toString("hex") : null })
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" }, Charset: { UTF_8: "UTF_8" },
      computeDigest: (_, value) => [...sha256(value)]
    },
    MailApp: { getRemainingDailyQuota: () => 10, sendEmail: message => messages.push(message) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: text => ({ setMimeType: () => JSON.parse(text) }) }
  };
  runInNewContext(source, relay);
  const send = options => relay.doPost({ postData: { contents: JSON.stringify({
    secret, email: "plant@example.test", type: "battery_low", body: "A töltöttség 12%.", ...options
  }) } }).ok;

  assert.equal(send({ secret: "ff".repeat(32) }), false);
  assert.equal(send({ email: "one@example.test,two@example.test" }), false);
  assert.equal(send({ type: "unknown" }), false);
  assert.equal(messages.length, 0);
  assert.equal(send(), true);
  assert.equal(send({ type: "measurement_stale" }), true);
  assert.match(messages[0].subject, /Akkumulátorszint/i);
  assert.match(messages[1].subject, /Rég érkezett/);
});
