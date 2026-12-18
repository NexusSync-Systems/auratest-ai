import { observeGeoVisit } from './geo-block-http.js';

try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 4096) throw new Error('Request too large');
    chunks.push(chunk);
  }
  const { url } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (typeof url !== 'string' || url.length > 2000) throw new Error('Invalid URL');
  const result = await observeGeoVisit(url);
  process.stdout.write(JSON.stringify(result));
} catch {
  process.exitCode = 1;
}
