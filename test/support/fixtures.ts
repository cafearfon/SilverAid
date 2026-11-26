/* Fixtures para las pruebas en el navegador: bloquea las fuentes de Google (las pruebas no dependen de internet),
   guarda los errores de JavaScript de la página y permite abrir la aplicación con una sesión ya iniciada. */
import { test as base, expect, Page } from '@playwright/test';
import { Session, login } from './api';

type Fixtures = {
  /** Errores de JavaScript ocurridos en la página; se comprueba al final de cada prueba que no haya ninguno. */
  pageErrors: string[];
  /** Inicia sesión por la API y deja la sesión guardada en el navegador, como hace login.html. */
  signIn: (username: string, password: string) => Promise<Session>;
};

export const test = base.extend<Fixtures>({
  pageErrors: [async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.context().route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
    await use(errors);
    expect(errors, 'errores de JavaScript en la página').toEqual([]);
  }, { auto: true }],

  signIn: async ({ page, request }, use) => {
    await use(async (username, password) => {
      const session = await login(request, username, password);
      await setSession(page, session);
      return session;
    });
  },
});

export { expect };

/** Guarda la sesión en localStorage (clave «silveraid-session») desde una página del mismo origen. */
export async function setSession(page: Page, session: Session) {
  await page.goto('/offline.html');
  await page.evaluate((s) => localStorage.setItem('silveraid-session', JSON.stringify(s)), session);
}

/** Último aviso (toast) que contiene ese texto. */
export const toast = (page: Page, text: string | RegExp) => page.locator('#toasts .toast').filter({ hasText: text }).last();

/** Hora fija del navegador (zona America/Bogota, UTC-5) para que las dosis del día sean predecibles. */
export async function fixTime(page: Page, hhmm: string, date = '2026-11-26') {
  await page.clock.setFixedTime(new Date(`${date}T${hhmm}:00-05:00`));
}
