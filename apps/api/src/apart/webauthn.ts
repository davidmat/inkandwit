/** Stands in for `@simplewebauthn/server` in the bundle: it is read when somebody uses a passkey. */
import { load } from "./load";

type Package = typeof import("@simplewebauthn/server");
const whole = () => load<Package>("webauthn");

export const generateAuthenticationOptions: Package["generateAuthenticationOptions"] = async (
  ...given
) => (await whole()).generateAuthenticationOptions(...given);
export const generateRegistrationOptions: Package["generateRegistrationOptions"] = async (
  ...given
) => (await whole()).generateRegistrationOptions(...given);
export const verifyAuthenticationResponse: Package["verifyAuthenticationResponse"] = async (
  ...given
) => (await whole()).verifyAuthenticationResponse(...given);
export const verifyRegistrationResponse: Package["verifyRegistrationResponse"] = async (...given) =>
  (await whole()).verifyRegistrationResponse(...given);
