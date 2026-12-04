#!/usr/bin/env python3
"""SilverAid — servidor.

Sirve la aplicación y una pequeña API. Los datos se guardan en estas tablas:

    users        usuario;contraseña;nombre;rol;estado;registrado_por;fecha_registro;
                 direccion;telefono;celular;email;tipo_sangre;cliente  (ficha del adulto mayor);
                 tipo_documento;documento  (cliente, familiar responsable y adulto mayor)
    caregivers   ficha personal de cada cuidador; disponibilidad como «lun=8,9,10|mar=14,15»
                 (día = horas de inicio de cada franja de 1 h, de 06:00 a 22:00)
                 escolaridad;pase_conduccion;pase_vehiculo;pase_categorias;seguridad_social;certificado;
                 adjunto_documento;adjunto_pase;adjunto_pension;adjunto_arl;adjunto_rut;adjunto_titulos;adjunto_rethus
                 (ficha del colaborador y del cuidador; los adjuntos, nombre del archivo)
    states       datos de la aplicación de cada usuario (JSON en base64), sincronizados desde IndexedDB
    attachments  PDF que adjuntan colaboradores, cuidadores y el adulto mayor (comprobante de pago) al registrarse (documento, pase, RUT, títulos,
                 RETHUS y certificados de salud, pensión y ARL) en base64
    family       familiares responsables de cada adulto mayor: «adulto» ↔ «familiar» (cuenta de rol familiar),
                 parentesco y estado (activo o pendiente de aprobación). El cliente (users.cliente) va aparte
    invitations  invitaciones por correo al familiar responsable que indica el adulto mayor al registrarse:
                 sus datos personales, el adulto mayor y el estado (pendiente o usada); id = SHA-256 del enlace
    sos         registro de llamadas del botón de pánico
    services     catálogo de servicios que el administrador envía a los clientes

Almacenamiento (variable STORAGE):
    txt    (por defecto) archivos de texto en DATA_DIR: users.txt, caregivers.txt, family.txt, sos.txt, services.txt
    mysql  base de datos MySQL (MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE).
           Al crear las tablas por primera vez se importan los .txt de DATA_DIR si existen.
    mongo  base de datos MongoDB (MONGO_HOST, MONGO_PORT, MONGO_USER, MONGO_PASSWORD, MONGO_DATABASE, o MONGO_URI).
           Colecciones con nombres en inglés y tipos reales: ver mongo_store.py. Al crearlas por primera vez se
           importan los .txt de DATA_DIR si existen. Para copiar los datos de MySQL (o de los .txt):
               STORAGE=mongo python server.py import mysql|txt [--replace]

Las contraseñas se guardan como hash PBKDF2-SHA256 con sal; al arrancar se convierten las que sigan en texto plano.
Con mongo las sesiones se guardan en la base de datos (caducan a los 30 días); con txt y mysql, en memoria.

Otras variables: HOST (127.0.0.1), PORT (8000), DATA_DIR (./data),
                 ADMIN_PASSWORD (contraseña inicial de «admin»; por defecto «admin»).
Correo (invitación al familiar responsable): SMTP_HOST, SMTP_PORT (587; 465 = SSL), SMTP_USER, SMTP_PASSWORD,
                 SMTP_FROM (por defecto SMTP_USER), PUBLIC_URL (dirección pública para los enlaces, p. ej.
                 https://silveraid.midominio.com; si falta se usa la de la petición). Sin SMTP_HOST los correos no se
                 envían: se guardan en DATA_DIR/outbox/ como .eml.

Roles:   usuario (adulto mayor), cliente (contrata y registra al adulto mayor), familiar (familiar responsable),
         cuidador, colaborador
         (acompañamiento a trámites y citas, medicamentos, conductor…), admin.
Estados: activo, pendiente (esperando alta del administrador), inactivo y verificacion (cuidador o colaborador
         recién registrado: puede entrar solo para subir sus documentos hasta que el administrador lo active).

Uso:  python server.py [puerto]
"""
import base64
import hashlib
import json
import os
import posixpath
import re
import secrets
import sys
import threading
import time
from datetime import datetime
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent
BUILD = str(int(time.time()))  # hora de arranque: versión de sw.js (ver send_service_worker)


def load_env_file(path):
    """Lee un archivo .env (CLAVE=valor por línea, # comentarios) sin pisar las variables ya definidas:
    las del sistema, Docker o Portainer mandan. Ahí van los secretos, como la contraseña del correo."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        os.environ.setdefault(key.strip(), value)


load_env_file(ROOT / ".env")
DATA = Path(os.environ.get("DATA_DIR") or ROOT / "data")
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else int(os.environ.get("PORT", "8000"))
STORAGE = os.environ.get("STORAGE", "txt").lower()
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD") or "admin"
MYSQL = {
    "host": os.environ.get("MYSQL_HOST", "127.0.0.1"),
    "port": int(os.environ.get("MYSQL_PORT", "3306")),
    "user": os.environ.get("MYSQL_USER", "silveraid"),
    "password": os.environ.get("MYSQL_PASSWORD", ""),
    "database": os.environ.get("MYSQL_DATABASE", "silveraid"),
}
SMTP = {
    "host": os.environ.get("SMTP_HOST", ""),
    "port": int(os.environ.get("SMTP_PORT") or "587"),
    "user": os.environ.get("SMTP_USER", ""),
    "password": os.environ.get("SMTP_PASSWORD", "").replace(" ", ""),  # Gmail muestra la clave de aplicación con espacios
    "sender": os.environ.get("SMTP_FROM") or os.environ.get("SMTP_USER") or "SilverAid <no-reply@silveraid.local>",
}
PUBLIC_URL = os.environ.get("PUBLIC_URL", "").rstrip("/")
MAIL_LOGO = ROOT / "assets" / "brand" / "silveraid-horizontal-color-correo.png"  # PNG 560×144 del logo horizontal
if STORAGE not in ("txt", "mysql", "mongo"):
    sys.exit(f"STORAGE debe ser «txt», «mysql» o «mongo» (se recibió «{STORAGE}»).")

# Solo se sirven estos archivos y carpetas (nunca data/, server.py ni .git/).
PUBLIC_FILES = {"/", "/index.html", "/app.html", "/login.html", "/admin.html", "/usuario.html", "/favicon.ico",
                "/registro-familiar.html", "/registro-cuidador.html", "/registro-colaborador.html", "/documentos.html",
                # Aplicación instalable (PWA): manifiesto, service worker (debe estar en la raíz) y página sin conexión
                "/manifest.webmanifest", "/sw.js", "/offline.html"}
PUBLIC_DIRS = ("/css/", "/js/", "/assets/")

ROLES = ("usuario", "cliente", "familiar", "cuidador", "colaborador", "admin")
# Registro público: clientes (registran a su adulto mayor, o a sí mismos como adulto mayor), familiares responsables
# (se unen a un adulto mayor ya registrado), cuidadores y colaboradores. Nunca se crean admins desde aquí.
SELF_SIGNUP_ROLES = ("cliente", "familiar", "cuidador", "colaborador")
# Rol que entrega su documento de identidad al registrarse.
DOCUMENT_ROLES = ("cliente", "familiar", "colaborador")
LEGACY_ROLES = {"user": "usuario"}
STATUSES = ("activo", "pendiente", "inactivo", "verificacion")
SKILLS = ("compania", "compras", "tecnologia", "tramites")
DAYS = ("lun", "mar", "mie", "jue", "vie", "sab", "dom")
HOURS = range(6, 22)  # franjas de 1 h, de 06:00 a 22:00


def parse_availability(text):
    """«lun=8,9,10|mar=14,15» → {"lun": [8, 9, 10], "mar": [14, 15]}. Texto con otro formato → None."""
    if not text:
        return {}
    result = {}
    for part in text.split("|"):
        day, _, hours = part.partition("=")
        if day not in DAYS:
            return None
        try:
            result[day] = sorted({int(h) for h in hours.split(",") if h} & set(HOURS))
        except ValueError:
            return None
    return result


def dump_availability(av):
    return "|".join(f"{d}={','.join(map(str, av[d]))}" for d in DAYS if av.get(d))


def clean_availability(value):
    """Valida la matriz recibida del navegador ({día: [horas]}) y la devuelve normalizada."""
    if not isinstance(value, dict):
        return {}
    out = {}
    for day in DAYS:
        hours = value.get(day) or []
        if isinstance(hours, list):
            valid = sorted({h for h in hours if isinstance(h, int) and h in HOURS})
            if valid:
                out[day] = valid
    return out


def week(days, start, end):
    """Atajo para los datos de ejemplo: mismos horarios [start, end) en varios días."""
    return dump_availability({d: list(range(start, end)) for d in days})
USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{3,30}$")

lock = threading.Lock()


class MemorySessions:
    """Sesiones en memoria (txt y mysql): token → nombre de usuario en minúsculas. Se pierden al reiniciar."""

    def __init__(self):
        self.tokens = {}

    def setup(self):
        pass

    def get(self, token):
        return self.tokens.get(token)

    def add(self, token, username):
        self.tokens[token] = username.lower()

    def remove(self, token):
        self.tokens.pop(token, None)

    def drop_user(self, username):
        for token, key in list(self.tokens.items()):
            if key == username.lower():
                del self.tokens[token]


# ------------------------------------------------------------ contraseñas
# Se guardan como PBKDF2-SHA256 con sal: «pbkdf2_sha256$iteraciones$sal$hash» (sal y hash en base64).
# Al arrancar, las contraseñas que sigan en texto plano (versiones anteriores) se convierten.
PBKDF2_ITERATIONS = 600_000


def hash_password(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${base64.b64encode(salt).decode()}${base64.b64encode(digest).decode()}"


def is_hashed(stored):
    return stored.startswith("pbkdf2_sha256$")


def check_password(stored, password):
    try:
        algorithm, iterations, salt, digest = stored.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        computed = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), base64.b64decode(salt), int(iterations))
        return secrets.compare_digest(computed, base64.b64decode(digest))
    except ValueError:  # formato desconocido (o texto plano que aún no se convirtió)
        return False


def hash_plain_passwords(users):
    """Convierte las contraseñas en texto plano. Devuelve cuántas cambió."""
    plain = [u for u in users if u.get("contraseña") and not is_hashed(u["contraseña"])]
    for u in plain:
        u["contraseña"] = hash_password(u["contraseña"])
    return len(plain)


def now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def clean(value, limit=300):
    """Texto seguro para guardar en una línea con campos separados por «;»."""
    text = "" if value is None else str(value)
    return text.replace(";", ",").replace("\r", " ").replace("\n", " ").strip()[:limit]


# ------------------------------------------------------------ almacenamiento
# Las tres implementaciones (txt, MySQL y MongoDB, en mongo_store.py) ofrecen lo mismo: read() → lista de
# diccionarios y write(lista). Con owner (nombre de usuario), read(owner=…) y write(filas, owner=…) solo tocan las
# filas de ese usuario (adjuntos y estados de la app, campo «usuario»): MongoDB lo resuelve con una consulta y los
# .txt y MySQL leen todo y filtran. Todas las llamadas se hacen dentro de `lock`: no hay escrituras simultáneas.

def owned(rows, owner, keep=True):
    """Filas de ese usuario (keep=True) o las de los demás (keep=False)."""
    key = owner.lower()
    return [r for r in rows if (r["usuario"].lower() == key) == keep]


class TextTable:
    """Archivo de texto con una cabecera «# campo;campo;…» y una línea por registro."""

    def __init__(self, filename, fields, seed=()):
        self.path = DATA / filename
        self.fields = fields
        self.seed = seed

    def setup(self):
        self.read()

    def read(self, owner=None):
        if not self.path.exists():
            self.write([dict(zip(self.fields, row)) for row in self.seed])
        rows = read_text_rows(self.path, self.fields)
        return rows if owner is None else owned(rows, owner)

    def write(self, rows, owner=None):
        if owner is not None:
            rows = owned(self.read(), owner, keep=False) + list(rows)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        lines = ["# " + ";".join(self.fields) + "\n"]
        lines += [";".join(row.get(f, "") for f in self.fields) + "\n" for row in rows]
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text("".join(lines), encoding="utf-8")
        tmp.replace(self.path)


def read_text_rows(path, fields):
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        parts = line.split(";")
        parts += [""] * (len(fields) - len(parts))  # líneas de versiones anteriores
        rows.append(dict(zip(fields, parts)))
    return rows


def mysql_connect():
    import pymysql  # solo hace falta con STORAGE=mysql
    return pymysql.connect(charset="utf8mb4", autocommit=False, connect_timeout=5, **MYSQL)


class MySQLTable:
    """Tabla MySQL con una columna por campo (el primero es la clave primaria) y `orden` para conservar el orden."""

    LONG_FIELDS = {"disponibilidad", "nota", "direccion", "motivo", "descripcion"}
    HUGE_FIELDS = {"contenido"}  # archivos adjuntos en base64 (hasta unos 3 MB)

    def __init__(self, filename, fields, seed=()):
        self.legacy = DATA / filename                       # .txt a importar la primera vez
        self.name = Path(filename).stem                      # users, caregivers, sos
        self.fields = fields
        self.seed = seed
        self.cols = {f: f.replace("ñ", "n") for f in fields}  # «contraseña» → columna «contrasena»

    def _coldef(self, field, i):
        col = self.cols[field]
        if i == 0:
            return f"`{col}` VARCHAR(64) NOT NULL PRIMARY KEY"
        if field in self.HUGE_FIELDS:
            return f"`{col}` LONGTEXT NULL"
        if field in self.LONG_FIELDS:  # MySQL no admite valor por defecto en TEXT
            return f"`{col}` TEXT NULL"
        return f"`{col}` VARCHAR(255) NOT NULL DEFAULT ''"

    def setup(self):
        """Crea la tabla si no existe (con los datos de los .txt o los de ejemplo) y añade columnas nuevas."""
        conn = mysql_connect()
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = %s",
                            (self.name,))
                exists = cur.fetchone()[0] > 0
                if not exists:
                    cols = ", ".join(self._coldef(f, i) for i, f in enumerate(self.fields))
                    cur.execute(f"CREATE TABLE `{self.name}` ({cols}, `orden` INT NOT NULL DEFAULT 0) "
                                "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4")
                else:  # versiones nuevas pueden traer columnas nuevas
                    cur.execute("SELECT column_name FROM information_schema.columns "
                                "WHERE table_schema = DATABASE() AND table_name = %s", (self.name,))
                    present = {r[0] for r in cur.fetchall()}
                    for i, f in enumerate(self.fields):
                        if self.cols[f] not in present:
                            cur.execute(f"ALTER TABLE `{self.name}` ADD COLUMN {self._coldef(f, i)}")
            conn.commit()
        finally:
            conn.close()
        if not exists:
            if self.legacy.exists():
                rows = read_text_rows(self.legacy, self.fields)
                print(f"  · {self.name}: importados {len(rows)} registros de {self.legacy.name}")
            else:
                rows = [dict(zip(self.fields, row)) for row in self.seed]
            self.write(rows)

    def read(self, owner=None):
        conn = mysql_connect()
        try:
            with conn.cursor() as cur:
                cur.execute(f"SELECT {', '.join('`%s`' % self.cols[f] for f in self.fields)} "
                            f"FROM `{self.name}` ORDER BY `orden`")
                rows = [{f: (v or "") for f, v in zip(self.fields, row)} for row in cur.fetchall()]
        finally:
            conn.close()
        return rows if owner is None else owned(rows, owner)

    def write(self, rows, owner=None):
        """Reemplaza el contenido de la tabla (o, con owner, las filas de ese usuario) en una sola transacción."""
        if owner is not None:
            rows = owned(self.read(), owner, keep=False) + list(rows)
        names = [self.cols[f] for f in self.fields] + ["orden"]
        sql = (f"INSERT INTO `{self.name}` ({', '.join('`%s`' % n for n in names)}) "
               f"VALUES ({', '.join(['%s'] * len(names))})")
        conn = mysql_connect()
        try:
            with conn.cursor() as cur:
                cur.execute(f"DELETE FROM `{self.name}`")
                if rows:
                    cur.executemany(sql, [[row.get(f, "") for f in self.fields] + [i] for i, row in enumerate(rows)])
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


if STORAGE == "mongo":
    import mongo_store  # solo hace falta con STORAGE=mongo (pymongo)
    from functools import partial

    Table = partial(mongo_store.MongoTable, data_dir=DATA, text_reader=read_text_rows)
    sessions = mongo_store.MongoSessions()
else:
    Table = MySQLTable if STORAGE == "mysql" else TextTable
    sessions = MemorySessions()


def wait_for_mongo(attempts=30):
    for i in range(1, attempts + 1):
        try:
            mongo_store.ping()
            return
        except Exception as exc:  # noqa: BLE001 — cualquier fallo de conexión: reintentar
            print(f"Esperando a {mongo_store.describe()} ({i}/{attempts}): {str(exc)[:160]}")
            time.sleep(2)
    sys.exit("No se pudo conectar con MongoDB.")


def wait_for_mysql(attempts=30):
    """Al arrancar con Docker, MySQL puede tardar unos segundos en aceptar conexiones."""
    for i in range(1, attempts + 1):
        try:
            mysql_connect().close()
            return
        except Exception as exc:  # noqa: BLE001 — cualquier fallo de conexión: reintentar
            print(f"Esperando a MySQL en {MYSQL['host']}:{MYSQL['port']} ({i}/{attempts}): {exc}")
            time.sleep(2)
    sys.exit("No se pudo conectar con MySQL.")


USERS = Table(
    "users.txt",
    ["usuario", "contraseña", "nombre", "rol", "estado", "registrado_por", "fecha_registro",
     # Ficha del adulto mayor (rol usuario); vacía para el resto de roles
     "direccion", "telefono", "celular", "email", "tipo_sangre", "cliente",
     # Documento de identidad (cliente, familiar responsable, colaborador y adulto mayor)
     "tipo_documento", "documento",
     # Último envío del catálogo de servicios al cliente: «fecha · canal»
     "catalogo_enviado",
     # Ficha del colaborador: escolaridad, pase de conducción (si/no, carro/moto/ambos, categorías
     # «B1,A2») y afiliación a seguridad social como independiente (si/no). Los tres PDF adjuntos se
     # guardan en ATTACHMENTS; aquí solo el nombre del archivo.
     "escolaridad", "pase_conduccion", "pase_vehiculo", "pase_categorias", "seguridad_social", "certificado",
     "adjunto_documento", "adjunto_pase", "adjunto_pension", "adjunto_arl",
     # Ficha del cuidador (registro público): escolaridad, certificado y los PDF de RUT, títulos y RETHUS
     "adjunto_rut", "adjunto_titulos", "adjunto_rethus",
     # Comprobante de pago (PDF) del adulto mayor que se registra a sí mismo; se guarda en su cuenta de cliente
     "adjunto_pago",
     # Salud del adulto mayor que se registra a sí mismo: enfermedades («Diabetes, Hipertensión») y movilidad
     "enfermedades", "movilidad"],
    seed=[("admin", ADMIN_PASSWORD, "Administrador", "admin", "activo", "", "")],
)
if STORAGE == "mongo":
    USERS.prepare_rows = hash_plain_passwords  # MongoDB solo admite contraseñas con hash

DOC_TYPES = {"CC": "Cédula de ciudadanía", "CE": "Cédula de extranjería",
             "PA": "Pasaporte", "PPT": "Permiso por protección temporal"}
# Movilidad del adulto mayor: no limitada, con bastón o caminador, en silla de ruedas o con ayuda de otra persona.
MOBILITY = {"no": "Sin limitación", "baston": "Bastón o caminador", "silla": "Silla de ruedas",
            "asistida": "Necesita ayuda de otra persona"}
BLOOD_TYPES = ("A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-")
PHONE_RE = re.compile(r"^[0-9+()\-\s]{7,20}$")
EMAIL_RE = re.compile(r"^[^@\s;]+@[^@\s;]+\.[^@\s;]+$")
EDUCATION = ("ninguno", "primaria", "bachillerato", "tecnico", "tecnologo", "universitario", "posgrado")
# Categorías de licencia de conducción (Colombia) según el vehículo.
LICENSE_CATEGORIES = {"moto": ("A1", "A2"), "carro": ("B1", "B2", "B3", "C1", "C2", "C3")}
VEHICLES = {"carro": ("carro",), "moto": ("moto",), "ambos": ("carro", "moto")}
# PDF que adjuntan colaborador y cuidador: clase → (campo de la petición, columna en users, tamaño máximo en KB, descripción)
ATTACHMENT_KINDS = {
    "documento": ("documentFile", "adjunto_documento", 300, "su documento de identidad"),
    "pase": ("licenseFile", "adjunto_pase", 300, "su pase de conducción"),
    "salud": ("certificate", "certificado", 300, "el certificado de afiliación a salud"),
    "pension": ("pensionFile", "adjunto_pension", 300, "el certificado de afiliación a pensión"),
    "arl": ("arlFile", "adjunto_arl", 300, "el certificado de afiliación a la ARL"),
    "rut": ("rutFile", "adjunto_rut", 300, "su RUT"),
    "titulos": ("titlesFiles", "adjunto_titulos", 300, "su título"),  # lista: un PDF por título
    "rethus": ("rethusFile", "adjunto_rethus", 300, "el certificado del RETHUS"),
    "pago": ("paymentFile", "adjunto_pago", 300, "el comprobante de pago"),
}
# Nombre corto de cada documento (avisos al administrador y al propio usuario).
KIND_LABELS = {"documento": "Documento de identidad", "pase": "Pase de conducción", "salud": "Certificado de salud",
               "pension": "Certificado de pensión", "arl": "Certificado de ARL", "rut": "RUT",
               "rethus": "Certificado del RETHUS", "pago": "Comprobante de pago"}
MAX_TITLES = 5  # títulos que puede adjuntar un cuidador (clases «titulos-1» … «titulos-5»)
# Roles que adjuntan PDF al registrarse.
ATTACHMENT_ROLES = ("colaborador", "cuidador")

ATTACHMENTS = Table("attachments.txt", ["id", "usuario", "clase", "nombre_archivo", "fecha", "contenido"])

# Datos de la aplicación de cada usuario (medicamentos, citas, contactos…), sincronizados desde la base de datos
# del navegador (IndexedDB) para que funcione sin conexión. «contenido» es el JSON en base64; «actualizado», la
# marca de tiempo (ms) del dispositivo que hizo el último cambio: gana el cambio más reciente.
STATES = Table("states.txt", ["usuario", "actualizado", "contenido"])
MAX_STATE_BYTES = 800_000

CAREGIVERS = Table(
    "caregivers.txt",
    ["id", "nombre", "documento", "fecha_nacimiento", "telefono", "email", "direccion", "zona",
     "titulo", "experiencia", "habilidades", "disponibilidad", "usuario", "fecha_registro"],
    seed=[  # datos ficticios de ejemplo
        ("c1", "Lucía Martín", "1000000001", "1994-03-12", "3001112233", "lucia@example.com", "Calle 10 # 5-20", "Centro",
         "Auxiliar de enfermería", "5", "compania,tecnologia", week(DAYS[:5], 8, 13), "", ""),
        ("c2", "Andrés Gil", "1000000002", "1989-07-30", "3002223344", "andres@example.com", "Carrera 7 # 12-45", "Norte",
         "Gerocultor", "8", "compras,tramites", week(DAYS[:6], 7, 12), "", ""),
        ("c3", "Sara López", "1000000003", "2001-11-05", "3003334455", "sara@example.com", "Calle 22 # 9-10", "Sur",
         "Cuidadora", "2", "tecnologia,compania",
         week(DAYS[:5], 15, 19) + "|" + week(DAYS[5:], 9, 14), "", ""),
        ("c4", "Pedro Sánchez", "1000000004", "1958-01-20", "3004445566", "pedro@example.com", "Avenida Norte # 30-02", "Centro",
         "Cuidador", "12", "compania,tramites", week(DAYS, 8, 12), "", ""),
        ("c5", "Nerea Ortiz", "1000000005", "1997-06-14", "3005556677", "nerea@example.com", "Calle 5 # 3-33", "Oriente",
         "Técnica en atención sociosanitaria", "4", "compras,compania", week(("lun", "mie", "vie"), 9, 18), "", ""),
    ],
)


def migrate_caregivers():
    """Versiones anteriores guardaban la disponibilidad como texto libre: los cuidadores de ejemplo
    pasan al horario nuevo y los demás quedan sin horario (el administrador puede volver a registrarlos)."""
    rows = CAREGIVERS.read()
    seed = {row[0]: row[11] for row in CAREGIVERS.seed}
    changed = False
    for c in rows:
        if parse_availability(c["disponibilidad"]) is None:
            c["disponibilidad"] = seed.get(c["id"], "")
            changed = True
    if changed:
        CAREGIVERS.write(rows)

SERVICES = Table(
    "services.txt",
    ["id", "nombre", "descripcion", "precio", "activo"],
    seed=[  # catálogo de ejemplo; el administrador lo edita en la pestaña «Catálogo»
        ("s1", "Compañía y paseos", "Una persona de confianza acompaña al adulto mayor en casa o de paseo.", "", "si"),
        ("s2", "Compras y recados", "Hacemos la compra del supermercado y la farmacia y la llevamos a casa.", "", "si"),
        ("s3", "Ayuda con la tecnología", "Enseñamos a usar el celular, las videollamadas y las aplicaciones.", "", "si"),
        ("s4", "Trámites y citas", "Acompañamiento a citas médicas, bancos y gestiones.", "", "si"),
        ("s5", "App SilverAid", "Recordatorio de medicamentos, agenda de citas y botón de pánico con aviso a la familia.", "", "si"),
    ],
)


def public_service(s):
    return {"id": s["id"], "name": s["nombre"], "description": s["descripcion"], "price": s["precio"], "active": s["activo"] != "no"}


SOS = Table(
    "sos.txt",
    ["id", "fecha", "usuario", "nombre", "motivo", "lat", "lng", "estado", "atendido_por", "fecha_atencion", "nota"],
)


# Familiares responsables de cada adulto mayor (rol «familiar», distinto del cliente). El adulto mayor tiene un solo
# cliente (users.cliente: contrata, recibe el catálogo y gestiona la familia) y puede tener varios familiares
# responsables con cuenta propia. El familiar se registra con el documento del adulto mayor y queda «pendiente»
# hasta que el cliente o el administrador lo aprueben; el cliente o el administrador también pueden añadirlo.
FAMILY = Table("family.txt", ["id", "adulto", "familiar", "parentesco", "estado", "solicitado_por", "fecha"])


def link_id(elder, member):
    return f"{elder.lower()}:{member.lower()}"


def set_link(links, elder, member, status, by, relation=""):
    """Crea o actualiza el enlace adulto mayor ↔ familiar. Un enlace activo nunca vuelve a pendiente."""
    row = next((r for r in links if r["id"] == link_id(elder, member)), None)
    if not row:
        row = {"id": link_id(elder, member), "adulto": elder, "familiar": member, "parentesco": "",
               "estado": status, "solicitado_por": by, "fecha": now()}
        links.append(row)
    elif status == "activo":
        row["estado"] = "activo"
    if relation:
        row["parentesco"] = clean(relation, 40)
    return row


def drop_links(links, username):
    """Quita los enlaces de un adulto mayor o de un familiar (al eliminar su cuenta)."""
    key = username.lower()
    return [r for r in links if key not in (r["adulto"].lower(), r["familiar"].lower())]


# Invitaciones al familiar responsable: el adulto mayor que se registra a sí mismo puede dar los datos de su
# familiar; se le envía un correo con un enlace (registro-familiar.html?para=familiar&invitacion=…) que abre el
# registro de familiar ya rellenado y, al crear la cuenta, lo une al adulto mayor sin esperar aprobación (lo invitó
# el propio adulto mayor). Solo se guarda el SHA-256 del enlace, como con las sesiones.
INVITES = Table("invitations.txt", ["id", "adulto", "nombre", "parentesco", "tipo_documento", "documento",
                                    "celular", "email", "estado", "fecha", "familiar"])
INVITE_DAYS = 30  # vigencia del enlace


def invite_id(token):
    return hashlib.sha256(str(token or "").encode("utf-8")).hexdigest()


def find_invite(token):
    """Invitación pendiente y vigente de ese enlace, o None (se llama dentro de `lock`)."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{20,80}", str(token or "")):
        return None
    row = next((r for r in INVITES.read() if r["id"] == invite_id(token)), None)
    if not row or row["estado"] != "pendiente":
        return None
    try:
        age = datetime.now() - datetime.strptime(row["fecha"], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None
    return row if age.days < INVITE_DAYS else None


def family_invite(data, elder_doc):
    """Valida los datos del familiar responsable que da el adulto mayor al registrarse (data["family"]).
    Devuelve (invitación sin adulto ni id, error); (None, None) si no quiere invitar a nadie."""
    fam = data.get("family")
    if not isinstance(fam, dict):
        return None, None
    name = str(fam.get("name") or "").strip()
    if validate_name(name):
        return None, "Escriba el nombre completo de su familiar responsable."
    relation = clean(fam.get("relation"), 40)
    if not relation:
        return None, "Seleccione el parentesco de su familiar responsable."
    doc_type, doc, error = validate_document(fam.get("docType"), fam.get("document"), "de su familiar responsable")
    if error:
        return None, error
    if (doc_type, doc) == elder_doc:
        return None, "El documento de su familiar responsable no puede ser el mismo que el suyo."
    mobile, email = clean(fam.get("mobile"), 20), clean(fam.get("email"), 80)
    if not PHONE_RE.match(mobile):
        return None, "Escriba un celular válido para su familiar responsable (7 a 20 dígitos)."
    if not EMAIL_RE.match(email):
        return None, "Escriba un correo electrónico válido para su familiar responsable: allí le enviaremos la invitación."
    return {"nombre": name[:80], "parentesco": relation, "tipo_documento": doc_type, "documento": doc,
            "celular": mobile, "email": email, "estado": "pendiente", "fecha": now(), "familiar": ""}, None


# ------------------------------------------------------------------ correo
def send_mail(to, subject, body, html=None):
    """Envía un correo en segundo plano (el registro no espera al servidor de correo). Sin SMTP_HOST lo guarda en
    DATA_DIR/outbox/ para poder revisarlo."""
    from email.message import EmailMessage
    from email.utils import formatdate, make_msgid

    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = SMTP["sender"], to, subject
    msg["Date"], msg["Message-ID"] = formatdate(localtime=True), make_msgid(domain="silveraid")
    msg.set_content(body)
    if html:
        msg.add_alternative(html, subtype="html")
        # Logo incrustado (cid:logo): los clientes de correo no muestran SVG ni dependen de que el servidor sea público.
        if "cid:logo" in html and MAIL_LOGO.exists():
            msg.get_payload()[1].add_related(MAIL_LOGO.read_bytes(), "image", "png", cid="<logo>",
                                             filename="silveraid.png", disposition="inline")

    def deliver():
        try:
            if not SMTP["host"]:
                outbox = DATA / "outbox"
                outbox.mkdir(parents=True, exist_ok=True)
                path = outbox / f"{datetime.now():%Y%m%d-%H%M%S}-{secrets.token_hex(3)}.eml"
                path.write_bytes(bytes(msg))
                print(f"  · correo para {to} guardado en {path} (sin SMTP_HOST no se envía)")
                return
            import smtplib
            if SMTP["port"] == 465:
                server = smtplib.SMTP_SSL(SMTP["host"], SMTP["port"], timeout=20)
            else:
                server = smtplib.SMTP(SMTP["host"], SMTP["port"], timeout=20)
                server.starttls()
            with server:
                if SMTP["user"]:
                    server.login(SMTP["user"], SMTP["password"])
                server.send_message(msg)
            print(f"  · correo enviado a {to}: {subject}")
        except Exception as exc:  # el registro ya se hizo: solo se informa
            print(f"  · no se pudo enviar el correo a {to}: {exc}")

    threading.Thread(target=deliver, daemon=True).start()


def html_escape(text):
    return (str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;"))


def send_family_invite(invite, elder_name, base_url, token=None):
    """Correo al familiar responsable: con token, el enlace para crear su cuenta; sin token (ya tenía cuenta de
    familiar y quedó unido), solo el aviso."""
    first = invite["nombre"].split()[0]
    if token:
        link = f"{base_url}/registro-familiar.html?para=familiar&invitacion={token}"
        subject = f"{elder_name} le invita a SilverAid como familiar responsable"
        body = (f"Hola, {first}:\n\n{elder_name} se registró en SilverAid y le indicó como su familiar responsable "
                f"({invite['parentesco']}).\n\nCree su cuenta con este enlace (ya tiene sus datos; solo le falta "
                f"la dirección, el usuario y la contraseña):\n\n{link}\n\nAl crearla podrá acompañarle desde la "
                f"aplicación: recibirá sus avisos de medicamentos y emergencias. El enlace vale {INVITE_DAYS} días.\n\n"
                "Si no conoce a esta persona, ignore este correo.\n\n— SilverAid")
        action = (f'<p><a href="{html_escape(link)}" style="display:inline-block;background:#92400E;color:#fff;'
                  'padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:600">Crear mi cuenta</a></p>'
                  f'<p style="color:#666;font-size:14px">O copie este enlace: {html_escape(link)}<br>'
                  f"Vale {INVITE_DAYS} días. Si no conoce a esta persona, ignore este correo.</p>")
        intro = "Cree su cuenta para acompañarle desde la aplicación: recibirá sus avisos de medicamentos y emergencias."
    else:
        subject = f"Ya acompaña a {elder_name} en SilverAid"
        body = (f"Hola, {first}:\n\n{elder_name} se registró en SilverAid y le indicó como su familiar responsable "
                f"({invite['parentesco']}). Como ya tiene cuenta, quedó unido a su familia: entre en SilverAid "
                f"para acompañarle.\n\n{base_url}/login.html\n\n— SilverAid")
        action = f'<p><a href="{html_escape(base_url)}/login.html">Entrar en SilverAid</a></p>'
        intro = "Como ya tiene cuenta, quedó unido a su familia: entre en SilverAid para acompañarle."
    html = (f'<div style="font-family:Arial,sans-serif;font-size:17px;line-height:1.5;color:#222;max-width:560px">'
            '<p style="margin:0 0 24px;padding-bottom:16px;border-bottom:3px solid #D6A05C">'
            '<img src="cid:logo" alt="SilverAid" width="210" height="54" style="display:block;border:0"></p>'
            f"<p>Hola, {html_escape(first)}:</p><p><b>{html_escape(elder_name)}</b> se registró en SilverAid y le "
            f"indicó como su familiar responsable ({html_escape(invite['parentesco'])}).</p><p>{intro}</p>{action}"
            "<p>— SilverAid</p></div>")
    send_mail(invite["email"], subject, body, html)


def elder_family(users, links, elder, active_only=False):
    """Familiares responsables de un adulto mayor (rol familiar): primero los activos y luego las solicitudes."""
    out = []
    for r in links:
        if r["adulto"].lower() != elder["usuario"].lower() or (active_only and r["estado"] != "activo"):
            continue
        member = find_user(users, r["familiar"])
        if not member or member["rol"] != "familiar":
            continue
        out.append({"username": member["usuario"], "name": member["nombre"], "relation": r["parentesco"],
                    "status": r["estado"], "accountStatus": member["estado"],
                    "mobile": member.get("celular", ""), "email": member.get("email", ""),
                    "requestedBy": r["solicitado_por"], "date": r["fecha"]})
    out.sort(key=lambda m: (m["status"] != "activo", m["name"].lower()))
    return out


def emergency_contacts(users, links, elder):
    """A quién avisar en un SOS: el cliente (si no es el propio adulto mayor) y los familiares activos."""
    out = []
    client = find_user(users, elder.get("cliente", ""))
    if client and not (client.get("documento") and client.get("documento") == elder.get("documento")):
        out.append({"name": client["nombre"], "relation": "Cliente", "mobile": client.get("celular", ""), "client": True})
    out += [{"name": m["name"], "relation": m["relation"], "mobile": m["mobile"], "client": False}
            for m in elder_family(users, links, elder, active_only=True)]
    return out


def read_users():
    users = USERS.read()
    for u in users:
        u["rol"] = LEGACY_ROLES.get(u["rol"], u["rol"])
        u["estado"] = u["estado"] or "activo"
    return users


def find_user(users, username):
    key = (username or "").lower()
    return next((u for u in users if u["usuario"].lower() == key), None)


def public_user(u):
    return {"username": u["usuario"], "name": u["nombre"], "role": u["rol"], "status": u["estado"],
            "registeredBy": u["registrado_por"], "registeredAt": u["fecha_registro"],
            "address": u.get("direccion", ""), "phone": u.get("telefono", ""), "mobile": u.get("celular", ""),
            "email": u.get("email", ""), "bloodType": u.get("tipo_sangre", ""), "client": u.get("cliente", ""),
            "docType": u.get("tipo_documento", ""), "document": u.get("documento", ""),
            "hasPassword": bool(u.get("contraseña")), "catalogSent": u.get("catalogo_enviado", ""),
            "education": u.get("escolaridad", ""), "license": u.get("pase_conduccion", ""),
            "licenseVehicle": u.get("pase_vehiculo", ""),
            "licenseCategories": [c for c in u.get("pase_categorias", "").split(",") if c],
            "socialSecurity": u.get("seguridad_social", ""),
            "diseases": [d for d in u.get("enfermedades", "").split(",") if d.strip()],
            "mobility": u.get("movilidad", ""),
            "attachments": user_attachments(u), "requiredDocuments": required_kinds(u),
            "missingDocuments": missing_kinds(u)}


def required_kinds(u):
    """Documentos obligatorios según el rol y las respuestas de la ficha (los títulos son opcionales)."""
    if u.get("rol") == "cuidador" and u.get("escolaridad"):  # registrado desde «Crear cuenta»
        return ["rut", "salud", "pension", "arl", "rethus"]
    if u.get("rol") == "colaborador":
        return (["documento"] + (["pase"] if u.get("pase_conduccion") == "si" else [])
                + (["salud", "pension", "arl"] if u.get("seguridad_social") == "si" else []))
    return []


def missing_kinds(u):
    return [k for k in required_kinds(u) if not u.get(ATTACHMENT_KINDS[k][1])]


def user_attachments(u):
    """{clase: nombre del archivo}. Los títulos se guardan como «a.pdf|b.pdf» y salen como titulos-1, titulos-2…"""
    out = {k: u[col] for k, (_, col, _, _) in ATTACHMENT_KINDS.items() if k != "titulos" and u.get(col)}
    titles = [t for t in (u.get("adjunto_titulos") or "").split("|") if t]
    out.update({f"titulos-{i}": name for i, name in enumerate(titles, 1)})
    return out


def validate_document(doc_type, number, whose):
    """Valida tipo y número de documento. Quita puntos y espacios (1.234.567 → 1234567). Devuelve (tipo, número, error)."""
    doc_type = str(doc_type or "").upper()
    number = re.sub(r"[.\s]", "", str(number or "")).upper()
    if doc_type not in DOC_TYPES:
        return None, None, f"Seleccione el tipo de documento {whose}."
    if doc_type in ("CC", "CE"):
        if not re.fullmatch(r"[0-9]{4,12}", number):
            return None, None, f"El número de documento {whose} debe tener de 4 a 12 dígitos."
    elif not re.fullmatch(r"[A-Z0-9]{4,20}", number):
        return None, None, f"El número de documento {whose} debe tener de 4 a 20 letras o números."
    return doc_type, number, None


def document_owner(users, doc_type, number, role=None):
    """Cuenta con ese documento (de ese rol, si se indica). Un adulto mayor que se registró a sí mismo comparte su
    documento con su cuenta de cliente, así que para buscar al adulto mayor hay que pedir el rol «usuario»."""
    return next((u for u in users if u.get("tipo_documento") == doc_type and u.get("documento") == number
                 and (role is None or u["rol"] == role)), None)


def validate_name(name):
    if not name.strip():
        return "Escriba el nombre completo."
    if ";" in name or "\n" in name or "\r" in name:
        return "El nombre no puede contener «;» ni saltos de línea."
    return None


def elder_profile(data, users):
    """Valida la ficha de un adulto mayor. El cliente asociado debe existir previamente. Devuelve (campos, error)."""
    address = clean(data.get("address"), 120)
    phone = clean(data.get("phone"), 20)
    mobile = clean(data.get("mobile"), 20)
    email = clean(data.get("email"), 80)
    blood = data.get("bloodType")
    client = find_user(users, str(data.get("client") or "").strip())
    if not address:
        return None, "Escriba la dirección."
    if not PHONE_RE.match(phone):
        return None, "Escriba un teléfono válido (7 a 20 dígitos)."
    if not PHONE_RE.match(mobile):
        return None, "Escriba un celular válido (7 a 20 dígitos)."
    if email and not EMAIL_RE.match(email):
        return None, "El correo electrónico no es válido."
    if blood not in BLOOD_TYPES:
        return None, "Seleccione el tipo de sangre."
    if not client or client["rol"] != "cliente":
        return None, "Seleccione un cliente asociado ya registrado."
    return {"direccion": address, "telefono": phone, "celular": mobile, "email": email,
            "tipo_sangre": blood, "cliente": client["usuario"]}, None


def collaborator_profile(data):
    """Valida la ficha del colaborador y sus PDF. Devuelve (campos, {clase: adjunto}, error)."""
    education = str(data.get("education") or "")
    if education not in EDUCATION:
        return None, None, "Seleccione su grado de escolaridad."
    fields = {"escolaridad": education, "pase_conduccion": "", "pase_vehiculo": "", "pase_categorias": "",
              "seguridad_social": ""}
    fields.update({column: "" for _, column, _, _ in ATTACHMENT_KINDS.values()})
    kinds = ["documento"]  # adjuntos obligatorios según las respuestas
    license_ = data.get("license")
    if license_ not in ("si", "no"):
        return None, None, "Indique si tiene pase de conducción."
    fields["pase_conduccion"] = license_
    if license_ == "si":
        vehicle = data.get("licenseVehicle")
        if vehicle not in VEHICLES:
            return None, None, "Indique si su pase es para carro, moto o ambos."
        categories = data.get("licenseCategories") or []
        allowed = [c for v in VEHICLES[vehicle] for c in LICENSE_CATEGORIES[v]]
        chosen = [c for c in allowed if c in categories]  # en orden y sin repetidos
        for v in VEHICLES[vehicle]:
            if not any(c in LICENSE_CATEGORIES[v] for c in chosen):
                return None, None, f"Seleccione la categoría de su pase para {v}."
        fields.update(pase_vehiculo=vehicle, pase_categorias=",".join(chosen))
        kinds.append("pase")
    social = data.get("socialSecurity")
    if social not in ("si", "no"):
        return None, None, "Indique si está afiliado a seguridad social como independiente."
    fields["seguridad_social"] = social
    if social == "si":  # afiliado como independiente: salud, pensión y ARL
        kinds += ["salud", "pension", "arl"]
    return attach_files(data, fields, kinds)


def caregiver_profile(data):
    """Ficha del cuidador que se registra: escolaridad, títulos (opcionales, uno o varios), RUT, certificados de
    salud, pensión y ARL como independiente y certificado del RETHUS. Devuelve (campos, {clase: adjunto}, error)."""
    education = str(data.get("education") or "")
    if education not in EDUCATION:
        return None, None, "Seleccione su nivel de escolaridad."
    fields = {"escolaridad": education, "seguridad_social": "si"}
    fields.update({column: "" for _, column, _, _ in ATTACHMENT_KINDS.values()})
    titles = data.get("titlesFiles") or []
    if not isinstance(titles, list):
        return None, None, "Los títulos adjuntos no son válidos."
    if len(titles) > MAX_TITLES:
        return None, None, f"Puede adjuntar como máximo {MAX_TITLES} títulos."
    title_files = {}
    for i, value in enumerate(titles, 1):
        title, error = decode_pdf(value, "titulos")
        if error:
            return None, None, f"Título {i}: {error}"
        title_files[f"titulos-{i}"] = {**title, "clase": f"titulos-{i}"}
    fields, files, error = attach_files(data, fields, ["rut", "salud", "pension", "arl", "rethus"])
    if error:
        return None, None, error
    fields["adjunto_titulos"] = "|".join(t["nombre_archivo"] for t in title_files.values())
    return fields, {**title_files, **files}, None


def attach_files(data, fields, kinds):
    """Valida los PDF enviados de esas clases y anota su nombre en `fields`. Al registrarse ninguno es obligatorio:
    los que falten se suben después desde documentos.html (la cuenta queda en verificación)."""
    files = {}
    for kind in kinds:
        key, column, _, _ = ATTACHMENT_KINDS[kind]
        if not data.get(key):
            continue
        files[kind], error = decode_pdf(data.get(key), kind)
        if error:
            return None, None, error
        fields[column] = files[kind]["nombre_archivo"]
    return fields, files, None


def decode_pdf(value, kind):
    """{name, data (base64)} → fila de ATTACHMENTS sin usuario. Solo PDF, con el tamaño máximo de su clase."""
    import binascii
    _, _, max_kb, what = ATTACHMENT_KINDS[kind]
    if not isinstance(value, dict) or not value.get("data"):
        return None, f"Adjunte {what} en PDF."
    try:
        raw = base64.b64decode(str(value["data"]), validate=True)
    except (binascii.Error, ValueError):
        return None, f"El archivo con {what} no es válido."
    if not raw.startswith(b"%PDF"):
        return None, f"El archivo con {what} debe ser un PDF."
    if len(raw) > max_kb * 1024:
        return None, f"El PDF con {what} no puede pesar más de {max_kb} KB."
    stem = re.sub(r"[^\w\-. ]", "", Path(str(value.get("name") or "")).stem, flags=re.UNICODE).strip()[:60]
    return {"clase": kind, "nombre_archivo": f"{stem or kind}.pdf", "fecha": now(),
            "contenido": base64.b64encode(raw).decode("ascii")}, None


def public_caregiver(c):
    return {"id": c["id"], "name": c["nombre"], "zone": c["zona"], "title": c["titulo"],
            "experience": int(c["experiencia"] or 0), "skills": [s for s in c["habilidades"].split(",") if s],
            "availability": parse_availability(c["disponibilidad"]) or {}}


def full_caregiver(c):
    return {**public_caregiver(c), "document": c["documento"], "birthdate": c["fecha_nacimiento"],
            "phone": c["telefono"], "email": c["email"], "address": c["direccion"],
            "username": c["usuario"], "registeredAt": c["fecha_registro"]}


def public_call(s):
    return {"id": s["id"], "date": s["fecha"], "username": s["usuario"], "name": s["nombre"], "reason": s["motivo"],
            "lat": s["lat"], "lng": s["lng"], "status": s["estado"], "attendedBy": s["atendido_por"],
            "attendedAt": s["fecha_atencion"], "note": s["nota"]}


def validate_account(username, password, name):
    if not USERNAME_RE.match(username or ""):
        return "El usuario debe tener de 3 a 30 caracteres: letras, números, punto, guion o guion bajo."
    if not password or len(password) < 4:
        return "La contraseña debe tener al menos 4 caracteres."
    for value in (password, name):
        if ";" in value or "\n" in value or "\r" in value:
            return "La contraseña y el nombre no pueden contener «;» ni saltos de línea."
    if not name.strip():
        return "Escriba el nombre."
    return None


def new_account(users, data, role, status, registered_by=""):
    """Valida y añade una cuenta a la lista. Devuelve (cuenta, error)."""
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    name = str(data.get("name", "")).strip()
    error = validate_account(username, password, name)
    if error:
        return None, error
    if find_user(users, username):
        return None, "Ese usuario ya existe."
    user = {field: "" for field in USERS.fields}  # incluye los campos de la ficha, vacíos
    user.update({"usuario": username, "contraseña": hash_password(password), "nombre": name, "rol": role, "estado": status,
                 "registrado_por": registered_by, "fecha_registro": now()})
    users.append(user)
    return user, None


def sign_up(data, role, registered_by=""):
    """Alta de un cliente (con su adulto mayor, pendiente de alta), de un familiar responsable (que pide unirse a un
    adulto mayor ya registrado), de un cuidador o de un colaborador. La usan el registro público y el administrador
    (registered_by). Devuelve (cuenta, error, adulto mayor al que se unió el familiar o None, invitación o None).
    La invitación es la del familiar responsable que indicó el adulto mayor al registrarse: {"row": fila de
    invitations o del familiar que ya tenía cuenta, "token": enlace del correo (None si ya tenía cuenta)}."""
    # Todos los roles del registro: dirección, celular y correo obligatorios.
    extra = {"direccion": clean(data.get("address"), 120), "celular": clean(data.get("mobile"), 20),
             "email": clean(data.get("email"), 80)}
    if not extra["direccion"]:
        return None, "Escriba su dirección.", None, None
    if not PHONE_RE.match(extra["celular"]):
        return None, "Escriba un número de celular válido (7 a 20 dígitos).", None, None
    if not EMAIL_RE.match(extra["email"]):
        return None, "Escriba un correo electrónico válido.", None, None
    elder = files = joined = invite = invited = None
    if role in DOCUMENT_ROLES:
        whose = {"cliente": "del cliente", "familiar": "del familiar responsable"}.get(role, "del colaborador")
        doc_type, doc, error = validate_document(data.get("docType"), data.get("document"), whose)
        if error:
            return None, error, None, None
        extra.update({"tipo_documento": doc_type, "documento": doc})
    if role in ATTACHMENT_ROLES:
        profile, files, error = (collaborator_profile if role == "colaborador" else caregiver_profile)(data)
        if error:
            return None, error, None, None
        extra.update(profile)
    token = None if registered_by else str(data.get("invitation") or "").strip() or None
    if role == "familiar" and not (registered_by and data.get("joinElder")) and not token:
        # El familiar indica el documento del adulto mayor al que quiere unirse (el administrador, su usuario).
        j_type, j_doc, error = validate_document(data.get("elderDocType"), data.get("elderDocument"), "del adulto mayor")
        if error:
            return None, error, None, None
    if role == "cliente":
        # Datos del adulto mayor que registra el cliente.
        if data.get("selfElder"):
            # El adulto mayor se registra a sí mismo: adjunta el comprobante de pago (PDF, máx. 300 KB).
            payment, error = decode_pdf(data.get("paymentFile"), "pago")
            if error:
                return None, error, None, None
            files = {"pago": payment}
            extra["adjunto_pago"] = payment["nombre_archivo"]
            # El cliente es también el adulto mayor: su ficha usa sus propios datos.
            data = {**data, "elderName": data.get("name"), "elderDocType": doc_type, "elderDocument": doc,
                    "elderAddress": extra["direccion"], "elderMobile": extra["celular"], "elderEmail": extra["email"]}
            # Familiar responsable al que invita (opcional): recibirá un correo para crear su cuenta.
            invite, error = family_invite(data, (doc_type, doc))
            if error:
                return None, error, None, None
        elder_name = str(data.get("elderName") or "").strip()
        error = validate_name(elder_name) and "Escriba el nombre completo del usuario (adulto mayor)."
        if error:
            return None, error, None, None
        e_type, e_doc, error = validate_document(data.get("elderDocType"), data.get("elderDocument"), "del usuario")
        if error:
            return None, error, None, None
        if (e_type, e_doc) == (doc_type, doc) and not data.get("selfElder"):
            return None, "El documento del usuario no puede ser el mismo que el del cliente.", None, None
        elder = {"nombre": elder_name[:80], "tipo_documento": e_type, "documento": e_doc,
                 "direccion": clean(data.get("elderAddress"), 120), "celular": clean(data.get("elderMobile"), 20),
                 "email": clean(data.get("elderEmail"), 80), "tipo_sangre": str(data.get("elderBloodType") or "")}
        if not elder["direccion"]:
            return None, "Escriba la dirección del usuario (adulto mayor).", None, None
        if not PHONE_RE.match(elder["celular"]):
            return None, "Escriba un celular válido para el usuario (7 a 20 dígitos).", None, None
        # Cuestionario de salud: enfermedades (o «Ninguna») y movilidad. Obligatorio en el registro público; el
        # administrador puede dejarlo para después.
        diseases = data.get("diseases")
        diseases = [clean(d, 80).replace(",", " ") for d in diseases] if isinstance(diseases, list) else []
        diseases = [d for d in diseases if d][:12]
        mobility = str(data.get("mobility") or "")
        if not registered_by and not diseases:
            return None, "Indique qué enfermedades tiene el adulto mayor (o «Ninguna»).", None, None
        if (mobility or not registered_by) and mobility not in MOBILITY:
            return None, "Indique si la movilidad del adulto mayor es limitada.", None, None
        elder.update(enfermedades=",".join(diseases)[:255], movilidad=mobility)
        if elder["tipo_sangre"] not in BLOOD_TYPES:
            return None, "Seleccione el tipo de sangre del usuario.", None, None
        if elder["email"] and not EMAIL_RE.match(elder["email"]):
            return None, "El correo electrónico del usuario no es válido.", None, None
    with lock:
        users = read_users()
        error = None
        if role in DOCUMENT_ROLES and document_owner(users, extra["tipo_documento"], extra["documento"]):
            error = "Ya hay una cuenta registrada con su documento de identidad."
        elif role == "familiar" and token:
            # Viene del enlace del correo que le envió el adulto mayor al registrarse.
            invited = find_invite(token)
            joined = invited and find_user(users, invited["adulto"])
            if not joined or joined["rol"] != "usuario":
                joined = None
                error = ("Esta invitación ya se usó o caducó. Regístrese como familiar responsable con el documento "
                         "del adulto mayor.")
        elif role == "familiar":
            joined = (find_user(users, str(data.get("joinElder"))) if registered_by and data.get("joinElder")
                      else document_owner(users, j_type, j_doc, "usuario"))
            if not joined or joined["rol"] != "usuario":
                error = ("No encontramos a ningún adulto mayor registrado con ese documento. Pídale a su cliente "
                         "(quien contrata SilverAid) que lo registre primero.")
        elif role == "cliente":
            if document_owner(users, elder["tipo_documento"], elder["documento"]):
                error = ("Ese adulto mayor ya está registrado en SilverAid. Si es su familiar, regístrese como "
                         "«Familiar responsable».")
            else:
                # El adulto mayor entra con su número de documento; la contraseña se la asigna el administrador
                # (si es el mismo cliente, usa la misma contraseña de su cuenta).
                own = str(data.get("username", "")).strip().lower()
                names = (elder["documento"].lower(), (elder["tipo_documento"] + elder["documento"]).lower())
                elder["usuario"] = next((n for n in names if n != own and not find_user(users, n)), None)
                if own in names:
                    error = ("Como adulto mayor entrará con su número de documento: elija otro nombre de usuario."
                             if data.get("selfElder") else
                             "Elija un nombre de usuario distinto al documento del adulto mayor.")
                elif not elder["usuario"]:
                    error = "Ese adulto mayor ya está registrado en SilverAid."
                elif invite:
                    member = document_owner(users, invite["tipo_documento"], invite["documento"])
                    if member and member["rol"] != "familiar":
                        error = ("Ya hay una cuenta de SilverAid con el documento de su familiar responsable. Revise "
                                 "el número o elija «Ahora no» e invítele más adelante.")
                    elif member:  # ya es familiar responsable de otra persona: se une directamente
                        invite.update(estado="usada", familiar=member["usuario"])
        user = None
        if not error:
            # Cuidador y colaborador quedan en verificación hasta que el administrador revise sus documentos.
            user, error = new_account(users, data, role, "verificacion" if role in ATTACHMENT_ROLES else "activo",
                                      registered_by)
        if user:
            user.update(extra)
            if elder:
                row = {field: "" for field in USERS.fields}
                row.update(elder, rol="usuario", estado="pendiente", registrado_por=user["usuario"],
                           fecha_registro=now(), cliente=user["usuario"])
                if data.get("selfElder"):  # el adulto mayor entra con la misma contraseña de su cuenta de cliente
                    row["contraseña"] = user["contraseña"]
                users.append(row)
            # Primero la cuenta: la familia y los adjuntos se refieren a ella (en MongoDB, por su ObjectId).
            USERS.write(users)
            if joined:
                # Solicitud para unirse a la familia (activa si lo registra el administrador o si viene de la
                # invitación del propio adulto mayor).
                links = FAMILY.read()
                if invited:
                    set_link(links, joined["usuario"], user["usuario"], "activo", joined["usuario"],
                             invited["parentesco"])
                else:
                    set_link(links, joined["usuario"], user["usuario"], "activo" if registered_by else "pendiente",
                             registered_by or user["usuario"], str(data.get("relation") or ""))
                FAMILY.write(links)
                if invited:
                    rows = INVITES.read()
                    for r in rows:
                        if r["id"] == invited["id"]:
                            r.update(estado="usada", familiar=user["usuario"])
                    INVITES.write(rows)
            if invite:
                invite["adulto"] = row["usuario"]
                if invite["familiar"]:  # ya tenía cuenta de familiar: unido al momento, sin enlace
                    links = FAMILY.read()
                    set_link(links, row["usuario"], invite["familiar"], "activo", row["usuario"], invite["parentesco"])
                    FAMILY.write(links)
                else:
                    invite_token = secrets.token_urlsafe(24)
                    invite["id"] = invite_id(invite_token)
                    INVITES.write(INVITES.read() + [invite])
            if files:
                key = user["usuario"].lower()
                ATTACHMENTS.write([{**f, "id": f"{key}:{kind}", "usuario": user["usuario"]} for kind, f in files.items()],
                                  owner=key)
    if error:
        return None, error, None, None
    sent = invite and {"row": invite, "token": None if invite["familiar"] else invite_token, "elder": elder["nombre"]}
    return user, None, joined, sent


def read_state(username):
    """{state, updatedAt} guardado para el usuario; state es None si nunca sincronizó."""
    key = username.lower()
    with lock:
        row = next(iter(STATES.read(owner=key)), None)
    if not row:
        return {"state": None, "updatedAt": 0}
    return {"state": json.loads(base64.b64decode(row["contenido"]).decode("utf-8")), "updatedAt": int(row["actualizado"] or 0)}


def write_state(username, data):
    """Guarda el estado si es más reciente que el del servidor (gana el último cambio).
    Devuelve (estado vigente, error): el dispositivo se pone al día con lo que responda el servidor."""
    state, stamp = data.get("state"), data.get("updatedAt")
    if not isinstance(state, dict) or not isinstance(stamp, int) or stamp <= 0:
        return None, "Datos no válidos."
    key = username.lower()
    with lock:
        row = next(iter(STATES.read(owner=key)), None)
        if not row or stamp > int(row["actualizado"] or 0):
            content = base64.b64encode(json.dumps(state, ensure_ascii=False).encode("utf-8")).decode("ascii")
            if len(content) > MAX_STATE_BYTES:
                return None, "Los datos son demasiado grandes."
            STATES.write([{"usuario": key, "actualizado": str(stamp), "contenido": content}], owner=key)
            return {"state": state, "updatedAt": stamp, "saved": True}, None
    return {**read_state(username), "saved": False}, None


def drop_sessions(username):
    sessions.drop_user(username)


# ---------------------------------------------------------------------- HTTP
class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
        ".html": "text/html; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".png": "image/png",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    # --- utilidades
    def clean_path(self):
        path = posixpath.normpath(unquote(urlsplit(self.path).path))
        return "/" if path in (".", "/") else path

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def fail(self, status, message):
        self.send_json(status, {"error": message})

    def base_url(self):
        """Dirección pública para los enlaces de los correos: PUBLIC_URL o la de la petición (detrás de un proxy
        inverso, sus cabeceras X-Forwarded-*)."""
        if PUBLIC_URL:
            return PUBLIC_URL
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or f"localhost:{PORT}"
        proto = self.headers.get("X-Forwarded-Proto") or "http"
        return f"{proto.split(',')[0].strip()}://{host.split(',')[0].strip()}"

    def read_json(self, limit=20_000):
        length = int(self.headers.get("Content-Length") or 0)
        if length > limit:
            return None
        try:
            data = json.loads(self.rfile.read(length) or b"{}")
            return data if isinstance(data, dict) else None
        except (ValueError, UnicodeDecodeError):
            return None

    def token(self):
        auth = self.headers.get("Authorization", "")
        return auth[7:] if auth.startswith("Bearer ") else ""

    def auth(self, role=None, verifying=False):
        """Usuario activo de la sesión (con verifying=True vale también una cuenta en verificación).
        Si no hay sesión o no tiene el rol, responde el error y devuelve None."""
        key = sessions.get(self.token())
        user = None
        if key:
            with lock:
                user = find_user(read_users(), key)
        if not user or user["estado"] not in (("activo", "verificacion") if verifying else ("activo",)):
            self.fail(HTTPStatus.UNAUTHORIZED, "Sesión no válida.")
            return None
        if role and user["rol"] != role:
            self.fail(HTTPStatus.FORBIDDEN, "No tiene permiso para hacer esto.")
            return None
        return user

    # Validación por contenido (ETag) y no por fecha: con la fecha, un clon nuevo del repositorio puede tener
    # archivos "más antiguos" que la copia del navegador, que recibiría 304 y seguiría con la versión vieja.
    _etags = {}

    def send_head(self):
        path = self.translate_path(self.path)
        if os.path.isdir(path):
            path = os.path.join(path, "index.html")
        if os.path.isfile(path):
            st = os.stat(path)
            key = (path, st.st_mtime_ns, st.st_size)
            etag = Handler._etags.get(key)
            if etag is None:
                etag = '"%s"' % hashlib.sha1(Path(path).read_bytes()).hexdigest()[:20]
                Handler._etags[key] = etag
            self._etag = etag
            if self.headers.get("If-None-Match") == etag:
                self.send_response(HTTPStatus.NOT_MODIFIED)
                self.end_headers()
                return None
            del self.headers["If-Modified-Since"]  # nunca 304 por fecha
        return super().send_head()

    def end_headers(self):
        if getattr(self, "_etag", None):
            self.send_header("ETag", self._etag)
            self._etag = None
        # Páginas, estilos y scripts: el navegador debe comprobar si cambiaron (si no, responde 304),
        # para que nunca muestre una versión antigua después de actualizar SilverAid.
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    # --- archivos estáticos
    def send_service_worker(self):
        """sw.js con BUILD = hora de arranque: cada arranque del servidor renueva las cachés del navegador."""
        body = (ROOT / "sw.js").read_text(encoding="utf-8")
        body = body.replace("const BUILD = 'dev';", f"const BUILD = '{BUILD}';", 1).encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/javascript; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def is_public(self, path):
        return path in PUBLIC_FILES or path.startswith(PUBLIC_DIRS)

    def do_HEAD(self):
        if not self.is_public(self.clean_path()):
            return self.send_error(HTTPStatus.NOT_FOUND)
        super().do_HEAD()

    # --- GET
    def do_GET(self):
        path = self.clean_path()
        if not path.startswith("/api/"):
            if not self.is_public(path):
                return self.send_error(HTTPStatus.NOT_FOUND)
            if path == "/sw.js":
                return self.send_service_worker()
            return super().do_GET()

        m = re.fullmatch(r"/api/invitations/([^/]+)", path)
        if m:
            with lock:
                invite = find_invite(m.group(1))
                elder = invite and find_user(read_users(), invite["adulto"])
            if not invite or not elder:
                return self.fail(HTTPStatus.NOT_FOUND, "Esta invitación ya se usó o caducó.")
            return self.send_json(HTTPStatus.OK, {
                "name": invite["nombre"], "relation": invite["parentesco"], "docType": invite["tipo_documento"],
                "document": invite["documento"], "mobile": invite["celular"], "email": invite["email"],
                "elderName": elder["nombre"]})

        if path == "/api/me":
            user = self.auth(verifying=True)
            if user:
                self.send_json(HTTPStatus.OK, {"user": public_user(user)})

        elif path == "/api/me/state":
            user = self.auth()
            if user:
                self.send_json(HTTPStatus.OK, read_state(user["usuario"]))

        elif path == "/api/caregivers":
            if self.auth():
                with lock:
                    rows = CAREGIVERS.read()
                self.send_json(HTTPStatus.OK, {"caregivers": [public_caregiver(c) for c in rows]})

        elif path == "/api/elders":
            # Cliente: sus adultos mayores, cada uno con sus familiares responsables (y las solicitudes por aprobar).
            # Familiar: los adultos mayores a los que está unido y sus solicitudes enviadas.
            user = self.auth()
            if not user:
                return
            if user["rol"] not in ("cliente", "familiar"):
                return self.fail(HTTPStatus.FORBIDDEN, "No tiene permiso para hacer esto.")
            key = user["usuario"].lower()
            with lock:
                users, links = read_users(), FAMILY.read()
            elders, requests = [], []
            if user["rol"] == "cliente":
                elders = [{**public_user(u), "family": elder_family(users, links, u)}
                          for u in users if u["rol"] == "usuario" and u["cliente"].lower() == key]
            else:
                mine = {r["adulto"].lower(): r for r in links if r["familiar"].lower() == key}
                for u in users:
                    link = mine.get(u["usuario"].lower())
                    if u["rol"] != "usuario" or not link:
                        continue
                    if link["estado"] != "activo":
                        requests.append({"elder": u["nombre"], "date": link["fecha"]})
                        continue
                    client = find_user(users, u["cliente"])
                    elders.append({**public_user(u), "relation": link["parentesco"],
                                   "clientName": client["nombre"] if client else "",
                                   "family": elder_family(users, links, u, active_only=True)})
            self.send_json(HTTPStatus.OK, {"elders": elders, "requests": requests})

        elif path == "/api/me/family":
            # Contactos de emergencia del adulto mayor: su cliente y sus familiares responsables activos.
            user = self.auth("usuario")
            if user:
                with lock:
                    contacts = emergency_contacts(read_users(), FAMILY.read(), user)
                self.send_json(HTTPStatus.OK, {"family": contacts})

        elif path == "/api/admin/users":
            if self.auth("admin"):
                with lock:
                    users, links = read_users(), FAMILY.read()
                family = {u["usuario"]: elder_family(users, links, u) for u in users if u["rol"] == "usuario"}
                self.send_json(HTTPStatus.OK, {"users": [public_user(u) for u in users], "family": family})

        elif path == "/api/admin/services":
            if self.auth("admin"):
                with lock:
                    rows = SERVICES.read()
                self.send_json(HTTPStatus.OK, {"services": [public_service(s) for s in rows]})

        elif path == "/api/admin/caregivers":
            if self.auth("admin"):
                with lock:
                    rows = CAREGIVERS.read()
                self.send_json(HTTPStatus.OK, {"caregivers": [full_caregiver(c) for c in rows]})

        elif m := re.fullmatch(r"/api/admin/users/([^/]+)/attachments/([a-z]+(?:-[0-9]+)?)", path):
            if self.auth("admin"):
                key = f"{m.group(1).lower()}:{m.group(2)}"
                with lock:
                    doc = next((a for a in ATTACHMENTS.read(owner=m.group(1)) if a["id"] == key), None)
                if not doc:
                    return self.fail(HTTPStatus.NOT_FOUND, "Esa persona no adjuntó ese archivo.")
                self.send_json(HTTPStatus.OK, {"name": doc["nombre_archivo"], "type": "application/pdf",
                                               "date": doc["fecha"], "data": doc["contenido"]})

        elif path == "/api/admin/sos":
            if self.auth("admin"):
                with lock:
                    rows, users, links = SOS.read(), read_users(), FAMILY.read()
                calls = []
                for s in reversed(rows):  # con el cliente y los familiares a quienes avisar
                    elder = find_user(users, s["usuario"])
                    calls.append({**public_call(s), "family": emergency_contacts(users, links, elder) if elder else []})
                self.send_json(HTTPStatus.OK, {"calls": calls})

        else:
            self.fail(HTTPStatus.NOT_FOUND, "Ruta no encontrada.")

    # --- POST
    def do_POST(self):
        path = self.clean_path()
        # El registro de colaboradores y cuidadores trae sus PDF (cuidador: hasta 5 + 5 × 300 KB, en base64).
        data = self.read_json(4_500_000 if path == "/api/register" else 600_000 if path == "/api/me/documents" else 20_000)
        if data is None:
            return self.fail(HTTPStatus.BAD_REQUEST, "Petición no válida o demasiado grande.")

        if path == "/api/login":
            return self.login(data)

        if path == "/api/me/documents":
            return self.upload_document(data)

        if path == "/api/logout":
            sessions.remove(self.token())
            return self.send_json(HTTPStatus.OK, {"ok": True})

        if path == "/api/register":
            role = data.get("role")
            if role not in SELF_SIGNUP_ROLES:
                return self.fail(HTTPStatus.BAD_REQUEST,
                                 "Elija «Adulto mayor», «Cliente», «Familiar responsable», «Cuidador/a» o «Colaborador/a».")
            user, error, joined, invite = sign_up(data, role)
            if error:
                return self.fail(HTTPStatus.BAD_REQUEST, error)
            out = {"user": public_user(user), "joinRequested": bool(joined and not data.get("invitation")),
                   "joined": bool(joined and data.get("invitation"))}
            if invite:
                send_family_invite(invite["row"], invite["elder"], self.base_url(), invite["token"])
                out["familyInvite"] = {"name": invite["row"]["nombre"], "email": invite["row"]["email"],
                                       "linked": not invite["token"]}
            return self.send_json(HTTPStatus.CREATED, out)

        if path == "/api/elders":
            # Un cliente (familiar) registra a su adulto mayor; queda pendiente de alta.
            client = self.auth("cliente")
            if not client:
                return
            with lock:
                users = read_users()
                user, error = new_account(users, data, "usuario", "pendiente", client["usuario"])
                if user:
                    user["cliente"] = client["usuario"]  # el cliente que lo registra
                    USERS.write(users)
            if error:
                return self.fail(HTTPStatus.BAD_REQUEST, error)
            return self.send_json(HTTPStatus.CREATED, {"user": public_user(user)})

        m = re.fullmatch(r"/api/admin/users/([^/]+)/holder", path)
        if m:
            # El administrador cambia el cliente del adulto mayor.
            admin = self.auth("admin")
            if not admin:
                return
            with lock:
                users, links = read_users(), FAMILY.read()
                elder = find_user(users, m.group(1))
                client = find_user(users, str(data.get("client") or ""))
                if not elder or elder["rol"] != "usuario":
                    return self.fail(HTTPStatus.NOT_FOUND, "El adulto mayor no existe.")
                if not client or client["rol"] != "cliente":
                    return self.fail(HTTPStatus.BAD_REQUEST, "Seleccione un cliente registrado.")
                elder["cliente"] = client["usuario"]
                USERS.write(users)
                family = elder_family(users, links, elder)
            return self.send_json(HTTPStatus.OK, {"family": family})

        m = re.fullmatch(r"/api/(admin/users|elders)/([^/]+)/family(?:/([^/]+)/approve)?", path)
        if m:
            actor = self.auth("admin" if m.group(1) == "admin/users" else "cliente")
            if actor:
                self.change_family(actor, m.group(2), "approve" if m.group(3) else "add", m.group(3), data)
            return

        if path == "/api/sos":
            user = self.auth()
            if not user:
                return
            call = {"id": datetime.now().strftime("S%Y%m%d%H%M%S") + secrets.token_hex(2), "fecha": now(),
                    "usuario": user["usuario"], "nombre": user["nombre"],
                    "motivo": clean(data.get("reason") or "botón de emergencia", 120),
                    "lat": self.coord(data.get("lat")), "lng": self.coord(data.get("lng")),
                    "estado": "pendiente", "atendido_por": "", "fecha_atencion": "", "nota": ""}
            with lock:
                rows = SOS.read()
                rows.append(call)
                SOS.write(rows)
            return self.send_json(HTTPStatus.CREATED, {"call": public_call(call)})

        # ---- administración
        if path == "/api/admin/users":
            # El administrador crea un usuario (adulto mayor) con su ficha y su cliente asociado.
            if not self.auth("admin"):
                return
            with lock:
                users = read_users()
                profile, error = elder_profile(data, users)
                user = None
                if not error:
                    user, error = new_account(users, data, "usuario", "activo")
                if user:
                    user.update(profile)
                    USERS.write(users)
            if error:
                return self.fail(HTTPStatus.BAD_REQUEST, error)
            return self.send_json(HTTPStatus.CREATED, {"user": public_user(user)})

        if path == "/api/admin/clients":
            # El administrador crea un cliente con los mismos datos que el registro público.
            admin = self.auth("admin")
            if not admin:
                return
            user, error, _, _ = sign_up({**data, "joinElder": ""}, "cliente", admin["usuario"])
            if error:
                return self.fail(HTTPStatus.BAD_REQUEST, error)
            return self.send_json(HTTPStatus.CREATED, {"user": public_user(user)})

        if path == "/api/admin/family-members":
            # El administrador crea un familiar responsable unido (activo) a un adulto mayor ya registrado.
            admin = self.auth("admin")
            if not admin:
                return
            if not data.get("joinElder"):
                return self.fail(HTTPStatus.BAD_REQUEST, "Elija el adulto mayor.")
            user, error, joined, _ = sign_up(data, "familiar", admin["usuario"])
            if error:
                return self.fail(HTTPStatus.BAD_REQUEST, error)
            return self.send_json(HTTPStatus.CREATED, {"user": public_user(user), "joined": joined["nombre"]})

        m = re.fullmatch(r"/api/admin/users/([^/]+)/catalog", path)
        if m:
            # Se ha enviado el catálogo por WhatsApp o correo (desde el navegador del admin): se anota.
            if not self.auth("admin"):
                return
            channel = {"whatsapp": "WhatsApp", "email": "correo"}.get(data.get("channel"))
            if not channel:
                return self.fail(HTTPStatus.BAD_REQUEST, "Canal no válido.")
            with lock:
                users = read_users()
                user = find_user(users, m.group(1))
                if not user or user["rol"] != "cliente":
                    return self.fail(HTTPStatus.NOT_FOUND, "El cliente no existe.")
                user["catalogo_enviado"] = f"{now()} · {channel}"
                USERS.write(users)
            return self.send_json(HTTPStatus.OK, {"user": public_user(user)})

        if path == "/api/admin/services":
            if not self.auth("admin"):
                return
            return self.save_service(data)

        m = re.fullmatch(r"/api/admin/users/([^/]+)/status", path)
        if m:
            admin = self.auth("admin")
            if not admin:
                return
            status = data.get("status")
            if status not in ("activo", "inactivo"):
                return self.fail(HTTPStatus.BAD_REQUEST, "Estado no válido.")
            if m.group(1).lower() == admin["usuario"].lower():
                return self.fail(HTTPStatus.BAD_REQUEST, "No puede cambiar el estado de su propia cuenta.")
            with lock:
                users = read_users()
                user = find_user(users, m.group(1))
                if not user:
                    return self.fail(HTTPStatus.NOT_FOUND, "El usuario no existe.")
                missing = missing_kinds(user) if status == "activo" else []
                if missing:
                    return self.fail(HTTPStatus.BAD_REQUEST,
                                     f"No se puede activar a {user['nombre']}: faltan documentos ("
                                     + ", ".join(KIND_LABELS[k] for k in missing) + ").")
                if status == "activo" and not user["contraseña"]:
                    return self.fail(HTTPStatus.BAD_REQUEST,
                                     f"{user['nombre']} todavía no tiene contraseña. Pulse «Editar» en Usuarios, "
                                     "asígnele una y complete su ficha antes de darle de alta.")
                user["estado"] = status
                USERS.write(users)
            if status != "activo":
                drop_sessions(user["usuario"])
            return self.send_json(HTTPStatus.OK, {"user": public_user(user)})

        if path == "/api/admin/caregivers":
            if not self.auth("admin"):
                return
            return self.save_caregiver(data)

        m = re.fullmatch(r"/api/admin/sos/([^/]+)/attend", path)
        if m:
            admin = self.auth("admin")
            if not admin:
                return
            with lock:
                rows = SOS.read()
                call = next((s for s in rows if s["id"] == m.group(1)), None)
                if not call:
                    return self.fail(HTTPStatus.NOT_FOUND, "La llamada no existe.")
                call.update(estado="atendida", atendido_por=admin["usuario"], fecha_atencion=now(),
                            nota=clean(data.get("note"), 300))
                SOS.write(rows)
            return self.send_json(HTTPStatus.OK, {"call": public_call(call)})

        self.fail(HTTPStatus.NOT_FOUND, "Ruta no encontrada.")

    # --- PUT (editar)
    def do_PUT(self):
        path = self.clean_path()
        data = self.read_json(MAX_STATE_BYTES + 1000 if path == "/api/me/state" else 20_000)
        if data is None:
            return self.fail(HTTPStatus.BAD_REQUEST, "Petición no válida o demasiado grande.")
        if path == "/api/me/state":
            user = self.auth()
            if user:
                result, error = write_state(user["usuario"], data)
                self.send_json(HTTPStatus.BAD_REQUEST if error else HTTPStatus.OK, {"error": error} if error else result)
            return
        m = re.fullmatch(r"/api/admin/caregivers/([^/]+)", path)
        if m:
            if not self.auth("admin"):
                return
            return self.save_caregiver(data, m.group(1))

        m = re.fullmatch(r"/api/admin/services/([^/]+)", path)
        if m:
            if not self.auth("admin"):
                return
            return self.save_service(data, m.group(1))

        m = re.fullmatch(r"/api/admin/users/([^/]+)", path)
        if m:
            # Editar un usuario: nombre, ficha (si es adulto mayor) y, opcionalmente, la contraseña.
            if not self.auth("admin"):
                return
            name = str(data.get("name", "")).strip()
            error = validate_name(name)
            if error:
                return self.fail(HTTPStatus.BAD_REQUEST, error)
            new_password = str(data.get("newPassword") or "")
            if new_password and (len(new_password) < 4 or ";" in new_password or "\n" in new_password):
                return self.fail(HTTPStatus.BAD_REQUEST, "La nueva contraseña debe tener al menos 4 caracteres y no contener «;».")
            with lock:
                users = read_users()
                user = find_user(users, m.group(1))
                if not user:
                    return self.fail(HTTPStatus.NOT_FOUND, "El usuario no existe.")
                if user["rol"] == "usuario":
                    profile, error = elder_profile(data, users)
                    if error:
                        return self.fail(HTTPStatus.BAD_REQUEST, error)
                    user.update(profile)
                user["nombre"] = name
                if new_password:
                    user["contraseña"] = hash_password(new_password)
                USERS.write(users)
            return self.send_json(HTTPStatus.OK, {"user": public_user(user)})

        self.fail(HTTPStatus.NOT_FOUND, "Ruta no encontrada.")

    # --- DELETE
    def do_DELETE(self):
        path = self.clean_path()
        m = re.fullmatch(r"/api/me/documents/titulos-([0-9]+)", path)
        if m:
            return self.delete_title(int(m.group(1)))
        m = re.fullmatch(r"/api/(admin/users|elders)/([^/]+)/family/([^/]+)", path)
        if m:
            actor = self.auth("admin" if m.group(1) == "admin/users" else None)
            if actor and actor["rol"] not in ("admin", "cliente", "familiar"):
                return self.fail(HTTPStatus.FORBIDDEN, "No tiene permiso para hacer esto.")
            if actor:
                self.change_family(actor, m.group(2), "remove", m.group(3))
            return
        m = re.fullmatch(r"/api/admin/users/([^/]+)", path)
        if m:
            admin = self.auth("admin")
            if not admin:
                return
            target = m.group(1)
            if target.lower() == admin["usuario"].lower():
                return self.fail(HTTPStatus.BAD_REQUEST, "No puede eliminar su propia cuenta.")
            with lock:
                users = read_users()
                user = find_user(users, target)
                if not user:
                    return self.fail(HTTPStatus.NOT_FOUND, "El usuario no existe.")
                held = [u["nombre"] for u in users if u["rol"] == "usuario" and u is not user
                        and u["cliente"].lower() == target.lower()]
                if held:
                    return self.fail(HTTPStatus.BAD_REQUEST,
                                     f"{user['nombre']} es el cliente de {', '.join(held)}. Asigne otro cliente "
                                     "(pestaña «Familiares responsables» o Usuarios → Editar) antes de eliminar su cuenta.")
                # Primero lo que depende de la cuenta (en MongoDB se busca por su ObjectId) y al final la cuenta.
                drop_sessions(target)
                FAMILY.write(drop_links(FAMILY.read(), target))
                INVITES.write([r for r in INVITES.read() if r["adulto"].lower() != target.lower()])
                ATTACHMENTS.write([], owner=target)  # documentos del colaborador o comprobante de pago del cliente
                STATES.write([], owner=target)
                users.remove(user)
                USERS.write(users)
            return self.send_json(HTTPStatus.OK, {"ok": True})

        m = re.fullmatch(r"/api/admin/services/([^/]+)", path)
        if m:
            if not self.auth("admin"):
                return
            with lock:
                rows = SERVICES.read()
                service = next((s for s in rows if s["id"] == m.group(1)), None)
                if not service:
                    return self.fail(HTTPStatus.NOT_FOUND, "El servicio no existe.")
                rows.remove(service)
                SERVICES.write(rows)
            return self.send_json(HTTPStatus.OK, {"ok": True})

        m = re.fullmatch(r"/api/admin/caregivers/([^/]+)", path)
        if m:
            if not self.auth("admin"):
                return
            with lock:
                rows = CAREGIVERS.read()
                cg = next((c for c in rows if c["id"] == m.group(1)), None)
                if not cg:
                    return self.fail(HTTPStatus.NOT_FOUND, "El cuidador no existe.")
                rows.remove(cg)
                CAREGIVERS.write(rows)
                if cg["usuario"]:  # también se elimina su cuenta de acceso
                    users = read_users()
                    account = find_user(users, cg["usuario"])
                    if account and account["rol"] == "cuidador":
                        drop_sessions(cg["usuario"])
                        ATTACHMENTS.write([], owner=cg["usuario"])
                        users.remove(account)
                        USERS.write(users)
            return self.send_json(HTTPStatus.OK, {"ok": True})

        self.fail(HTTPStatus.NOT_FOUND, "Ruta no encontrada.")

    # --- acciones
    def login(self, data):
        username = str(data.get("username", "")).strip()
        password = str(data.get("password", ""))
        with lock:
            user = find_user(read_users(), username)
        if not user or not user["contraseña"] or not check_password(user["contraseña"], password):
            return self.fail(HTTPStatus.UNAUTHORIZED, "Usuario o contraseña incorrectos.")
        if user["estado"] == "pendiente":
            return self.fail(HTTPStatus.FORBIDDEN, "Su cuenta está pendiente de alta. El administrador de SilverAid la revisará pronto.")
        if user["estado"] not in ("activo", "verificacion"):
            return self.fail(HTTPStatus.FORBIDDEN, "Su cuenta está desactivada. Contacte con el administrador.")
        token = secrets.token_urlsafe(32)
        sessions.add(token, user["usuario"])
        self.send_json(HTTPStatus.OK, {"token": token, "user": public_user(user)})

    def change_family(self, actor, elder_name, action, member_name=None, data=None):
        """Familiares responsables de un adulto mayor: añadir («add»), aprobar una solicitud («approve») o quitar
        («remove»). Puede el administrador y el cliente del adulto mayor; un familiar también puede quitarse."""
        is_admin = actor["rol"] == "admin"
        with lock:
            users, links = read_users(), FAMILY.read()
            elder = find_user(users, elder_name)
            if not elder or elder["rol"] != "usuario":
                return self.fail(HTTPStatus.NOT_FOUND, "El adulto mayor no existe.")
            manager = is_admin or (actor["rol"] == "cliente" and actor["usuario"].lower() == elder["cliente"].lower())
            if action == "add":
                if not manager:
                    return self.fail(HTTPStatus.FORBIDDEN, "Solo el cliente del adulto mayor puede añadir familiares.")
                if is_admin:
                    member = find_user(users, str((data or {}).get("member") or ""))
                else:
                    doc_type, doc, error = validate_document(data.get("docType"), data.get("document"), "del familiar")
                    if error:
                        return self.fail(HTTPStatus.BAD_REQUEST, error)
                    member = document_owner(users, doc_type, doc)
                if not member or member["rol"] != "familiar":
                    return self.fail(HTTPStatus.NOT_FOUND,
                                     "Seleccione un familiar responsable registrado." if is_admin else
                                     "No hay ningún familiar responsable registrado con ese documento. Pídale que cree "
                                     "su cuenta en «Crear cuenta → Familiar responsable» con el documento de "
                                     f"{elder['nombre']}: su solicitud le aparecerá aquí para aprobarla.")
                set_link(links, elder["usuario"], member["usuario"], "activo", actor["usuario"],
                         str((data or {}).get("relation") or ""))
            else:
                row = next((r for r in links if r["id"] == link_id(elder["usuario"], member_name or "")), None)
                if not row:
                    return self.fail(HTTPStatus.NOT_FOUND, "Esa persona no es familiar de este adulto mayor.")
                if action == "approve":
                    if not manager:
                        return self.fail(HTTPStatus.FORBIDDEN, "Solo el cliente del adulto mayor puede aprobar solicitudes.")
                    row["estado"] = "activo"
                else:
                    if not (manager or row["familiar"].lower() == actor["usuario"].lower()):
                        return self.fail(HTTPStatus.FORBIDDEN, "Solo el cliente del adulto mayor puede quitar familiares.")
                    links.remove(row)
            FAMILY.write(links)
            family = elder_family(users, links, elder)
        self.send_json(HTTPStatus.OK, {"family": family})

    def upload_document(self, data):
        """El cuidador o colaborador sube (o reemplaza) uno de sus documentos, o añade un título."""
        user = self.auth(verifying=True)
        if not user:
            return
        if user["rol"] not in ATTACHMENT_ROLES:
            return self.fail(HTTPStatus.FORBIDDEN, "Su cuenta no necesita documentos.")
        kind = data.get("kind")
        allowed = required_kinds(user) + (["titulos"] if user["rol"] == "cuidador" else [])
        if kind not in allowed:
            return self.fail(HTTPStatus.BAD_REQUEST, "Ese documento no corresponde a su cuenta.")
        doc, error = decode_pdf(data.get("file"), kind)
        if error:
            return self.fail(HTTPStatus.BAD_REQUEST, error)
        key = user["usuario"].lower()
        with lock:
            users = read_users()
            user = find_user(users, key)
            rows = ATTACHMENTS.read(owner=key)
            if kind == "titulos":
                titles = [t for t in (user.get("adjunto_titulos") or "").split("|") if t]
                if len(titles) >= MAX_TITLES:
                    return self.fail(HTTPStatus.BAD_REQUEST, f"Puede adjuntar como máximo {MAX_TITLES} títulos.")
                kind = f"titulos-{len(titles) + 1}"
                user["adjunto_titulos"] = "|".join(titles + [doc["nombre_archivo"]])
            else:
                user[ATTACHMENT_KINDS[kind][1]] = doc["nombre_archivo"]
            rows = [a for a in rows if a["id"] != f"{key}:{kind}"]
            rows.append({**doc, "clase": kind, "id": f"{key}:{kind}", "usuario": user["usuario"]})
            ATTACHMENTS.write(rows, owner=key)
            USERS.write(users)
        self.send_json(HTTPStatus.OK, {"user": public_user(user)})

    def delete_title(self, n):
        """Quita el título n del cuidador y renumera los siguientes."""
        user = self.auth(verifying=True)
        if not user:
            return
        key = user["usuario"].lower()
        with lock:
            users = read_users()
            user = find_user(users, key)
            titles = [t for t in (user.get("adjunto_titulos") or "").split("|") if t]
            if not 1 <= n <= len(titles):
                return self.fail(HTTPStatus.NOT_FOUND, "Ese título no existe.")
            rows = ATTACHMENTS.read(owner=key)
            mine = {a["clase"]: a for a in rows if a["clase"].startswith("titulos-")}
            rows = [a for a in rows if a not in mine.values()]
            kept = [mine.get(f"titulos-{i}") for i in range(1, len(titles) + 1) if i != n]
            for i, row in enumerate([r for r in kept if r], 1):
                rows.append({**row, "clase": f"titulos-{i}", "id": f"{key}:titulos-{i}"})
            del titles[n - 1]
            user["adjunto_titulos"] = "|".join(titles)
            ATTACHMENTS.write(rows, owner=key)
            USERS.write(users)
        self.send_json(HTTPStatus.OK, {"user": public_user(user)})

    def save_service(self, data, service_id=None):
        """Crea (service_id=None) o actualiza un servicio del catálogo."""
        name = clean(data.get("name"), 80)
        description = clean(data.get("description"), 400)
        price = clean(data.get("price"), 40)
        if not name:
            return self.fail(HTTPStatus.BAD_REQUEST, "Escriba el nombre del servicio.")
        with lock:
            rows = SERVICES.read()
            if service_id:
                service = next((s for s in rows if s["id"] == service_id), None)
                if not service:
                    return self.fail(HTTPStatus.NOT_FOUND, "El servicio no existe.")
            else:
                service = {"id": "s" + secrets.token_hex(4)}
                rows.append(service)
            service.update({"nombre": name, "descripcion": description, "precio": price,
                            "activo": "no" if data.get("active") is False else "si"})
            SERVICES.write(rows)
        return self.send_json(HTTPStatus.OK if service_id else HTTPStatus.CREATED, {"service": public_service(service)})

    def save_caregiver(self, data, cg_id=None):
        """Crea un cuidador (cg_id=None) o actualiza el existente con ese id."""
        name = clean(data.get("name"), 80)
        document = clean(data.get("document"), 30)
        phone = clean(data.get("phone"), 30)
        if not name or not document or not phone:
            return self.fail(HTTPStatus.BAD_REQUEST, "Nombre, documento y teléfono son obligatorios.")
        try:
            experience = max(0, min(60, int(data.get("experience") or 0)))
        except (TypeError, ValueError):
            return self.fail(HTTPStatus.BAD_REQUEST, "Los años de experiencia deben ser un número.")
        skills = [s for s in data.get("skills") or [] if s in SKILLS]
        if not skills:
            return self.fail(HTTPStatus.BAD_REQUEST, "Seleccione al menos un servicio que ofrece.")
        availability = clean_availability(data.get("availability"))
        if not availability:
            return self.fail(HTTPStatus.BAD_REQUEST, "Marque en la matriz al menos una hora de disponibilidad.")
        fields = {"nombre": name, "documento": document,
                  "fecha_nacimiento": clean(data.get("birthdate"), 10), "telefono": phone,
                  "email": clean(data.get("email"), 80), "direccion": clean(data.get("address"), 120),
                  "zona": clean(data.get("zone"), 40), "titulo": clean(data.get("title"), 60) or "Cuidador/a",
                  "experiencia": str(experience), "habilidades": ",".join(skills),
                  "disponibilidad": dump_availability(availability)}

        with lock:
            rows = CAREGIVERS.read()
            cg = None
            if cg_id:
                cg = next((c for c in rows if c["id"] == cg_id), None)
                if not cg:
                    return self.fail(HTTPStatus.NOT_FOUND, "El cuidador no existe.")
            if any(c["documento"] == document and c is not cg for c in rows):
                return self.fail(HTTPStatus.CONFLICT, "Ya hay otro cuidador registrado con ese documento.")

            users = read_users()
            users_changed = False
            account = find_user(users, cg["usuario"]) if cg and cg["usuario"] else None
            if account:
                # Ya tiene cuenta: se mantiene el nombre al día y, si se indica, se cambia la contraseña.
                account["nombre"] = name
                new_password = str(data.get("newPassword") or "")
                if new_password:
                    if len(new_password) < 4 or ";" in new_password or "\n" in new_password:
                        return self.fail(HTTPStatus.BAD_REQUEST, "La nueva contraseña debe tener al menos 4 caracteres y no contener «;».")
                    account["contraseña"] = hash_password(new_password)
                users_changed = True
            elif data.get("createAccount"):
                account, error = new_account(users, {**data, "name": name}, "cuidador", "activo")
                if error:
                    return self.fail(HTTPStatus.BAD_REQUEST, error)
                users_changed = True

            if cg:
                cg.update(fields, usuario=account["usuario"] if account else "")
            else:
                cg = {"id": "c" + secrets.token_hex(4), **fields,
                      "usuario": account["usuario"] if account else "", "fecha_registro": now()}
                rows.append(cg)
            if users_changed:  # primero la cuenta: la ficha se refiere a ella
                USERS.write(users)
            CAREGIVERS.write(rows)
        self.send_json(HTTPStatus.OK if cg_id else HTTPStatus.CREATED, {"caregiver": full_caregiver(cg)})

    @staticmethod
    def coord(value):
        try:
            return f"{float(value):.5f}"
        except (TypeError, ValueError):
            return ""


# Orden de creación e importación: users primero, porque las demás tablas se refieren a sus cuentas.
TABLES = (USERS, CAREGIVERS, SOS, SERVICES, ATTACHMENTS, STATES, FAMILY, INVITES)


def connect():
    if STORAGE == "mysql":
        wait_for_mysql()
    elif STORAGE == "mongo":
        wait_for_mongo()


def prepare():
    """Crea los archivos, tablas o colecciones si no existen y actualiza los datos de versiones anteriores."""
    with lock:
        for table in TABLES:
            table.setup()
        sessions.setup()
        users = read_users()
        for u in users:  # adultos mayores registrados por un cliente antes de existir el campo «cliente»
            if u["rol"] == "usuario" and not u["cliente"] and u["registrado_por"]:
                u["cliente"] = u["registrado_por"]
        hashed = hash_plain_passwords(users)
        if hashed:
            print(f"  · {hashed} contraseña(s) en texto plano convertidas a hash")
        USERS.write(users)
        # Solo las cuentas de rol «familiar» son familiares responsables (una versión anterior guardaba también
        # a los clientes en esta tabla).
        FAMILY.write([r for r in FAMILY.read() if (find_user(users, r["familiar"]) or {}).get("rol") == "familiar"])
        migrate_caregivers()


def import_into_mongo(source, replace=False):
    """python server.py import txt|mysql [--replace] (con STORAGE=mongo): copia los datos de los .txt de DATA_DIR
    o de MySQL a MongoDB. Sin --replace no toca las colecciones que ya tienen datos."""
    if STORAGE != "mongo":
        sys.exit("La importación es hacia MongoDB: ejecútela con STORAGE=mongo.")
    if source not in ("txt", "mysql"):
        sys.exit("Indique el origen: python server.py import txt|mysql [--replace]")
    if source == "mysql":
        wait_for_mysql()
    wait_for_mongo()
    with lock:
        for table in TABLES:
            name = table.codec.collection
            table.setup_schema()
            if table.count() and not replace:
                print(f"  · {name}: ya tiene datos, no se toca (use --replace para sustituirlos)")
                continue
            if source == "txt":
                if not table.legacy.exists():
                    print(f"  · {name}: no existe {table.legacy}, se omite")
                    continue
                rows = read_text_rows(table.legacy, table.fields)
            else:
                rows = MySQLTable(table.filename, table.fields).read()
            table.import_rows(rows)
            print(f"  · {name}: {len(rows)} registros importados de {source}")
    prepare()
    print(f"Importación terminada en {mongo_store.describe()}.")


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "import":
        return import_into_mongo(sys.argv[2] if len(sys.argv) > 2 else "", "--replace" in sys.argv)
    connect()
    prepare()
    # La cola de conexiones por defecto (5) se llena cuando varios navegadores cargan la app a la vez (el service
    # worker descarga todos los archivos al instalarse) y el sistema rechaza las demás: se amplía.
    ThreadingHTTPServer.request_queue_size = 128
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    where = (f"MySQL {MYSQL['user']}@{MYSQL['host']}:{MYSQL['port']}/{MYSQL['database']}" if STORAGE == "mysql"
             else mongo_store.describe() if STORAGE == "mongo" else DATA)
    print(f"SilverAid en http://{'localhost' if HOST in ('127.0.0.1', '0.0.0.0') else HOST}:{PORT}   (datos en {where})")
    print("Pulse Ctrl+C para detener.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServidor detenido.")


if __name__ == "__main__":
    main()
