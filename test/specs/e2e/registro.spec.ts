// Registro por pasos de cada tipo de cuenta (registro-familiar, registro-cuidador y registro-colaborador).
import { Page } from '@playwright/test';
import { test, expect } from '../../support/fixtures';
import { PASSWORD, adminLogin, adminUser, docNumber, pdfFile, registerClient, uniq } from '../../support/api';

const next = (page: Page) => page.locator('[data-next]').click();
const error = (page: Page) => page.locator('#reg-form .form-error');
const field = (page: Page, name: string) => page.locator(`#reg-form [name="${name}"]`).first();

async function personal(page: Page, name: string, withDoc = true) {
  await field(page, 'name').fill(name);
  if (withDoc) {
    await field(page, 'docType').selectOption('CC');
    await field(page, 'document').fill(docNumber());
  }
  await field(page, 'address').fill('Calle 10 # 5-20, Tunja');
  await field(page, 'mobile').fill('300 123 4567');
  await field(page, 'email').fill(`${uniq('m')}@correo.com`);
}

async function access(page: Page, username: string) {
  await field(page, 'username').fill(username);
  await field(page, 'password').fill(PASSWORD);
  await field(page, 'password2').fill(PASSWORD);
}

test.describe('Cliente', () => {
  test('valida cada paso, permite volver atrás y crea la cuenta', async ({ page, request }) => {
    await page.goto('/registro-familiar.html');
    await expect(page.locator('#reg-title')).toHaveText('🧾 Registro de cliente');
    await expect(page.locator('#steps li')).toHaveCount(3);

    // Paso 1: validaciones en orden.
    await next(page);
    await expect(error(page)).toHaveText('Escriba su nombre y apellidos.');
    await field(page, 'name').fill('Laura Gómez');
    await next(page);
    await expect(error(page)).toHaveText('Seleccione su tipo de documento.');
    await field(page, 'docType').selectOption('CC');
    await field(page, 'document').fill('12ab');
    await next(page);
    await expect(error(page)).toHaveText('Revise su número de documento.');
    await personal(page, 'Laura Gómez');
    await field(page, 'email').fill('mal');
    await next(page);
    await expect(error(page)).toHaveText('Escriba un correo electrónico válido.');
    await field(page, 'email').fill(`${uniq('m')}@correo.com`);
    await next(page);

    // Paso 2: adulto mayor y cuestionario de salud.
    await expect(page.locator('#step-label')).toHaveText('Paso 2 de 3: Adulto mayor');
    await next(page);
    await expect(error(page)).toHaveText('Escriba el nombre completo del adulto mayor.');
    const elderDoc = docNumber();
    await field(page, 'elderName').fill('Carmen Ruiz');
    await field(page, 'elderDocType').selectOption('CC');
    await field(page, 'elderDocument').fill(elderDoc);
    await field(page, 'elderAddress').fill('Carrera 9 # 20-15');
    await field(page, 'elderMobile').fill('3107654321');
    await field(page, 'elderBloodType').selectOption('O+');
    await next(page);
    await expect(error(page)).toContainText('Marque las enfermedades del adulto mayor');
    await page.getByLabel('Diabetes').check();
    await page.getByLabel('Ninguna').check(); // «Ninguna» desmarca las demás
    await expect(page.getByLabel('Diabetes')).not.toBeChecked();
    await page.getByLabel('Hipertensión').check();
    await expect(page.getByLabel('Ninguna')).not.toBeChecked();
    await next(page);
    await expect(error(page)).toContainText('la movilidad del adulto mayor');
    await page.getByLabel('Sí, usa bastón o caminador').check();
    await next(page);

    // Atrás conserva lo escrito.
    await page.locator('[data-prev]').click();
    await expect(field(page, 'elderName')).toHaveValue('Carmen Ruiz');
    await next(page);

    // Paso 3: acceso.
    await expect(page.locator('[data-next]')).toHaveText('Crear cuenta');
    const username = uniq('cli');
    await field(page, 'username').fill(username);
    await field(page, 'password').fill(PASSWORD);
    await field(page, 'password2').fill('otra');
    await next(page);
    await expect(error(page)).toHaveText('Las contraseñas no coinciden.');
    await field(page, 'password2').fill(PASSWORD);
    await next(page);

    await expect(page).toHaveURL(/app\.html/);
    const admin = await adminLogin(request);
    const { users } = await adminUser(request, admin.token, username);
    expect(users.find((u: any) => u.username === elderDoc)).toMatchObject({ status: 'pendiente', client: username,
      diseases: ['Hipertensión'], mobility: 'baston' });
  });

  test('muestra el error del servidor si el adulto mayor ya está registrado', async ({ page, request }) => {
    const existing = await registerClient(request);
    await page.goto('/registro-familiar.html');
    await personal(page, 'Otra Cliente');
    await next(page);
    await field(page, 'elderName').fill('Repetida');
    await field(page, 'elderDocType').selectOption('CC');
    await field(page, 'elderDocument').fill(existing.elder.document);
    await field(page, 'elderAddress').fill('Calle 1');
    await field(page, 'elderMobile').fill('3100000000');
    await field(page, 'elderBloodType').selectOption('A-');
    await page.getByLabel('Ninguna').check();
    await page.getByLabel('No, se mueve sin ayuda').check();
    await next(page);
    await access(page, uniq('cli'));
    await next(page);
    await expect(error(page)).toContainText('Ese adulto mayor ya está registrado');
    await expect(page.locator('[data-next]')).toBeEnabled();
  });
});

test('adulto mayor: sus datos, su salud, acceso y comprobante de pago', async ({ page, request }) => {
  await page.goto('/registro-familiar.html?para=mi');
  await expect(page.locator('#reg-title')).toHaveText('👵 Registro de adulto mayor');
  await expect(page.locator('#steps li')).toHaveCount(4);
  await personal(page, 'Rosa Propia');
  const doc = await field(page, 'document').inputValue();
  await next(page);
  await expect(page.locator('#self-elder-note')).toBeVisible();
  await expect(page.locator('#elder-fields')).toBeHidden();
  await field(page, 'elderBloodType').selectOption('B+');
  await page.getByLabel('Párkinson').check();
  await field(page, 'otherDiseases').fill('glaucoma');
  await page.getByLabel('Sí, uso silla de ruedas').check();
  await next(page);
  const username = uniq('yo');
  await access(page, username);
  await next(page);
  await expect(page.locator('#step-label')).toHaveText('Paso 4 de 4: Pago');
  await next(page);
  await expect(error(page)).toHaveText('Adjunte el comprobante de pago en PDF.');
  await field(page, 'paymentFile').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from('png') });
  await next(page);
  await expect(error(page)).toContainText('debe ser un PDF');
  await field(page, 'paymentFile').setInputFiles(pdfFile('pago.pdf'));
  await next(page);

  await expect(page).toHaveURL(/app\.html/);
  const admin = await adminLogin(request);
  const { users } = await adminUser(request, admin.token, username);
  expect(users.find((u: any) => u.username === doc)).toMatchObject({ status: 'pendiente', bloodType: 'B+',
    diseases: ['Párkinson', 'glaucoma'], mobility: 'silla', hasPassword: true });
});

test('familiar responsable: se une a un adulto mayor con su documento', async ({ page, request }) => {
  const client = await registerClient(request);
  await page.goto('/registro-familiar.html?para=familiar');
  await expect(page.locator('#reg-title')).toHaveText('👨‍👩‍👧 Registro de familiar responsable');
  await personal(page, 'Javier Familiar');
  await next(page);
  await expect(field(page, 'elderName')).toBeHidden();
  await next(page);
  await expect(error(page)).toHaveText('Seleccione su parentesco con el adulto mayor.');
  await field(page, 'relation').selectOption('Nieto/a');
  await field(page, 'elderDocType').selectOption('CC');
  await field(page, 'elderDocument').fill(client.elder.document);
  await next(page);
  const username = uniq('fam');
  await access(page, username);
  await next(page);

  await expect(page).toHaveURL(/app\.html/);
  await page.getByRole('button', { name: /Familia/ }).first().click();
  await expect(page.locator('#join-requests')).toContainText(`Solicitud enviada: ${client.elder.name}`);
});

test('cuidador/a: formación con títulos, documentos opcionales y «Mis documentos»', async ({ page }) => {
  await page.goto('/registro-cuidador.html');
  await expect(page.locator('#steps li')).toHaveCount(4);
  await personal(page, 'Marta Cuidadora', false);
  await next(page);
  await next(page);
  await expect(error(page)).toContainText('escolaridad');
  await field(page, 'education').selectOption('tecnico');
  // Títulos: se añade una fila y se quita.
  await page.locator('#titles-list input[type="file"]').first().setInputFiles(pdfFile('titulo.pdf'));
  await page.locator('#btn-add-title').click();
  await expect(page.locator('#titles-list .title-row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Quitar título 2' }).click();
  await expect(page.locator('#titles-list .title-row')).toHaveCount(1);
  await next(page);
  // Documentos: se sube solo el RUT; el resto, después.
  await field(page, 'rutFile').setInputFiles(pdfFile('rut.pdf'));
  await next(page);
  await access(page, uniq('cui'));
  await next(page);

  await expect(page).toHaveURL(/documentos\.html/);
  await expect(page.locator('#status-banner')).toContainText('Le faltan 4 documentos');
  await expect(page.locator('#title-list')).toContainText('titulo.pdf');
});

test('colaborador/a: pase, categorías y seguridad social cambian los documentos pedidos', async ({ page }) => {
  await page.goto('/registro-colaborador.html');
  await personal(page, 'Juan Colaborador');
  await next(page);
  await field(page, 'education').selectOption('bachillerato');
  await page.locator('[name="license"][value="si"]').check();
  await expect(page.locator('#license-fields')).toBeVisible();
  await page.locator('[name="licenseVehicle"][value="moto"]').check();
  await expect(page.locator('#license-cats label[data-for="carro"]').first()).toBeHidden();
  await page.locator('[name="socialSecurity"][value="no"]').check();
  await next(page);
  await expect(error(page)).toContainText('categoría');
  await page.locator('[name="licenseCat"][value="A2"]').check();
  await next(page);
  await expect(page.locator('#doc-license')).toBeVisible();
  await expect(page.locator('#doc-social')).toBeHidden();
  await field(page, 'documentFile').setInputFiles(pdfFile('cedula.pdf'));
  await field(page, 'licenseFile').setInputFiles(pdfFile('pase.pdf'));
  await next(page);
  await access(page, uniq('col'));
  await next(page);

  await expect(page).toHaveURL(/documentos\.html/);
  await expect(page.locator('#status-banner')).toContainText('Documentación completa');
  await expect(page.locator('#doc-list .doc-item.done')).toHaveCount(2);
});
