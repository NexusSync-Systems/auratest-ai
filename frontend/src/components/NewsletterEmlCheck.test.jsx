import { fireEvent, render, screen } from '@testing-library/react';
import NewsletterEmlCheck from './NewsletterEmlCheck.jsx';

test('shows a local text report without exposing the unsubscribe token', async () => {
  render(<NewsletterEmlCheck />);
  const bytes = new TextEncoder().encode([
    'Subject: Test',
    'List-Unsubscribe: <https://example.org/private-token>',
    '',
    'Unsubscribe: https://example.org/private-token',
  ].join('\r\n'));
  const file = { name: 'test.eml', size: bytes.length, arrayBuffer: async () => bytes.buffer };
  fireEvent.change(screen.getByLabelText(/testovací e-mail/i), { target: { files: [file] } });
  const download = await screen.findByRole('link', { name: 'Stáhnout výsledek kontroly' });
  expect(download.getAttribute('download')).toBe('newsletter_kontrola-odhlaseni.txt');
  expect(decodeURIComponent(download.getAttribute('href'))).toContain('example.org');
  expect(decodeURIComponent(download.getAttribute('href'))).not.toContain('private-token');
  expect(screen.queryByText(/private-token/)).toBeNull();
});
