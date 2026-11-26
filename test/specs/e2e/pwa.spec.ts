// Aplicación instalable: service worker, funcionamiento sin conexión y cola de avisos SOS sin conexión.
import { test, expect } from '../../support/fixtures';
import { adminLogin, call, registerClient } from '../../support/api';

test.use({ serviceWorkers: 'allow' });

/** Abre la página y espera a que el service worker la controle. */
async function controlled(page: any, path: string) {
  await page.goto(path);
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

test('registra el service worker', async ({ page }) => {
  await controlled(page, '/login.html');
  const url = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.scriptURL);
  expect(url).toMatch(/\/sw\.js$/);
});

test('sin conexión la aplicación sigue abriendo con los datos del dispositivo', async ({ page, context, request, signIn }) => {
  const client = await registerClient(request);
  await signIn(client.username, client.password);
  await controlled(page, '/app.html');
  await expect(page.locator('#user-chip')).toContainText(client.name);
  await page.waitForTimeout(500); // que termine de guardar las copias

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#user-chip')).toContainText(client.name);
  await expect(page.locator('#dose-list .dose').first()).toBeAttached();
  await expect(page.getByText(/Sin conexión/).first()).toBeVisible();
  await context.setOffline(false);
});

test('al instalarse guarda todas las páginas: una no visitada abre sin conexión', async ({ page, context }) => {
  await controlled(page, '/login.html');
  await context.setOffline(true);
  await page.goto('/registro-colaborador.html');
  await expect(page.locator('#reg-form')).toBeVisible();
  await context.setOffline(false);
});

test('una página que no está guardada muestra offline.html sin conexión', async ({ page, context }) => {
  await controlled(page, '/login.html');
  await context.setOffline(true);
  await page.goto('/pagina-que-no-existe.html');
  await expect(page.getByRole('button', { name: '↻ Reintentar' })).toBeVisible();
  await context.setOffline(false);
});

test.describe('SOS sin conexión', () => {
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 4.6, longitude: -74.08 } });

  test('queda en la cola y se envía al volver la conexión', async ({ page, context, request, signIn }) => {
    const client = await registerClient(request);
    await signIn(client.username, client.password);
    await controlled(page, '/app.html#sos');

    await context.setOffline(true);
    await page.getByRole('button', { name: 'Pedir ayuda de emergencia' }).click();
    await page.getByRole('button', { name: 'Enviar ya' }).click();
    await expect(page.locator('#ov-text')).toContainText('No hay conexión: el aviso a la central de SilverAid quedó guardado');
    await page.getByRole('button', { name: 'Cerrar' }).click();

    const admin = await adminLogin(request);
    const mine = async () => ((await call(request, 'GET', '/api/admin/sos', { token: admin.token })).body.calls as any[])
      .filter((c) => c.username === client.username);
    expect(await mine()).toHaveLength(0);

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(async () => (await mine()).length, { timeout: 20_000 }).toBe(1);
    expect((await mine())[0].reason).toContain('pedido sin conexión a las');

  });
});
