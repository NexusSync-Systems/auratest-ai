const statuses = {
  observed: 'Nalezeno',
  'not-observed': 'Nenalezeno',
  'not-measured': 'Nezměřeno',
  'manual-review': 'Vyžaduje ruční ověření',
};

export default function EuWebReport({ result }) {
  return (
    <section className="print-section">
      <h3>{result.title}</h3>
      {result.preparation && <p>Kontrola připravenosti na povinnost účinnou od 1. ledna 2027.</p>}
      <p>{result.observedUrl}</p>
      {result.measurementNotes ? <p>{result.measurementNotes}</p> : (
      <p>
        Kontrola vyhledává signály ve veřejném HTML {result.scansRelatedPages
          ? 'zadané stránky a až tří souvisejících stránek na stejném webu'
          : 'zadané stránky'} bez spouštění skriptů. Celkový soulad vyžaduje ruční posouzení.
      </p>
      )}
      {result.checks.some(({ id }) => id === 'cz.checkout-a11y.axe') && (
        <p>Automatická kontrola přístupnosti navíc prověří vykreslenou stránku na zadané URL.</p>
      )}
      {result.navigationError && <p role="alert">{result.navigationError}</p>}
      {result.pages?.length > 1 && (
        <>
          <h4>Procházené stránky</h4>
          <ul>
            {result.pages.map(({ url, error }, index) => (
              <li key={index}><a href={url}>{url}</a>{error && ` · ${error}`}</li>
            ))}
          </ul>
        </>
      )}
      <ul>
        {result.checks.map((check) => (
          <li key={check.id || check.key}>
            <strong>{check.label} · {(result.measurementNotes && { observed: 'Zjištěn rozdíl', 'not-observed': 'Bez zjištěného rozdílu' }[check.state]) || statuses[check.state]}</strong>
            <p>{check.source ? <a href={check.source}>{check.legalBasis}</a> : check.legalBasis}</p>
            {check.findings?.length ? check.findings.map(({ text, url, replacement }, index) => (
              <blockquote key={index}>
                <p>{text}</p>
                {replacement && <p>Návrh úpravy: {replacement}</p>}
                <a href={url}>{url}</a>
              </blockquote>
            )) : check.evidence.map((snippet) => <blockquote key={snippet}>{snippet}</blockquote>)}
            <p>{check.limits}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
