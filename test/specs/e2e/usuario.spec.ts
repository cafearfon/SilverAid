// Página del adulto mayor (usuario.html): inicio, dosis, citas y botón de ayuda.
import { Page } from '@playwright/test';
import { test, expect, fixTime, toast } from '../../support/fixtures';
import { adminLogin, call, createActiveElder, registerClient, registerFamiliar } from '../../support/api';

async function openElder(page: Page, request: any, signIn: any, hhmm = '10:00', hash = '') {
  const admin = await adminLogin(request);
  const client = await registerClient(request);
  const elder = await createActiveElder(request, admin.token, client.username);
  await fixTime(page, hhmm);
  await signIn(elder.username, elder.password);
  await page.goto('/usuario.html' + hash);
  await expect(page.locator('#user-chip')).toHaveText(`👤 ${elder.name}`);
  return { admin, client, elder };
}
const tab = (page: Page, name: string) => page.locator('#tabs button').filter({ hasText: name }).click();

test('inicio: saludo con el nombre de pila, próxima dosis y próxima cita', async ({ page, request, signIn }) => {
  await openElder(page, request, signIn, '15:00');
  await expect(page.locator('#greeting')).toHaveText('Buenas tardes, Carmen 👋');
  await expect(page.locator('#home-next-dose')).toContainText('20:00 · Enalapril');
  await expect(page.locator('#home-next-appt')).toContainText('Revisión de tensión');
  await expect(page.locator('#home-next-appt')).toContainText('Mañana · 10:30 · con Laura');
  await page.getByRole('button', { name: 'Ver citas ›' }).click();
  await expect(page.locator('#view-appts')).toBeVisible();
});

test('el botón flotante de ayuda solo aparece fuera de Inicio y Ayuda', async ({ page, request, signIn }) => {
  await openElder(page, request, signIn);
  await expect(page.locator('#sos-float')).toBeHidden();
  await tab(page, 'Dosis');
  await expect(page.locator('#sos-float')).toBeVisible();
  await tab(page, 'Ayuda');
  await expect(page.locator('#sos-float')).toBeHidden();
});

test('dosis: «Ya la tomé» desde el inicio', async ({ page, request, signIn }) => {
  await openElder(page, request, signIn, '13:05');
  await page.locator('#home-next-dose').getByRole('button', { name: '✔ Ya la tomé' }).click();
  await expect(toast(page, '¡Muy bien! Toma registrada.')).toBeVisible();
  await expect(page.locator('#home-next-dose')).toContainText('14:00 · Metformina');
  await expect(page.locator('#home-next-dose')).toContainText('Hoy: 3 de 6 tomadas');
});

test('citas: añade una cita y la elimina con confirmación', async ({ page, request, signIn }) => {
  await openElder(page, request, signIn, '10:00', '#appts');
  await page.getByText('➕ Añadir una cita').click();
  const form = page.locator('#form-appt');
  await form.getByLabel('Motivo').fill('Dentista');
  await form.getByLabel('Fecha').fill('2026-11-26');
  await form.getByLabel('Hora').fill('17:00');
  await form.getByLabel('Lugar').fill('Clínica Dental');
  await form.getByLabel('Me acompaña').selectOption('Javier');
  await form.getByRole('button', { name: 'Guardar cita' }).click();
  await expect(toast(page, 'Cita guardada.')).toBeVisible();
  const appt = page.locator('#appt-list li', { hasText: 'Dentista' });
  await expect(appt.locator('.badge')).toHaveText('Hoy');
  await expect(appt).toContainText('🤝 Le acompaña Javier');
  page.once('dialog', (d) => d.accept());
  await appt.getByRole('button', { name: 'Eliminar la cita Dentista' }).click();
  await expect(toast(page, 'Cita eliminada.')).toBeVisible();
  await expect(page.locator('#appt-list')).not.toContainText('Dentista');
});

test.describe('Ayuda', () => {
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 4.6, longitude: -74.08 } });

  test('sus contactos de emergencia incluyen al cliente y a los familiares', async ({ page, request, signIn }) => {
    const { admin, client, elder } = await openElder(page, request, signIn);
    const fam = await registerFamiliar(request, client.elder.document);
    await call(request, 'POST', `/api/admin/users/${elder.username}/family`, { token: admin.token, body: { member: fam.username, relation: 'Hijo/a' } });
    await page.reload();
    await tab(page, 'Ayuda');
    const contacts = page.locator('#sos-contacts');
    await expect(contacts.locator('li', { hasText: client.name })).toContainText('Cliente');
    await expect(contacts.locator('li', { hasText: fam.name })).toContainText('Familiar responsable · Hijo/a');
    await expect(contacts).toContainText('Laura'); // y los de la demo
  });

  test('el botón AYUDA envía el aviso a la central', async ({ page, request, signIn }) => {
    const { admin, elder } = await openElder(page, request, signIn);
    await page.locator('#view-home').getByRole('button', { name: 'Pedir ayuda de emergencia' }).click();
    await page.getByRole('button', { name: 'Enviar ya' }).click();
    await expect(page.locator('#ov-title')).toHaveText('✅ Aviso enviado');
    const { calls } = (await call(request, 'GET', '/api/admin/sos', { token: admin.token })).body;
    expect(calls.find((c: any) => c.username === elder.username)).toMatchObject({ lat: '4.60000', lng: '-74.08000' });
  });
});

test('un cliente que abre usuario.html vuelve a su aplicación', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  await signIn(client.username, client.password);
  await page.goto('/usuario.html');
  await expect(page).toHaveURL(/app\.html/);
});
