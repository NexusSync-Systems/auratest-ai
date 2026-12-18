import PostalMime from 'postal-mime';

export const MAX_EML_BYTES = 5 * 1024 * 1024;

const unsubscribeText = /odhl[aá][sš]|zrušit odběr|ukončit odběr|unsubscribe|opt[ -]?out|abmelden/i;

function destination(value) {
  try {
    const url = new URL(value.trim());
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
      return { kind: url.protocol.slice(0, -1), target: url.host };
    }
    if (url.protocol === 'mailto:' && url.pathname.includes('@')) {
      const domain = url.pathname.substring(url.pathname.lastIndexOf('@') + 1);
      if (/^[a-z0-9.-]+$/i.test(domain)) return { kind: 'mailto', target: domain };
    }
  } catch {
    // Relative or malformed addresses are not usable in an email.
  }
  return null;
}

function visibleAnchor(anchor) {
  for (let element = anchor; element; element = element.parentElement) {
    if (element.hidden || element.getAttribute('aria-hidden') === 'true'
      || element.style?.display === 'none'
      || ['hidden', 'collapse'].includes(element.style?.visibility)) return false;
  }
  return true;
}

function bodyDestinations(email) {
  const values = [];
  if (email.html) {
    const template = document.createElement('template');
    template.innerHTML = email.html;
    for (const anchor of template.content.querySelectorAll('a[href]')) {
      const label = anchor.textContent + ' ' + (anchor.getAttribute('aria-label') || '');
      if (visibleAnchor(anchor) && unsubscribeText.test(label)) values.push(anchor.getAttribute('href'));
    }
  }
  const lines = (email.text || '').split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (unsubscribeText.test(line)) {
      values.push(...Array.from(`${line} ${lines[index + 1] || ''}`.matchAll(/(?:https?:\/\/|mailto:)[^\s<>"\]]+/gi), (match) => match[0]));
    }
  }
  return values.map(destination).filter(Boolean);
}

function distinct(destinations) {
  return [...new Map(destinations.map((item) => [`${item.kind}:${item.target}`, item])).values()].slice(0, 20);
}

export async function inspectNewsletterFile(file) {
  if (file.size === 0 || file.size > MAX_EML_BYTES) throw new Error('Zvol soubor .eml o velikosti nejvýše 5 MB.');
  const email = await PostalMime.parse(await file.arrayBuffer(), {
    forceRfc822Attachments: true,
    maxNestingDepth: 20,
    maxPartCount: 128,
    maxHeadersSize: 64 * 1024,
  });
  const headers = email.headers.filter(({ key }) => key === 'list-unsubscribe');
  const headerDestinations = distinct(headers.flatMap(({ value }) =>
    Array.from(value.matchAll(/<([^<>]+)>/g), (match) => destination(match[1])).filter(Boolean)));
  const postHeaders = email.headers.filter(({ key }) => key === 'list-unsubscribe-post');

  if (!email.headers.some(({ key }) => ['from', 'date', 'subject', 'mime-version', 'content-type', 'list-unsubscribe'].includes(key))) {
    throw new Error('Soubor neobsahuje rozpoznatelné hlavičky e-mailu.');
  }

  return {
    visible: distinct(bodyDestinations(email)),
    headerPresent: headers.length > 0,
    headerDestinations,
    oneClickHeaderPresent: postHeaders.length > 0,
    oneClickDeclared: postHeaders.length === 1
      && postHeaders[0].value.trim() === 'List-Unsubscribe=One-Click'
      && headerDestinations.some(({ kind }) => kind === 'https'),
  };
}
