// Registro público (/api/register) de los cuatro tipos de cuenta y sus validaciones.
import { test, expect } from '@playwright/test';
import {
  PASSWORD, adminLogin, adminUser, call, contact, docNumber, login, ok, pdf, registerCaregiver, registerClient,
  registerFamiliar, registerSelfElder, uniq,
} from '../../support/api';

const register = (request: any, body: Record<string, unknown>) => call(request, 'POST', '/api/register', { body });

/** Cuerpo válido de un cliente con su adulto mayor; se modifica en cada prueba. */
function clientBody(over: Record<string, unknown> = {}) {
  return {
    role: 'cliente', username: uniq('cli'), password: PASSWORD, ...contact('Laura Gómez'), docType: 'CC', document: docNumber(),
    elderName: 'Carmen Ruiz', elderDocType: 'CC', elderDocument: docNumber(), elderAddress: 'Carrera 9 # 20-15',
    elderMobile: '3107654321', elderBloodType: 'O+', diseases: ['Ninguna'], mobility: 'no', ...over,
  };
}

test.describe('Cliente', () => {
  test('crea el cliente activo y su adulto mayor pendiente, sin contraseña', async ({ request }) => {
    const client = await registerClient(request);
    const admin = await adminLogin(request);
    const { user, users } = await adminUser(request, admin.token, client.username);
    expect(user).toMatchObject({ role: 'cliente', status: 'activo', docType: 'CC', document: client.document });
    const elder = users.find((u: any) => u.username === client.elder.username);
    expect(elder).toMatchObject({ role: 'usuario', status: 'pendiente', client: client.username, hasPassword: false,
      bloodType: 'O+', diseases: ['Hipertensión'], mobility: 'baston', registeredBy: client.username });
    // El cliente entra de inmediato.
    expect((await login(request, client.username, client.password)).role).toBe('cliente');
  });

  test('quita puntos y espacios del documento', async ({ request }) => {
    const body = clientBody({ document: '1.234 567' + String(Date.now()).slice(-3) });
    const res = ok(await register(request, body), 201);
    expect(res.user.document).toMatch(/^1234567\d{3}$/);
  });

  const invalid: [string, Record<string, unknown>, string][] = [
    ['rol desconocido', { role: 'admin' }, 'Elija'],
    ['sin dirección', { address: '' }, 'Escriba su dirección.'],
    ['celular inválido', { mobile: '12' }, 'celular válido'],
    ['correo inválido', { email: 'no-es-correo' }, 'correo electrónico válido'],
    ['sin tipo de documento', { docType: '' }, 'Seleccione el tipo de documento del cliente.'],
    ['cédula con letras', { document: 'ABC123' }, 'de 4 a 12 dígitos'],
    ['adulto mayor sin nombre', { elderName: '' }, 'nombre completo del usuario'],
    ['adulto mayor sin sangre', { elderBloodType: '' }, 'tipo de sangre'],
    ['adulto mayor sin enfermedades', { diseases: [] }, 'enfermedades'],
    ['movilidad inválida', { mobility: 'volando' }, 'movilidad'],
    ['usuario corto', { username: 'ab' }, 'de 3 a 30 caracteres'],
    ['contraseña corta', { password: '123' }, 'al menos 4 caracteres'],
    ['nombre con punto y coma', { name: 'Ana;Pérez' }, '«;»'],
  ];
  for (const [what, over, msg] of invalid) {
    test(`rechaza: ${what}`, async ({ request }) => {
      const res = await register(request, clientBody(over));
      expect(res.status).toBe(400);
      expect(res.body.error).toContain(msg);
    });
  }

  test('el documento del adulto mayor no puede ser el del cliente', async ({ request }) => {
    const doc = docNumber();
    const res = await register(request, clientBody({ document: doc, elderDocument: doc }));
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('no puede ser el mismo');
  });

  test('no deja repetir usuario, documento del cliente ni adulto mayor ya registrado', async ({ request }) => {
    const first = clientBody();
    ok(await register(request, first), 201);
    const sameUser = await register(request, clientBody({ username: first.username }));
    expect(sameUser.body.error).toBe('Ese usuario ya existe.');
    const sameDoc = await register(request, clientBody({ document: first.document }));
    expect(sameDoc.body.error).toContain('Ya hay una cuenta registrada con su documento');
    const sameElder = await register(request, clientBody({ elderDocument: first.elderDocument }));
    expect(sameElder.body.error).toContain('Ese adulto mayor ya está registrado');
  });

  test('el usuario del cliente no puede ser el documento del adulto mayor', async ({ request }) => {
    const elderDocument = docNumber();
    const res = await register(request, clientBody({ username: elderDocument, elderDocument }));
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('distinto al documento del adulto mayor');
  });
});

test.describe('Adulto mayor que se registra a sí mismo', () => {
  test('crea su cuenta de cliente y la de adulto mayor con su documento y la misma contraseña', async ({ request }) => {
    const self = await registerSelfElder(request);
    const admin = await adminLogin(request);
    const { user, users } = await adminUser(request, admin.token, self.username);
    expect(user.attachments.pago).toBe('pago.pdf');
    const elder = users.find((u: any) => u.username === self.elderUsername);
    expect(elder).toMatchObject({ status: 'pendiente', hasPassword: true, client: self.username, bloodType: 'A+' });
    // Al darle de alta entra con su documento y la misma contraseña.
    ok(await call(request, 'POST', `/api/admin/users/${self.elderUsername}/status`, { token: admin.token, body: { status: 'activo' } }));
    expect((await login(request, self.elderUsername, self.password)).role).toBe('usuario');
  });

  test('exige el comprobante de pago en PDF', async ({ request }) => {
    const base = { selfElder: true, elderName: undefined, elderDocument: undefined };
    const none = await register(request, clientBody({ ...base, paymentFile: undefined }));
    expect(none.body.error).toContain('comprobante de pago');
    const notPdf = await register(request, clientBody({ ...base, paymentFile: { name: 'pago.pdf', data: Buffer.from('hola').toString('base64') } }));
    expect(notPdf.body.error).toContain('debe ser un PDF');
  });

  test('su usuario no puede ser su número de documento', async ({ request }) => {
    const document = docNumber();
    const res = await register(request, clientBody({ selfElder: true, username: document, document, paymentFile: pdf() }));
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('entrará con su número de documento');
  });
});

test.describe('Familiar responsable', () => {
  test('queda activo y con una solicitud pendiente para unirse', async ({ request }) => {
    const client = await registerClient(request);
    const fam = await registerFamiliar(request, client.elder.document, 'Nieto/a');
    const admin = await adminLogin(request);
    const { user, family } = await adminUser(request, admin.token, fam.username);
    expect(user).toMatchObject({ role: 'familiar', status: 'activo' });
    expect(family[client.elder.username]).toEqual([
      expect.objectContaining({ username: fam.username, status: 'pendiente', relation: 'Nieto/a' }),
    ]);
  });

  test('no puede unirse a un adulto mayor que no existe', async ({ request }) => {
    const res = await register(request, { role: 'familiar', username: uniq('fam'), password: PASSWORD, ...contact('Ana'),
      docType: 'CC', document: docNumber(), relation: 'Hijo/a', elderDocType: 'CC', elderDocument: docNumber() });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('No encontramos a ningún adulto mayor');
  });
});

test.describe('Cuidador/a', () => {
  test('sin documentos queda en verificación con los 6 obligatorios pendientes', async ({ request }) => {
    const cg = await registerCaregiver(request);
    const s = await login(request, cg.username, cg.password);
    const me = ok(await call(request, 'GET', '/api/me', { token: s.token })).user;
    expect(me).toMatchObject({ role: 'cuidador', status: 'verificacion', education: 'tecnico', docType: 'CC',
      document: cg.document, license: 'no', socialSecurity: 'si' });
    expect(me.missingDocuments).toEqual(['documento', 'rut', 'salud', 'pension', 'arl', 'rethus']);
  });

  test('con pase de conducción también pide el pase', async ({ request }) => {
    const cg = await registerCaregiver(request, { license: true });
    const s = await login(request, cg.username, cg.password);
    const me = ok(await call(request, 'GET', '/api/me', { token: s.token })).user;
    expect(me).toMatchObject({ license: 'si', licenseVehicle: 'carro', licenseCategories: ['B1'] });
    expect(me.requiredDocuments).toEqual(['documento', 'pase', 'rut', 'salud', 'pension', 'arl', 'rethus']);
  });

  test('con documentos y títulos no le falta nada', async ({ request }) => {
    const cg = await registerCaregiver(request, { docs: true, titles: 2, license: true });
    const s = await login(request, cg.username, cg.password);
    const me = ok(await call(request, 'GET', '/api/me', { token: s.token })).user;
    expect(me.missingDocuments).toEqual([]);
    expect(me.attachments).toMatchObject({ documento: 'cedula.pdf', pase: 'pase.pdf', rut: 'rut.pdf',
      'titulos-1': 'titulo1.pdf', 'titulos-2': 'titulo2.pdf' });
  });

  test('rechaza documento, escolaridad, pase, más de 5 títulos y PDF de más de 300 KB', async ({ request }) => {
    const base = { role: 'cuidador', username: uniq('cui'), password: PASSWORD, ...contact('Marta'), docType: 'CC',
      document: docNumber(), education: 'tecnico', license: 'no' };
    expect((await register(request, { ...base, docType: undefined })).body.error).toContain('tipo de documento del cuidador');
    expect((await register(request, { ...base, education: 'doctorado' })).body.error).toContain('escolaridad');
    expect((await register(request, { ...base, license: undefined })).body.error).toContain('pase de conducción');
    expect((await register(request, { ...base, license: 'si' })).body.error).toContain('carro, moto o ambos');
    expect((await register(request, { ...base, license: 'si', licenseVehicle: 'ambos', licenseCategories: ['B1'] })).body.error)
      .toContain('categoría de su pase para moto');
    expect((await register(request, { ...base, titlesFiles: Array(6).fill(pdf()) })).body.error).toContain('como máximo 5');
    const big = { name: 'rut.pdf', data: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(301 * 1024)]).toString('base64') };
    expect((await register(request, { ...base, rutFile: big })).body.error).toContain('300 KB');
  });

  test('el PDF del pase puede pesar hasta 400 KB (los demás, 300 KB)', async ({ request }) => {
    const sized = (name: string, kb: number) => ({ name,
      data: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(kb * 1024 - 9)]).toString('base64') });
    const base = { role: 'cuidador', password: PASSWORD, ...contact('Marta'), docType: 'CC', education: 'tecnico',
      license: 'si', licenseVehicle: 'carro', licenseCategories: ['B1'] };
    const tooBig = await register(request, { ...base, username: uniq('cui'), document: docNumber(), licenseFile: sized('pase.pdf', 401) });
    expect(tooBig.body.error).toContain('no puede pesar más de 400 KB');
    expect((await register(request, { ...base, username: uniq('cui'), document: docNumber(), rutFile: sized('rut.pdf', 350) })).body.error)
      .toContain('300 KB');
    const username = uniq('cui');
    ok(await register(request, { ...base, username, document: docNumber(), licenseFile: sized('pase.pdf', 400) }), 201);
    const s = await login(request, username, PASSWORD);
    expect(ok(await call(request, 'GET', '/api/me', { token: s.token })).user.attachments.pase).toBe('pase.pdf');
    // También al subirlo (o reemplazarlo) desde «Mis documentos».
    ok(await call(request, 'POST', '/api/me/documents', { token: s.token, body: { kind: 'pase', file: sized('pase-2.pdf', 400) } }));
  });

  test('no acepta dos cuentas con el mismo documento', async ({ request }) => {
    const cg = await registerCaregiver(request);
    const res = await register(request, { role: 'cuidador', username: uniq('cui'), password: PASSWORD, ...contact('Otra'),
      docType: 'CC', document: cg.document, education: 'tecnico', license: 'no' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Ya hay una cuenta registrada con su documento');
  });

  test('el rol colaborador ya no existe', async ({ request }) => {
    const res = await register(request, { role: 'colaborador', username: uniq('col'), password: PASSWORD, ...contact('Juan') });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('«Cuidador/a»');
    expect(res.body.error).not.toContain('Colaborador');
  });
});
