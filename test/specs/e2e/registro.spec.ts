// Registro por pasos de cada tipo de cuenta (registro-familiar y registro-cuidador).
import { Page } from '@playwright/test';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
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
  await expect(page.locator('#steps li')).toHaveCount(5);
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
  await expect(page.locator('#step-label')).toHaveText('Paso 3 de 5: Su familiar');
  await page.getByLabel('Ahora no').check();
  await expect(page.locator('#family-fields')).toBeHidden();
  await next(page);
  const username = uniq('yo');
  await access(page, username);
  await next(page);
  await expect(page.locator('#step-label')).toHaveText('Paso 5 de 5: Pago');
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

/** Correo guardado en test/.data/outbox (el servidor de pruebas no tiene SMTP) para esa dirección. */
async function mailTo(address: string) {
  const outbox = path.resolve(__dirname, '../../.data/outbox');
  await expect.poll(() => existsSync(outbox) && readdirSync(outbox)
    .some((f) => readFileSync(path.join(outbox, f), 'utf8').includes(`To: ${address}`))).toBe(true);
  const file = readdirSync(outbox).find((f) => readFileSync(path.join(outbox, f), 'utf8').includes(`To: ${address}`))!;
  return readFileSync(path.join(outbox, file), 'utf8');
}

test('adulto mayor invita a su familiar responsable: correo, registro rellenado y familia unida', async ({ page, request, pageErrors }) => {
  await page.goto('/registro-familiar.html?para=mi');
  const elderName = 'Elvira Invita';
  await personal(page, elderName);
  const elderDoc = await field(page, 'document').inputValue();
  await next(page);
  await field(page, 'elderBloodType').selectOption('A+');
  await page.getByLabel('Ninguna').check();
  await page.getByLabel('No, me muevo sin ayuda').check();
  await next(page);

  // Paso «Su familiar»: validaciones y datos.
  await expect(page.locator('#family-fields')).toBeVisible();
  await next(page);
  await expect(error(page)).toHaveText('Escriba el nombre y apellidos de su familiar.');
  await field(page, 'famName').fill('Jorge Invitado');
  await field(page, 'famRelation').selectOption('Hijo/a');
  await field(page, 'famDocType').selectOption('CC');
  await field(page, 'famDocument').fill(elderDoc);
  await next(page);
  await expect(error(page)).toHaveText('El documento de su familiar no puede ser el mismo que el suyo.');
  const famDoc = docNumber();
  await field(page, 'famDocument').fill(famDoc);
  await field(page, 'famMobile').fill('310 555 0000');
  await next(page);
  await expect(error(page)).toContainText('Escriba el correo de su familiar');
  const famEmail = `${uniq('jorge')}@correo.com`;
  await field(page, 'famEmail').fill(famEmail);
  await next(page);
  await access(page, uniq('elv'));
  await next(page);
  await field(page, 'paymentFile').setInputFiles(pdfFile('pago.pdf'));
  await next(page);

  await expect(page.locator('.invite-sent')).toContainText(`Enviamos un correo a Jorge Invitado (${famEmail})`);
  await page.getByRole('link', { name: 'Continuar →' }).click();
  await expect(page).toHaveURL(/app\.html/);

  // El correo trae el enlace al registro de familiar.
  const mail = await mailTo(famEmail);
  expect(mail).toContain(`Subject: ${elderName} le invita a SilverAid como familiar responsable`);
  // Cuerpo en quoted-printable (UTF-8): se quitan los cortes «=» de fin de línea y se decodifican los «=XX».
  const qp = mail.replace(/=\r?\n/g, '');
  const decoded = Buffer.from(qp.replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
  const link = decoded.match(/registro-familiar\.html\?para=familiar&(?:amp;)?invitacion=[A-Za-z0-9_-]+/)![0]
    .replace('&amp;', '&');
  expect(decoded).toContain(`${elderName} se registró en SilverAid`);

  // El familiar abre el enlace en otro navegador: datos rellenados, sin el paso del adulto mayor.
  const ctx = await page.context().browser()!.newContext();
  const fam = await ctx.newPage();
  fam.on('pageerror', (err) => pageErrors.push(err.message));
  await fam.goto('/' + link);
  await expect(fam.locator('#invite-note')).toContainText(`Invitación de ${elderName} (Hijo/a)`);
  await expect(fam.locator('#steps li')).toHaveCount(2);
  await expect(field(fam, 'name')).toHaveValue('Jorge Invitado');
  await expect(field(fam, 'document')).toHaveValue(famDoc);
  await expect(field(fam, 'email')).toHaveValue(famEmail);
  await field(fam, 'address').fill('Carrera 3 # 4-5');
  await next(fam);
  const famUser = uniq('jor');
  await access(fam, famUser);
  await next(fam);
  await expect(error(fam)).toBeHidden();
  await expect(fam).toHaveURL(/app\.html/);

  // Unido al adulto mayor sin esperar aprobación; el enlace ya no sirve.
  const admin = await adminLogin(request);
  const { family } = await adminUser(request, admin.token, elderDoc);
  expect(family[elderDoc]).toEqual([expect.objectContaining({ username: famUser, relation: 'Hijo/a', status: 'activo' })]);
  await fam.goto('/' + link);
  await expect(fam.locator('#invite-note')).toContainText('ya se usó o caducó');
  await ctx.close();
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

test('cuidador/a: documento, títulos, sin pase, documentos opcionales y «Mis documentos»', async ({ page }) => {
  await page.goto('/registro-cuidador.html');
  await expect(page.locator('#steps li')).toHaveCount(4);
  // Paso 1: ahora pide el documento de identidad.
  await field(page, 'name').fill('Marta Cuidadora');
  await next(page);
  await expect(error(page)).toHaveText('Seleccione su tipo de documento.');
  await personal(page, 'Marta Cuidadora');
  await next(page);
  // Paso 2 «Perfil»: escolaridad, títulos y pase de conducción.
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
  await expect(error(page)).toHaveText('Indique si tiene pase de conducción.');
  await page.locator('[name="license"][value="no"]').check();
  await expect(page.locator('#license-fields')).toBeHidden();
  await next(page);
  // Sin pase no se pide su PDF; en «Documentos» se sube solo el RUT y el resto, después.
  await expect(page.locator('[name="licenseFile"]')).toBeHidden();
  await field(page, 'rutFile').setInputFiles(pdfFile('rut.pdf'));
  await next(page);
  await access(page, uniq('cui'));
  await next(page);

  await expect(page).toHaveURL(/documentos\.html/);
  await expect(page.locator('#status-banner')).toContainText('Le faltan 5 documentos');
  await expect(page.locator('#title-list')).toContainText('titulo.pdf');
});

/** PDF de prueba de ese tamaño en KB. */
const sizedPdf = (name: string, kb: number) => ({ name, mimeType: 'application/pdf',
  buffer: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(kb * 1024 - 9)]) });

test('cuidador/a con pase: vehículo, categorías y el PDF del pase (máx. 400 KB) en el mismo bloque', async ({ page }) => {
  await page.goto('/registro-cuidador.html');
  await personal(page, 'Juan Cuidador');
  await next(page);
  await field(page, 'education').selectOption('bachillerato');
  await page.locator('[name="license"][value="si"]').check();
  await expect(page.locator('#license-fields')).toBeVisible();
  await next(page);
  await expect(error(page)).toContainText('carro, moto o ambos');
  await page.locator('[name="licenseVehicle"][value="moto"]').check();
  await expect(page.locator('#license-cats label[data-for="carro"]').first()).toBeHidden();
  await next(page);
  await expect(error(page)).toContainText('categoría');
  await page.locator('[name="licenseCat"][value="A2"]').check();
  // El PDF del pase se sube junto a sus datos: hasta 400 KB.
  await expect(page.locator('#license-fields [name="licenseFile"]')).toBeVisible();
  await field(page, 'licenseFile').setInputFiles(sizedPdf('pase-grande.pdf', 401));
  await next(page);
  await expect(error(page)).toHaveText('El PDF con su pase de conducción pesa 401 KB; el máximo es 400 KB.');
  await field(page, 'licenseFile').setInputFiles(sizedPdf('pase.pdf', 350));
  await next(page);
  await expect(page.locator('[name="licenseFile"]')).toHaveCount(1); // ya no se pide en «Documentos»
  for (const [name, file] of [['documentFile', 'cedula'], ['rutFile', 'rut'], ['certificate', 'salud'],
    ['pensionFile', 'pension'], ['arlFile', 'arl'], ['rethusFile', 'rethus']]) {
    await field(page, name).setInputFiles(pdfFile(`${file}.pdf`));
  }
  await next(page);
  await access(page, uniq('cui'));
  await next(page);

  await expect(page).toHaveURL(/documentos\.html/);
  await expect(page.locator('#status-banner')).toContainText('Documentación completa');
  await expect(page.locator('#doc-list .doc-item.done')).toHaveCount(7);
  await expect(page.locator('#doc-list .doc-item', { hasText: 'Pase de conducción' })).toContainText('Subido: pase.pdf');
});

test('el enlace antiguo de registro de colaborador lleva al de cuidador', async ({ page }) => {
  await page.goto('/registro-colaborador.html');
  await expect(page).toHaveURL(/registro-cuidador\.html$/);
  await page.goto('/login.html#registro-colaborador');
  await expect(page).toHaveURL(/registro-cuidador\.html$/);
});
