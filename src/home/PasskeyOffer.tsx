"use client";

import { copy } from "@/copy/ja";

/** One-time card after a password login: offer Face ID / Touch ID next time. */
export function PasskeyOffer({ busy, onYes, onLater }: { busy: boolean; onYes: () => void; onLater: () => void }) {
  return (
    <section className="passkey-offer" aria-label={copy.passkeyOffer}>
      <p className="passkey-offer-text">{copy.passkeyOffer}</p>
      <div className="passkey-offer-actions">
        <button type="button" className="passkey-offer-btn passkey-offer-yes" disabled={busy} onClick={onYes}>
          {copy.passkeyOfferYes}
        </button>
        <button type="button" className="passkey-offer-btn" disabled={busy} onClick={onLater}>
          {copy.passkeyOfferLater}
        </button>
      </div>
    </section>
  );
}
