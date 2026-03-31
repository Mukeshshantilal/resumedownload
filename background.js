/**
 * POSTs each harvested row to your Google Apps Script Web App (same origin allowed for extensions).
 */

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type !== "APPEND_SHEET_ROW") {
    return;
  }

  const url = message.url;
  if (!url || typeof url !== "string") {
    sendResponse({ ok: false, error: "Missing web app URL" });
    return;
  }

  const payload = {
    ...message.payload,
    collectedAt: new Date().toISOString(),
  };

  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
  })
    .then((r) => r.text())
    .then((text) => {
      try {
        const data = JSON.parse(text);
        sendResponse({ ok: !!data.ok, data });
      } catch {
        sendResponse({ ok: true, raw: text });
      }
    })
    .catch((err) => sendResponse({ ok: false, error: String(err) }));

  return true;
});
