"use client";

import { useSyncExternalStore } from "react";
import { passkeysAvailable } from "./client";

const noopSubscribe = () => () => {};

/** False on the server and during hydration, then true where WebAuthn exists. */
export const usePasskeySupport = (): boolean => useSyncExternalStore(noopSubscribe, passkeysAvailable, () => false);

export const OFFER_FLAG = "atodeyaro:passkey-offer"; // sessionStorage: set by a password login, read once by the home
export const OFFER_LATER = "atodeyaro:passkey-later:v1"; // localStorage: 「あとで」 on this device
