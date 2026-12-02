import { senderAddress } from "./cards";

// Personal mail providers: a domain like gmail.com says nothing about who it is,
// so for these the whole address is what's remembered.
const WEBMAIL = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "live.co.uk",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.co.uk",
  "zoho.com",
  "btinternet.com",
  "sky.com",
  "talktalk.net",
  "virginmedia.com",
  "fastmail.com",
]);

// Country endings with a second level (acme.co.uk, acme.com.au).
const SECOND_LEVEL = /^(co|com|org|net|gov|ac|ltd|plc|me|sch|nhs)\.[a-z]{2}$/;

// Who a sender is, as remembered: the organisation's domain (mail.acme.co.uk
// counts as acme.co.uk), or the whole address for personal webmail.
// Null for anything that isn't an address.
export function senderKey(from: string): string | null {
  const address = senderAddress(from);
  const at = address.lastIndexOf("@");
  if (at < 1) return null;
  const host = address.slice(at + 1).replace(/[^a-z0-9.-]/g, "");
  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) return null;
  const keep = SECOND_LEVEL.test(parts.slice(-2).join(".")) ? 3 : 2;
  const domain = parts.slice(-keep).join(".");
  return WEBMAIL.has(domain) ? address : domain;
}
