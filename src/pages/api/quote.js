// src/pages/api/quote.js  (Astro on-demand endpoint, runs on Cloudflare Workers at /api/quote)
// Receives the quote form and emails it to ABERCARE through Resend, with the customer's logo attached.
//
// Required (Cloudflare > your project > Settings > Variables and Secrets):
//   RESEND_API_KEY  (Secret)  your Resend API key
// Optional (defaults are used if missing):
//   TO_EMAIL    default info@abercare.net
//   FROM_EMAIL  default ABERCARE <quotes@abercare.net>  (must be on your verified Resend domain)

export const prerender = false; // this route must run on the server, not at build time

const MAX_LOGO = 5 * 1024 * 1024;
const LOGO_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/svg+xml": "svg" };

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const text = (v, max = 2000) =>
  String(v ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .trim()
    .slice(0, max);
const line = (v, max = 200) => text(v, max).replace(/[\r\n]+/g, " ");

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export async function POST({ request, locals }) {
  const env = (locals && locals.runtime && locals.runtime.env) || {};
  // Only the API key must be configured (as a Secret). The two addresses have safe defaults here,
  // because plain-text dashboard variables can be dropped when the Worker is redeployed from GitHub.
  const apiKey = env.RESEND_API_KEY;
  const toEmail = env.TO_EMAIL || "info@abercare.net";
  const fromEmail = env.FROM_EMAIL || "ABERCARE <quotes@abercare.net>";
  if (!apiKey) return json({ error: "not_configured" }, 500);

  // Only accept requests coming from this site
  const origin = request.headers.get("Origin");
  if (origin) {
    try {
      if (new URL(origin).host !== new URL(request.url).host) return json({ error: "forbidden" }, 403);
    } catch (_) {
      return json({ error: "forbidden" }, 403);
    }
  }

  let form;
  try {
    form = await request.formData();
  } catch (_) {
    return json({ error: "bad_request" }, 400);
  }

  if (form.get("website")) return json({ ok: true }); // honeypot: pretend success to bots

  const d = {
    company: line(form.get("company")),
    contact: line(form.get("contact")),
    email: line(form.get("email"), 254),
    phone: line(form.get("phone"), 60),
    location: line(form.get("location")),
    size: line(form.get("size")),
    quantity: line(form.get("quantity")),
    printing: line(form.get("printing")),
    fragrance: line(form.get("fragrance")),
    language: line(form.get("language"), 5).toUpperCase(),
    message: text(form.get("message"), 3000),
  };

  const required = ["company", "contact", "email", "location", "size", "quantity", "printing", "fragrance"];
  if (required.some((k) => !d[k]) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) {
    return json({ error: "invalid" }, 400);
  }

  // Optional logo attachment
  const attachments = [];
  const logo = form.get("logo");
  let logoNote = "not uploaded";
  if (logo && typeof logo === "object" && logo.size > 0) {
    const ext = LOGO_TYPES[logo.type];
    if (!ext || logo.size > MAX_LOGO) return json({ error: "invalid_logo" }, 400);
    const safeName = line(logo.name || "logo", 80).replace(/[^\p{L}\p{N}._ -]/gu, "") || "logo." + ext;
    attachments.push({ filename: safeName, content: toBase64(await logo.arrayBuffer()) });
    logoNote = "attached (" + safeName + ")";
  }

  const body = [
    "New custom wet wipes request",
    "",
    "Company:   " + d.company,
    "Contact:   " + d.contact,
    "Email:     " + d.email,
    "Phone:     " + (d.phone || "-"),
    "Location:  " + d.location,
    "Language:  " + (d.language || "-"),
    "",
    "Package size: " + d.size,
    "Quantity:     " + d.quantity,
    "Printing:     " + d.printing,
    "Fragrance:    " + d.fragrance,
    "Logo:         " + logoNote,
    "",
    "Additional information:",
    d.message || "-",
  ].join("\n");

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [toEmail],
      reply_to: d.email,
      subject: "New quote request: " + d.company,
      text: body,
      attachments,
    }),
  });

  if (!res.ok) return json({ error: "send_failed" }, 502);
  return json({ ok: true });
}

// Anything other than POST
export const ALL = () => new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
