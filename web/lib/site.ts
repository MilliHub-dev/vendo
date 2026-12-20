// Single place for company details used across the site.
// Contact details come from the Vendo "Book us Now" flyer; verify social URLs before launch.

// Production domain. Canonical URLs, the sitemap, robots.txt, llms.txt and social
// previews are built from it. NEXT_PUBLIC_SITE_URL overrides it (e.g. for a staging build).
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://vendoltd.com").replace(/\/$/, "");

export const site = {
  url: SITE_URL,
  name: "Vendo",
  legalName: "Vendo Limited",
  tagline: "Fast, Reliable Delivery Services",
  description:
    "Vendo is a Nigerian delivery company offering food delivery from local vendors, same-day motorcycle dispatch for parcels and documents, and Vendo Pay safe payments between buyers and sellers in Abuja, Kaduna, Kano and Lagos. Download the Vendo app on the App Store and Google Play, or book on WhatsApp.",
  email: "Vendoltdnig@gmail.com",
  phones: ["09135547574"],
  whatsapp: "2349135547574", // international format, no "+"
  address: "Central Area, Abuja",
  cities: ["Abuja", "Kaduna", "Kano", "Lagos"],
  handle: "@Vendoltd",
  // the customer app's store listings
  apps: {
    ios: "https://apps.apple.com/app/vendo-ng/id6821900166",
    android: "https://play.google.com/store/apps/details?id=com.vendoltd.vendo",
  },
  // the vendor portal, where stores sign up, manage their menu and take orders
  vendorPortal: "https://vendors.vendoltd.com",
  socials: {
    instagram: "https://instagram.com/vendoltd",
    tiktok: "https://www.tiktok.com/@vendoltd",
    facebook: "https://facebook.com/vendoltd",
  },
};

export function whatsappLink(message?: string) {
  const base = `https://wa.me/${site.whatsapp}`;
  return message ? `${base}?text=${encodeURIComponent(message)}` : base;
}

export function telLink(phone: string) {
  return `tel:+234${phone.replace(/^0/, "")}`;
}

export const nav = [
  { href: "/", label: "Home" },
  { href: "/about/", label: "About Us" },
  { href: "/vendo-pay/", label: "Vendo Pay" },
  { href: "/join/", label: "Join Us" },
  { href: "/contact/", label: "Contact" },
];

export const footerLinks = {
  Company: [
    { href: "/about/", label: "About us" },
    { href: "/careers/", label: "Careers" },
    { href: "/download/", label: "Download" },
    { href: "/vendo-pay/", label: "Vendo Pay" },
  ],
  "Get involved": [
    { href: "/join/#riders", label: "Ride with Vendo" },
    { href: "/join/#vendors", label: "Sell on Vendo" },
    { href: "https://vendors.vendoltd.com/login/", label: "Vendor sign in" },
    { href: "/join/#invest", label: "Own a Vendo bike" },
    { href: "/contact/", label: "Contact" },
  ],
  Legal: [
    { href: "/terms/", label: "Terms of Service" },
    { href: "/privacy/", label: "Privacy Policy" },
    { href: "/licenses/", label: "Licenses" },
  ],
};

// Legal pages are templates until reviewed by counsel. Flip to false once approved.
export const LEGAL_DRAFT = true;
export const LEGAL_UPDATED = "30 September 2026";
