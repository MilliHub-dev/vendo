import type { Metadata } from "next";
import { Camera, CheckCircle2, HandCoins, Landmark, MapPinned, Scale, ShieldCheck, Truck } from "lucide-react";
import { PageHero } from "@/components/PageHero";
import { StoreBadges } from "@/components/StoreBadges";
import { FaqSection } from "@/components/FaqSection";
import { JsonLd } from "@/components/JsonLd";
import { WhatsAppIcon } from "@/components/BrandIcons";
import { payFaqs } from "@/lib/faq";
import { whatsappLink } from "@/lib/site";
import { breadcrumbSchema, pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Vendo Pay — Buy and Sell Safely, Delivered",
  description:
    "Vendo Pay holds the buyer's payment until a Vendo rider delivers the item and the buyer checks it. Safe payments for Instagram, WhatsApp and online sellers, within your state or interstate.",
  path: "/vendo-pay/",
  keywords: ["Vendo Pay", "safe payment Nigeria", "pay on delivery alternative", "buy from Instagram vendor safely", "held payment", "online seller delivery"],
});

const steps = [
  { title: "Agree the terms", text: "One of you starts a deal in the app and sends the other an invite code. You both see and accept the same item, price, fees and delivery." },
  { title: "The buyer pays", text: "By card, bank transfer or OPay. Vendo holds the payment; the seller can see it's there before packing." },
  { title: "The seller packs", text: "The seller photographs the packed item and marks it ready. A Vendo rider is sent to pick it up." },
  { title: "A Vendo rider delivers", text: "The rider photographs the package at pickup and at the handover, which needs the buyer's delivery code." },
  { title: "The buyer checks it", text: "The buyer has the checking time agreed in the deal to accept the item or report a problem." },
  { title: "The seller is paid", text: "Once the buyer accepts, or the checking time ends, the money goes to the seller's bank account." },
];

const features = [
  { icon: ShieldCheck, title: "Money held until delivery", text: "Buyers don't pay into the unknown. Sellers know the money is there before they send anything." },
  { icon: Truck, title: "Vendo delivery or your own", text: "A Vendo rider delivers within your state or between the cities we serve. Anywhere else, the seller can use their own courier." },
  { icon: Camera, title: "Photos at every step", text: "The packed item, the pickup and the handover are photographed and kept with the deal." },
  { icon: Scale, title: "Real people decide disputes", text: "If something goes wrong, a Vendo officer reviews both sides and the photos before any money moves." },
  { icon: MapPinned, title: "Clear delivery prices", text: "Priced by distance within a state, and a set route price between cities. Shown before you agree." },
  { icon: Landmark, title: "Paid to your bank", text: "Sellers add a bank account once. Vendo checks it with the bank and pays only to that name." },
];

export default function VendoPayPage() {
  return (
    <>
      <JsonLd data={breadcrumbSchema([{ name: "Vendo Pay", path: "/vendo-pay/" }])} />
      <PageHero
        eyebrow="Vendo Pay"
        title={
          <>
            Buy and Sell <span className="text-blue">Safely.</span>
          </>
        }
        lead="Buying from someone you found on Instagram or WhatsApp? With Vendo Pay the buyer's money is held until a Vendo rider delivers the item and the buyer has checked it. Then the seller is paid."
        art="/illustrations/parcel-big.svg"
        artAlt="A parcel ready for Vendo delivery"
      >
        <StoreBadges />
      </PageHero>

      <section className="section band" id="how">
        <div className="container">
          <div className="section-head">
            <div>
              <span className="eyebrow">How it works</span>
              <h2 className="h-2">From Deal to Doorstep.</h2>
            </div>
            <p className="lead">Six steps, in the Vendo app. Both people always see where the deal is and what happens next.</p>
          </div>
          <div className="steps" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))" }}>
            {steps.map((s, i) => (
              <div key={s.title} className="step">
                <span className="step__num">{i + 1}</span>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section-tight">
        <div className="container">
          <div className="section-head">
            <div>
              <span className="eyebrow">Why Vendo Pay</span>
              <h2 className="h-2">Trust, Built In.</h2>
            </div>
          </div>
          <div className="card-grid card-grid--3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))" }}>
            {features.map((f) => (
              <div key={f.title} className="feature">
                <span className="feature__icon"><f.icon /></span>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section band">
        <div className="container app-cards">
          <div className="app-card">
            <span className="feature__icon"><HandCoins /></span>
            <h3>For buyers</h3>
            <ul className="check-list">
              <li><CheckCircle2 /> Pay only into a deal you&apos;ve agreed to</li>
              <li><CheckCircle2 /> Your money is held until the item reaches you</li>
              <li><CheckCircle2 /> Check it before the seller is paid</li>
              <li><CheckCircle2 /> Report a problem with photos if it isn&apos;t right</li>
            </ul>
          </div>
          <div className="app-card app-card--dark">
            <span className="feature__icon"><Landmark /></span>
            <h3>For sellers</h3>
            <ul className="check-list">
              <li><CheckCircle2 /> Know the buyer has paid before you pack</li>
              <li><CheckCircle2 /> A Vendo rider picks up — no dispatch to arrange</li>
              <li><CheckCircle2 /> Photos protect you against false claims</li>
              <li><CheckCircle2 /> Paid straight to your bank account</li>
            </ul>
          </div>
        </div>
      </section>

      <section className="section-tight">
        <div className="container">
          <div className="qr-card" style={{ maxWidth: 720, margin: "0 auto" }}>
            <img src="/brand/whatsapp-qr.png" alt="QR code to chat with Vendo on WhatsApp" />
            <div>
              <h3>Fees, shown before you agree</h3>
              <p>A small Vendo Pay fee plus delivery. The deal says who pays each one: the buyer, the seller, or split 50/50. Questions? Chat with us.</p>
              <a href={whatsappLink("Hi Vendo, I have a question about Vendo Pay.")} className="btn btn--white btn--sm mt-24" target="_blank" rel="noopener">
                <WhatsAppIcon /> Ask on WhatsApp
              </a>
            </div>
          </div>
        </div>
      </section>

      <FaqSection eyebrow="Questions" title="Vendo Pay, Answered." faqs={payFaqs} />
    </>
  );
}
