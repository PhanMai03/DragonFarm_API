export function normalizeVietnamesePhone(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;

  const digits = trimmed.replace(/\D/g, "");
  const international = digits.startsWith("84") ? digits : digits.startsWith("0") ? `84${digits.slice(1)}` : "";
  return /^84[1-9]\d{8}$/.test(international) ? international : null;
}
