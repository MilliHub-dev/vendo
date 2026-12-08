import { AppleIcon, GooglePlayIcon } from "./BrandIcons";
import { site } from "@/lib/site";

// Links to the Vendo customer app's store listings.
export function StoreBadges() {
  return (
    <div className="store-badges">
      <a className="store-badge" href={site.apps.ios} target="_blank" rel="noopener" aria-label="Download Vendo on the App Store">
        <AppleIcon />
        <span>
          <small>Download on the</small>
          <strong>App Store</strong>
        </span>
      </a>
      <a className="store-badge" href={site.apps.android} target="_blank" rel="noopener" aria-label="Get Vendo on Google Play">
        <GooglePlayIcon />
        <span>
          <small>Get it on</small>
          <strong>Google Play</strong>
        </span>
      </a>
    </div>
  );
}
