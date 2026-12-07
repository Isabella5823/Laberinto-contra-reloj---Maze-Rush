"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { DatabaseSync } = require("node:sqlite");

const projectDirectory = __dirname;
const databasePath = process.env.MAZE_RUSH_DB_PATH
    ? path.resolve(process.env.MAZE_RUSH_DB_PATH)
    : path.join(projectDirectory, "maze_rush.db");
const schemaPath = path.join(projectDirectory, "base_datos.sql");
const postgresSchemaPath = path.join(projectDirectory, "base_datos.postgres.sql");
const host = process.env.HOST ||
    (process.env.DATABASE_URL ? "0.0.0.0" : "127.0.0.1");
const port = Number(process.env.PORT || 3000);
const maximumRequestBytes = 16 * 1024;
const sessionDurationMs = 8 * 60 * 60 * 1000;
const passwordHashBytes = 64;
const allowedOrigins = new Set(
    (process.env.FRONTEND_ORIGINS || process.env.FRONTEND_ORIGIN || "")
        .split(",")
        .map(origin => origin.trim())
        .map(origin => {
            try {
                return new URL(origin).origin;
            } catch {
                return origin.replace(/\/+$/, "");
            }
        })
        .filter(Boolean)
);
const scrypt = promisify(crypto.scrypt);
const dummySalt = Buffer.alloc(16, 0x5a);
const dummyHash = crypto.scryptSync("invalid-login", dummySalt, passwordHashBytes);
const databaseUrl = process.env.DATABASE_URL || "";
const isProductionDeployment = process.env.RENDER === "true" ||
    process.env.NODE_ENV === "production";
if (isProductionDeployment && !databaseUrl) {
    throw new Error("DATABASE_URL es obligatorio para la base de datos en producción.");
}
if (isProductionDeployment && allowedOrigins.size === 0) {
    throw new Error("FRONTEND_ORIGIN es obligatorio para permitir el sitio de GitHub Pages.");
}

function esOrigenLocalDesarrollo(origin) {
    if (isProductionDeployment) {
        return false;
    }
    try {
        const url = new URL(origin);
        return url.protocol === "http:" &&
            ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    } catch {
        return false;
    }
}

let database = null;
let postgresPool = null;
const blockedFiles = new Set([
    "servidor.js",
    "base_datos.sql",
    "base_datos.postgres.sql",
    "maze_rush.db"
]);
const mimeTypes = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".wasm": "application/wasm",
    ".webp": "image/webp",
    ".woff": "font/woff",
    ".woff2": "font/woff2"
};

if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT debe ser un número entre 1 y 65535.");
}

class HttpError extends Error {
    constructor(statusCode, message) {
        super(message);
        this.statusCode = statusCode;
    }
}

if (databaseUrl) {
    const { Pool } = require("pg");
    postgresPool = new Pool({
        connectionString: databaseUrl,
        max: 5,
        ssl: { rejectUnauthorized: true }
    });
} else {
    database = new DatabaseSync(databasePath);
}

async function initializeDatabase() {
    if (postgresPool) {
        await postgresPool.query(fs.readFileSync(postgresSchemaPath, "utf8"));
        return;
    }
    database.exec(fs.readFileSync(schemaPath, "utf8"));
}

function enviarJson(response, statusCode, data, headers = {}) {
    response.writeHead(statusCode, {
        ...headers,
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8"
    });
    response.end(JSON.stringify(data));
}

function perfilCuenta(cuenta) {
    return {
        ID_Jugador: Number(cuenta.ID_Jugador ?? cuenta.id_jugador),
        Nombre: cuenta.Nombre ?? cuenta.nombre,
        Usuario: cuenta.Usuario ?? cuenta.usuario
    };
}

function obtenerToken(request) {
    const coincidencia = /^Bearer\s+([A-Za-z0-9_-]+)$/i.exec(
        request.headers.authorization || ""
    );
    return coincidencia ? coincidencia[1] : "";
}

async function eliminarSesion(tokenHash) {
    if (postgresPool) {
        await postgresPool.query(
            "DELETE FROM sesiones WHERE token_hash = $1",
            [tokenHash]
        );
        return;
    }
    database.prepare("DELETE FROM Sesiones WHERE token_hash = ?").run(tokenHash);
}

async function obtenerSesion(request) {
    const token = obtenerToken(request);
    if (!token) {
        return null;
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    let sesion;
    if (postgresPool) {
        const resultado = await postgresPool.query(`
            SELECT j.id_jugador AS "ID_Jugador",
                   j.nombre AS "Nombre",
                   c.usuario AS "Usuario",
                   s.expires_at AS "expires_at"
            FROM sesiones s
            JOIN jugadores j ON j.id_jugador = s.id_jugador
            JOIN cuentas c ON c.id_jugador = s.id_jugador
            WHERE s.token_hash = $1
        `, [tokenHash]);
        sesion = resultado.rows[0];
    } else {
        sesion = database.prepare(`
            SELECT j.ID_Jugador AS "ID_Jugador",
                   j.Nombre AS "Nombre",
                   c.Usuario AS "Usuario",
                   s.expires_at AS "expires_at"
            FROM Sesiones s
            JOIN Jugadores j ON j.ID_Jugador = s.ID_Jugador
            JOIN Cuentas c ON c.ID_Jugador = s.ID_Jugador
            WHERE s.token_hash = ?
        `).get(tokenHash);
    }
    if (!sesion) {
        return null;
    }
    if (new Date(sesion.expires_at).getTime() <= Date.now()) {
        await eliminarSesion(tokenHash);
        return null;
    }
    return perfilCuenta(sesion);
}

async function crearSesion(perfil) {
    const token = crypto.randomBytes(32).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const expira = new Date(Date.now() + sessionDurationMs).toISOString();
    if (postgresPool) {
        await postgresPool.query(
            "DELETE FROM sesiones WHERE expires_at <= CURRENT_TIMESTAMP"
        );
        await postgresPool.query(`
            INSERT INTO sesiones (token_hash, id_jugador, expires_at)
            VALUES ($1, $2, $3)
        `, [tokenHash, perfil.ID_Jugador, expira]);
    } else {
        database.prepare("DELETE FROM Sesiones WHERE expires_at <= ?")
            .run(new Date().toISOString());
        database.prepare(`
            INSERT INTO Sesiones (token_hash, ID_Jugador, expires_at)
            VALUES (?, ?, ?)
        `).run(tokenHash, perfil.ID_Jugador, expira);
    }
    return token;
}

function validarNombreUsuario(usuario) {
    return typeof usuario === "string" &&
        /^[A-Za-z0-9._@-]{3,30}$/.test(usuario.trim());
}

function validarContrasena(contrasena, minima = false) {
    return typeof contrasena === "string" &&
        contrasena.length <= 128 &&
        (!minima || contrasena.length >= 8);
}

function leerJson(request) {
    return new Promise((resolve, reject) => {
        const partes = [];
        let bytesRecibidos = 0;
        let demasiadoGrande = false;

        request.on("data", parte => {
            bytesRecibidos += parte.length;
            if (bytesRecibidos > maximumRequestBytes) {
                demasiadoGrande = true;
                reject(new HttpError(413, "El cuerpo de la solicitud es demasiado grande."));
                return;
            }
            partes.push(parte);
        });

        request.on("end", () => {
            if (demasiadoGrande) {
                return;
            }

            try {
                const data = JSON.parse(Buffer.concat(partes).toString("utf8"));
                if (!data || typeof data !== "object" || Array.isArray(data)) {
                    throw new HttpError(400, "Se esperaba un objeto JSON.");
                }
                resolve(data);
            } catch (error) {
                reject(error instanceof HttpError
                    ? error
                    : new HttpError(400, "El cuerpo de la solicitud no contiene JSON válido."));
            }
        });

        request.on("error", reject);
    });
}

function validarEntero(data, campo, minimo) {
    if (!Number.isSafeInteger(data[campo]) || data[campo] < minimo) {
        throw new HttpError(400, `El campo ${campo} no es válido.`);
    }
}

function validarFecha(data, campo) {
    if (
        typeof data[campo] !== "string" ||
        Number.isNaN(Date.parse(data[campo]))
    ) {
        throw new HttpError(400, `El campo ${campo} no es una fecha válida.`);
    }
}

async function obtenerRanking() {
    const consulta = `
        SELECT j.Nombre AS "Nombre", p.puntuacion AS "puntuacion",
               p.Nivel AS "Nivel", p.tiempo_total AS "tiempo_total"
        FROM Partidas p
        JOIN Jugadores j ON j.ID_Jugador = p.ID_Jugador
        WHERE NOT EXISTS (
            SELECT 1
            FROM Partidas mejor
            WHERE mejor.ID_Jugador = p.ID_Jugador
              AND (
                  mejor.puntuacion > p.puntuacion
                  OR (mejor.puntuacion = p.puntuacion
                      AND mejor.tiempo_total < p.tiempo_total)
                  OR (mejor.puntuacion = p.puntuacion
                      AND mejor.tiempo_total = p.tiempo_total
                      AND mejor.ID_Partida < p.ID_Partida)
              )
        )
        ORDER BY p.puntuacion DESC, p.tiempo_total ASC
        LIMIT 10
    `;
    if (postgresPool) {
        return (await postgresPool.query(consulta)).rows;
    }
    return database.prepare(consulta).all();
}

async function obtenerHistorial(idJugador) {
    const consulta = `
        SELECT j.Nombre AS "Nombre", p.Nivel AS "Juego",
               p.puntuacion AS "puntuacion", p.resultado AS "resultado",
               p.tiempo_final AS "Fecha"
        FROM Partidas p
        JOIN Jugadores j ON j.ID_Jugador = p.ID_Jugador
        WHERE p.ID_Jugador = ${postgresPool ? "$1" : "?"}
        ORDER BY p.ID_Partida DESC
        LIMIT 20
    `;
    if (postgresPool) {
        return (await postgresPool.query(consulta, [idJugador])).rows;
    }
    return database.prepare(consulta).all(idJugador);
}

async function registrarCuentaPostgres(usuario, nombre, salt, hash) {
    const client = await postgresPool.connect();
    let historialVinculado = false;
    try {
        await client.query("BEGIN");
        const cuentaExistente = await client.query(
            "SELECT id_cuenta FROM cuentas WHERE lower(trim(usuario)) = lower(trim($1))",
            [usuario]
        );
        if (cuentaExistente.rowCount > 0) {
            throw new HttpError(409, "Ese usuario ya está registrado.");
        }

        const resultadoJugador = await client.query(`
            SELECT id_jugador AS "ID_Jugador", nombre AS "Nombre"
            FROM jugadores
            WHERE lower(trim(nombre)) = lower(trim($1))
        `, [nombre]);
        let jugador = resultadoJugador.rows[0];
        if (jugador) {
            const cuentaVinculada = await client.query(
                "SELECT id_cuenta FROM cuentas WHERE id_jugador = $1",
                [jugador.ID_Jugador]
            );
            if (cuentaVinculada.rowCount > 0) {
                throw new HttpError(
                    409,
                    "Ese nombre visible ya está vinculado a otra cuenta."
                );
            }
            historialVinculado = true;
        } else {
            const jugadorNuevo = await client.query(`
                INSERT INTO jugadores (nombre)
                VALUES ($1)
                RETURNING id_jugador AS "ID_Jugador", nombre AS "Nombre"
            `, [nombre]);
            jugador = jugadorNuevo.rows[0];
        }

        await client.query(`
            INSERT INTO cuentas (id_jugador, usuario, password_salt, password_hash)
            VALUES ($1, $2, $3, $4)
        `, [
            jugador.ID_Jugador,
            usuario,
            salt.toString("hex"),
            hash
        ]);
        await client.query("COMMIT");

        return {
            perfil: {
                ID_Jugador: Number(jugador.ID_Jugador),
                Nombre: jugador.Nombre,
                Usuario: usuario
            },
            historialVinculado
        };
    } catch (error) {
        await client.query("ROLLBACK");
        if (error.code === "23505") {
            throw new HttpError(
                409,
                "Ese usuario o nombre visible ya está vinculado a otra cuenta."
            );
        }
        throw error;
    } finally {
        client.release();
    }
}

async function manejarApi(request, response, pathname) {
    if (request.method === "GET" && pathname === "/api/ranking") {
        enviarJson(response, 200, await obtenerRanking());
        return;
    }

    if (request.method === "GET" && pathname === "/api/historial") {
        const perfil = await obtenerSesion(request);
        if (!perfil) {
            throw new HttpError(401, "Inicia sesión para consultar tu historial.");
        }
        enviarJson(response, 200, await obtenerHistorial(perfil.ID_Jugador));
        return;
    }

    if (request.method === "POST" && pathname === "/api/registro") {
        const data = await leerJson(request);
        const usuario = typeof data.usuario === "string"
            ? data.usuario.trim()
            : "";
        const nombre = typeof data.nombre === "string" ? data.nombre.trim() : "";
        if (!validarNombreUsuario(usuario)) {
            throw new HttpError(
                400,
                "El usuario debe tener de 3 a 30 caracteres: letras, números, punto, @, guion o guion bajo."
            );
        }
        if (nombre.length < 1 || nombre.length > 50) {
            throw new HttpError(400, "El nombre visible debe tener entre 1 y 50 caracteres.");
        }
        if (!validarContrasena(data.contrasena, true)) {
            throw new HttpError(400, "La contraseña debe tener entre 8 y 128 caracteres.");
        }

        const salt = crypto.randomBytes(16);
        const hash = (await scrypt(
            data.contrasena,
            salt,
            passwordHashBytes
        )).toString("hex");

        let perfil;
        let historialVinculado = false;
        if (postgresPool) {
            ({ perfil, historialVinculado } = await registrarCuentaPostgres(
                usuario,
                nombre,
                salt,
                hash
            ));
        } else {
            database.exec("BEGIN IMMEDIATE");
            try {
                const cuentaExistente = database.prepare(
                    "SELECT ID_Cuenta FROM Cuentas WHERE Usuario = ?"
                ).get(usuario);
                if (cuentaExistente) {
                    throw new HttpError(409, "Ese usuario ya está registrado.");
                }

                let jugador = database.prepare(`
                    SELECT ID_Jugador, Nombre
                    FROM Jugadores
                    WHERE lower(trim(Nombre)) = lower(trim(?))
                `).get(nombre);
                if (jugador) {
                    const cuentaVinculada = database.prepare(
                        "SELECT ID_Cuenta FROM Cuentas WHERE ID_Jugador = ?"
                    ).get(jugador.ID_Jugador);
                    if (cuentaVinculada) {
                        throw new HttpError(
                            409,
                            "Ese nombre visible ya está vinculado a otra cuenta."
                        );
                    }
                    historialVinculado = true;
                } else {
                    const jugadorNuevo = database.prepare(
                        "INSERT INTO Jugadores (Nombre) VALUES (?)"
                    ).run(nombre);
                    jugador = {
                        ID_Jugador: Number(jugadorNuevo.lastInsertRowid),
                        Nombre: nombre
                    };
                }

                database.prepare(`
                    INSERT INTO Cuentas (ID_Jugador, Usuario, password_salt, password_hash)
                    VALUES (?, ?, ?, ?)
                `).run(
                    jugador.ID_Jugador,
                    usuario,
                    salt.toString("hex"),
                    hash
                );
                database.exec("COMMIT");

                perfil = {
                    ID_Jugador: Number(jugador.ID_Jugador),
                    Nombre: jugador.Nombre,
                    Usuario: usuario
                };
            } catch (error) {
                database.exec("ROLLBACK");
                throw error;
            }
        }

        const token = await crearSesion(perfil);
        enviarJson(response, 201, { ...perfil, historialVinculado, token });
        return;
    }

    if (request.method === "GET" && pathname === "/api/sesion") {
        const perfil = await obtenerSesion(request);
        if (!perfil) {
            throw new HttpError(401, "Inicia sesión para continuar.");
        }
        enviarJson(response, 200, perfil);
        return;
    }

    if (request.method === "POST" && pathname === "/api/sesion") {
        const data = await leerJson(request);
        const usuario = typeof data.usuario === "string"
            ? data.usuario.trim()
            : "";
        if (!validarNombreUsuario(usuario) || !validarContrasena(data.contrasena)) {
            throw new HttpError(401, "Usuario o contraseña incorrectos.");
        }

        let cuenta;
        if (postgresPool) {
            const resultado = await postgresPool.query(`
                SELECT c.id_jugador AS "ID_Jugador",
                       c.usuario AS "Usuario",
                       c.password_salt AS "password_salt",
                       c.password_hash AS "password_hash",
                       j.nombre AS "Nombre"
                FROM cuentas c
                JOIN jugadores j ON j.id_jugador = c.id_jugador
                WHERE lower(trim(c.usuario)) = lower(trim($1))
            `, [usuario]);
            cuenta = resultado.rows[0];
        } else {
            cuenta = database.prepare(`
                SELECT c.ID_Jugador, c.Usuario, c.password_salt, c.password_hash, j.Nombre
                FROM Cuentas c
                JOIN Jugadores j ON j.ID_Jugador = c.ID_Jugador
                WHERE c.Usuario = ?
            `).get(usuario);
        }
        const salt = cuenta
            ? Buffer.from(cuenta.password_salt, "hex")
            : dummySalt;
        const esperado = cuenta
            ? Buffer.from(cuenta.password_hash, "hex")
            : dummyHash;
        const calculado = await scrypt(
            data.contrasena,
            salt,
            passwordHashBytes
        );
        const contrasenaValida = esperado.length === passwordHashBytes &&
            crypto.timingSafeEqual(calculado, esperado);
        if (!cuenta || !contrasenaValida) {
            throw new HttpError(401, "Usuario o contraseña incorrectos.");
        }

        const perfil = perfilCuenta(cuenta);
        const token = await crearSesion(perfil);
        enviarJson(response, 200, { ...perfil, token });
        return;
    }

    if (request.method === "POST" && pathname === "/api/cerrar-sesion") {
        const token = obtenerToken(request);
        if (token) {
            const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
            await eliminarSesion(tokenHash);
        }
        enviarJson(response, 200, { cerrada: true });
        return;
    }

    if (request.method === "POST" && pathname === "/api/partidas") {
        const perfil = await obtenerSesion(request);
        if (!perfil) {
            throw new HttpError(401, "Inicia sesión para guardar una partida.");
        }
        const data = await leerJson(request);
        validarEntero(data, "Nivel", 1);
        if (data.Nivel > 5) {
            throw new HttpError(400, "El Nivel debe estar entre 1 y 5.");
        }
        validarFecha(data, "tiempo_inicio");
        validarFecha(data, "tiempo_final");
        validarEntero(data, "tiempo_total", 0);
        validarEntero(data, "intentos", 0);
        validarEntero(data, "errores", 0);
        validarEntero(data, "puntuacion", 0);
        if (!["ganado", "perdido"].includes(data.resultado)) {
            throw new HttpError(400, "El resultado debe ser ganado o perdido.");
        }

        let jugador;
        if (postgresPool) {
            const resultado = await postgresPool.query(
                "SELECT id_jugador FROM jugadores WHERE id_jugador = $1",
                [perfil.ID_Jugador]
            );
            jugador = resultado.rows[0];
        } else {
            jugador = database.prepare(
                "SELECT ID_Jugador FROM Jugadores WHERE ID_Jugador = ?"
            ).get(perfil.ID_Jugador);
        }
        if (!jugador) {
            throw new HttpError(404, "No se encontró el jugador de la sesión.");
        }

        let esRecord;
        if (postgresPool) {
            const client = await postgresPool.connect();
            try {
                await client.query("BEGIN");
                const resultadoAnterior = await client.query(
                    "SELECT MAX(puntuacion) AS mejor FROM partidas WHERE id_jugador = $1",
                    [perfil.ID_Jugador]
                );
                const anterior = resultadoAnterior.rows[0].mejor;
                esRecord = anterior === null ||
                    data.puntuacion > Number(anterior);

                await client.query(`
                    INSERT INTO partidas (
                        id_jugador, nivel, tiempo_inicio, tiempo_final, tiempo_total,
                        intentos, errores, puntuacion, record, resultado
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                `, [
                    perfil.ID_Jugador,
                    data.Nivel,
                    data.tiempo_inicio,
                    data.tiempo_final,
                    data.tiempo_total,
                    data.intentos,
                    data.errores,
                    data.puntuacion,
                    esRecord ? 1 : 0,
                    data.resultado
                ]);
                await client.query("COMMIT");
            } catch (error) {
                await client.query("ROLLBACK");
                throw error;
            } finally {
                client.release();
            }
        } else {
            database.exec("BEGIN IMMEDIATE");
            try {
                const anterior = database.prepare(
                    "SELECT MAX(puntuacion) AS mejor FROM Partidas WHERE ID_Jugador = ?"
                ).get(perfil.ID_Jugador).mejor;
                esRecord = anterior === null ||
                    data.puntuacion > Number(anterior);

                database.prepare(`
                    INSERT INTO Partidas (
                        ID_Jugador, Nivel, tiempo_inicio, tiempo_final, tiempo_total,
                        intentos, errores, puntuacion, record, resultado
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).run(
                    perfil.ID_Jugador,
                    data.Nivel,
                    data.tiempo_inicio,
                    data.tiempo_final,
                    data.tiempo_total,
                    data.intentos,
                    data.errores,
                    data.puntuacion,
                    esRecord ? 1 : 0,
                    data.resultado
                );
                database.exec("COMMIT");
            } catch (error) {
                database.exec("ROLLBACK");
                throw error;
            }
        }

        enviarJson(response, 201, { record: esRecord });
        return;
    }

    if (pathname.startsWith("/api/")) {
        throw new HttpError(404, "No se encontró esa ruta de la API.");
    }

    throw new HttpError(405, "Método no permitido.");
}

async function servirArchivo(request, response, pathname) {
    let rutaSolicitada;
    try {
        rutaSolicitada = decodeURIComponent(pathname);
    } catch {
        throw new HttpError(400, "La ruta solicitada no es válida.");
    }

    const rutaRelativa = rutaSolicitada === "/"
        ? "index.html"
        : rutaSolicitada.replace(/^[/\\]+/, "");
    const rutaArchivo = path.resolve(projectDirectory, rutaRelativa);
    const relativaAlProyecto = path.relative(projectDirectory, rutaArchivo);
    const nombreArchivo = path.basename(rutaArchivo).toLowerCase();
    if (
        relativaAlProyecto.startsWith("..") ||
        path.isAbsolute(relativaAlProyecto) ||
        blockedFiles.has(nombreArchivo) ||
        nombreArchivo.startsWith("maze_rush.db-")
    ) {
        throw new HttpError(404, "No se encontró el archivo solicitado.");
    }

    let informacion;
    try {
        informacion = await fs.promises.stat(rutaArchivo);
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") {
            throw new HttpError(404, "No se encontró el archivo solicitado.");
        }
        throw error;
    }
    if (!informacion.isFile()) {
        throw new HttpError(404, "No se encontró el archivo solicitado.");
    }

    const tipo = mimeTypes[path.extname(rutaArchivo).toLowerCase()]
        || "application/octet-stream";
    const etag = `"${informacion.size.toString(16)}-${Math.trunc(informacion.mtimeMs).toString(16)}"`;
    const lastModified = informacion.mtime.toUTCString();
    const cacheHeaders = {
        "Cache-Control": "no-cache",
        "ETag": etag,
        "Last-Modified": lastModified,
        "Content-Type": tipo,
        "X-Content-Type-Options": "nosniff"
    };
    const ifNoneMatch = request.headers["if-none-match"];
    const ifModifiedSince = Date.parse(request.headers["if-modified-since"] || "");
    const modifiedSinceMatches = Number.isFinite(ifModifiedSince) &&
        ifModifiedSince >= Math.floor(informacion.mtimeMs / 1000) * 1000;
    if (
        ifNoneMatch?.split(",").some(tag => tag.trim() === etag || tag.trim() === "*") ||
        (!ifNoneMatch && modifiedSinceMatches)
    ) {
        response.writeHead(304, cacheHeaders);
        response.end();
        return;
    }

    response.writeHead(200, {
        ...cacheHeaders,
        "Content-Length": informacion.size
    });
    if (request.method === "HEAD") {
        response.end();
        return;
    }

    const archivo = fs.createReadStream(rutaArchivo);
    archivo.on("error", error => {
        console.error("Error al leer un archivo del sitio:", error);
        response.destroy(error);
    });
    archivo.pipe(response);
}

async function manejarSolicitud(request, response) {
    let url;
    try {
        url = new URL(request.url, `http://${host}:${port}`);
    } catch {
        throw new HttpError(400, "La solicitud no tiene una URL válida.");
    }

    if (url.pathname.startsWith("/api/")) {
        const origin = request.headers.origin;
        if (origin) {
            const requestHost = request.headers.host;
            const sameOrigin = origin === `http://${requestHost}` ||
                origin === `https://${requestHost}`;
            if (
                !sameOrigin &&
                !allowedOrigins.has(origin) &&
                !esOrigenLocalDesarrollo(origin)
            ) {
                throw new HttpError(403, "Este origen no está autorizado.");
            }
            response.setHeader("Access-Control-Allow-Origin", origin);
            response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
            response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
            response.setHeader("Vary", "Origin");
        }

        if (request.method === "OPTIONS") {
            response.writeHead(204);
            response.end();
            return;
        }
        await manejarApi(request, response, url.pathname);
        return;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
        throw new HttpError(405, "Método no permitido.");
    }
    await servirArchivo(request, response, url.pathname);
}

const servidor = http.createServer((request, response) => {
    manejarSolicitud(request, response).catch(error => {
        const statusCode = error instanceof HttpError ? error.statusCode : 500;
        if (statusCode === 500) {
            console.error("Error al atender la solicitud:", error);
        }
        if (!response.headersSent) {
            enviarJson(response, statusCode, {
                error: statusCode === 500
                    ? "Ocurrió un error interno en el servidor."
                    : error.message
            });
        } else {
            response.destroy(error);
        }
    });
});

function cerrarBaseDatos() {
    if (database) {
        database.close();
    }
    if (postgresPool) {
        postgresPool.end().catch(error => {
            console.error("No se pudo cerrar el pool de PostgreSQL:", error);
        });
    }
}

servidor.on("error", error => {
    console.error(`No se pudo iniciar el servidor en el puerto ${port}:`, error.message);
    cerrarBaseDatos();
    process.exitCode = 1;
});

initializeDatabase().then(() => {
    servidor.listen(port, host, () => {
        console.log(`MAZE RUSH está listo: http://${host}:${port}`);
        console.log(postgresPool
            ? "Base de datos: PostgreSQL"
            : `Base SQLite: ${databasePath}`);
        console.log("Para detener el servidor, presiona Ctrl+C.");
    });
}).catch(error => {
    console.error("No se pudo inicializar la base de datos:", error);
    cerrarBaseDatos();
    process.exitCode = 1;
});

for (const senal of ["SIGINT", "SIGTERM"]) {
    process.once(senal, () => {
        servidor.close(() => {
            cerrarBaseDatos();
        });
    });
}
