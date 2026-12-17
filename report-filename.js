export function reportHostname(target) {
  try {
    return new URL(target).hostname.replace(/[^a-z0-9.-]+/gi, '-').replace(/^-+|-+$/g, '');
  } catch {
    return '';
  }
}

export function reportFilename(host, type, timestamp = new Date().toISOString()) {
  const date = new Date(timestamp);
  const day = Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  const label = String(type || 'sken').replace(/[^a-z0-9-]+/gi, '-');
  return [host, label, day.slice(0, 10)].filter(Boolean).join('_');
}
