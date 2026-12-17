import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * Smoke testy hlavní komponenty.
 *
 * Motivace: `onSubmit={handleAuthSubmit}` odkazovalo na neexistující funkci
 * a shazovalo přihlašovací obrazovku na bílou stránku. Chytil by to jediný
 * render test — frontend ale neměl žádný.
 */

// Firebase se v testu nesmí připojovat.
let authCallback = null;

vi.mock('./lib/firebase.js', () => ({
  firebaseApp: {},
  firebaseAuth: { currentUser: null },
  firebaseDb: {},
}));

import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signInWithPopup } from 'firebase/auth';

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  signInWithPopup: vi.fn(),
  onAuthStateChanged: (_auth, cb) => {
    authCallback = cb;
    // Simulace odhlášeného uživatele.
    cb(null);
    return () => {};
  },
  signInWithEmailAndPassword: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  setDoc: vi.fn(),
  getDoc: vi.fn(async () => ({ exists: () => false })),
  collection: vi.fn(),
  addDoc: vi.fn(),
}));

const App = (await import('./App.jsx')).default;

beforeEach(() => {
  authCallback = null;
  vi.clearAllMocks();
  vi.unstubAllEnvs();

  // Na `/` je od zavedení veřejné části úvodní stránka, ne aplikace.
  window.history.replaceState({}, '', '/prihlaseni');

  global.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => [],
    text: async () => '[]',
  }));
});

describe('App', () => {
  it('se vykreslí bez pádu', () => {
    expect(() => render(<App />)).not.toThrow();
  });

  it('zobrazí přihlašovací formulář odhlášenému uživateli', async () => {
    render(<App />);

    // Přepnutí na jinou záložku než výchozí auraguard dřív shodilo aplikaci
    // (ReferenceError: handleAuthSubmit is not defined).
    const loginHeadings = await screen.findAllByText(/Přihlášení/i);
    expect(loginHeadings.length).toBeGreaterThan(0);
  });

  it('přihlašovací formulář má popsaná pole (label -> input)', async () => {
    render(<App />);

    // WCAG 4.1.2 / axe pravidlo `label`, které tenhle nástroj sám překládá.
    expect(await screen.findByLabelText(/e-?mail/i)).toBeInTheDocument();
    expect(await screen.findByLabelText(/heslo/i)).toBeInTheDocument();
  });

  it('při registraci zablokuje neshodná hesla a po opravě pokračuje', async () => {
    createUserWithEmailAndPassword.mockReturnValueOnce(new Promise(() => {}));
    render(<App />);

    expect(screen.queryByLabelText('Potvrdit heslo')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Zaregistrujte se' }));
    fireEvent.change(screen.getByLabelText('E-mailová adresa'), { target: { value: 'pilot@example.com' } });
    fireEvent.change(screen.getByLabelText('Heslo', { exact: true }), { target: { value: 'pilot-secret' } });
    const confirmation = screen.getByLabelText('Potvrdit heslo');
    fireEvent.change(confirmation, { target: { value: 'pilot-typo' } });

    const submit = screen.getByRole('button', { name: 'Zaregistrovat se' });
    fireEvent.click(submit);
    expect(screen.getByText('Hesla se neshodují.')).toBeInTheDocument();
    expect(createUserWithEmailAndPassword).not.toHaveBeenCalled();

    fireEvent.change(confirmation, { target: { value: 'pilot-secret' } });
    fireEvent.click(submit);
    expect(screen.queryByText('Hesla se neshodují.')).not.toBeInTheDocument();
    expect(createUserWithEmailAndPassword).toHaveBeenCalledWith(
      expect.any(Object), 'pilot@example.com', 'pilot-secret',
    );
  });

  it('má na stránce právě jeden viditelný <h1>', async () => {
    const { container } = render(<App />);

    await waitFor(() => expect(container.querySelector('h1')).toBeTruthy());

    // Jediný <h1> byl dřív uvnitř .print-only s display:none, takže
    // na obrazovce nebyl žádný — porušení `page-has-heading-one`.
    const headings = [...container.querySelectorAll('h1')];
    const onScreen = headings.filter((h) => !h.closest('.print-only'));
    expect(onScreen).toHaveLength(1);
  });

  it('přihlásí přes Google i s prázdnými poli e-mailu a hesla', async () => {
    vi.stubEnv('VITE_GOOGLE_SIGN_IN', 'true');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pokračovat přes Google' }));
    expect(signInWithPopup).toHaveBeenCalledOnce();
    expect(signInWithEmailAndPassword).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pokračovat přes Google' })).toBeEnabled());
  });

  it('zobrazí chybu, když prohlížeč zablokuje Google okno', async () => {
    vi.stubEnv('VITE_GOOGLE_SIGN_IN', 'true');
    vi.mocked(signInWithPopup).mockRejectedValueOnce({ code: 'auth/popup-blocked' });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pokračovat přes Google' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('zablokoval přihlašovací okno');
  });

  it('přihlásí e-mailem i se zapnutým Google přihlašováním', async () => {
    vi.stubEnv('VITE_GOOGLE_SIGN_IN', 'true');
    render(<App />);
    fireEvent.change(await screen.findByLabelText('E-mailová adresa'), { target: { value: 'tester@example.com' } });
    fireEvent.change(screen.getByLabelText('Heslo'), { target: { value: 'test-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Přihlásit se' }));
    expect(signInWithEmailAndPassword).toHaveBeenCalledWith(expect.anything(), 'tester@example.com', 'test-password');
    expect(signInWithPopup).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Přihlásit se' })).toBeEnabled());
  });

  it('registruje posluchač změny přihlášení', () => {
    render(<App />);
    expect(authCallback).toBeTypeOf('function');
  });
});
