import { auth } from './db.js';
import { isTokenEmailAllowed } from './access-control.js';

export async function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Přístup odepřen. Chybí token.' });
  }

  try {
    const decodedToken = await auth.verifyIdToken(token);

    // Platný token neznamená oprávnění.
    //
    // Registrace ve Firebase je otevřená, takže kdokoli si vyrobí platný
    // token sám. Kontrola musí být tady, na serveru — schovat tlačítko ve
    // frontendu nestačí, endpointy jdou volat přímo.
    const access = isTokenEmailAllowed(decodedToken);
    if (!access.allowed) {
      console.warn(`Odepřen přístup: ${access.reason}`);
      return res.status(403).json({
        code: access.code || 'INVITATION_REQUIRED',
        error: access.code === 'EMAIL_VERIFICATION_REQUIRED'
          ? 'Před vstupem ověřte e-mailovou adresu.'
          : 'Tento účet nemá přístup k této instalaci. Požádejte správce o pozvánku.',
      });
    }

    req.user = { userId: decodedToken.uid, email: decodedToken.email };
    next();
  } catch (err) {
    console.error('Chyba při ověřování Firebase ID tokenu:', err.message);
    return res.status(403).json({ error: 'Neplatný nebo expirovaný token.' });
  }
}
