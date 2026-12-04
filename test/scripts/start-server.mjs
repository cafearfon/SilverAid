// Arranca server.py para las pruebas con una carpeta de datos vacía (test/.data) y almacenamiento en .txt.
// Uso: node scripts/start-server.mjs [puerto]   (Python: variable PYTHON, por defecto «python» en Windows y «python3» en el resto)
import { spawn } from 'node:child_process';
import { rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const dataDir = path.resolve(here, '..', '.data');
const port = process.argv[2] || '8123';
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

rmSync(dataDir, { recursive: true, force: true });
mkdirSync(dataDir, { recursive: true });

// SMTP_HOST vacío: las pruebas nunca envían correos de verdad (aunque exista ../.env); quedan en .data/outbox.
const env = { ...process.env, STORAGE: 'txt', DATA_DIR: dataDir, ADMIN_PASSWORD: 'admin', PYTHONUNBUFFERED: '1', SMTP_HOST: '' };
delete env.PORT;
const child = spawn(python, [path.join(root, 'server.py'), port], { cwd: root, env, stdio: ['ignore', 'inherit', 'pipe'] });

// El registro de cada petición (stderr de http.server) solo hace ruido; los errores de Python sí se muestran.
const ACCESS_LOG = /^\S+ - - \[[^\]]+\] ("|code \d{3}, message)/;
let rest = '';
child.stderr.on('data', (chunk) => {
  const lines = (rest + chunk).split(/\r?\n/);
  rest = lines.pop();
  for (const line of lines) if (line.trim() && !ACCESS_LOG.test(line)) process.stderr.write(line + '\n');
});

const stop = () => { if (!child.killed) child.kill(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('exit', stop);
child.on('exit', (code) => process.exit(code ?? 0));
