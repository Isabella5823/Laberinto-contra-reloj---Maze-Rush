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
const host = "127.0.0.1";
const port = Number(process.env.PORT || 3000);
const maximumRequestBytes = 16 * 1024;
const sessionDurationMs = 8 * 60 * 60 * 1000;
const passwordHashBytes = 64;
const cookieName = "maze_rush_session";
const scrypt = promisify(crypto.scrypt);
const sessions = new Map();
const dummySalt = Buffer.alloc(16, 0x5a);
const dummyHash = crypto.scryptSync("invalid-login", dummySalt, passwordHashBytes);
const blockedFiles = new Set([
    "iniciar maze rush.bat",
    "servidor.js",
    "base_datos.sql",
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

const database = new DatabaseSync(databasePath);
database.exec(fs.readFileSync(schemaPath, "utf8"));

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
        ID_Jugador: Number(cuenta.ID_Jugador),
        Nombre: cuenta.Nombre,
        Usuario: cuenta.Usuario
    };
}

function obtenerToken(request) {
    const cookieHeader = request.headers.cookie || "";
    for (const cookie of cookieHeader.split(";")) {
        const separador = cookie.indexOf("=");
        if (separador < 0) {
            continue;
        }
        const nombre = cookie.slice(0, separador).trim();
        if (nombre === cookieName) {
            return cookie.slice(separador + 1).trim();
        }
    }
    return "";
}

function obtenerSesion(request) {
    const token = obtenerToken(request);
    const sesion = token ? sessions.get(token) : null;
    if (!sesion) {
        return null;
    }
    if (sesion.expira <= Date.now()) {
        sessions.delete(token);
        return null;
    }
    return sesion.perfil;
}

function crearCookieSesion(perfil, response) {
    const token = crypto.randomBytes(32).toString("base64url");
    const expira = Date.now() + sessionDurationMs;
    sessions.set(token, { perfil, expira });
    response.setHeader(
        "Set-Cookie",
        `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionDurationMs / 1000}`
    );
}

function validarNombreUsuario(usuario) {
    return typeof usuario === "string" &&
        /^[A-Za-z0-9._-]{3,30}$/.test(usuario.trim());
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

function obtenerRanking() {
    return database.prepare(`
        SELECT j.Nombre, p.puntuacion, p.Nivel, p.tiempo_total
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
    `).all();
}

function obtenerHistorial(idJugador) {
    return database.prepare(`
        SELECT j.Nombre, p.Nivel AS Juego, p.puntuacion, p.resultado,
               p.tiempo_final AS Fecha
        FROM Partidas p
        JOIN Jugadores j ON j.ID_Jugador = p.ID_Jugador
        WHERE p.ID_Jugador = ?
        ORDER BY p.ID_Partida DESC
        LIMIT 20
    `).all(idJugador);
}

async function manejarApi(request, response, pathname) {
    if (request.method === "GET" && pathname === "/api/ranking") {
        enviarJson(response, 200, obtenerRanking());
        return;
    }

    if (request.method === "GET" && pathname === "/api/historial") {
        const perfil = obtenerSesion(request);
        if (!perfil) {
            throw new HttpError(401, "Inicia sesión para consultar tu historial.");
        }
        enviarJson(response, 200, obtenerHistorial(perfil.ID_Jugador));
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
                "El usuario debe tener de 3 a 30 caracteres: letras, números, punto, guion o guion bajo."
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

        database.exec("BEGIN IMMEDIATE");
        let perfil;
        let historialVinculado = false;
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

        crearCookieSesion(perfil, response);
        enviarJson(response, 201, { ...perfil, historialVinculado });
        return;
    }

    if (request.method === "GET" && pathname === "/api/sesion") {
        const perfil = obtenerSesion(request);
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

        const cuenta = database.prepare(`
            SELECT c.ID_Jugador, c.Usuario, c.password_salt, c.password_hash, j.Nombre
            FROM Cuentas c
            JOIN Jugadores j ON j.ID_Jugador = c.ID_Jugador
            WHERE c.Usuario = ?
        `).get(usuario);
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
        crearCookieSesion(perfil, response);
        enviarJson(response, 200, perfil);
        return;
    }

    if (request.method === "POST" && pathname === "/api/cerrar-sesion") {
        const token = obtenerToken(request);
        if (token) {
            sessions.delete(token);
        }
        enviarJson(response, 200, { cerrada: true }, {
            "Set-Cookie": `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
        });
        return;
    }

    if (request.method === "POST" && pathname === "/api/partidas") {
        const perfil = obtenerSesion(request);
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

        const jugador = database.prepare(
            "SELECT ID_Jugador FROM Jugadores WHERE ID_Jugador = ?"
        ).get(perfil.ID_Jugador);
        if (!jugador) {
            throw new HttpError(404, "No se encontró el jugador de la sesión.");
        }

        database.exec("BEGIN IMMEDIATE");
        let esRecord;
        try {
            const anterior = database.prepare(
                "SELECT MAX(puntuacion) AS mejor FROM Partidas WHERE ID_Jugador = ?"
            ).get(perfil.ID_Jugador).mejor;
            esRecord = anterior === null || data.puntuacion > Number(anterior);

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
    response.writeHead(200, {
        "Cache-Control": "no-cache",
        "Content-Length": informacion.size,
        "Content-Type": tipo,
        "X-Content-Type-Options": "nosniff"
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

servidor.on("error", error => {
    console.error(`No se pudo iniciar el servidor en el puerto ${port}:`, error.message);
    database.close();
    process.exitCode = 1;
});

servidor.listen(port, host, () => {
    console.log(`MAZE RUSH está listo: http://${host}:${port}`);
    console.log(`Base SQLite: ${databasePath}`);
    console.log("Para detener el servidor, presiona Ctrl+C.");
});

for (const senal of ["SIGINT", "SIGTERM"]) {
    process.once(senal, () => {
        servidor.close(() => {
            database.close();
        });
    });
}
