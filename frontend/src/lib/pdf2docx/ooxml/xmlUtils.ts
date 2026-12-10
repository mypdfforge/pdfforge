export function sanitizeXml10(str: string): string {
  return String(str ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFE\uFFFF]/g, '');
}

export function escapeXml(str: string): string {
  return sanitizeXml10(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function ptToTwips(pt: number, min = 0): number {
  if (!Number.isFinite(pt)) return min;
  return Math.max(min, Math.round(pt * 20));
}

export function ptToEmu(pt: number, min = 12700): number {
  if (!Number.isFinite(pt)) return min;
  return Math.max(min, Math.round(pt * 12700));
}

export function normHex(color: string | null | undefined, fallback = '000000'): string {
  if (!color) return fallback;
  const c = color.replace(/^#/, '').trim().toUpperCase();
  return /^[0-9A-F]{6}$/.test(c) ? c : fallback;
}
