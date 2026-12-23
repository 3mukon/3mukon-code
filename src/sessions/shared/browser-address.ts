// A local tab has a synthetic address. Its path contains only the encoded
// filename. Show that name wherever a website would show its host.
export function browserPlace(address: string | null) {
  if (address === null) return null;
  try {
    const url = new URL(address);
    if (url.protocol === 'app-html:' && url.host === 'local') {
      const name = decodeURIComponent(url.pathname.slice(1));
      return { host: name, full: name, secure: false };
    }
    const path = url.pathname === '/' ? '' : url.pathname;
    return { host: url.host, full: url.host + path, secure: url.protocol === 'https:' };
  } catch {
    return null;
  }
}
