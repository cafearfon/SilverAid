// Pantallas en un teléfono (Pixel 7): menú «☰», barra de navegación abajo y página del adulto mayor.
import { test, expect } from '../../support/fixtures';
import { adminLogin, createActiveElder, registerClient } from '../../support/api';

test('la portada y el registro se ven sin desbordar la pantalla', async ({ page }) => {
  for (const path of ['/', '/login.html', '/registro-familiar.html', '/registro-cuidador.html', '/registro-colaborador.html']) {
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${path} se sale de la pantalla`).toBeLessThanOrEqual(1);
  }
});

test('app.html: las opciones van en el menú ☰ y las secciones abajo', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  await signIn(client.username, client.password);
  await page.goto('/app.html');
  const menu = page.locator('.menu-toggle');
  await expect(menu).toBeVisible();
  await expect(page.locator('#btn-logout')).toBeHidden();
  await menu.click();
  await expect(page.locator('#btn-logout')).toBeVisible();
  await menu.click();

  const nav = page.locator('#tabs');
  const box = await nav.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.y + box!.height).toBeGreaterThan(viewport.height - 5); // pegada abajo
  await nav.getByText('Dosis').click();
  await expect(page.locator('#view-meds')).toBeVisible();
});

test('usuario.html: el adulto mayor navega con la barra de abajo y ve el botón de ayuda', async ({ page, request, signIn }) => {
  const admin = await adminLogin(request);
  const client = await registerClient(request);
  const elder = await createActiveElder(request, admin.token, client.username);
  await signIn(elder.username, elder.password);
  await page.goto('/usuario.html');
  await expect(page.locator('body')).not.toHaveClass(/is-desktop/);
  await expect(page.locator('#view-home').getByRole('button', { name: 'Pedir ayuda de emergencia' })).toBeVisible();
  await page.locator('#tabs').getByText('Citas').tap();
  await expect(page.locator('#view-appts')).toBeVisible();
  await expect(page.locator('#sos-float')).toBeVisible();
  await expect(page.locator('#btn-notify')).toHaveText('🔔 Activar avisos en este teléfono');
});
