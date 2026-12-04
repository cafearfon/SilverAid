// Panel de administración (admin.html): cada pestaña y sus acciones.
import { Page } from '@playwright/test';
import { test, expect, toast } from '../../support/fixtures';
import {
  PASSWORD, adminLogin, adminUser, call, createActiveElder, docNumber, login, registerCaregiver, registerClient,
  registerFamiliar, registerSelfElder, uniq,
} from '../../support/api';

async function openAdmin(page: Page, signIn: any, tab = 'users') {
  await signIn('admin', 'admin');
  await page.goto('/admin.html#' + tab);
  await expect(page.locator('#tab-' + tab)).toBeVisible();
}
const row = (page: Page, body: string, text: string) => page.locator(`#${body} tr`, { hasText: text });

test('las pestañas cambian de sección y recuerdan la dirección (#)', async ({ page, signIn }) => {
  await openAdmin(page, signIn);
  for (const tab of ['clients', 'family', 'catalog', 'caregivers', 'pending', 'sos', 'users']) {
    await page.locator(`#tabs button[data-tab="${tab}"]`).click();
    await expect(page.locator('#tab-' + tab)).toBeVisible();
    await expect(page).toHaveURL(new RegExp('#' + tab + '$'));
  }
});

test.describe('⏳ Altas pendientes', () => {
  test('adulto mayor registrado por su cliente: pide contraseña antes de darle de alta', async ({ page, request, signIn }) => {
    const client = await registerClient(request);
    await openAdmin(page, signIn, 'pending');
    const r = row(page, 'pending-body', client.elder.name);
    await expect(r).toContainText('⚠️ Sin contraseña');
    await expect(r).toContainText('🩺 Hipertensión');
    await expect(r).toContainText(client.name);
    await r.getByRole('button', { name: '✔ Dar de alta' }).click();
    await expect(toast(page, 'todavía no tiene contraseña')).toBeVisible();
  });

  test('adulto mayor que se registró solo: ver su pago y darle de alta', async ({ page, request, signIn }) => {
    const self = await registerSelfElder(request);
    await openAdmin(page, signIn, 'pending');
    const r = row(page, 'pending-body', `@${self.elderUsername}`);
    // «📄 Pago» descarga el PDF por la API y lo abre en una pestaña nueva.
    const download = page.waitForResponse((res) => res.url().endsWith(`/attachments/pago`) && res.status() === 200);
    const popup = page.waitForEvent('popup');
    await r.getByRole('button', { name: '📄 Pago' }).click();
    expect((await (await download).json()).name).toBe('pago.pdf');
    await (await popup).close();
    await r.getByRole('button', { name: '✔ Dar de alta' }).click();
    await expect(toast(page, `@${self.elderUsername} ya puede usar SilverAid.`)).toBeVisible();
    await expect(r).toHaveCount(0);
    expect((await login(request, self.elderUsername, self.password)).role).toBe('usuario');
  });

  test('rechazar un alta elimina la cuenta (doble clic)', async ({ page, request, signIn }) => {
    const self = await registerSelfElder(request);
    await openAdmin(page, signIn, 'pending');
    const r = row(page, 'pending-body', `@${self.elderUsername}`);
    await r.getByRole('button', { name: 'Rechazar' }).click();
    await r.getByRole('button', { name: '¿Rechazar? Pulse otra vez' }).click();
    await expect(toast(page, `Cuenta @${self.elderUsername} eliminada.`)).toBeVisible();
    await expect(r).toHaveCount(0);
  });

  test('solicitudes de familiares: aprobar', async ({ page, request, signIn }) => {
    const client = await registerClient(request);
    const fam = await registerFamiliar(request, client.elder.document, 'Sobrino/a');
    await openAdmin(page, signIn, 'pending');
    const r = row(page, 'family-requests-body', fam.name);
    await expect(r).toContainText(client.elder.name);
    await expect(r).toContainText('Sobrino/a');
    await r.getByRole('button', { name: '✔ Aprobar' }).click();
    await expect(toast(page, 'Familiar aprobado.')).toBeVisible();
    await expect(r).toHaveCount(0);
  });

  test('cuidadores: sin documentos no se puede dar de alta; con documentos sí', async ({ page, request, signIn }) => {
    const incomplete = await registerCaregiver(request);
    const complete = await registerCaregiver(request, { docs: true, titles: 1 });
    await openAdmin(page, signIn, 'pending');
    await expect(page.getByRole('heading', { name: '🧑‍⚕️ Cuidadores por dar de alta' })).toBeVisible();
    await expect(page.locator('#count-pending')).toBeVisible();

    const r1 = row(page, 'cg-pending-body', incomplete.name);
    await expect(r1).toContainText('Faltan: ');
    await expect(r1.getByRole('button', { name: '✔ Dar de alta' })).toBeDisabled();

    const r2 = row(page, 'cg-pending-body', complete.name);
    await expect(r2).toContainText('Técnico');
    await expect(r2.locator('[data-attach]')).toHaveText(['📄 Documento', '📄 RUT', '📄 Salud', '📄 Pensión', '📄 ARL', '📄 RETHUS', '📄 Título 1']);
    await r2.getByRole('button', { name: '✔ Dar de alta' }).click();
    await expect(toast(page, `@${complete.username} ya puede usar SilverAid.`)).toBeVisible();
    await expect(r2).toHaveCount(0);
    // Ya aparece como activo en la pestaña Cuidadores.
    await page.locator('#tabs button[data-tab="caregivers"]').click();
    await expect(row(page, 'cg-signup-body', complete.name).locator('.pill')).toHaveText('Activo');
  });

  test('cuidadores: rechazar elimina la cuenta', async ({ page, request, signIn }) => {
    const cg = await registerCaregiver(request);
    await openAdmin(page, signIn, 'pending');
    const r = row(page, 'cg-pending-body', cg.name);
    await r.getByRole('button', { name: 'Rechazar' }).click();
    await r.getByRole('button', { name: '¿Rechazar? Pulse otra vez' }).click();
    await expect(toast(page, `Cuenta @${cg.username} eliminada.`)).toBeVisible();
    await expect(r).toHaveCount(0);
  });
});

test.describe('👥 Usuarios', () => {
  test('crea un adulto mayor con el formulario', async ({ page, request, signIn }) => {
    const client = await registerClient(request);
    await openAdmin(page, signIn, 'users');
    await page.getByRole('button', { name: '➕ Crear usuario' }).click();
    const form = page.locator('#form-user');
    const username = uniq('eld');
    await form.getByLabel('Nombre completo').fill('Teresa Formulario');
    await form.getByLabel('Dirección').fill('Calle 5 # 6-7');
    await form.getByLabel('Teléfono').fill('6087778899');
    await form.getByLabel('Celular').fill('3107778899');
    await form.locator('[name="bloodType"]').selectOption('A+');
    await form.locator('#user-client').selectOption(client.username);
    await form.locator('[name="username"]').fill(username);
    await form.locator('[name="password"]').fill(PASSWORD);
    await form.getByRole('button', { name: 'Crear usuario' }).click();
    await expect(toast(page, `Usuario @${username} creado.`)).toBeVisible();
    const r = row(page, 'users-body', `@${username}`);
    await expect(r).toContainText('Teresa Formulario');
    await expect(r.locator('.pill')).toHaveText('Activo');
  });

  test('edita, inactiva, activa y elimina', async ({ page, request, signIn }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const elder = await createActiveElder(request, admin.token, client.username);
    await openAdmin(page, signIn, 'users');
    const r = row(page, 'users-body', `@${elder.username}`);
    await r.getByRole('button', { name: '✏️ Editar' }).click();
    const form = page.locator('#form-user');
    await expect(page.locator('#user-edit-username')).toContainText(elder.username);
    await form.getByLabel('Nombre completo').fill('Nombre Cambiado');
    await form.locator('[name="newPassword"]').fill('nueva999');
    await form.locator('#user-submit').click();
    await expect(toast(page, 'Datos de Nombre Cambiado actualizados.')).toBeVisible();
    await login(request, elder.username, 'nueva999');

    await r.getByRole('button', { name: 'Inactivar' }).click();
    await expect(r.locator('.pill')).toHaveText('Inactivo');
    await page.locator('#users-filter').getByRole('button', { name: 'Inactivos' }).click();
    await expect(r).toBeVisible();
    await r.getByRole('button', { name: 'Activar' }).click();
    await expect(r).toHaveCount(0); // ya no es inactivo
    await page.locator('#users-filter').getByRole('button', { name: 'Todos' }).click();
    await r.getByRole('button', { name: 'Eliminar' }).click();
    await r.getByRole('button', { name: '¿Seguro? Pulse otra vez' }).click();
    await expect(toast(page, `Cuenta @${elder.username} eliminada.`)).toBeVisible();
    await expect(r).toHaveCount(0);
  });
});

test.describe('🧾 Clientes', () => {
  test('crea un cliente con su adulto mayor', async ({ page, request, signIn }) => {
    await openAdmin(page, signIn, 'clients');
    await page.getByRole('button', { name: '➕ Crear cliente' }).click();
    const f = page.locator('#form-client');
    const username = uniq('cli');
    const elderDoc = docNumber();
    await f.locator('[name="name"]').fill('Cliente Desde Admin');
    await f.locator('[name="docType"]').selectOption('CC');
    await f.locator('[name="document"]').fill(docNumber());
    await f.locator('[name="address"]').fill('Calle 8');
    await f.locator('[name="mobile"]').fill('3005550000');
    await f.locator('[name="email"]').fill(`${username}@correo.com`);
    await f.locator('[name="elderName"]').fill('Abuela Desde Admin');
    await f.locator('[name="elderDocType"]').selectOption('CC');
    await f.locator('[name="elderDocument"]').fill(elderDoc);
    await f.locator('[name="elderAddress"]').fill('Calle 9');
    await f.locator('[name="elderMobile"]').fill('3005551111');
    await f.locator('[name="elderBloodType"]').selectOption('O-');
    await f.locator('[name="username"]').fill(username);
    await f.locator('[name="password"]').fill(PASSWORD);
    await f.getByRole('button', { name: 'Crear cliente' }).click();
    await expect(toast(page, 'Cliente Cliente Desde Admin creado.')).toBeVisible();
    const r = row(page, 'clients-body', `@${username}`);
    await expect(r).toContainText('Abuela Desde Admin');
    await expect(r.locator('.elder-line .pill')).toHaveText('Pendiente de alta');
  });

  test('envía el catálogo por WhatsApp y por correo', async ({ page, request, signIn }) => {
    const client = await registerClient(request);
    await page.addInitScript(() => {
      (window as any).__opened = [];
      window.open = ((url: string) => { (window as any).__opened.push(url); return null; }) as any;
      HTMLAnchorElement.prototype.click = function () { (window as any).__opened.push(this.href); };
    });
    await openAdmin(page, signIn, 'clients');
    const r = row(page, 'clients-body', `@${client.username}`);
    await expect(r).toContainText('Nunca enviado');
    await r.getByRole('button', { name: '📲 WhatsApp' }).click();
    await expect(toast(page, `Catálogo preparado para ${client.name} por WhatsApp`)).toBeVisible();
    await r.getByRole('button', { name: '✉️ Correo' }).click();
    await expect(toast(page, 'por correo')).toBeVisible();
    const opened: string[] = await page.evaluate(() => (window as any).__opened);
    expect(opened[0]).toMatch(/^https:\/\/wa\.me\/573001234567\?text=Hola%20Laura/);
    expect(decodeURIComponent(opened[0])).toContain('• Compañía y paseos');
    expect(opened.find((u) => u.startsWith('mailto:'))).toContain('subject=Cat%C3%A1logo%20de%20servicios%20SilverAid');
    await expect(r).toContainText('Último envío:');
  });

  test('inactiva y activa a un cliente', async ({ page, request, signIn }) => {
    const client = await registerClient(request);
    await openAdmin(page, signIn, 'clients');
    const r = row(page, 'clients-body', `@${client.username}`);
    await r.locator('td.actions').getByRole('button', { name: 'Inactivar' }).click();
    await expect(toast(page, `@${client.username} inactivado`)).toBeVisible();
    await r.locator('td.actions').getByRole('button', { name: 'Activar' }).click();
    await expect(r.locator('td.actions').getByRole('button', { name: 'Inactivar' })).toBeVisible();
  });
});

test.describe('👪 Familiares responsables', () => {
  test('cambia el cliente de un adulto mayor', async ({ page, request, signIn }) => {
    const a = await registerClient(request);
    const b = await registerClient(request);
    await openAdmin(page, signIn, 'family');
    const r = row(page, 'family-body', `@${a.elder.username}`);
    await r.getByLabel(`Cliente de ${a.elder.name}`).selectOption(b.username);
    await expect(toast(page, 'Cliente actualizado.')).toBeVisible();
    const admin = await adminLogin(request);
    expect((await adminUser(request, admin.token, a.elder.username)).user.client).toBe(b.username);
  });

  test('añade un familiar ya registrado y luego lo quita', async ({ page, request, signIn }) => {
    const client = await registerClient(request);
    const other = await registerClient(request);
    const fam = await registerFamiliar(request, other.elder.document);
    await openAdmin(page, signIn, 'family');
    const r = row(page, 'family-body', `@${client.elder.username}`);
    await r.getByLabel('Familiar a añadir').selectOption(fam.username);
    await r.getByLabel('Parentesco').selectOption('Cónyuge o pareja');
    await r.getByRole('button', { name: 'Añadir', exact: true }).click();
    const line = r.locator('.family-line', { hasText: fam.name });
    await expect(line).toContainText('Cónyuge o pareja');
    await line.getByRole('button', { name: 'Quitar' }).click();
    await line.getByRole('button', { name: '¿Seguro? Pulse otra vez' }).click();
    await expect(toast(page, 'Familiar quitado.')).toBeVisible();
    await expect(r.locator('.family-line', { hasText: fam.name })).toHaveCount(0);
  });

  test('crea un familiar nuevo ya unido al adulto mayor', async ({ page, request, signIn }) => {
    const client = await registerClient(request);
    await openAdmin(page, signIn, 'family');
    await row(page, 'family-body', `@${client.elder.username}`).getByRole('button', { name: '👤➕ Crear nuevo familiar' }).click();
    const f = page.locator('#form-member');
    await expect(page.locator('#member-form-card')).toBeVisible();
    const username = uniq('fam');
    await f.locator('[name="name"]').fill('Hijo Nuevo');
    await f.locator('[name="docType"]').selectOption('CC');
    await f.locator('[name="document"]').fill(docNumber());
    await f.locator('[name="address"]').fill('Calle 3');
    await f.locator('[name="mobile"]').fill('3001112233');
    await f.locator('[name="email"]').fill(`${username}@correo.com`);
    await f.locator('[name="relation"]').selectOption('Hijo/a');
    await f.locator('[name="username"]').fill(username);
    await f.locator('[name="password"]').fill(PASSWORD);
    await f.getByRole('button', { name: 'Crear familiar responsable' }).click();
    await expect(toast(page, `Hijo Nuevo es ahora familiar responsable de ${client.elder.name}.`)).toBeVisible();
    await expect(row(page, 'family-accounts-body', `@${username}`)).toContainText(client.elder.name);
  });

  test('filtro «Con solicitudes»', async ({ page, request, signIn }) => {
    const withReq = await registerClient(request);
    const without = await registerClient(request);
    await registerFamiliar(request, withReq.elder.document);
    await openAdmin(page, signIn, 'family');
    await page.locator('#family-filter').getByRole('button', { name: 'Con solicitudes' }).click();
    await expect(row(page, 'family-body', `@${withReq.elder.username}`)).toBeVisible();
    await expect(row(page, 'family-body', `@${without.elder.username}`)).toHaveCount(0);
  });
});

test.describe('📋 Catálogo', () => {
  test('añade, edita, oculta y elimina un servicio y actualiza la vista previa', async ({ page, signIn }) => {
    await openAdmin(page, signIn, 'catalog');
    const name = 'Podología ' + uniq('s').slice(-5);
    await page.getByRole('button', { name: '➕ Añadir servicio' }).click();
    const f = page.locator('#form-service');
    await f.getByLabel('Nombre del servicio').fill(name);
    await f.getByLabel('Precio (opcional)').fill('$40.000');
    await f.getByLabel('Descripción').fill('Cuidado de los pies en casa');
    await f.locator('#service-submit').click();
    await expect(toast(page, 'Servicio añadido al catálogo.')).toBeVisible();
    const r = row(page, 'services-body', name);
    await expect(r.locator('.pill')).toHaveText('Activo');
    await expect(page.locator('#catalog-preview')).toContainText(`• ${name} ($40.000)`);

    await r.getByRole('button', { name: '✏️ Editar' }).click();
    await f.getByLabel('Precio (opcional)').fill('$45.000');
    await f.locator('#service-submit').click();
    await expect(toast(page, 'Servicio actualizado.')).toBeVisible();
    await expect(r).toContainText('$45.000');

    await r.getByRole('button', { name: 'Ocultar' }).click();
    await expect(r.locator('.pill')).toHaveText('Oculto');
    await expect(page.locator('#catalog-preview')).not.toContainText(name);

    await r.getByRole('button', { name: 'Eliminar' }).click();
    await r.getByRole('button', { name: '¿Seguro? Pulse otra vez' }).click();
    await expect(toast(page, `Servicio «${name}» eliminado.`)).toBeVisible();
    await expect(r).toHaveCount(0);
  });
});

test.describe('🧑‍⚕️ Cuidadores', () => {
  test('registra una ficha con horario y cuenta, la edita y la elimina', async ({ page, signIn, request }) => {
    await openAdmin(page, signIn, 'caregivers');
    await expect(page.locator('#cg-body tr', { hasText: 'Lucía Martín' })).toBeVisible();
    await page.getByRole('button', { name: '➕ Registrar cuidador' }).click();
    const f = page.locator('#form-caregiver');
    const name = 'Elena ' + uniq('x').slice(-5);
    const username = uniq('cg');
    await f.getByLabel('Nombre completo').fill(name);
    await f.getByLabel('Documento de identidad').fill('D' + docNumber());
    await f.getByLabel('Teléfono').fill('3004445566');
    await f.getByLabel('Barrio o zona').fill('Norte');
    await f.getByLabel('Años de experiencia').fill('7');
    await f.getByLabel('Compras').check();
    await f.locator('[data-preset="manana"]').click();
    await expect(page.locator('#avail-summary')).not.toBeEmpty();
    await f.getByRole('button', { name: 'Sábado de 10:00 a 11:00' }).click();
    await expect(f.getByRole('button', { name: 'Sábado de 10:00 a 11:00' })).toHaveAttribute('aria-pressed', 'true');
    await f.locator('#cg-account').check();
    await f.locator('[name="username"]').fill(username);
    await f.locator('[name="password"]').fill(PASSWORD);
    await f.locator('#cg-submit').click();
    await expect(toast(page, `Cuidador/a ${name} registrado/a.`)).toBeVisible();
    const r = row(page, 'cg-body', name);
    await expect(r).toContainText(`@${username}`);
    await expect(r).toContainText('21 h/semana'); // 4 h × 5 días + 1 h el sábado
    expect((await login(request, username, PASSWORD)).role).toBe('cuidador');

    await r.getByRole('button', { name: '✏️ Editar' }).click();
    await f.getByLabel('Años de experiencia').fill('9');
    await f.locator('#cg-submit').click();
    await expect(toast(page, `Datos de ${name} actualizados.`)).toBeVisible();
    await expect(r).toContainText('9 años de experiencia');

    await r.getByRole('button', { name: 'Eliminar' }).click();
    await r.getByRole('button', { name: '¿Seguro? Pulse otra vez' }).click();
    await expect(toast(page, `Cuidador/a ${name} eliminado/a.`)).toBeVisible();
  });

  test('sin servicios ni horario muestra el error del servidor', async ({ page, signIn }) => {
    await openAdmin(page, signIn, 'caregivers');
    await page.getByRole('button', { name: '➕ Registrar cuidador' }).click();
    const f = page.locator('#form-caregiver');
    await f.getByLabel('Nombre completo').fill('Sin Datos');
    await f.getByLabel('Documento de identidad').fill('D' + docNumber());
    await f.getByLabel('Teléfono').fill('3004445566');
    await f.locator('#cg-submit').click();
    await expect(f.locator('.form-error')).toContainText('al menos un servicio');
  });
});

test.describe('🧑‍⚕️ Cuidadores registrados', () => {
  test('muestra documento, pase y documentos; activa solo con todos los obligatorios', async ({ page, request, signIn }) => {
    const cg = await registerCaregiver(request, { docs: true, license: true });
    const incomplete = await registerCaregiver(request);
    await openAdmin(page, signIn, 'caregivers');
    const r = row(page, 'cg-signup-body', cg.name);
    await expect(r).toContainText(cg.document);
    await expect(r).toContainText('Pase: 🚗 Carro · B1');
    await expect(r.locator('[data-attach]')).toHaveText(['📄 Documento', '📄 Pase', '📄 RUT', '📄 Salud', '📄 Pensión', '📄 ARL', '📄 RETHUS']);
    await r.getByRole('button', { name: '✔ Verificar y activar' }).click();
    await expect(toast(page, `@${cg.username} ya puede usar SilverAid.`)).toBeVisible();
    await expect(r.locator('.pill')).toHaveText('Activo');
    const r2 = row(page, 'cg-signup-body', incomplete.name);
    await expect(r2).toContainText('Sin pase de conducción');
    await expect(r2).toContainText('Faltan: Documento de identidad, RUT');
    await expect(r2.getByRole('button', { name: 'Activar' })).toBeDisabled();
  });
});

test.describe('🚨 Llamadas SOS', () => {
  test('lista la llamada con la familia y la marca como atendida', async ({ page, request, signIn }) => {
    const client = await registerClient(request);
    const cs = await login(request, client.username, client.password);
    const reason = 'prueba ' + uniq('r');
    await call(request, 'POST', '/api/sos', { token: cs.token, body: { reason, lat: 4.6, lng: -74.08 } });
    await openAdmin(page, signIn, 'sos');
    const r = row(page, 'sos-body', reason);
    await expect(r).toContainText(client.name);
    await expect(r.getByRole('link', { name: '📍 Ver mapa' })).toHaveAttribute('href', 'https://www.google.com/maps?q=4.60000,-74.08000');
    await r.getByRole('button', { name: 'Marcar atendida' }).click();
    await r.getByLabel('Nota de atención').fill('Se llamó al cliente');
    await r.getByRole('button', { name: 'Guardar' }).click();
    await expect(toast(page, 'Llamada marcada como atendida.')).toBeVisible();
    await expect(r).toHaveCount(0); // el filtro es «Pendientes»
    await page.locator('#sos-filter').getByRole('button', { name: 'Atendidas' }).click();
    await expect(row(page, 'sos-body', reason)).toContainText('Se llamó al cliente');
  });

  test('avisa de las llamadas nuevas mientras el panel está abierto', async ({ page, request, signIn }) => {
    await openAdmin(page, signIn, 'users');
    await expect(page.locator('#sos-updated')).not.toBeEmpty();
    const client = await registerClient(request);
    const cs = await login(request, client.username, client.password);
    const reason = 'nueva ' + uniq('r');
    await call(request, 'POST', '/api/sos', { token: cs.token, body: { reason } });
    await expect(toast(page, `🚨 Nueva llamada SOS de ${client.name}: ${reason}`)).toBeVisible({ timeout: 15_000 });
  });
});

test('🔑 Mi contraseña: valida y envía la nueva contraseña del propio administrador', async ({ page, signIn }) => {
  // Las demás pruebas usan admin/admin en paralelo: la petición se intercepta en lugar de cambiar la clave.
  let sent: any = null;
  await page.route('**/api/admin/users/admin', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    sent = route.request().postDataJSON();
    await route.fulfill({ json: { user: { username: 'admin' } } });
  });
  await openAdmin(page, signIn);
  await page.getByRole('button', { name: '🔑 Mi contraseña' }).click();
  const dlg = page.locator('#pw-dialog');
  await expect(dlg).toBeVisible();
  const err = dlg.locator('.form-error');
  await dlg.getByLabel('Nueva contraseña').fill('corta');
  await dlg.getByRole('button', { name: 'Guardar' }).click();
  await expect(err).toHaveText('La contraseña debe tener al menos 8 caracteres.');
  await dlg.getByLabel('Nueva contraseña').fill('Clave-Segura-2026');
  await dlg.getByLabel('Repítala').fill('Otra-Clave-2026');
  await dlg.getByRole('button', { name: 'Guardar' }).click();
  await expect(err).toHaveText('Las dos contraseñas no coinciden.');
  await dlg.getByLabel('Repítala').fill('Clave-Segura-2026');
  await dlg.getByRole('button', { name: 'Guardar' }).click();
  await expect(dlg).toBeHidden();
  await expect(toast(page, 'Contraseña cambiada')).toBeVisible();
  expect(sent).toEqual(expect.objectContaining({ newPassword: 'Clave-Segura-2026' }));

  await page.getByRole('button', { name: '🔑 Mi contraseña' }).click();
  await dlg.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dlg).toBeHidden();
});
