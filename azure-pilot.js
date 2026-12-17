import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { BlobServiceClient } from '@azure/storage-blob';
import { AzureMonitorTraceExporter } from '@azure/monitor-opentelemetry-exporter';
import { NodeTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';

const scopePaths = new Map([
  ['https://storage.azure.com/.default', '/storage'],
  ['https://monitor.azure.com/.default', '/monitor'],
  ['https://monitor.azure.com//.default', '/monitor'],
]);

function vmCredential(socketPath) {
  return {
    getToken(scopes) {
      const [scope] = typeof scopes === 'string' ? [scopes] : scopes;
      const path = scopePaths.get(scope);
      if (!path) return Promise.reject(new Error('Unsupported Azure token audience'));
      return new Promise((resolve, reject) => {
        const request = http.get({ socketPath, path, timeout: 5000 }, (response) => {
          if (response.statusCode !== 200) {
            response.resume();
            reject(new Error('Managed identity unavailable'));
            return;
          }
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            body += chunk;
            if (body.length > 32768) request.destroy(new Error('Invalid identity response'));
          });
          response.on('error', reject);
          response.on('end', () => {
            try {
              const { access_token: token, expires_on: expiresOn } = JSON.parse(body);
              const expiresOnTimestamp = Number(expiresOn) * 1000;
              if (!token || !Number.isFinite(expiresOnTimestamp)) throw new Error();
              resolve({ token, expiresOnTimestamp });
            } catch {
              reject(new Error('Invalid identity response'));
            }
          });
        });
        request.on('timeout', () => request.destroy(new Error('Managed identity timed out')));
        request.on('error', reject);
      });
    },
  };
}

let container;
let provider;

function archiveContainer() {
  const { AZURE_REPORTS_BLOB_ENDPOINT: endpoint, AZURE_PILOT_IDENTITY_SOCKET: socketPath } = process.env;
  if (!endpoint || !socketPath) return null;
  container ??= new BlobServiceClient(endpoint, vmCredential(socketPath), {
    retryOptions: { maxTries: 1 },
  }).getContainerClient('reports');
  return container;
}

export async function archivePdf(pdf) {
  const target = archiveContainer();
  if (!target) return null;
  const id = randomUUID();
  await target.getBlockBlobClient(`${id}.pdf`).uploadData(pdf, {
    blobHTTPHeaders: { blobContentType: 'application/pdf' },
    abortSignal: AbortSignal.timeout(6000),
    conditions: { ifNoneMatch: '*' },
  });
  return id;
}

export function recordPilotTelemetry(kind, operation, status, startedAt) {
  const { APPLICATIONINSIGHTS_CONNECTION_STRING: connectionString, AZURE_PILOT_IDENTITY_SOCKET: socketPath } = process.env;
  if (!connectionString || !socketPath) return;
  try {
    provider ??= new NodeTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(new AzureMonitorTraceExporter({
        connectionString,
        credential: vmCredential(socketPath),
        disableOfflineStorage: true,
      }))],
    });
    const span = provider.getTracer('nexussync-pilot').startSpan(`nexussync.${kind}`, {
      startTime: startedAt,
      attributes: {
        'nexussync.operation': operation,
        'nexussync.status': status,
      },
    });
    span.end();
  } catch {
    console.warn('Telemetrii Azure se nepodařilo odeslat.');
  }
}

export function flushPilotTelemetry() {
  return provider?.forceFlush();
}
