// Form messages follow the language picked in the switcher (dictionary set by script.js)
function t(key, fallback) {
  const i18n = window.slI18n;
  return (i18n && i18n.dict && i18n.dict[key]) || fallback;
}

const META_PIXEL_ID = "835435028872316";

// Which ad brought the visitor (saved by tracking.js), as one line for the email
function adSource() {
  const a = typeof window.slAttribution === "function" ? window.slAttribution() : {};
  const parts = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]
    .filter(key => a[key]).map(key => key + "=" + a[key]);
  if (a.fbclid) parts.push("fbclid (Meta Ads)");
  if (a.gclid) parts.push("gclid (Google Ads)");
  return parts.length ? parts.join(", ") : "прямий захід / невідомо";
}

// Every lead is also logged to a Google Sheet (date, form, gclid, consent…) for uploading
// qualified leads to Google Ads later. Receiver: apps-script/leads-sheet.gs (deployed as a web app).
// Paste the web app's ".../exec" URL here; empty = no logging.
const LEADS_SHEET_URL = "https://script.google.com/macros/s/AKfycbwmFOPffeANQnb98Y2vG13uVdtLY-XH0nvqE9IAzucbdAtOVFmUCqfky39LMpBRQXym/exec";

// The visitor's cookie choice (consent.js): window.slConsent, or the saved one
function consentChoice() {
  if (window.slConsent) return window.slConsent;
  try { return JSON.parse(localStorage.getItem("slovaklab-consent")); } catch (e) { return null; }
}
// "yes" / "no" / "not chosen" (banner never answered) — shows why Google Ads may miss a lead
function adsConsent() {
  const choice = consentChoice();
  return choice ? (choice.marketing ? "yes" : "no") : "not chosen";
}
function analyticsConsent() {
  const choice = consentChoice();
  return choice ? (choice.analytics ? "yes" : "no") : "not chosen";
}

// Phone in E.164 (+380…, +421…) for Google Ads enhanced conversions, Meta, the email and the sheet.
// countryCode comes from the form's selector (🇺🇦 +380 / 🇸🇰 +421). Kept as typed: "+…", "00…"
// and numbers that already start with 380 / 421 / 420; any other number is local: its leading 0
// is dropped and the selected code added ("050 123 45 67" + "+380" → "+380501234567").
// "" if the result can't be a phone number.
function toE164(phone, countryCode) {
  const raw = (phone || "").trim();
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) { /* already international */ }
  else if (digits.startsWith("00")) digits = digits.slice(2);
  else if (/^(380|421|420)\d{9}$/.test(digits)) { /* country code without the + */ }
  else digits = (countryCode || "+380").replace(/\D/g, "") + digits.replace(/^0/, "");
  return /^[1-9]\d{7,14}$/.test(digits) ? "+" + digits : "";
}

// The country code picked next to a phone field ("+380" if the selector is missing)
function phoneCode(selectId) {
  const select = document.getElementById(selectId);
  return (select && select.value) || "+380";
}

function newEventId() {
  return "lead-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
}

// Browser identifiers for Meta Conversions API (the sheet's script sends the lead to Meta from
// the server too, with the same event_id as the Pixel's Lead, so Meta counts it once).
// Only with ads consent. fbc: the Pixel's _fbc cookie, else built from the fbclid of the ad click
// (this page's URL, or the one tracking.js remembered, with the time it was first seen).
function metaBrowserData() {
  if (adsConsent() !== "yes") return {};
  const cookie = name => {
    const m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return m ? decodeURIComponent(m[1]) : "";
  };
  let fbc = cookie("_fbc");
  if (!fbc) {
    const click = new URLSearchParams(location.search).get("fbclid");
    const a = typeof window.slAttribution === "function" ? window.slAttribution() : {};
    if (click) fbc = "fb.1." + Date.now() + "." + click;
    else if (a.fbclid) fbc = "fb.1." + (Date.parse(a.first_seen) || Date.now()) + "." + a.fbclid;
  }
  return { user_agent: navigator.userAgent, fbp: cookie("_fbp"), fbc: fbc };
}

// One row in the leads sheet. Best effort: a failure here never blocks the form.
// text/plain + no-cors: a "simple" request, so the browser sends it without a CORS preflight.
function logLeadToSheet(lead) {
  if (!LEADS_SHEET_URL) return;
  const a = typeof window.slAttribution === "function" ? window.slAttribution() : {};
  const row = Object.assign({
    date: new Date().toISOString(),
    language: (window.slI18n && window.slI18n.lang) || "",
    ads_consent: adsConsent(),
    analytics_consent: analyticsConsent(),
    gclid: a.gclid || "",
    fbclid: a.fbclid || "",
    utm_source: a.utm_source || "",
    utm_medium: a.utm_medium || "",
    utm_campaign: a.utm_campaign || "",
    utm_content: a.utm_content || "",
    utm_term: a.utm_term || "",
    landing_page: a.landing_page || "",
    page: location.pathname
  }, metaBrowserData(), lead);
  try {
    fetch(LEADS_SHEET_URL, {
      method: "POST",
      mode: "no-cors",
      keepalive: true,
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(row)
    }).catch(function () { /* logging is best effort */ });
  } catch (e) { /* logging is best effort */ }
}

// Successful lead → GTM (GA4 / Google Ads) + Meta Pixel with advanced matching.
// The Pixel hashes email/phone in the browser before sending them.
// Google Ads enhanced conversions: the phone goes along as user_data only with ads consent
// (ad_user_data granted); the Google Ads tag hashes it before sending.
// phone: already in E.164 (toE164), or "" if it couldn't be built.
function reportLead(formName, email, phoneE164, eventId) {
  const lead = { event: "generate_lead", form_name: formName, event_id: eventId };
  const choice = consentChoice();
  if (choice && choice.marketing && phoneE164) lead.user_data = { phone_number: phoneE164 };

  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push(lead);

  if (typeof fbq === "function") {
    const userData = {};
    if (email) userData.em = email.trim().toLowerCase();
    const digits = (phoneE164 || "").replace(/\D/g, "");   // Meta wants the country code too
    if (digits) userData.ph = digits;
    fbq("init", META_PIXEL_ID, userData);
    // eventID lets a future Conversions API setup deduplicate this event
    fbq("track", "Lead", { content_name: formName, content_category: "lead_form" }, { eventID: eventId });
  }
}

// "Навчання у Словаччині" consultation form — sends via EmailJS and fires
// the Meta Pixel Lead event; fields: name, phone, messenger, comment.
function validateSkConsultForm(event) {
  event.preventDefault();

  document.getElementById("skNameError").textContent = "";
  document.getElementById("skPhoneError").textContent = "";

  let valid = true;

  const name = document.getElementById("sk-name").value.trim();
  if (!name) {
    document.getElementById("skNameError").textContent = t("form-err-name", "Введіть ваше ім'я.");
    valid = false;
  }

  const phone = document.getElementById("sk-phone").value.trim();
  const phoneDigits = phone.replace(/[\s\-().+]/g, "");
  if (!/^\d{7,15}$/.test(phoneDigits)) {
    document.getElementById("skPhoneError").textContent = t("form-err-phone", "Введіть коректний номер телефону.");
    valid = false;
  }

  if (!valid) return;

  const sendButton = document.getElementById("skConsultSendButton");
  const sendLabel = sendButton.textContent;
  sendButton.disabled = true;
  sendButton.textContent = t("form-sending", "Надсилаємо…");

  const phoneE164 = toE164(phone, phoneCode("sk-phone-code"));
  // The email and the sheet show the full number, so it's clear which country to call
  const phoneFull = phoneE164 || phoneCode("sk-phone-code") + " " + phone;

  const messengerInput = document.querySelector('input[name="sk-messenger"]:checked');
  const messenger = messengerInput ? messengerInput.value : "не вказано";
  const notes = document.getElementById("sk-notes").value.trim();

  const params = {
    name:      name,
    email:     "",
    phone:     phoneFull,
    childAge:  "",
    messenger: messenger,
    notes:     notes,
    source:    adSource(),
    consent:   adsConsent(),
    message:   "Заявка на консультацію (блок «Навчання у Словаччині»). Бажаний месенджер: " + messenger + "." +
               (notes ? "\nКоментар: " + notes : "") +
               "\nДжерело: " + adSource() +
               "\nAds cookies: " + adsConsent(),
    level:     "не вказано"
  };

  const eventId = newEventId();
  // Also logged when the email fails (email_sent: "no"), so no lead is lost
  const sheetLead = { form: "consultation", event_id: eventId, name: name, phone: phone, phone_e164: phoneE164,
                      messenger: messenger, details: notes };

  emailjs.send("service_jgex8hj", "template_w7m91ya", params)
    .then(function (response) {
      console.log("SK consult lead sent successfully", response);

      logLeadToSheet(Object.assign({ email_sent: "yes" }, sheetLead));
      reportLead("consultation", "", phoneE164, eventId);

      document.getElementById("skConsultForm").classList.add("form-hidden");
      document.getElementById("skConsultSuccess").style.display = "block";
    })
    .catch(function (err) {
      console.error("EmailJS error (SK consult form):", err);
      logLeadToSheet(Object.assign({ email_sent: "no" }, sheetLead));
      sendButton.disabled = false;
      sendButton.textContent = sendLabel;
      alert(t("form-send-error", "Помилка відправки. Спробуйте ще раз або напишіть нам на email: slovakklab@gmail.com") + "\n\n" + JSON.stringify(err));
    });
}

// Trial-lesson CTA on the courses page — same send logic and Lead event as
// the consultation form, minimal field set (name, phone, course of interest).
function validateTrialForm(event) {
  event.preventDefault();

  document.getElementById("trialNameError").textContent = "";
  document.getElementById("trialPhoneError").textContent = "";

  let valid = true;

  const name = document.getElementById("trial-name").value.trim();
  if (!name) {
    document.getElementById("trialNameError").textContent = t("form-err-name", "Введіть ваше ім'я.");
    valid = false;
  }

  const phone = document.getElementById("trial-phone").value.trim();
  const phoneDigits = phone.replace(/[\s\-().+]/g, "");
  if (!/^\d{7,15}$/.test(phoneDigits)) {
    document.getElementById("trialPhoneError").textContent = t("form-err-phone", "Введіть коректний номер телефону.");
    valid = false;
  }

  if (!valid) return;

  const sendButton = document.getElementById("trialSendButton");
  const sendLabel = sendButton.textContent;
  sendButton.disabled = true;
  sendButton.textContent = t("form-sending", "Надсилаємо…");

  const phoneE164 = toE164(phone, phoneCode("trial-phone-code"));
  const phoneFull = phoneE164 || phoneCode("trial-phone-code") + " " + phone;

  const course = document.getElementById("trial-course").value;
  const messengerInput = document.querySelector('input[name="trial-messenger"]:checked');
  const messenger = messengerInput ? messengerInput.value : "не вказано";

  const params = {
    name:      name,
    email:     "",
    phone:     phoneFull,
    childAge:  "",
    messenger: messenger,
    source:    adSource(),
    consent:   adsConsent(),
    message:   "Заявка на пробний урок (сторінка курсів). Бажаний месенджер: " + messenger + "." +
               "\nДжерело: " + adSource() +
               "\nAds cookies: " + adsConsent(),
    level:     course || "не вказано"
  };

  const eventId = newEventId();
  const sheetLead = { form: "trial_lesson", event_id: eventId, name: name, phone: phone, phone_e164: phoneE164,
                      messenger: messenger, details: course || "" };

  emailjs.send("service_jgex8hj", "template_w7m91ya", params)
    .then(function (response) {
      console.log("Trial lesson lead sent successfully", response);

      logLeadToSheet(Object.assign({ email_sent: "yes" }, sheetLead));
      reportLead("trial_lesson", "", phoneE164, eventId);

      document.getElementById("trialForm").classList.add("form-hidden");
      document.getElementById("trialFormSuccess").hidden = false;
    })
    .catch(function (err) {
      console.error("EmailJS error (trial form):", err);
      logLeadToSheet(Object.assign({ email_sent: "no" }, sheetLead));
      sendButton.disabled = false;
      sendButton.textContent = sendLabel;
      alert(t("form-send-error", "Помилка відправки. Спробуйте ще раз або напишіть нам на email: slovakklab@gmail.com") + "\n\n" + JSON.stringify(err));
    });
}

// Single event listener — no onclick needed on the button
document.addEventListener("DOMContentLoaded", function () {
  // The phone placeholder follows the chosen country (50 123 4567 / 905 123 456)
  document.querySelectorAll(".sl-phone-code").forEach(function (select) {
    const input = select.parentNode.querySelector('input[type="tel"]');
    if (!input) return;
    select.addEventListener("change", function () {
      const option = select.options[select.selectedIndex];
      if (option && option.dataset.placeholder) input.placeholder = option.dataset.placeholder;
    });
  });

  const skConsultForm = document.getElementById("skConsultForm");
  if (skConsultForm) skConsultForm.addEventListener("submit", validateSkConsultForm);

  const trialForm = document.getElementById("trialForm");
  if (trialForm) trialForm.addEventListener("submit", validateTrialForm);
});
