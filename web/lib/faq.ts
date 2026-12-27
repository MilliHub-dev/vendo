import { site } from "./site";

// Shown on the page AND emitted as FAQPage structured data + in llms.txt,
// so answers must stay accurate. Keep app-related answers honest about launch status.
export type Faq = { q: string; a: string };

const cities = site.cities.join(", ").replace(/, ([^,]*)$/, " and $1");

export const homeFaqs: Faq[] = [
  {
    q: "What does Vendo do?",
    a: `Vendo is a Nigerian delivery company. We deliver food from local restaurants and vendors (Food Court) and send documents and parcels across town by motorcycle (Dispatch), for individuals and businesses in ${cities}.`,
  },
  {
    q: "Which cities does Vendo deliver in?",
    a: `Vendo operates in ${cities}. Our head office is at ${site.address}.`,
  },
  {
    q: "How do I book a delivery with Vendo?",
    a: `Message us on WhatsApp (${site.phones[0]}) with your pickup and delivery locations, or use the booking form on our website. We confirm the price and assign a rider. You can also order and book in the Vendo app, available on the App Store and Google Play.`,
  },
  {
    q: "How much does a Vendo delivery cost?",
    a: "Delivery is priced by distance and package size (document, small parcel or large parcel), and pricing can differ by city. You always see the full price before you confirm — there are no hidden fees.",
  },
  {
    q: "What can I send with Vendo Dispatch?",
    a: "Documents, envelopes and parcels that fit safely in a Vendo motorcycle delivery box. We don't carry illegal goods, weapons, cash, live animals or hazardous items.",
  },
  {
    q: "How is a dispatch delivery confirmed?",
    a: "Each dispatch order has a one-time delivery code. The receiver shares it with the rider only when the item is in their hands, and the rider enters it to complete the delivery.",
  },
  {
    q: "Can I schedule a delivery for later?",
    a: "Yes. Choose a date and time and Vendo starts matching a rider shortly before the pickup time.",
  },
  {
    q: "How do I pay?",
    a: "Payments are processed securely by Whop: card, bank transfer or OPay, plus a Vendo Wallet you can top up in the app. You can also transfer straight to Vendo's account with the code the app shows; we confirm it once the money arrives. For WhatsApp bookings our team confirms the payment options with you.",
  },
  {
    q: "Can Vendo deliver something I bought from someone online?",
    a: "Yes, with Vendo Pay. The buyer pays Vendo, a Vendo rider picks the item up from the seller and delivers it, and the seller is paid only after the buyer has checked it. Start a deal in the Vendo app; see vendoltd.com/vendo-pay for how it works.",
  },
];

export const joinFaqs: Faq[] = [
  {
    q: "How do I become a Vendo rider?",
    a: "Apply on the Join Us page or on WhatsApp, then provide a valid government ID, motorcycle registration papers (or ride a Vendo bike) and a profile photo. After review and approval you can go online and start accepting deliveries.",
  },
  {
    q: "How do Vendo riders get paid?",
    a: "Rider earnings are credited to a Vendo wallet and can be withdrawn to any Nigerian bank account.",
  },
  {
    q: "How can my restaurant or shop sell on Vendo?",
    a: "Sign up in the Vendo vendor portal (vendors.vendoltd.com) with your email, add your store and location, and the Vendo team reviews it. Once approved, you add your menu and start taking orders; Vendo riders handle delivery. Restaurants, fast food spots, drink shops, grocers and pharmacies can list on Vendo. Commission depends on your membership tier (Basic, Standard or Premium) and city.",
  },
  {
    q: "What is the Vendo motorcycle ownership programme?",
    a: "You buy a commercial motorcycle that is deployed in Vendo's delivery fleet and receive a fixed daily payment. You can choose a fuel QLINK XP / Champion 200 or an electric Spiro Ekon 450. Contact our team for the current purchase price and daily payment amount. Each bike includes a helmet, a Vendo delivery box and tracking. Full terms are in the investment agreement.",
  },
];

// Vendo Pay page
export const payFaqs: Faq[] = [
  {
    q: "What is Vendo Pay?",
    a: "A safer way to buy and sell between two people, like a seller on Instagram or WhatsApp and their customer. The buyer pays Vendo, a Vendo rider delivers the item, and the seller is paid only after the buyer has received it and had time to check it.",
  },
  {
    q: "How do I start a deal?",
    a: "Open Vendo Pay in the Vendo app and tap Start a deal. Say whether you're buying or selling, describe the item, set the price and the pickup and delivery addresses. You get an invite code to send the other person; they enter it in their app, see the same terms and accept them.",
  },
  {
    q: "When does the seller get paid?",
    a: "When the buyer accepts the item, or when the checking time agreed in the deal ends without a problem being reported. The money goes to the bank account the seller added in the app.",
  },
  {
    q: "What if the item doesn't arrive or isn't what we agreed?",
    a: "Report a problem in the app before the checking time ends, with photos. The payment stays held while a Vendo officer looks at both sides, including the photos taken by the seller, the rider and you, and decides whether the seller is paid or you're refunded.",
  },
  {
    q: "What does it cost?",
    a: "A small Vendo Pay fee, plus the delivery fee when Vendo delivers. Both are shown in the terms before anyone agrees, and the deal says who pays each one: the buyer, the seller, or split 50/50.",
  },
  {
    q: "Is the fee refunded if the deal goes wrong?",
    a: "If a dispute ends in a refund, the buyer gets the item price back; the Vendo Pay fee and delivery aren't refunded. If a deal is cancelled before the item goes out, the buyer gets everything back.",
  },
  {
    q: "Can I use Vendo Pay between two states?",
    a: "Yes. Where Vendo delivers, deliveries within a state are priced by distance and deliveries between cities Vendo serves have a set route price; you see the price as soon as both addresses are in. Where Vendo doesn't deliver, or if you prefer, the seller can send it their own way (a courier, a park waybill or by hand) with no Vendo delivery fee, and the buyer confirms in the app when it arrives.",
  },
  {
    q: "How do I pay?",
    a: "By card, bank transfer or OPay through Whop, Vendo's payment provider, or by bank transfer straight to Vendo's account. With a direct transfer, Vendo confirms the money has arrived (usually within 30 minutes) before the deal moves on.",
  },
];
