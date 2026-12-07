"use strict";

const { spawn } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT debe ser un número entre 1 y 65535.");
}

const configuredHost = process.env.HOST ||
    (process.env.DATABASE_URL ? "0.0.0.0" : "127.0.0.1");
const host = configuredHost === "0.0.0.0" || configuredHost === "::"
    ? "127.0.0.1"
    : configuredHost;
const urlHost = host.includes(":") ? `[${host}]` : host;
const appUrl = new URL(`http://${urlHost}:${port}`);
const apiUrl = new URL("/api/ranking", appUrl);
const server = spawn(process.execPath, [path.join(__dirname, "servidor.js")], {
    cwd: __dirname,
    stdio: "inherit"
});

let attempts = 0;
let serverReady = false;
let startupFailed = false;

server.once("error", error => {
    startupFailed = true;
    console.error("No se pudo iniciar Node.js:", error.message);
    process.exitCode = 1;
});

server.once("exit", (code, signal) => {
    if (!serverReady) {
        startupFailed = true;
        console.error(
            `El servidor terminó antes de estar listo${signal ? ` (${signal})` : ""}.`
        );
        process.exitCode = code || 1;
    } else if (code) {
        process.exitCode = code;
    }
});

function abrirNavegador() {
    const lanzadores = {
        win32: ["rundll32.exe", ["url.dll,FileProtocolHandler", appUrl.href]],
        darwin: ["open", [appUrl.href]],
        linux: ["xdg-open", [appUrl.href]]
    };
    const lanzador = lanzadores[process.platform];
    if (!lanzador) {
        console.log(`Abre esta dirección en tu navegador: ${appUrl.href}`);
        return;
    }

    const navegador = spawn(lanzador[0], lanzador[1], {
        detached: true,
        stdio: "ignore",
        windowsHide: true
    });
    navegador.once("error", error => {
        console.error("No se pudo abrir el navegador:", error.message);
        console.log(`Abre esta dirección manualmente: ${appUrl.href}`);
    });
    navegador.unref();
}

function comprobarServidor() {
    if (startupFailed || server.exitCode !== null || serverReady) {
        return;
    }

    const request = http.get(apiUrl, response => {
        response.resume();
        if (response.statusCode === 200) {
            serverReady = true;
            console.log(`Abriendo MAZE RUSH: ${appUrl.href}`);
            abrirNavegador();
            return;
        }
        reintentar();
    });

    request.setTimeout(2000, () => {
        request.destroy(new Error("Tiempo de espera agotado."));
    });
    request.once("error", reintentar);
}

function reintentar() {
    if (startupFailed || server.exitCode !== null || serverReady) {
        return;
    }
    attempts += 1;
    if (attempts >= 60) {
        console.error("El servidor no respondió después de 30 segundos.");
        server.kill();
        process.exitCode = 1;
        return;
    }
    setTimeout(comprobarServidor, 500);
}

comprobarServidor();
