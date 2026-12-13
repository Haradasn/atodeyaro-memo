"use client";

import { copy } from "@/copy/ja";

/** Home card while this device has no push subscription: ask once, from a tap (iOS needs the gesture). */
export function NotifyOffer({ busy, onYes, onLater }: { busy: boolean; onYes: () => void; onLater: () => void }) {
  return (
    <section className="passkey-offer" aria-label={copy.notifyOffer}>
      <p className="passkey-offer-text">{copy.notifyOffer}</p>
      <div className="passkey-offer-actions">
        <button type="button" className="passkey-offer-btn passkey-offer-yes" disabled={busy} onClick={onYes}>
          {copy.notifyOfferYes}
        </button>
        <button type="button" className="passkey-offer-btn" disabled={busy} onClick={onLater}>
          {copy.notifyOfferLater}
        </button>
      </div>
    </section>
  );
}
