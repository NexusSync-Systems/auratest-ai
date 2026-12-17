import { inspectNewsletterFile, MAX_EML_BYTES } from './newsletter-eml.js';

function mail(source) {
  const bytes = new TextEncoder().encode(source.trim().replace(/\n/g, '\r\n'));
  return { size: bytes.length, arrayBuffer: async () => bytes.buffer };
}

test('reads MIME HTML and folded headers without returning tokens or addresses', async () => {
  const result = await inspectNewsletterFile(mail(`
Subject: Newsletter
MIME-Version: 1.0
List-Unsubscribe: <mailto:remove@example.org>,
 <https://header.example/a-secret?subscriber=123>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
Content-Type: text/html; charset=UTF-8
Content-Transfer-Encoding: quoted-printable

<p><a href=3D"https://body.example/secret?token=3D456">Unsubscribe</a></p>
<div hidden><a href=3D"https://hidden.example/">Unsubscribe</a></div>
<a href=3D"javascript:0">Unsubscribe</a>
`));
  expect(result).toEqual({
    visible: [{ kind: 'https', target: 'body.example' }],
    headerPresent: true,
    headerDestinations: [{ kind: 'mailto', target: 'example.org' }, { kind: 'https', target: 'header.example' }],
    oneClickHeaderPresent: true,
    oneClickDeclared: true,
  });
});

test('recognizes a plain text link and keeps malformed one-click headers separate', async () => {
  const result = await inspectNewsletterFile(mail(`
Subject: Newsletter
List-Unsubscribe: <http://header.example/path>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
Content-Type: text/plain; charset=UTF-8

Odhlášení z odběru:
https://body.example/token
`));
  expect(result.visible).toEqual([{ kind: 'https', target: 'body.example' }]);
  expect(result.oneClickHeaderPresent).toBe(true);
  expect(result.oneClickDeclared).toBe(false);
});

test('rejects oversized and unrecognized files', async () => {
  await expect(inspectNewsletterFile({ size: MAX_EML_BYTES + 1 })).rejects.toThrow('5 MB');
  await expect(inspectNewsletterFile(mail('plain data'))).rejects.toThrow('hlavičky');
});
