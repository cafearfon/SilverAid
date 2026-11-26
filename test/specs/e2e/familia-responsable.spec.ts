// «Familia → Mis adultos mayores» para el cliente y el familiar responsable (app.html).
import { test, expect, toast } from '../../support/fixtures';
import { PASSWORD, call, login, registerClient, registerFamiliar, uniq } from '../../support/api';

test('el cliente aprueba la solicitud de un familiar', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  const fam = await registerFamiliar(request, client.elder.document, 'Hijo/a');
  await signIn(client.username, client.password);
  await page.goto('/app.html#family');
  const box = page.locator('#elder-list .elder-box', { hasText: client.elder.name });
  await expect(box.locator('.pill')).toHaveText('⏳ Pendiente de alta');
  await expect(box).toContainText('1 solicitud por aprobar.');
  const member = box.locator('li', { hasText: fam.name });
  await expect(member).toContainText('Hijo/a · ⏳ Solicitud pendiente');
  await member.getByRole('button', { name: '✔ Aprobar' }).click();
  await expect(toast(page, 'Solicitud aprobada')).toBeVisible();
  await expect(member).not.toContainText('Solicitud pendiente');
  await expect(member.getByRole('button', { name: 'Quitar' })).toBeVisible();
});

test('el cliente rechaza una solicitud con doble clic de confirmación', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  const fam = await registerFamiliar(request, client.elder.document);
  await signIn(client.username, client.password);
  await page.goto('/app.html#family');
  const member = page.locator('#elder-list li', { hasText: fam.name });
  const reject = member.getByRole('button', { name: 'Rechazar' });
  await reject.click();
  await expect(member.getByRole('button', { name: '¿Seguro? Pulse otra vez' })).toBeVisible();
  await member.getByRole('button', { name: '¿Seguro? Pulse otra vez' }).click();
  await expect(toast(page, 'Solicitud rechazada.')).toBeVisible();
  await expect(page.locator('#elder-list')).not.toContainText(fam.name);
});

test('el cliente añade a un familiar por su documento', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  const other = await registerClient(request);
  const fam = await registerFamiliar(request, other.elder.document);
  await signIn(client.username, client.password);
  await page.goto('/app.html#family');
  const form = page.locator('#elder-list form.family-add');
  await form.getByLabel('Tipo de documento').selectOption('CC');
  await form.getByLabel('Número de documento').fill(fam.document);
  await form.getByLabel('Parentesco').selectOption('Hermano/a');
  await form.getByRole('button', { name: '➕ Añadir familiar' }).click();
  await expect(toast(page, 'Familiar añadido.')).toBeVisible();
  await expect(page.locator('#elder-list li', { hasText: fam.name })).toContainText('Hermano/a');
});

test('con un documento desconocido explica qué hacer', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  await signIn(client.username, client.password);
  await page.goto('/app.html#family');
  const form = page.locator('#elder-list form.family-add');
  await form.getByLabel('Número de documento').fill('98765432101');
  await form.getByLabel('Parentesco').selectOption('Hijo/a');
  await form.getByRole('button', { name: '➕ Añadir familiar' }).click();
  await expect(toast(page, 'No hay ningún familiar responsable registrado con ese documento')).toBeVisible();
});

test('el cliente registra a otro adulto mayor', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  await signIn(client.username, client.password);
  await page.goto('/app.html#family');
  await page.getByText('➕ Registrar a otro adulto mayor').click();
  const form = page.locator('#form-elder');
  await form.getByLabel('Nombre completo').fill('Abuelo Nuevo');
  await form.getByLabel('Usuario').fill(uniq('nuevo'));
  await form.getByLabel('Contraseña').fill(PASSWORD);
  await form.getByRole('button', { name: 'Enviar para alta' }).click();
  await expect(toast(page, 'Cuenta de Abuelo Nuevo enviada')).toBeVisible();
  await expect(page.locator('#elder-list .elder-box')).toHaveCount(2);
});

test('el familiar ve su solicitud, luego a su adulto mayor y puede salir de la familia', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  const fam = await registerFamiliar(request, client.elder.document, 'Nieto/a');
  await signIn(fam.username, fam.password);
  await page.goto('/app.html#family');
  await expect(page.locator('#elder-new, .elder-new')).toBeHidden(); // no registra adultos mayores
  await expect(page.locator('#join-requests')).toContainText(`Solicitud enviada: ${client.elder.name}`);

  const cs = await login(request, client.username, client.password);
  await call(request, 'POST', `/api/elders/${client.elder.username}/family/${fam.username}/approve`, { token: cs.token, body: {} });
  await page.reload();
  const box = page.locator('#elder-list .elder-box', { hasText: client.elder.name });
  await expect(box).toContainText(`Usted es familiar responsable (Nieto/a). Cliente: ${client.name}.`);
  await expect(box.locator('li', { hasText: `${fam.name} (usted)` })).toBeVisible();
  await box.getByRole('button', { name: 'Salir de esta familia' }).click();
  await box.getByRole('button', { name: '¿Seguro? Pulse otra vez' }).click();
  await expect(toast(page, 'Ha salido de la familia.')).toBeVisible();
  await expect(page.locator('#elder-list')).toContainText('Todavía no está unido a ningún adulto mayor.');
});

test('otros roles no ven «Mis adultos mayores»', async ({ page, signIn }) => {
  await signIn('admin', 'admin');
  await page.goto('/app.html#family');
  await expect(page.locator('#elders-card')).toBeHidden();
  await expect(page.locator('#admin-link')).toBeVisible();
});
