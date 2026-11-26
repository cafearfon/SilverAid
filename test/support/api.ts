/* Utilidades para hablar con la API de server.py y preparar datos de prueba.
   Cada prueba crea sus propias cuentas con usuarios y documentos únicos, así se pueden ejecutar en paralelo. */
import { APIRequestContext, expect } from '@playwright/test';

export const ADMIN = { username: 'admin', password: 'admin' };
export const PASSWORD = 'clave1234';

let counter = 0;
const pid = String(process.pid % 100).padStart(2, '0');

/** Usuario único: letras y números, como mucho 30 caracteres. */
export function uniq(prefix = 'u'): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${pid}${counter.toString(36)}`.slice(0, 30);
}

/** Número de documento único de 12 dígitos (válido para CC y CE). */
export function docNumber(): string {
  counter += 1;
  return String(Date.now()).slice(-6) + pid + String(counter % 10000).padStart(4, '0');
}

const PDF_TEXT = '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n';
export const pdfBuffer = (): Buffer => Buffer.from(PDF_TEXT);
/** PDF mínimo como lo envía el navegador: { name, data (base64) }. */
export const pdf = (name = 'documento.pdf') => ({ name, data: pdfBuffer().toString('base64') });
/** Archivo para setInputFiles. */
export const pdfFile = (name = 'documento.pdf') => ({ name, mimeType: 'application/pdf', buffer: pdfBuffer() });

export interface Res<T = any> { status: number; body: T }

export async function call<T = any>(request: APIRequestContext, method: string, path: string,
  { token, body }: { token?: string; body?: unknown } = {}): Promise<Res<T>> {
  const res = await request.fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    data: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* sin JSON */ }
  return { status: res.status(), body: json };
}

export interface Session { token: string; username: string; name: string; role: string; status: string }

export async function login(request: APIRequestContext, username: string, password: string): Promise<Session> {
  const res = await call(request, 'POST', '/api/login', { body: { username, password } });
  expect(res.status, `login de ${username}: ${JSON.stringify(res.body)}`).toBe(200);
  const u = res.body.user;
  return { token: res.body.token, username: u.username, name: u.name, role: u.role, status: u.status };
}

export const adminLogin = (request: APIRequestContext) => login(request, ADMIN.username, ADMIN.password);

/** Comprueba que la respuesta fue la esperada y devuelve el cuerpo. */
export function ok<T = any>(res: Res<T>, status = 200): T {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

// ------------------------------------------------------------------ datos de registro
export function contact(name: string) {
  return { name, address: 'Calle 10 # 5-20, Tunja', mobile: '3001234567', email: `${uniq('m')}@correo.com` };
}

export interface ClientAccount {
  username: string; password: string; name: string; document: string;
  elder: { username: string; name: string; document: string };
}

/** Cliente que registra a su adulto mayor (queda pendiente de alta, sin contraseña). */
export async function registerClient(request: APIRequestContext, extra: Record<string, unknown> = {}): Promise<ClientAccount> {
  const username = uniq('cli');
  const document = docNumber();
  const elderDoc = docNumber();
  const name = 'Laura Cliente ' + username.slice(-4);
  const elderName = 'Carmen Mayor ' + username.slice(-4);
  ok(await call(request, 'POST', '/api/register', {
    body: {
      role: 'cliente', username, password: PASSWORD, ...contact(name), docType: 'CC', document,
      elderName, elderDocType: 'CC', elderDocument: elderDoc, elderAddress: 'Carrera 9 # 20-15',
      elderMobile: '3107654321', elderBloodType: 'O+', diseases: ['Hipertensión'], mobility: 'baston', ...extra,
    },
  }), 201);
  return { username, password: PASSWORD, name, document, elder: { username: elderDoc, name: elderName, document: elderDoc } };
}

/** Adulto mayor que se registra a sí mismo: cuenta de cliente activa + cuenta de adulto mayor pendiente
    (usuario = su documento, misma contraseña). */
export async function registerSelfElder(request: APIRequestContext) {
  const username = uniq('yo');
  const document = docNumber();
  const name = 'Rosa Propia ' + username.slice(-4);
  ok(await call(request, 'POST', '/api/register', {
    body: {
      role: 'cliente', selfElder: true, username, password: PASSWORD, ...contact(name), docType: 'CC', document,
      elderBloodType: 'A+', diseases: ['Diabetes'], mobility: 'no', paymentFile: pdf('pago.pdf'),
    },
  }), 201);
  return { username, password: PASSWORD, name, document, elderUsername: document };
}

/** Familiar responsable que pide unirse a un adulto mayor ya registrado (por su documento). */
export async function registerFamiliar(request: APIRequestContext, elderDocument: string, relation = 'Hijo/a') {
  const username = uniq('fam');
  const document = docNumber();
  const name = 'Javier Familiar ' + username.slice(-4);
  const res = ok(await call(request, 'POST', '/api/register', {
    body: { role: 'familiar', username, password: PASSWORD, ...contact(name), docType: 'CC', document,
      relation, elderDocType: 'CC', elderDocument },
  }), 201);
  expect(res.joinRequested).toBe(true);
  return { username, password: PASSWORD, name, document };
}

const CAREGIVER_DOCS = { rutFile: pdf('rut.pdf'), certificate: pdf('salud.pdf'), pensionFile: pdf('pension.pdf'),
  arlFile: pdf('arl.pdf'), rethusFile: pdf('rethus.pdf') };

/** Cuidador que se registra desde «Crear cuenta» (queda en verificación). */
export async function registerCaregiver(request: APIRequestContext, { docs = false, titles = 0 } = {}) {
  const username = uniq('cui');
  const name = 'Marta Cuidadora ' + username.slice(-4);
  ok(await call(request, 'POST', '/api/register', {
    body: { role: 'cuidador', username, password: PASSWORD, ...contact(name), education: 'tecnico',
      titlesFiles: Array.from({ length: titles }, (_, i) => pdf(`titulo${i + 1}.pdf`)), ...(docs ? CAREGIVER_DOCS : {}) },
  }), 201);
  return { username, password: PASSWORD, name };
}

/** Colaborador (queda en verificación). Con docs, adjunta todo lo obligatorio. */
export async function registerCollaborator(request: APIRequestContext, { docs = false, license = true } = {}) {
  const username = uniq('col');
  const name = 'Juan Colaborador ' + username.slice(-4);
  const document = docNumber();
  ok(await call(request, 'POST', '/api/register', {
    body: {
      role: 'colaborador', username, password: PASSWORD, ...contact(name), docType: 'CC', document, education: 'bachillerato',
      license: license ? 'si' : 'no', ...(license ? { licenseVehicle: 'carro', licenseCategories: ['B1'] } : {}),
      socialSecurity: 'si',
      ...(docs ? { documentFile: pdf('cedula.pdf'), certificate: pdf('salud.pdf'), pensionFile: pdf('pension.pdf'),
        arlFile: pdf('arl.pdf'), ...(license ? { licenseFile: pdf('pase.pdf') } : {}) } : {}),
    },
  }), 201);
  return { username, password: PASSWORD, name, document };
}

/** Adulto mayor activo creado por el administrador para un cliente (para entrar en usuario.html). */
export async function createActiveElder(request: APIRequestContext, adminToken: string, clientUsername: string) {
  const username = uniq('eld');
  const name = 'Carmen Activa ' + username.slice(-4);
  ok(await call(request, 'POST', '/api/admin/users', {
    token: adminToken,
    body: { username, password: PASSWORD, name, address: 'Calle 1 # 2-3', phone: '6087654321', mobile: '3109876543',
      email: '', bloodType: 'O-', client: clientUsername },
  }), 201);
  return { username, password: PASSWORD, name };
}

/** Busca una cuenta en el listado del administrador. */
export async function adminUser(request: APIRequestContext, adminToken: string, username: string) {
  const { users, family } = ok(await call(request, 'GET', '/api/admin/users', { token: adminToken }));
  return { user: users.find((u: any) => u.username.toLowerCase() === username.toLowerCase()), family, users };
}
