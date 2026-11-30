// Public privacy policy and terms pages for the Facebook app (Meta requires a live URL).
// Served from this service: /privacy and /terms. Contact details come from env, so they can be
// changed in Render without a code change.

export interface LegalInfo {
  businessName: string;
  address: string;
  contactEmail: string;
  updated: string;
}

export function legalInfo(env: Record<string, string | undefined> = process.env): LegalInfo {
  return {
    businessName: env.LEGAL_BUSINESS_NAME || 'Capital Cars',
    address: env.LEGAL_ADDRESS || 'Lakadganj, Nagpur, Maharashtra 440008, India',
    contactEmail: env.LEGAL_CONTACT_EMAIL || 'capitalcarscc@gmail.com',
    updated: env.LEGAL_UPDATED || '1 December 2026',
  };
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>body{font-family:system-ui,Arial,sans-serif;max-width:760px;margin:0 auto;padding:24px;line-height:1.55;color:#222}h1{font-size:1.6rem}h2{font-size:1.15rem;margin-top:1.6rem}</style>
</head><body>${body}</body></html>`;
}

export function privacyPage(info: LegalInfo = legalInfo()): string {
  return page('Privacy Policy - ' + info.businessName, `
<h1>Privacy Policy</h1>
<p>Last updated: ${info.updated}</p>
<p>${info.businessName} lists used cars for sale at ${info.address}. This policy explains what information
the Capital Car application uses and why.</p>

<h2>What we collect</h2>
<ul>
<li>Car details that dealers send us on WhatsApp: make, model, variant, year, price, kilometres, colour,
registration (RC) number, VIN and photos of the car.</li>
<li>Vehicle registration lookups: we ask the government vehicle-registration service for the car's details.
Personal details in that response (owner name, address, phone) are discarded and never stored.</li>
</ul>

<h2>How we use it</h2>
<ul>
<li>To list the car on our website (capitalcars.in) and on our Facebook Page, "Capital cars".</li>
<li>To send the dealer a confirmation with the listing link.</li>
<li>We do not sell data or share it with third parties for advertising.</li>
</ul>

<h2>Facebook data</h2>
<ul>
<li>We use the Facebook Page access token only to publish posts on our own Page, "Capital cars".</li>
<li>We do not read messages, comments, or personal profiles of Facebook users.</li>
<li>Tokens are stored as environment variables on our server and can be revoked at any time.</li>
</ul>

<h2>Retention and deletion</h2>
<ul>
<li>Car listings stay on our website until the car is sold or removed.</li>
<li>To delete data or a Facebook post, email <a href="mailto:${info.contactEmail}">${info.contactEmail}</a>.
We reply within 30 days.</li>
</ul>

<h2>Contact</h2>
<p>${info.businessName}, ${info.address}<br>Email: <a href="mailto:${info.contactEmail}">${info.contactEmail}</a></p>
`);
}

export function termsPage(info: LegalInfo = legalInfo()): string {
  return page('Terms of Service - ' + info.businessName, `
<h1>Terms of Service</h1>
<p>Last updated: ${info.updated}</p>
<p>These terms apply to the Capital Car application operated by ${info.businessName}, ${info.address}.</p>

<h2>Use</h2>
<ul>
<li>The application lists cars that authorised dealers send to ${info.businessName}.</li>
<li>Only dealers who are allowed by ${info.businessName} may send cars.</li>
<li>Information posted must be accurate. ${info.businessName} may remove a listing that is wrong or misleading.</li>
</ul>

<h2>Facebook</h2>
<p>Posts are made only to the Facebook Page "Capital cars", which ${info.businessName} owns and manages.</p>

<h2>Liability</h2>
<p>Listings reflect the information the dealer and the vehicle registration service provide. ${info.businessName}
is not responsible for errors in that information. Vehicle sales are subject to a separate agreement.</p>

<h2>Changes and contact</h2>
<p>These terms may change. Questions: <a href="mailto:${info.contactEmail}">${info.contactEmail}</a>.</p>
`);
}
