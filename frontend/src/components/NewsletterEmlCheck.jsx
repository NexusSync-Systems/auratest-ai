import { useId, useRef, useState } from 'react';

function destinationsText(destinations) {
  return destinations.length ? destinations.map(({ kind, target }) => `${kind}: ${target}`).join(', ') : 'Nenalezeno';
}

export default function NewsletterEmlCheck() {
  const inputId = useId();
  const generation = useRef(0);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function handleFile(event) {
    const [file] = event.target.files;
    const run = ++generation.current;
    event.target.value = '';
    setResult(null);
    setError('');
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.eml')) {
      setPending(false);
      setError('Zvol e-mail uložený jako soubor .eml.');
      return;
    }
    setPending(true);
    try {
      const { inspectNewsletterFile } = await import('../lib/newsletter-eml.js');
      const report = await inspectNewsletterFile(file);
      if (run === generation.current) setResult(report);
    } catch (failure) {
      if (run === generation.current) setError(failure instanceof Error ? failure.message : 'Zprávu se nepodařilo přečíst.');
    } finally {
      if (run === generation.current) setPending(false);
    }
  }

  const rows = result && [
    ['Odhlašovací odkaz v těle zprávy', destinationsText(result.visible)],
    ['List-Unsubscribe', result.headerPresent ? destinationsText(result.headerDestinations) : 'Hlavička chybí'],
    ['List-Unsubscribe-Post', result.oneClickDeclared ? 'Deklarováno odhlášení jedním kliknutím přes HTTPS'
      : result.oneClickHeaderPresent ? 'Hlavička přítomna, pravidlo pro HTTPS odhlášení nerozpoznáno' : 'Hlavička chybí'],
  ];

  return (
    <section aria-labelledby={inputId + '-heading'} style={{ marginBottom: 16 }}>
      <h4 id={inputId + '-heading'}>Kontrola doručeného newsletteru</h4>
      <p>Soubor zůstává v tomto prohlížeči. Přehled uvádí domény bez identifikátorů odběratele.</p>
      <label htmlFor={inputId}>Testovací e-mail (.eml, nejvýše 5 MB)</label>
      <input id={inputId} type="file" accept=".eml,message/rfc822" onChange={handleFile} />
      {pending && <p role="status">Načítám zprávu…</p>}
      {error && <p role="alert">{error}</p>}
      {rows && (
        <div aria-live="polite">
          <dl>
            {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
          <p>Funkčnost odhlášení a vyřazení z další rozesílky ověř v testovací schránce.</p>
          <a
            download="newsletter_kontrola-odhlaseni.txt"
            href={'data:text/plain;charset=utf-8,' + encodeURIComponent(rows.map(([label, value]) => `${label}: ${value}`).join('\n'))}
          >
            Stáhnout výsledek kontroly
          </a>
        </div>
      )}
    </section>
  );
}
