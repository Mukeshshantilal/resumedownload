/**
 * LinkedIn Hiring — sidebar applicant list + optional sequential harvest:
 * opens each applicant detail URL (full navigation), waits, then reads resume link + name.
 */

const SELECTORS = {
  /** Legacy; prefer findApplicantNameHeading() for current LinkedIn SDUI. */
  applicantHeader: ".hiring-applicant-header h1",
  /** Legacy PDF download (ambry) */
  resumeDownloadLink:
    'a[href*="ambry"][aria-label*="Download"][aria-label*="resume"]',
  resumeDownloadLinkLoose: 'a[href*="ambry"][aria-label*="Download"]',
  /** New hiring UI: query-param links on /hiring/applicants/ */
  resumeApplicationLink:
    'a[href*="/hiring/applicants/"][href*="applicationId"], a[href*="applicationId"][href*="jobId"]',
  listContainer:
    ".hiring-applicants__list-container, .hiring-applicants__list, [class*='hiring-applicants__list']",
  /** Lazy-loaded sidebar (LinkedIn Recruiter / Hiring) */
  applicantListCollection: '[data-test-id="applicantListCollection"]',
  lazyColumn: '[data-component-type="lazycolumn"]',
  /** Screening Q&A accordion (stable id / componentkey from LinkedIn hiring UI; casing varies) */
  screeningExpanded:
    "#AccordionInternalscreeningQuestionsState_expanded_content, #AccordionInternalScreeningQuestionsState_expanded_content, [id*='ScreeningQuestionsState_expanded_content' i], [componentkey*='ScreeningQuestionsState_expanded_content' i]",
  /** Collapsed screening accordion (click to reveal Q&A) */
  screeningAccordionClosed:
    '[componentkey*="ScreeningQuestionsState_closed"], [componentkey*="screeningQuestionsState_closed"]',
  /** Resume modal (SDUI) — "Resume" opens dialog; preview loads inside */
  resumeViewer:
    '[data-sdui-screen*="ResumeViewer"], [data-sdul-screen*="ResumeViewer"]',
};

const STORAGE_KEY = "linkedinResumeHarvest_v1";
/** Persists sidebar applicant list across full page loads (harvest navigates each profile). */
const APPLICANTS_CACHE_KEY = "linkedinApplicantsCache_v1";

/** Job id from path or ?jobId= (new hiring URLs use query params). */
function parseJobIdFromPath() {
  const m = location.pathname.match(/\/hiring\/jobs\/(\d+)\//);
  if (m) return m[1];
  try {
    const q = new URLSearchParams(location.search).get("jobId");
    return q || null;
  } catch {
    return null;
  }
}

/** New URLs: /hiring/applicants/?applicationId=…&jobId=… */
function parseIdsFromSearchParams(url) {
  try {
    const u = typeof url === "string" ? new URL(url, location.origin) : url;
    const sp = u.searchParams;
    const jobId = sp.get("jobId");
    const applicationId = sp.get("applicationId");
    if (jobId && applicationId) {
      return { jobId, applicantId: applicationId };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Google Apps Script Web App URL (Deploy → Web app → copy URL, must end with /exec).
 * Leave "" to skip sending rows to Sheets (console only).
 */
// live url
// const GOOGLE_SHEET_WEB_APP_URL =
//   "https://script.google.com/macros/s/AKfycbwVphvPWdN6SJOdtGM4poQ-nhCt8v-M6XojMaOirZQUbotaqLt0hWohGyNHBdVcFmXlKA/exec";

// development url
const GOOGLE_SHEET_WEB_APP_URL =
  "https://script.google.com/macros/s/AKfycbwJUJONWShG_tFxU5-aSnhBX011Yif2hYZ9QXqiYJ15r628Pq0pRNvf4lM07uFWCTwP_g/exec";

function sendRowToGoogleSheet(row) {
  if (!GOOGLE_SHEET_WEB_APP_URL) return;

  chrome.runtime.sendMessage(
    {
      type: "APPEND_SHEET_ROW",
      url: GOOGLE_SHEET_WEB_APP_URL,
      payload: {
        name: row.name,
        detailUrl: row.detailUrl,
        resumeUrl: row.resumeUrl,
        screeningQuestionsJson: row.screeningQuestionsJson || "[]",
      },
    },
    (resp) => {
      if (chrome.runtime.lastError) {
        console.warn(
          "[LinkedIn Resume] Sheet:",
          chrome.runtime.lastError.message,
        );
        return;
      }
      if (resp && resp.ok === false) {
        console.warn("[LinkedIn Resume] Sheet append failed:", resp);
        return;
      }
      console.log("[LinkedIn Resume] Row saved to Google Sheet.");
    },
  );
}

/** Pause after each page loads before looking for resume (ms). */
const DEFAULT_POST_LOAD_DELAY_MS = 2000;
/** Pause before navigating to the next applicant (ms). */
const DEFAULT_BETWEEN_NAV_DELAY_MS = 4000;
/** Max wait for resume entry (button/link) on applicant detail. */
const RESUME_WAIT_MS = 45000;
/** Max wait for resume dialog + lazy preview image after click. */
const RESUME_DIALOG_AND_PREVIEW_MS = 40000;

/**
 * Job + applicant IDs from a hiring URL path.
 * LinkedIn sometimes omits a trailing slash after the applicant id — older regex missed those.
 */
function parseHiringIdsFromPath(pathname) {
  const p = String(pathname);
  const jobM = p.match(/\/hiring\/jobs\/(\d+)\//);
  const appM = p.match(/\/applicants\/(\d+)/);
  if (!jobM || !appM) return null;
  return { jobId: jobM[1], applicantId: appM[1] };
}

function parseHiringIds() {
  const fromPath = parseHiringIdsFromPath(location.pathname);
  if (fromPath) return fromPath;
  return parseIdsFromSearchParams(new URL(location.href));
}

/** Path-style /hiring/jobs/…/applicants/… OR query-style applicationId + jobId */
function parseApplicantIdsFromHref(href) {
  if (!href) return null;
  try {
    const u = new URL(href, location.origin);
    const fromPath = parseHiringIdsFromPath(u.pathname);
    if (fromPath) return fromPath;
    return parseIdsFromSearchParams(u);
  } catch {
    return null;
  }
}

function normalizeApplicantLinkHref(a) {
  const raw = a.getAttribute("href");
  if (!raw) return null;
  try {
    return new URL(raw, location.origin).href;
  } catch {
    return null;
  }
}

function nameFromDownloadAria(label) {
  if (!label) return null;
  const t = label.trim();
  const patterns = [
    /^Download\s+(.+?)'s\s+resume$/i,
    /^View\s+(.+?)'s\s+resume$/i,
    /^Open\s+(.+?)'s\s+resume$/i,
    /^(.+?)'s\s+resume$/i,
    /resume\s+for\s+(.+?)\s*$/i,
  ];
  for (const re of patterns) {
    const m = re.exec(t);
    if (m?.[1]) {
      const n = m[1].replace(/\s+/g, " ").trim();
      if (n.length > 0 && n.length < 120) return n;
    }
  }
  return null;
}

/** LinkedIn sometimes shows "Applicant 38290…" in the header while the real name is in a lockup. */
function isPlaceholderApplicantName(name) {
  if (!name || typeof name !== "string") return true;
  const t = name.replace(/\s+/g, " ").trim();
  if (t.length === 0) return true;
  return /^Applicant\s+\d+$/i.test(t);
}

function isGenericUiAriaLabel(text) {
  const t = String(text).replace(/\s+/g, " ").trim().toLowerCase();
  if (!t) return true;
  const bad = [
    "menu",
    "close",
    "dismiss",
    "back",
    "skip",
    "next",
    "open",
    "more",
    "show",
    "hide",
    "expand",
    "collapse",
    "search",
    "filter",
    "sort",
    "tap to",
    "click to",
  ];
  return bad.some((b) => t === b || t.startsWith(b + " "));
}

/** True for a short display string that could be a person name (not job chrome, not URLs). */
function isLikelyPersonDisplayName(line) {
  if (!line || typeof line !== "string") return false;
  const t = line.replace(/\s+/g, " ").trim();
  if (t.length < 2 || t.length > 120) return false;
  if (isPlaceholderApplicantName(t)) return false;
  if (/^https?:\/\//i.test(t)) return false;
  if (/\b(resume|download|application|screening)\b/i.test(t)) return false;
  if (/\s*[•·|]\s*/.test(t)) return false;
  if (!/[a-zA-Z]/.test(t)) return false;
  return true;
}

function parseNameFromViewProfileAria(aria) {
  const m = /^View\s+(.+?)(?:'s)?\s+profile$/i.exec(String(aria || "").trim());
  return m?.[1] ? m[1].replace(/\s+/g, " ").trim() : null;
}

/**
 * LinkedIn Hiring SDUI often puts the real name in profile header chrome, not in h1 / lockup classes:
 * - `a[href*="/in/"]` with a `<p>` child, or
 * - a parent `div` with `aria-label="First Last"` (same text as the `<p>`).
 */
function findApplicantNameFromProfileChrome(scope) {
  const root =
    scope ||
    document.querySelector(
      '[data-sdui-screen*="hiring.appeval.ApplicantDetail"]',
    ) ||
    document.querySelector('[data-sdui-screen*="ApplicantDetail"]') ||
    document.querySelector('[data-sdul-screen*="ApplicantDetail"]') ||
    document.querySelector('[componentkey*="ApplicantDetail"]') ||
    getApplicantDetailPane() ||
    document.body;

  const profileAnchors = [];
  for (const a of root.querySelectorAll('a[href*="/in/"]')) {
    const href = a.getAttribute("href") || "";
    if (!href.includes("/in/")) continue;
    if (/\/company\/|\/school\/|\/showcase\//i.test(href)) continue;
    profileAnchors.push(a);
  }

  for (const a of profileAnchors) {
    for (const p of a.querySelectorAll("p")) {
      const line =
        p.innerText
          ?.split(/\n/)
          .map((s) => s.trim())
          .filter(Boolean)[0] || "";
      if (line && isLikelyPersonDisplayName(line)) return line;
    }
    const firstLine =
      a.innerText
        ?.split(/\n/)
        .map((s) => s.trim())
        .filter(Boolean)[0] || "";
    if (
      firstLine &&
      isLikelyPersonDisplayName(firstLine) &&
      !/^view\s+/i.test(firstLine)
    ) {
      return firstLine;
    }
  }

  for (const a of profileAnchors.slice(0, 5)) {
    let el = a.parentElement;
    for (let d = 0; d < 10 && el; d++) {
      const al = el.getAttribute?.("aria-label");
      if (al) {
        const fromView = parseNameFromViewProfileAria(al);
        if (fromView && !isPlaceholderApplicantName(fromView)) return fromView;
        if (isLikelyPersonDisplayName(al) && !isGenericUiAriaLabel(al))
          return al.trim();
      }
      el = el.parentElement;
    }
  }

  for (const el of root.querySelectorAll("[aria-label]")) {
    const al = el.getAttribute("aria-label") || "";
    const fromView = parseNameFromViewProfileAria(al);
    if (fromView && !isPlaceholderApplicantName(fromView)) return fromView;
    if (
      !isLikelyPersonDisplayName(al) ||
      isGenericUiAriaLabel(al) ||
      al.length > 80
    )
      continue;
    return al.trim();
  }

  return null;
}

function getApplicantDetailPane() {
  return (
    document.querySelector(".scaffold-layout__detail--main") ||
    document.querySelector(
      ".scaffold-layout__detail:not(.scaffold-layout__detail--aside)",
    ) ||
    document.querySelector('[data-sdui-screen*="ApplicantDetail"]') ||
    document.querySelector('[data-sdul-screen*="ApplicantDetail"]') ||
    document.querySelector('[componentkey*="ApplicantDetail"]') ||
    document.querySelector(".scaffold-layout__detail") ||
    null
  );
}

/**
 * Name in entity lockup / card title (often correct when h1 is "Applicant {id}").
 */
function findApplicantNameFromLockup(scope) {
  const root = scope || getApplicantDetailPane() || document.body;
  const selectors = [
    ".artdeco-entity-lockup__title",
    ".hiring-people-card__title",
    "[class*='entity-lockup__title']",
    "[class*='people-card__title']",
    "[class*='lockup__title']",
    "[data-anonymize='person-name']",
  ];
  for (const sel of selectors) {
    for (const el of root.querySelectorAll(sel)) {
      const line =
        el.innerText
          ?.split(/\n/)
          .map((s) => s.trim())
          .filter(Boolean)[0] || "";
      if (
        line.length > 1 &&
        line.length < 120 &&
        !isPlaceholderApplicantName(line) &&
        !/^https?:\/\//i.test(line)
      ) {
        return line;
      }
    }
  }
  return null;
}

function parseNameFromHeader(el) {
  if (!el) return null;
  const raw = el.innerText || "";
  const lines = raw
    .split(/\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const firstLine of lines) {
    const cleaned = firstLine
      .replace(/'s\s+application\s*$/i, "")
      .replace(/\s*\|\s+.*/u, "")
      .replace(/\s*[•·]\s+.*/u, "")
      .trim();
    if (!cleaned) continue;
    if (!isPlaceholderApplicantName(cleaned)) return cleaned;
  }
  return null;
}

/**
 * LinkedIn Hiring SDUI often drops `.hiring-applicant-header`; name lives under ApplicantDetail.
 */
function findApplicantNameHeading() {
  const selectors = [
    ".hiring-applicant-header h1",
    '[data-sdui-screen*="ApplicantDetail"] h1',
    '[data-sdul-screen*="ApplicantDetail"] h1',
    '[data-sdui-screen*="hiring.appeval.ApplicantDetail"] h1',
    '[componentkey*="ApplicantDetail"] h1',
    '[data-sdui-screen*="ApplicantDetail_Applicant"] h1',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el?.innerText?.trim()) return el;
  }

  const roots = [
    document.querySelector('[data-sdui-screen*="ApplicantDetail"]'),
    document.querySelector('[data-sdul-screen*="ApplicantDetail"]'),
    document.querySelector('[componentkey*="ApplicantDetail"]'),
    document.querySelector('[data-sdul-screen*="ApplicantDetail"]'),
  ];
  for (const root of roots) {
    if (!root) continue;
    const h1 = root.querySelector(":scope h1");
    if (h1?.innerText?.trim()) return h1;
  }

  const detailPane = getApplicantDetailPane();
  if (detailPane) {
    for (const h1 of detailPane.querySelectorAll("h1")) {
      const t = parseNameFromHeader(h1);
      if (t) return h1;
      const raw = (h1.innerText || "").trim();
      if (raw && !isPlaceholderApplicantName(raw.split(/\n/)[0]?.trim())) {
        return h1;
      }
    }
  }

  const loose = document.querySelector(
    '.scaffold-layout__detail h1, [class*="ApplicantDetail"] h1',
  );
  if (loose?.innerText?.trim()) return loose;

  return null;
}

/** Wait until profile chrome is ready: visible name heading OR Resume entry (new SDUI). */
async function waitForApplicantDetailReady(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (findApplicantNameHeading()) return true;
    if (findResumeLink()) return true;
    await sleep(200);
  }
  return false;
}

function findResumeLink() {
  const ambry =
    document.querySelector(SELECTORS.resumeDownloadLink) ||
    document.querySelector(SELECTORS.resumeDownloadLinkLoose);
  if (ambry?.href) return ambry;

  const scope =
    document.querySelector('[componentkey*="ApplicantDetail"]') ||
    document.querySelector('[data-sdui-screen*="ApplicantDetail"]') ||
    document.querySelector('[data-sdul-screen*="ApplicantDetail"]') ||
    document.body;

  const candidates = scope.querySelectorAll(
    'a[href*="applicationId"], a[href*="/hiring/applicants/"]',
  );
  for (const a of candidates) {
    const href = a.getAttribute("href") || "";
    if (!href.includes("applicationId") || !href.includes("jobId")) continue;
    const al = (a.getAttribute("aria-label") || "").toLowerCase();
    const t = (a.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (
      al.includes("resume") ||
      al.includes("download") ||
      t === "resume" ||
      t.includes("resume")
    ) {
      return a;
    }
  }

  for (const a of candidates) {
    const href = a.getAttribute("href") || "";
    if (href.includes("applicationId") && href.includes("jobId")) {
      return a;
    }
  }

  return document.querySelector(SELECTORS.resumeApplicationLink);
}

/** Combined selector for waitUntil resume UI is present (ambry or new query-param links). */
function getResumeLinkWaitSelector() {
  return [
    SELECTORS.resumeDownloadLink,
    SELECTORS.resumeDownloadLinkLoose,
    SELECTORS.resumeApplicationLink,
    'a[href*="ambry"]',
    'a[href*="applicationId"][href*="jobId"]',
  ].join(", ");
}

function getApplicantName(resumeLink) {
  const fromHeader = parseNameFromHeader(findApplicantNameHeading());
  if (fromHeader) return fromHeader;
  const fromLockup = findApplicantNameFromLockup();
  if (fromLockup) return fromLockup;
  const fromProfileChrome = findApplicantNameFromProfileChrome();
  if (fromProfileChrome) return fromProfileChrome;
  return nameFromDownloadAria(resumeLink?.getAttribute("aria-label"));
}

function waitForElement(selector, timeoutMs = 20000) {
  const existing = document.querySelector(selector);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      const el = document.querySelector(selector);
      if (el) {
        clearInterval(timer);
        resolve(el);
        return;
      }
      if (Date.now() > deadline) {
        clearInterval(timer);
        reject(new Error(`Timeout waiting for: ${selector}`));
      }
    }, 300);
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function collectApplicantInfo() {
  const ids = parseHiringIds();
  const resumeLink = findResumeLink();
  const name = getApplicantName(resumeLink);
  const resumeUrl = resumeLink?.href || null;

  return {
    jobId: ids?.jobId ?? null,
    applicantId: ids?.applicantId ?? null,
    name,
    resumeUrl,
    resumeAriaLabel: resumeLink?.getAttribute("aria-label") ?? null,
  };
}

function isResumeDialogOpen() {
  return !!(
    document.querySelector(SELECTORS.resumeViewer) ||
    document.querySelector('[role="dialog"] img[src*="dms/prv"]') ||
    document.querySelector('[aria-modal="true"]')
  );
}

/**
 * Wait until resume preview image appears (lazy) or times out.
 */
async function waitForResumePreviewImage(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const imgs = document.querySelectorAll(
      'img[src*="dms/prv"], img[src*="linkedin.com/dms/"]',
    );
    for (const img of imgs) {
      const loaded = img.getAttribute("data-loaded") === "true";
      const hasSrc = !!img.getAttribute("src")?.includes("dms");
      if (hasSrc && (loaded || img.complete || img.naturalWidth > 0)) {
        return img;
      }
    }
    await sleep(200);
  }
  return document.querySelector('img[src*="dms/prv"]');
}

function findResumeDownloadInDialog() {
  const viewer = document.querySelector(SELECTORS.resumeViewer);
  const dialog = document.querySelector('[role="dialog"]');
  const scope = viewer || dialog || document;
  return (
    scope.querySelector('a[href*="ambry"]') ||
    document.querySelector('[role="dialog"] a[href*="ambry"]')
  );
}

function tryCloseResumeDialog() {
  const close = document.querySelector(
    '[role="dialog"] button[aria-label*="Close"], [role="dialog"] button[aria-label*="Dismiss"]',
  );
  close?.click();
}

/**
 * Clicks "Resume" if needed, waits for dialog + preview, returns best URL (ambry / Download / preview image).
 */
async function openResumeDialogAndResolveUrl() {
  const ambryPage =
    document.querySelector(SELECTORS.resumeDownloadLink) ||
    document.querySelector(SELECTORS.resumeDownloadLinkLoose);
  if (ambryPage?.href?.includes("ambry")) {
    return {
      name: getApplicantName(ambryPage),
      resumeUrl: ambryPage.href,
      resumeAriaLabel: ambryPage.getAttribute("aria-label"),
    };
  }

  const launch = findResumeLink();
  if (!launch) {
    throw new Error("Resume button/link not found");
  }

  let name = getApplicantName(launch);

  if (!isResumeDialogOpen()) {
    launch.click();
    await sleep(500);
  }

  try {
    await waitForElement(
      `${SELECTORS.resumeViewer}, [role="dialog"]`,
      RESUME_DIALOG_AND_PREVIEW_MS,
    );
  } catch {
    await waitForElement('[role="dialog"]', 8000).catch(() => {});
  }

  await waitForResumePreviewImage(RESUME_DIALOG_AND_PREVIEW_MS);
  await sleep(500);

  if (!name || isPlaceholderApplicantName(name)) {
    name = getApplicantName(launch);
  }

  const dl = findResumeDownloadInDialog();
  if (dl?.href?.includes("ambry")) {
    return {
      name: name || getApplicantName(dl),
      resumeUrl: dl.href,
      resumeAriaLabel: dl.getAttribute("aria-label"),
    };
  }

  const img =
    document.querySelector('img[src*="dms/prv"][data-loaded="true"]') ||
    document.querySelector('img[src*="linkedin.com/dms/prv"]');
  if (img?.src) {
    return {
      name: name || getApplicantName(launch),
      resumeUrl: img.src,
      resumeAriaLabel: "resume-preview-image",
    };
  }

  return {
    name: name || getApplicantName(launch),
    resumeUrl: launch.href || null,
    resumeAriaLabel: launch.getAttribute("aria-label"),
  };
}

/**
 * Harvest only: clicks Resume, waits for dialog + preview, resolves ambry/preview URL.
 * Do not call while browsing — use {@link collectApplicantInfo} instead (no clicks).
 */
async function collectApplicantInfoAsync() {
  const ids = parseHiringIds();
  if (!ids?.applicantId) {
    return {
      jobId: null,
      applicantId: null,
      name: null,
      resumeUrl: null,
      resumeAriaLabel: null,
    };
  }

  const resolved = await openResumeDialogAndResolveUrl();
  tryCloseResumeDialog();
  await sleep(350);

  let name = resolved.name;
  if (!name || isPlaceholderApplicantName(name)) {
    name = getApplicantName(findResumeLink());
  }

  return {
    jobId: ids.jobId,
    applicantId: ids.applicantId,
    name,
    resumeUrl: resolved.resumeUrl,
    resumeAriaLabel: resolved.resumeAriaLabel,
  };
}

function applicantDetailScope() {
  return (
    document.querySelector('[componentkey*="ApplicantDetail"]') ||
    document.querySelector('[data-sdui-screen*="ApplicantDetail"]') ||
    document.querySelector('[data-sdul-screen*="ApplicantDetail"]') ||
    document.querySelector(".scaffold-layout__detail") ||
    document.body
  );
}

function findScreeningAccordionExpandedByStableId() {
  const matches = (s) =>
    /AccordionInternal/i.test(s) &&
    /ScreeningQuestionsState_expanded_content/i.test(s);

  for (const el of document.querySelectorAll("[id]")) {
    const id = el.getAttribute("id") || "";
    if (matches(id)) return el;
  }
  for (const el of document.querySelectorAll("[componentkey]")) {
    const ck = el.getAttribute("componentkey") || "";
    if (matches(ck)) return el;
  }
  return null;
}

/**
 * True if a line is LinkedIn's "Ideal answer" label (spacing/colon variants).
 */
function isIdealAnswerLine(text) {
  const t = String(text || "")
    .replace(/\s+/g, " ")
    .replace(/[：﹕]/g, ":")
    .trim();
  return /^ideal\s+answer\s*:?\s*/i.test(t);
}

/**
 * Among possible expanded panels, prefer one that actually contains screening text.
 */
function pickBestScreeningRoot(candidates) {
  const uniq = [...new Set(candidates.filter(Boolean))];
  if (uniq.length === 0) return null;
  const scored = uniq.map((el) => {
    const t = (el.innerText || "").replace(/\s+/g, " ");
    const hasIdeal = /ideal\s+answer/i.test(t);
    const rect = el.getBoundingClientRect?.();
    const visible =
      rect &&
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom > 0 &&
      rect.right > 0;
    return { el, hasIdeal, visible, pCount: el.querySelectorAll("p").length };
  });
  scored.sort((a, b) => {
    if (a.hasIdeal !== b.hasIdeal) return a.hasIdeal ? -1 : 1;
    if (a.visible !== b.visible) return a.visible ? -1 : 1;
    return b.pCount - a.pCount;
  });
  return scored[0].el;
}

function collectScreeningRootCandidates() {
  const found = [];

  const push = (el) => {
    if (el) found.push(el);
  };

  push(findScreeningAccordionExpandedByStableId());

  const selectors = [
    "#AccordionInternalscreeningQuestionsState_expanded_content",
    "#AccordionInternalScreeningQuestionsState_expanded_content",
    "[id*='ScreeningQuestionsState_expanded_content' i]",
    "[componentkey*='ScreeningQuestionsState_expanded_content' i]",
    "[id*='creeningQuestionsState_expanded_content']",
    "[componentkey*='creeningQuestionsState_expanded_content']",
    "[id*='AccordionInternalScreeningQuestions'][id*='expanded_content']",
    "[id*='AccordionInternal'][id*='ScreeningQuestions'][id*='expanded']",
  ];
  for (const sel of selectors) {
    try {
      push(document.querySelector(sel));
    } catch {
      /* [attr*=val i] unsupported */
    }
  }

  for (const el of document.querySelectorAll(
    '[id*="creening"], [id*="AccordionInternal"], [id*="ScreeningQuestions"]',
  )) {
    const id = el.getAttribute("id") || "";
    if (/ScreeningQuestionsState_expanded_content/i.test(id)) push(el);
  }
  for (const el of document.querySelectorAll("[componentkey]")) {
    const ck = el.getAttribute("componentkey") || "";
    if (/ScreeningQuestionsState_expanded_content/i.test(ck)) push(el);
  }

  return found;
}

function findScreeningQuestionsRoot() {
  const candidates = collectScreeningRootCandidates();
  const best = pickBestScreeningRoot(candidates);
  if (best) return best;

  const legacy = [
    "#AccordionInternalscreeningQuestionsState_expanded_content",
    "#AccordionInternalScreeningQuestionsState_expanded_content",
    "[id*='ScreeningQuestionsState_expanded_content' i]",
    "[componentkey*='ScreeningQuestionsState_expanded_content' i]",
    "[id*='creeningQuestionsState_expanded_content']",
    "[componentkey*='creeningQuestionsState_expanded_content']",
    "[id*='AccordionInternalScreeningQuestions'][id*='expanded_content']",
    "[id*='AccordionInternal'][id*='ScreeningQuestions'][id*='expanded']",
  ];
  for (const sel of legacy) {
    try {
      const el = document.querySelector(sel);
      if (el) return el;
    } catch {
      /* [attr*=val i] unsupported in very old engines */
    }
  }

  for (const el of document.querySelectorAll(
    '[id*="creening"], [id*="AccordionInternal"], [id*="ScreeningQuestions"]',
  )) {
    const id = el.getAttribute("id") || "";
    if (/ScreeningQuestionsState_expanded_content/i.test(id)) return el;
  }
  for (const el of document.querySelectorAll("[componentkey]")) {
    const ck = el.getAttribute("componentkey") || "";
    if (/ScreeningQuestionsState_expanded_content/i.test(ck)) return el;
  }

  return findScreeningQuestionsRootFromHeading();
}

/**
 * When stable ids are absent, find the panel under the "Screening question responses" heading.
 */
function findScreeningQuestionsRootFromHeading() {
  const h2 = [...document.querySelectorAll("h2")].find((h) =>
    /screening question responses/i.test(h.textContent || ""),
  );
  if (!h2) return null;

  const accordion =
    h2.closest("[data-component-type]") ||
    h2.closest('[class*="accordion"]') ||
    h2.parentElement?.parentElement;
  if (accordion) {
    const panel = accordion.querySelector(
      '[id*="expanded_content"], [componentkey*="expanded_content"], [componentkey*="ScreeningQuestionsState_expanded"]',
    );
    if (panel) return panel;
  }

  let el = h2.parentElement;
  for (let i = 0; i < 12 && el; i += 1) {
    const t = el.innerText || "";
    if (
      /ideal\s+answer/i.test(t) &&
      t.length > 40 &&
      el.querySelectorAll("p, span").length >= 4
    ) {
      return el;
    }
    el = el.parentElement;
  }

  return null;
}

/** True when expanded panel has real Q&A (not an empty placeholder). */
function hasScreeningContentVisible() {
  const root = findScreeningQuestionsRoot();
  if (root) {
    const t = root.innerText || "";
    if (/ideal\s+answer/i.test(t) && t.length > 20) return true;
  }

  const scope = applicantDetailScope();
  if (!scope) return false;
  const st = scope.innerText || "";
  return (
    /ideal\s+answer/i.test(st) &&
    /screening question responses/i.test(st) &&
    st.length > 30
  );
}

/**
 * Finds collapsed accordion node (componentkey casing varies in production).
 */
function findScreeningAccordionClosedElement() {
  const quick = document.querySelector(SELECTORS.screeningAccordionClosed);
  if (quick) return quick;
  for (const el of document.querySelectorAll("[componentkey]")) {
    const ck = el.getAttribute("componentkey") || "";
    if (/ScreeningQuestionsState_closed/i.test(ck)) return el;
  }
  return null;
}

function screeningAccordionIsCollapsed() {
  return !!findScreeningAccordionClosedElement();
}

async function waitForScreeningSectionInDom(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      /screening question/i.test(document.body.innerText || "") ||
      document.querySelector('[componentkey*="ScreeningQuestions"]') ||
      [...document.querySelectorAll("h2")].some((h) =>
        /screening question responses/i.test(h.textContent || ""),
      )
    ) {
      return true;
    }
    await sleep(200);
  }
  return false;
}

/**
 * Find the clickable control for "Screening question responses" (accordion header).
 */
function findScreeningAccordionTrigger() {
  const closedInner = findScreeningAccordionClosedElement();
  if (closedInner) {
    const byRole = closedInner.closest('[role="button"]');
    if (byRole) return byRole;
  }

  const tapExpand = document.querySelector(
    '[aria-label="Tap to expand accordion"], [aria-label*="Tap to expand accordion"]',
  );
  if (tapExpand) {
    return tapExpand.closest('[role="button"]') || tapExpand;
  }

  const h2 = [...document.querySelectorAll("h2")].find((h) =>
    /screening question responses/i.test(h.textContent || ""),
  );
  if (h2) {
    const btn = h2.closest('[role="button"]');
    if (btn) return btn;
    let el = h2.parentElement;
    for (let i = 0; i < 5 && el; i += 1) {
      if (el.getAttribute("role") === "button") return el;
      el = el.parentElement;
    }
  }

  return null;
}

/**
 * Expands the screening accordion so inner Q&A paragraphs exist in the DOM.
 */
async function expandScreeningQuestionsAccordion() {
  await waitForScreeningSectionInDom(12000);

  if (hasScreeningContentVisible()) {
    return;
  }

  const trigger = findScreeningAccordionTrigger();
  if (!trigger) {
    return;
  }

  trigger.scrollIntoView({ block: "center", behavior: "instant" });
  await sleep(200);

  trigger.click();
  await sleep(500);

  if (!hasScreeningContentVisible() && screeningAccordionIsCollapsed()) {
    trigger.click();
    await sleep(500);
  }

  if (!hasScreeningContentVisible() && screeningAccordionIsCollapsed()) {
    try {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await sleep(500);
    } catch {
      /* ignore */
    }
  }

  const deadline = Date.now() + 16000;
  while (Date.now() < deadline) {
    if (hasScreeningContentVisible()) {
      return;
    }
    await sleep(200);
  }
}

/**
 * Parse one block: lines are usually [question, "Ideal answer: …", response, …].
 * @returns {{ question: string, idealAnswer: string, response: string } | null}
 */
function parseScreeningParagraphLines(lines) {
  const trimmed = lines
    .map((t) => t.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (trimmed.length < 2) return null;

  const idealIdx = trimmed.findIndex((t) => isIdealAnswerLine(t));
  /** Real hiring screening always includes an "Ideal answer" line; blocks without it are e.g. experience. */
  if (idealIdx === -1) return null;

  const question = trimmed.slice(0, idealIdx).join(" ").trim() || trimmed[0];
  const idealAnswer = trimmed[idealIdx]
    .replace(/^ideal\s+answer\s*:?\s*/i, "")
    .trim();
  const response = trimmed
    .slice(idealIdx + 1)
    .join(" | ")
    .trim();

  return { question, idealAnswer, response };
}

function findScreeningRowContainer(idealEl) {
  let p = idealEl.parentElement;
  for (let i = 0; i < 10 && p; i += 1) {
    const directP = p.querySelectorAll(":scope > p");
    if (directP.length >= 2) return p;
    const leafSpans = [...p.querySelectorAll(":scope > span")].filter(
      (s) => s.children.length === 0,
    );
    if (leafSpans.length >= 3) return p;
    p = p.parentElement;
  }
  return idealEl.parentElement;
}

function extractLinesFromScreeningRow(row) {
  const directP = [...row.querySelectorAll(":scope > p")]
    .map((p) => (p.innerText || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (directP.length >= 2) return directP;

  const innerDiv = row.querySelector(":scope > div");
  if (innerDiv) {
    const innerP = [...innerDiv.querySelectorAll(":scope > p")]
      .map((p) => (p.innerText || "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (innerP.length >= 2) return innerP;
  }

  const leafSpans = [...row.querySelectorAll("span")].filter(
    (s) => s.children.length === 0,
  );
  const spanLines = leafSpans
    .map((s) => (s.innerText || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (spanLines.length >= 2) return spanLines;

  return [...row.querySelectorAll("p")]
    .map((p) => (p.innerText || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function findScreeningScopeForIdealWalk() {
  const primary = findScreeningQuestionsRoot();
  if (primary && /ideal\s+answer/i.test(primary.innerText || "")) {
    return primary;
  }
  const detail = applicantDetailScope();
  if (!detail) return primary;
  const candidates = [...detail.querySelectorAll("[id], [componentkey]")].filter(
    (el) => {
      const s =
        (el.getAttribute("id") || "") +
        (el.getAttribute("componentkey") || "");
      return /ScreeningQuestionsState_expanded_content/i.test(s);
    },
  );
  const fallback = pickBestScreeningRoot(candidates);
  if (fallback && /ideal\s+answer/i.test(fallback.innerText || "")) {
    return fallback;
  }
  return primary || fallback;
}

/**
 * Last resort: find "Ideal answer" lines inside the screening panel (when flat `p` walk misses).
 */
function scrapeScreeningQuestionsByIdealAnswer() {
  const scope = findScreeningScopeForIdealWalk();
  if (!scope) return [];

  const idealEls = [];
  for (const el of scope.querySelectorAll("p")) {
    const t = (el.innerText || "").replace(/\s+/g, " ").trim();
    if (isIdealAnswerLine(t) && t.length < 800) {
      idealEls.push(el);
    }
  }
  if (idealEls.length === 0) {
    for (const el of scope.querySelectorAll("span")) {
      if (el.children.length > 0) continue;
      const t = (el.innerText || "").replace(/\s+/g, " ").trim();
      if (isIdealAnswerLine(t) && t.length < 800) {
        idealEls.push(el);
      }
    }
  }

  const out = [];
  const seen = new Set();
  for (const idealEl of idealEls) {
    const row = findScreeningRowContainer(idealEl);
    if (!row) continue;
    const lines = extractLinesFromScreeningRow(row);
    if (lines.length < 2) continue;
    const parsed = parseScreeningParagraphLines(lines);
    if (!parsed?.question) continue;
    const key = parsed.question.slice(0, 300);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
  }

  return out;
}

/**
 * Walks the "Essential" / screening accordion and returns dynamic Q&A rows.
 * Does not rely on obfuscated class names — uses stable container id + `p` text patterns.
 * @returns {{ question: string, idealAnswer: string, response: string }[]}
 */
function scrapeScreeningQuestions() {
  const root = findScreeningQuestionsRoot();

  const out = [];
  const seen = new Set();

  const pushParsed = (parsed) => {
    if (!parsed?.question) return;
    const key = parsed.question.slice(0, 300);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(parsed);
  };

  const tryDiv = (div) => {
    if (!div || div.tagName !== "DIV") return;
    if (!div.textContent || !/Ideal answer/i.test(div.textContent)) return;
    let ps = [...div.querySelectorAll(":scope > p")]
      .map((p) => p.innerText || "")
      .map((t) => t.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (ps.length < 2) {
      ps = [...div.querySelectorAll(":scope > span")]
        .filter((s) => s.children.length === 0)
        .map((s) => (s.innerText || "").replace(/\s+/g, " ").trim())
        .filter(Boolean);
    }
    if (ps.length < 2) return;
    const parsed = parseScreeningParagraphLines(ps);
    if (parsed) pushParsed(parsed);
  };

  if (root) {
    const ps = [...root.querySelectorAll("p")]
      .map((p) => (p.innerText || "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    for (let i = 0; i < ps.length; i++) {
      if (!isIdealAnswerLine(ps[i])) continue;
      const idealIdx = i;
      const question = ps[idealIdx - 1];
      if (!question || /^(Essential|Preferred|Nice to have)$/i.test(question)) {
        continue;
      }
      const idealAnswer = ps[idealIdx]
        .replace(/^ideal\s+answer\s*:?\s*/i, "")
        .trim();
      const response = ps[idealIdx + 1] || "";
      pushParsed({ question, idealAnswer, response });
    }

    if (out.length === 0) {
      for (const child of root.children) {
        tryDiv(child);
      }
    }

    if (out.length === 0) {
      try {
        for (const div of root.querySelectorAll(":scope div:has(> p)")) {
          tryDiv(div);
        }
      } catch {
        for (const div of root.querySelectorAll("div")) {
          tryDiv(div);
        }
      }
    }
  }

  if (out.length === 0) {
    for (const row of scrapeScreeningQuestionsByIdealAnswer()) {
      pushParsed(row);
    }
  }

  return out;
}

function nameFromListLink(a) {
  const aria = a.getAttribute("aria-label") || "";
  const viewProfile = /^View\s+(.+?)(?:'s)?\s+profile/i.exec(aria);
  if (viewProfile?.[1]) return viewProfile[1].trim();

  let walk = a;
  for (let i = 0; i < 12 && walk; i++) {
    const al = walk.getAttribute?.("aria-label");
    if (al) {
      const fromView = parseNameFromViewProfileAria(al);
      if (fromView && !isPlaceholderApplicantName(fromView)) return fromView;
      if (isLikelyPersonDisplayName(al) && !isGenericUiAriaLabel(al))
        return al.trim();
    }
    walk = walk.parentElement;
  }

  const li = a.closest("li");
  const scope =
    li || a.closest('[class*="hiring-applicants"]') || a.parentElement;

  for (const p of scope?.querySelectorAll('a[href*="/in/"] p') || []) {
    const line = p.innerText?.split(/\n/)[0]?.trim();
    if (line && isLikelyPersonDisplayName(line)) return line;
  }

  const titleSel = [
    ".artdeco-entity-lockup__title",
    ".hiring-people-card__title",
    "[class*='entity-lockup__title']",
    "[class*='people-card__title']",
  ].join(", ");

  let el = scope?.querySelector(titleSel);
  if (!el) el = a.querySelector(titleSel);

  let name = el?.innerText?.trim();
  if (name && !isPlaceholderApplicantName(name)) return name;

  const lockupTitle =
    scope?.querySelector(
      ".artdeco-entity-lockup__title, [class*='entity-lockup__title'], [class*='people-card__title']",
    ) || a.querySelector("[class*='lockup__title']");
  const fromLockup = lockupTitle?.innerText?.trim().split(/\n/)[0]?.trim();
  if (fromLockup && !isPlaceholderApplicantName(fromLockup)) return fromLockup;

  const content = scope?.querySelector(".artdeco-entity-lockup__content");
  const firstLine = content?.innerText
    ?.split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .find((line) => line && !isPlaceholderApplicantName(line));
  return firstLine || name || null;
}

function getApplicantListScope() {
  return (
    document.querySelector(SELECTORS.applicantListCollection) ||
    document.querySelector('[data-test-id*="applicantList"]') ||
    document.querySelector(SELECTORS.lazyColumn) ||
    document.querySelector(SELECTORS.listContainer.split(",")[0].trim()) ||
    document
  );
}

/**
 * Scroll the lazy sidebar so more rows mount in the DOM.
 */
async function nudgeApplicantListScroll() {
  const el =
    document.querySelector(SELECTORS.applicantListCollection) ||
    document.querySelector(SELECTORS.lazyColumn) ||
    document.querySelector(SELECTORS.listContainer.split(",")[0].trim());
  if (!el) return;
  try {
    const h = el.scrollHeight;
    el.scrollTop = h;
    await sleep(450);
    el.scrollTop = 0;
    await sleep(250);
    el.scrollTop = Math.min(600, el.scrollHeight);
    await sleep(350);
  } catch {
    /* ignore */
  }
}

function scrapeApplicantListSnapshot(root = document) {
  const rows = [];
  const seen = new Set();
  const scope = root === document ? getApplicantListScope() : root;

  const selectors = [
    'a[href*="/hiring/jobs/"][href*="/applicants/"]',
    'a[href*="/applicants/"]',
  ];
  const found = new Set();
  for (const sel of selectors) {
    scope.querySelectorAll(sel).forEach((n) => found.add(n));
  }
  const candidates = Array.from(found);

  for (const a of candidates) {
    const href = normalizeApplicantLinkHref(a);
    if (!href) continue;

    const ids = parseApplicantIdsFromHref(href);
    if (!ids) continue;

    if (seen.has(ids.applicantId)) continue;
    seen.add(ids.applicantId);

    const name = nameFromListLink(a) || `Applicant ${ids.applicantId}`;

    rows.push({
      name,
      detailUrl: href,
      applicantId: ids.applicantId,
      jobId: ids.jobId,
    });
  }

  return rows;
}

const accumulatedApplicants = new Map();
let trackedJobId = null;

function restoreApplicantsCache() {
  const currentJobId = parseJobIdFromPath();
  if (!currentJobId) return;
  try {
    const raw = sessionStorage.getItem(APPLICANTS_CACHE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!data?.jobId || !Array.isArray(data.rows)) return;
    if (String(data.jobId) !== String(currentJobId)) return;
    accumulatedApplicants.clear();
    for (const row of data.rows) {
      if (row?.applicantId) {
        accumulatedApplicants.set(String(row.applicantId), row);
      }
    }
    trackedJobId = String(data.jobId);
  } catch (e) {
    console.warn("[LinkedIn Resume] Could not restore applicant cache.", e);
  }
}

function persistApplicantsCache() {
  const jobId = parseJobIdFromPath();
  if (!jobId || accumulatedApplicants.size === 0) return;
  try {
    const rows = Array.from(accumulatedApplicants.values());
    sessionStorage.setItem(
      APPLICANTS_CACHE_KEY,
      JSON.stringify({ jobId: String(jobId), rows }),
    );
  } catch (e) {
    console.warn("[LinkedIn Resume] Could not save applicant cache.", e);
  }
}

function resetAccumulatorIfJobChanged() {
  const jobId = parseJobIdFromPath();
  if (!jobId) return;
  if (trackedJobId !== null && trackedJobId !== String(jobId)) {
    accumulatedApplicants.clear();
    try {
      sessionStorage.removeItem(APPLICANTS_CACHE_KEY);
    } catch {
      /* ignore */
    }
    console.log(
      "[LinkedIn Resume] Switched job — cleared applicant list cache.",
    );
  }
  trackedJobId = String(jobId);
}

function mergeSnapshotIntoAccumulator(snapshot) {
  resetAccumulatorIfJobChanged();

  let added = 0;
  for (const row of snapshot) {
    if (!accumulatedApplicants.has(String(row.applicantId))) {
      accumulatedApplicants.set(String(row.applicantId), row);
      added += 1;
    }
  }
  persistApplicantsCache();
  return { added, total: accumulatedApplicants.size };
}

let lastPrintedTotal = 0;

function logApplicantListAggregated() {
  const snapshot = scrapeApplicantListSnapshot();
  const { added, total } = mergeSnapshotIntoAccumulator(snapshot);

  if (total === 0 && snapshot.length === 0) {
    return;
  }

  if (added === 0 && total === lastPrintedTotal) {
    return;
  }
  lastPrintedTotal = total;

  const rows = Array.from(accumulatedApplicants.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  console.log(
    `[LinkedIn Resume] Applicants (merged: ${total} unique — scroll the left list to load more into the DOM):`,
  );
  if (added > 0) {
    console.log(
      `[LinkedIn Resume] +${added} new in this pass (${snapshot.length} row(s) in DOM now).`,
    );
  }
  console.table(
    rows.map((r) => ({
      name: r.name,
      detailUrl: r.detailUrl,
      applicantId: r.applicantId,
    })),
  );
}

let listObserverDebounce = null;

function scheduleLogApplicantList() {
  if (listObserverDebounce) {
    clearTimeout(listObserverDebounce);
  }
  listObserverDebounce = setTimeout(() => {
    listObserverDebounce = null;
    logApplicantListAggregated();
  }, 350);
}

async function initApplicantListLogging() {
  try {
    await waitForElement(
      `${SELECTORS.applicantListCollection}, ${SELECTORS.lazyColumn}, ${SELECTORS.listContainer}, a[href*="/applicants/"], a[href*="/hiring/jobs/"][href*="/applicants/"]`,
      30000,
    );
  } catch {
    console.warn(
      "[LinkedIn Resume] Applicant list links not found yet — open a job’s Applicants view and wait for the sidebar.",
    );
  }

  logApplicantListAggregated();

  const root =
    document.querySelector(SELECTORS.applicantListCollection) ||
    document.querySelector(SELECTORS.lazyColumn) ||
    document.querySelector(SELECTORS.listContainer.split(",")[0].trim()) ||
    document.querySelector(".scaffold-layout__list-container") ||
    document.body;

  const obs = new MutationObserver(() => scheduleLogApplicantList());
  obs.observe(root, { childList: true, subtree: true });
}

let lastLoggedApplicantId = null;

async function logCurrentApplicantResume() {
  if (readHarvestState()?.active) return;

  const ids = parseHiringIds();
  if (!ids?.applicantId) {
    return;
  }

  try {
    const ready = await waitForApplicantDetailReady(22000);
    if (!ready) return;
  } catch {
    return;
  }

  /** Browsing only: read DOM without clicking Resume (no dialog). Harvest uses collectApplicantInfoAsync. */
  const info = collectApplicantInfo();
  if (!info.name || !info.resumeUrl) {
    return;
  }

  if (info.applicantId === lastLoggedApplicantId) {
    return;
  }
  lastLoggedApplicantId = info.applicantId;

  console.log("[LinkedIn Resume] Current applicant — name:", info.name);
  console.log(
    "[LinkedIn Resume] Current applicant — resume URL (no dialog):",
    info.resumeUrl,
  );
}

function onRouteMaybeChanged() {
  lastLoggedApplicantId = null;
  scheduleLogApplicantList();
  logCurrentApplicantResume();
}

function installSpaNavigationHooks() {
  const fire = () => queueMicrotask(onRouteMaybeChanged);

  window.addEventListener("popstate", fire);

  const wrap = (fn) =>
    function (...args) {
      const ret = fn.apply(this, args);
      fire();
      return ret;
    };

  history.pushState = wrap(history.pushState);
  history.replaceState = wrap(history.replaceState);
}

// --- Harvest (sequential full-page visits) ---

function readHarvestState() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeHarvestState(state) {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function clearHarvestState() {
  sessionStorage.removeItem(STORAGE_KEY);
}

function syncHarvestUI() {
  const state = readHarvestState();
  const active =
    !!state?.active && Array.isArray(state?.queue) && state.queue.length > 0;

  const progressEl = document.getElementById(
    "linkedin-resume-harvest-progress",
  );
  const listEl = document.getElementById("linkedin-resume-harvest-list");
  const settingsEl = document.getElementById(
    "linkedin-resume-harvest-settings",
  );
  const startBtn = document.getElementById("linkedin-resume-harvest-start");
  const stopBtn = document.getElementById("linkedin-resume-harvest-stop");
  const hintEl = document.getElementById("linkedin-resume-harvest-hint");

  if (!progressEl) return;

  if (!active) {
    progressEl.textContent =
      "Ready — scroll the applicant list to load names, set delays, then Start.";
    if (listEl) listEl.innerHTML = "";
    if (settingsEl) settingsEl.style.display = "flex";
    if (startBtn) startBtn.style.display = "block";
    if (stopBtn) stopBtn.style.display = "none";
    if (hintEl) hintEl.style.display = "block";
    return;
  }

  const queue = state.queue;
  const index = typeof state.index === "number" ? state.index : 0;
  const results = Array.isArray(state.results) ? state.results : [];
  const total = queue.length;

  if (settingsEl) settingsEl.style.display = "none";
  if (startBtn) startBtn.style.display = "none";
  if (stopBtn) stopBtn.style.display = "block";
  if (hintEl) hintEl.style.display = "none";

  const currentName = queue[index]?.name ?? "…";
  progressEl.textContent = `Saved ${results.length} / ${total} · Reading: ${currentName}`;

  if (listEl) {
    listEl.innerHTML = "";
    results.forEach((r, i) => {
      const line = document.createElement("div");
      const hasResume = !!r.resumeUrl && !r.error;
      line.style.cssText =
        "font-size:12px;color:#e8eaed;padding:6px 8px;border-radius:6px;background:#1d2226;margin-bottom:4px;border-left:3px solid " +
        (hasResume ? "#3ec28f" : r.error ? "#e7a23d" : "#666") +
        ";word-break:break-word;";
      const snippet = hasResume
        ? "resume ✓"
        : r.error
          ? String(r.error).slice(0, 80)
          : "no resume";
      line.textContent = `${i + 1}. ${r.name} — ${snippet}`;
      listEl.appendChild(line);
    });
  }
}

function ensureHarvestPanel() {
  if (document.getElementById("linkedin-resume-harvest-root")) {
    syncHarvestUI();
    return;
  }

  const root = document.createElement("div");
  root.id = "linkedin-resume-harvest-root";
  root.style.cssText =
    "position:fixed;top:12px;right:12px;z-index:2147483647;font:13px/1.35 system-ui,-apple-system,sans-serif;max-width:340px;max-height:85vh;overflow:auto;";

  const card = document.createElement("div");
  card.style.cssText =
    "background:#0f1419;color:#e8eaed;padding:12px 14px;border-radius:10px;box-shadow:0 8px 32px rgba(0,0,0,.4);border:1px solid #38434f;";

  const title = document.createElement("div");
  title.textContent = "LinkedIn Resume harvest";
  title.style.cssText = "font-weight:600;margin-bottom:8px;";

  const progress = document.createElement("div");
  progress.id = "linkedin-resume-harvest-progress";
  progress.style.cssText =
    "font-size:12px;color:#9cb0c9;margin-bottom:10px;line-height:1.4;";
  progress.textContent =
    "Ready — scroll the applicant list to load names, set delays, then Start.";

  const list = document.createElement("div");
  list.id = "linkedin-resume-harvest-list";
  list.style.cssText =
    "max-height:220px;overflow:auto;margin-bottom:10px;padding-right:4px;";

  const settings = document.createElement("div");
  settings.id = "linkedin-resume-harvest-settings";
  settings.style.cssText = "display:flex;flex-direction:column;gap:8px;";

  const labelA = document.createElement("label");
  labelA.style.cssText = "font-size:11px;color:#9cb0c9;";
  labelA.textContent = "After page loads, wait (ms) before reading resume";
  const inputPost = document.createElement("input");
  inputPost.id = "linkedin-resume-harvest-post-delay";
  inputPost.type = "number";
  inputPost.value = String(DEFAULT_POST_LOAD_DELAY_MS);
  inputPost.min = "500";
  inputPost.step = "500";
  inputPost.style.cssText =
    "width:100%;box-sizing:border-box;padding:6px 8px;border-radius:6px;border:1px solid #38434f;background:#1d2226;color:#fff;";

  const labelB = document.createElement("label");
  labelB.style.cssText = "font-size:11px;color:#9cb0c9;";
  labelB.textContent = "Wait (ms) before opening next applicant";
  const inputBetween = document.createElement("input");
  inputBetween.id = "linkedin-resume-harvest-between-delay";
  inputBetween.type = "number";
  inputBetween.value = String(DEFAULT_BETWEEN_NAV_DELAY_MS);
  inputBetween.min = "500";
  inputBetween.step = "500";
  inputBetween.style.cssText = inputPost.style.cssText;

  settings.appendChild(labelA);
  settings.appendChild(inputPost);
  settings.appendChild(labelB);
  settings.appendChild(inputBetween);

  const btnRow = document.createElement("div");
  btnRow.style.cssText =
    "display:flex;flex-direction:column;gap:8px;margin-top:4px;";

  const startBtn = document.createElement("button");
  startBtn.id = "linkedin-resume-harvest-start";
  startBtn.type = "button";
  startBtn.textContent = "Start collecting resumes";
  startBtn.style.cssText =
    "cursor:pointer;padding:10px 12px;border-radius:8px;border:none;background:#0a66c2;color:#fff;font-weight:600;font-size:13px;";

  const stopBtn = document.createElement("button");
  stopBtn.id = "linkedin-resume-harvest-stop";
  stopBtn.type = "button";
  stopBtn.textContent = "Stop & show results";
  stopBtn.style.display = "none";
  stopBtn.style.cssText =
    "cursor:pointer;padding:10px 12px;border-radius:8px;border:1px solid #c45512;background:#3a2a1f;color:#ffcba4;font-weight:600;font-size:13px;";

  startBtn.addEventListener("click", async () => {
    const post =
      Number(
        document.getElementById("linkedin-resume-harvest-post-delay")?.value,
      ) || DEFAULT_POST_LOAD_DELAY_MS;
    const between =
      Number(
        document.getElementById("linkedin-resume-harvest-between-delay")?.value,
      ) || DEFAULT_BETWEEN_NAV_DELAY_MS;
    startBtn.disabled = true;
    try {
      await startResumeHarvest(post, between);
    } finally {
      startBtn.disabled = false;
    }
  });

  stopBtn.addEventListener("click", () => stopHarvest());

  btnRow.appendChild(startBtn);
  btnRow.appendChild(stopBtn);

  const hint = document.createElement("div");
  hint.id = "linkedin-resume-harvest-hint";
  hint.style.cssText =
    "font-size:11px;color:#9cb0c9;margin-top:8px;line-height:1.4;";
  hint.textContent =
    "Scroll the left list once, then Start. The extension opens the Resume popup, waits for the preview to load, then grabs the download/preview URL.";

  card.appendChild(title);
  card.appendChild(progress);
  card.appendChild(list);
  card.appendChild(settings);
  card.appendChild(btnRow);
  card.appendChild(hint);
  root.appendChild(card);
  document.documentElement.appendChild(root);

  syncHarvestUI();
}

function screeningPreviewFromJson(jsonStr, maxLen) {
  const cap = typeof maxLen === "number" ? maxLen : 180;
  try {
    const arr = JSON.parse(jsonStr || "[]");
    if (!Array.isArray(arr) || arr.length === 0) return "";
    const parts = arr.slice(0, 2).map((q, i) => {
      const qq = (q?.question || "").replace(/\s+/g, " ").trim();
      const aa = (q?.response || "").replace(/\s+/g, " ").trim();
      return `${i + 1}) ${qq.slice(0, 70)} → ${aa.slice(0, 40)}`;
    });
    let s = parts.join(" | ");
    if (arr.length > 2) s += ` (+${arr.length - 2} more)`;
    return s.length > cap ? `${s.slice(0, cap)}…` : s;
  } catch {
    return "";
  }
}

function logHarvestResultsTable(results, label) {
  if (!Array.isArray(results) || results.length === 0) {
    return;
  }
  console.log(label);
  console.table(
    results.map((r) => {
      let screeningCount = 0;
      let screeningPreview = "";
      try {
        const arr = JSON.parse(r.screeningQuestionsJson || "[]");
        screeningCount = Array.isArray(arr) ? arr.length : 0;
        screeningPreview = screeningPreviewFromJson(
          r.screeningQuestionsJson || "[]",
          200,
        );
      } catch {
        screeningCount = 0;
      }
      return {
        name: r.name,
        applicantId: r.applicantId,
        resumeUrl: r.resumeUrl ?? "(none)",
        screeningCount,
        screeningPreview,
        error: r.error ?? "",
      };
    }),
  );
  for (const r of results) {
    try {
      const arr = JSON.parse(r.screeningQuestionsJson || "[]");
      if (Array.isArray(arr) && arr.length > 0) {
        console.log(`[LinkedIn Resume] Screening Q&A (${r.applicantId})`, arr);
      }
    } catch {
      /* ignore */
    }
  }
}

/**
 * Stop harvest and optionally print what was collected so far.
 * @param {{ silent?: boolean }} opts - if silent, do not log to console
 */
function stopHarvest(opts = {}) {
  const state = readHarvestState();
  const results = Array.isArray(state?.results) ? [...state.results] : [];
  const silent = opts.silent === true;

  clearHarvestState();

  if (!silent && results.length > 0) {
    logHarvestResultsTable(
      results,
      `[LinkedIn Resume] Harvest stopped — ${results.length} applicant(s) collected (partial or full).`,
    );
  } else if (!silent) {
    console.warn("[LinkedIn Resume] Harvest stopped — no rows collected yet.");
  }

  syncHarvestUI();
  void initApplicantListLogging();
  logCurrentApplicantResume();
}

function abortHarvestInternal(message) {
  clearHarvestState();
  if (message) console.warn("[LinkedIn Resume]", message);
  syncHarvestUI();
}

/**
 * One step per full page load: wait, scrape resume, then navigate to next or finish.
 */
async function runHarvestOnThisPage() {
  const state = readHarvestState();
  if (
    !state?.active ||
    !Array.isArray(state.queue) ||
    state.queue.length === 0
  ) {
    return false;
  }

  const postLoadDelayMs = state.postLoadDelayMs ?? DEFAULT_POST_LOAD_DELAY_MS;
  const betweenNavDelayMs =
    state.betweenNavDelayMs ?? DEFAULT_BETWEEN_NAV_DELAY_MS;
  const queue = state.queue;
  let index = typeof state.index === "number" ? state.index : 0;
  const results = Array.isArray(state.results) ? [...state.results] : [];

  const ids = parseHiringIds();
  if (!ids?.applicantId) {
    abortHarvestInternal("Harvest: not on an applicant detail URL.");
    return true;
  }

  if (queue[index]?.applicantId !== ids.applicantId) {
    const found = queue.findIndex((q) => q.applicantId === ids.applicantId);
    if (found >= 0) {
      index = found;
    } else {
      abortHarvestInternal("Harvest: URL does not match queue — stopped.");
      return true;
    }
  }

  syncHarvestUI();

  await sleep(postLoadDelayMs);

  if (!readHarvestState()?.active) {
    return true;
  }

  let resumeUrl = null;
  let resumeAriaLabel = null;
  let name = queue[index].name;
  let error = null;

  try {
    const ready = await waitForApplicantDetailReady(30000);
    if (!ready) {
      throw new Error(
        "Timeout waiting for applicant detail (name heading or Resume link)",
      );
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  let screeningList = [];
  if (!error) {
    try {
      await expandScreeningQuestionsAccordion();
      const sr = findScreeningQuestionsRoot();
      sr?.scrollIntoView?.({ block: "center", behavior: "instant" });
      await sleep(400);
      for (let attempt = 0; attempt < 8; attempt++) {
        screeningList = scrapeScreeningQuestions();
        if (screeningList.length > 0) break;
        await sleep(500);
      }
    } catch {
      /* screening section missing or accordion failed */
    }
  }

  try {
    const info = await collectApplicantInfoAsync();
    resumeUrl = info.resumeUrl;
    resumeAriaLabel = info.resumeAriaLabel;
    if (info.name) name = info.name;
  } catch (e) {
    error = error || (e instanceof Error ? e.message : String(e));
  }
  const screeningQuestionsJson = JSON.stringify(screeningList);

  const row = {
    name,
    detailUrl: queue[index].detailUrl,
    applicantId: queue[index].applicantId,
    jobId: queue[index].jobId,
    resumeUrl,
    resumeAriaLabel,
    error,
    screeningQuestionsJson,
  };
  results.push(row);
  sendRowToGoogleSheet(row);

  writeHarvestState({
    ...state,
    index,
    results,
  });
  syncHarvestUI();

  const nextIndex = index + 1;

  if (nextIndex < queue.length) {
    writeHarvestState({
      ...state,
      index: nextIndex,
      results,
    });
    syncHarvestUI();

    await sleep(betweenNavDelayMs);

    if (!readHarvestState()?.active) {
      return true;
    }

    window.location.assign(queue[nextIndex].detailUrl);
  } else {
    clearHarvestState();
    console.log(
      `[LinkedIn Resume] Harvest complete — ${results.length} applicant(s).`,
    );
    logHarvestResultsTable(results, "[LinkedIn Resume] Complete:");
    syncHarvestUI();
    void initApplicantListLogging();
    logCurrentApplicantResume();
  }

  return true;
}

async function refreshApplicantsBeforeStart() {
  restoreApplicantsCache();
  await nudgeApplicantListScroll();
  let snapshot = scrapeApplicantListSnapshot();
  mergeSnapshotIntoAccumulator(snapshot);

  if (accumulatedApplicants.size > 0) {
    return;
  }

  try {
    await waitForElement(
      `${SELECTORS.applicantListCollection}, ${SELECTORS.lazyColumn}, ${SELECTORS.listContainer}, a[href*="/applicants/"], a[href*="/hiring/jobs/"][href*="/applicants/"]`,
      10000,
    );
  } catch {
    /* sidebar may still load */
  }
  await nudgeApplicantListScroll();
  snapshot = scrapeApplicantListSnapshot();
  mergeSnapshotIntoAccumulator(snapshot);

  if (accumulatedApplicants.size > 0) {
    return;
  }
  await sleep(600);
  await nudgeApplicantListScroll();
  snapshot = scrapeApplicantListSnapshot();
  mergeSnapshotIntoAccumulator(snapshot);
}

async function startResumeHarvest(postLoadDelayMs, betweenNavDelayMs) {
  await refreshApplicantsBeforeStart();

  const queue = Array.from(accumulatedApplicants.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  if (queue.length === 0) {
    const rawLinks = document.querySelectorAll(
      'a[href*="/applicants/"], a[href*="/hiring/jobs/"]',
    ).length;
    console.warn(
      "[LinkedIn Resume] No applicants found. Stay on Applicants, scroll the left list up and down once, then Start. (If this persists, LinkedIn may have changed the page — check the console Network tab.)",
      { debugLinksMatchingPartialHref: rawLinks },
    );
    return;
  }

  writeHarvestState({
    active: true,
    postLoadDelayMs: postLoadDelayMs ?? DEFAULT_POST_LOAD_DELAY_MS,
    betweenNavDelayMs: betweenNavDelayMs ?? DEFAULT_BETWEEN_NAV_DELAY_MS,
    queue,
    index: 0,
    results: [],
  });

  console.log(
    `[LinkedIn Resume] Starting resume harvest for ${queue.length} applicant(s). Post-load delay ${postLoadDelayMs ?? DEFAULT_POST_LOAD_DELAY_MS} ms, between pages ${betweenNavDelayMs ?? DEFAULT_BETWEEN_NAV_DELAY_MS} ms.`,
  );

  const first = queue[0].detailUrl;
  if (!first) {
    abortHarvestInternal("Missing first applicant URL.");
    return;
  }

  syncHarvestUI();

  const currentId = parseHiringIds()?.applicantId;
  if (currentId === queue[0].applicantId) {
    queueMicrotask(() => runHarvestOnThisPage());
    return;
  }

  window.location.assign(first);
}

async function bootstrap() {
  ensureHarvestPanel();
  restoreApplicantsCache();

  if (readHarvestState()?.active) {
    installSpaNavigationHooks();
    await runHarvestOnThisPage();
    return;
  }

  installSpaNavigationHooks();
  await initApplicantListLogging();
  logCurrentApplicantResume();
}

bootstrap();
