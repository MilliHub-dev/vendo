# Vendo — customer app

Expo (React Native) + TypeScript. The build plan is in [plan.md](plan.md).

```bash
npm install
npm start            # dev server; press w for the browser preview
npm run typecheck
npm run lint
npm test
```

The map screens (Phase 2 onward) use Mapbox, which needs a development build made with EAS — they won't run in Expo Go. Everything built so far runs in Expo Go and in the browser.

## Structure

```
src/
  app/                 screens — every file is a route (Expo Router)
    _layout.tsx        fonts, providers, sign-in gate, header title of every screen
    (auth)/            welcome → phone → otp → details (new users only)
    (tabs)/            Home · Send · Orders · Profile   (the cart is the raised button)
    search  vendor/[id]  cart  checkout
    dispatch/review
    order/[id]/        placed · track · details
    wallet/  addresses/  notifications  profile-edit  settings/appearance
  api/                 types, the ApiClient interface, query hooks, and the API client (api/http)
  components/
    ui/                Text, Button, Input, Card, Screen, Sheet (bottom-sheet modal), chips, stepper…
    sheets.tsx         item, payment, address, schedule and rating sheets
    Tiles.tsx          vendor / dish cards and rows     PromoCarousel, OrderCard, TabBar
    RouteMap.tsx       drawn stand-in for the live map — replace with Mapbox
    ConfirmHost.tsx    the app-wide "are you sure?" sheet (store/confirm.ts)
  lib/                 money (kobo), cart totals, order-status rules, dates, Photon search + tests
  store/               cart, session, addresses, dispatch draft, settings
  theme/               colour, type, spacing and shadow tokens — light + dark
assets/images/         app icon, splash, logos, illustrations (art-*.png, rendered from web/)
reference/             the design references
```

## Backend

The app talks to the Vendo API. Screens only use `src/api/queries.ts`; `src/api/client.ts` is the contract and `src/api/http/` implements it. The address is `EXPO_PUBLIC_API_URL` in `.env` and `eas.json` (`https://api.vendoltd.com`). There is no demo or sample-data mode, except Vendo Pay, which is on sample data unless switched to the server (below).

Sign-in tokens are kept in the device keychain (`expo-secure-store`). An expired session is renewed automatically; if it can't be, the app returns to sign-in.

### Verified against the live API

In a browser: choosing a city, vendor lists and menus with photos, item options, cart, and the home "Picks for you" row.

### Not yet run end to end

Everything that needs a signed-in account was written against the server's contract (`server/docs/openapi.json`) and has not been exercised with a real account: sign-in and sign-up, profile, saved addresses and address search, delivery quotes, placing and paying for orders, order list, tracking, cancelling, rating, dispatch, rider chat, wallet and top-up, notifications, referrals. Expect fixes on the first real run.

### What the server and accounts still need

- **Email sign-in routes deployed** (`/v1/auth/email/otp/*`, `PATCH /v1/me/phone`).
- **Supabase email**: the "Magic Link" template must show the 6-digit code (`{{ .Token }}`), and custom SMTP must be set for real volumes.
- **Paystack**: `PAYSTACK_SECRET_KEY` on the server. Without it card, transfer and top-up can't start.
- **Real city settings**: the service areas and fares in the database are test values.
- **Real vendors**: the vendors and menus in the database are seeded test data.

### Before a store release

- **Map**: `components/RouteMap.tsx` is a drawn stand-in. Mapbox needs a token and a development build.
- **Push notifications**: `src/lib/push.ts` registers the phone with the server after sign-in and removes it on sign-out; tapping an order notification opens that order. For it to work, download `google-services.json` for the Android app `com.vendoltd.vendo` from the Firebase project the server uses (`FCM_PROJECT_ID`), put it in `mobile/`, add `"googleServicesFile": "./google-services.json"` under `android` in `app.json`, and make a new EAS build. Android only: the server can't send to iPhones yet.
- **Live updates**: orders, tracking and chat are polled every few seconds; the server's streams aren't used.
- **Store listing items**: app icons and splash are in place; privacy policy and terms on vendoltd.com are still drafts.
- **A build on a real phone**: so far the app has only been run in a browser. No EAS build has completed.

### Known gaps

- A promo code is only checked at checkout, as part of pricing the order.
- Vendor cards don't show a delivery fee or review count; the server prices delivery per address and doesn't send review counts.
- Referral reward amounts and friends' names aren't sent by the server, so the Referrals screen shows counts and generic wording.
- "Order again" for dishes with options reopens the vendor's menu instead of refilling the cart.
- The home banners are fixed artwork, not the server's `/v1/growth/banners`.

## Vendo Pay (preview by default, server-backed with a switch)

Vendo Pay (SafePay in `Vendo SafePay Engineering Specification.docx`) lets two people trade through a held payment: the buyer pays into a hold, the seller packs the item, a Vendo rider delivers it, and the money is released after the buyer accepts or the inspection time ends.

- **Screens**: `src/app/pay/` (home, start a deal, deal details with pay/pack/accept actions, invite review, report a problem). Entry points: the Vendo Pay card on Home and the Vendo Pay row on Profile.
- **Data**: screens use `src/api/safepay/index.ts` only. `types.ts` is the contract. Two implementations:
  - `mock.ts` (default): in-memory sample deals, labelled "Preview with sample deals. No real money moves yet." Try invite code `VP7K2Q`; the dashed "Preview only" card performs the step someone else would take next.
  - `http.ts`: the server's `/v1/safepay/*` endpoints. Turn it on with `EXPO_PUBLIC_SAFEPAY=live` (in `.env`, or per profile in `eas.json`). The server must have `SAFEPAY_ENABLED=true`, which it only allows with a Paystack **test** key.
- **Live mode differences**:
  - The invite code is shown once, right after the deal is created (the server keeps only a hash). After that the seller sees "Get a new code", which issues a fresh code and cancels the old one.
  - The server doesn't text invites; the person who started the deal shares the code.
  - There's no photo step on the server yet, so the seller confirms "Packed and ready for pickup" instead of taking a photo.
  - Pickup and delivery are recorded by an admin until rider jobs are linked.
  - Deal screens refresh every 4 seconds while a payment, release or refund is in progress; there's no push yet.
- **Delivery**: the seller's pickup and the buyer's drop-off are picked with the same address sheet as Send (search, current location, saved addresses). The fee comes from the server (`quoteDelivery`). Within one city it's priced by distance; between cities (interstate) it uses a route price set by Vendo. "Who pays delivery?" is chosen per deal (buyer, seller or split). Each person sees their own exact address and only the city of the other's. In preview mode `mock.ts` uses placeholder prices for Abuja, Kaduna, Kano and Lagos.
- **Photos**: `src/lib/photo.ts` opens the camera with `expo-image-picker` (gallery only for the buyer's problem photos) and sends the photo to the server, which stores it privately with a SHA-256 fingerprint. The seller must photograph the packed item before "Ready for pickup"; the buyer can add up to 6 photos when reporting a problem; tapping a photo opens it through a one-minute link. `expo-image-picker` is a native module, so **photos need a new EAS build**. The module is loaded only when a photo is taken, so older builds that get this code over the air show "Update the Vendo app…" instead of crashing.
- **Verified**: a full deal (create, invite, accept, pay, pack, pickup, delivery, accept, settled) was run in a browser against a local server with a fake payment provider, and so were within-state and interstate delivery prices with a split payer.

Do not ship `EXPO_PUBLIC_SAFEPAY=live` to customers until there is legal advice and an authorised payment partner; release and refund on the server are still stand-ins.

Still to decide or build in the app:
- **Fee**: `dealFee()` in `src/lib/safepay.ts` is a placeholder (1.5%, ₦100 minimum, ₦2,000 cap). So are the ₦1,000 to ₦500,000 price limits and the 24/48/72-hour inspection choices.
- **Camera**: the packed-item photo is a stand-in sheet. Real in-app capture needs `expo-camera` and a new development build; dispute photos too.
- **Buyer's delivery code**: shown from a stand-in in the preview; the server doesn't issue one yet.
- **Photos**: evidence upload and the photo checker aren't on the server yet.
- **Invite links**: invites are codes typed in the app. A tappable link (`vendo://pay/invite/CODE` or a web URL) needs the server to send it by SMS.
