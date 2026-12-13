const DEFAULT_SUPPORT_CONTACT = "客服微信 / 手机：18813132610 · 邮箱：yibol9768@gmail.com";

export function resolveSupportContact(envContact?: unknown): string {
  const custom = typeof envContact === "string" ? envContact.trim() : "";
  return custom || DEFAULT_SUPPORT_CONTACT;
}

export const SUPPORT_CONTACT = resolveSupportContact(import.meta.env?.VITE_SUPPORT_CONTACT);
