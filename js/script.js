
/* ==================================================
   MAZE RUSH
   Funciones e interacciones de la página
   ================================================== */

"use strict";


// ==================== ELEMENTOS HTML ====================

const btnTema = document.getElementById("btnTema");
const formSesion = document.getElementById("formSesion");
const formRegistro = document.getElementById("formRegistro");
const nombreJugador = document.getElementById("nombreJugador");
const usuarioSesion = document.getElementById("usuarioSesion");
const usuarioRegistro = document.getElementById("usuarioRegistro");
const contrasenaSesion = document.getElementById("contrasenaSesion");
const contrasenaRegistro = document.getElementById("contrasenaRegistro");
const selectorAcceso = document.getElementById("selectorAcceso");
const panelSesionActiva = document.getElementById("panelSesionActiva");
const mensajeSesion = document.getElementById("mensajeSesion");
const mensajeAcceso = document.getElementById("mensajeAcceso");
const btnModoSesion = document.getElementById("btnModoSesion");
const btnModoRegistro = document.getElementById("btnModoRegistro");
const btnCerrarSesion = document.getElementById("btnCerrarSesion");
const zonaJuego = document.getElementById("zonaJuego");
const iframeJuego = document.getElementById("iframeJuego");
const tokenSesionKey = "maze_rush_session";
const hostLocal = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const apiBaseUrlLocal = hostLocal && /^55\d{2}$/.test(location.port)
    ? "http://127.0.0.1:3000"
    : "";
const apiBaseUrl = String(window.MAZE_RUSH_API_URL || apiBaseUrlLocal)
    .replace(/\/+$/, "");

function prepararJuego() {
    if (!iframeJuego || iframeJuego.dataset.cargado === "true") {
        return;
    }

    const rutaJuego = iframeJuego.dataset.src;
    if (!rutaJuego) {
        throw new Error("No se encontró la ruta del videojuego.");
    }

    iframeJuego.loading = "eager";
    iframeJuego.src = apiBaseUrlLocal
        ? `${apiBaseUrlLocal}/${rutaJuego.replace(/^\/+/, "")}`
        : rutaJuego;
    iframeJuego.dataset.cargado = "true";
}

let jugadorActual = "";
let jugadorIdActual = null;
let partidaActual = null;
let tokenSesion = sessionStorage.getItem(tokenSesionKey) || "";
const intentosPorNivel = Object.create(null);

// ==================== NAVEGACIÓN ====================

function mostrarPantalla(id) {

    const pantallas = document.querySelectorAll(".pantalla");
    const destino = document.getElementById(id);

    // Verifica que la pantalla exista.
    if (!destino) {
        return;
    }

    // Muestra únicamente la pantalla seleccionada.
    pantallas.forEach(pantalla => {

        pantalla.classList.toggle(
            "activa",
            pantalla.id === id
        );

    });

    // Actualiza el enlace seleccionado del menú.
    document.querySelectorAll("[data-pantalla]").forEach(enlace => {

        enlace.classList.toggle(
            "activo",
            enlace.dataset.pantalla === id
        );

    });

    // Actualiza la dirección de la página.
    history.replaceState(null, "", "#" + id);

    // Regresa al inicio de la pantalla.
    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });

    if (
        id === "pantalla-jugar" &&
        jugadorIdActual &&
        zonaJuego &&
        !zonaJuego.hidden
    ) {
        prepararJuego();
    }

    if (id === "pantalla-ranking") {
        cargarDatosPartidas();
    }

}


// ==================== EVENTOS DEL MENÚ ====================

document.querySelectorAll("[data-pantalla]").forEach(enlace => {

    enlace.addEventListener("click", event => {

        event.preventDefault();

        mostrarPantalla(enlace.dataset.pantalla);

    });

});


// Permite que otros enlaces internos abran
// la pantalla donde se encuentra su contenido.

document.querySelectorAll('a[href^="#"]').forEach(enlace => {

    // Evita repetir el evento en los enlaces del menú.
    if (enlace.dataset.pantalla) {
        return;
    }

    enlace.addEventListener("click", event => {

        const selector = enlace.getAttribute("href");
        const destino = document.querySelector(selector);

        const pantalla = destino
            ? destino.closest(".pantalla")
            : null;

        if (pantalla) {

            event.preventDefault();

            mostrarPantalla(pantalla.id);

        }

    });

});


// ==================== MODO CLARO Y OSCURO ====================

if (btnTema) {

    btnTema.addEventListener("click", () => {

        // Cambia la clase del body.
        document.body.classList.toggle("modo-claro");

        const modoClaro = document.body.classList.contains(
            "modo-claro"
        );

        // Actualiza el texto del botón.
        btnTema.textContent = modoClaro
            ? "🌙 Modo oscuro"
            : "☀ Modo claro";

    });

}



/* ==================== CUENTAS Y SESIONES ==================== */

async function solicitarApi(ruta, opciones = {}) {
    const estaEnGitHubPages = location.hostname === "github.io" ||
        location.hostname.endsWith(".github.io");
    if (!apiBaseUrl && estaEnGitHubPages) {
        throw new Error("Falta configurar la URL del servidor en js/config.js.");
    }

    let respuesta;
    const headers = new Headers(opciones.headers || {});
    if (tokenSesion) {
        headers.set("Authorization", `Bearer ${tokenSesion}`);
    }

    try {
        respuesta = await fetch(`${apiBaseUrl}${ruta}`, {
            ...opciones,
            headers
        });
    } catch (error) {
        if (apiBaseUrlLocal && apiBaseUrl === apiBaseUrlLocal) {
            throw new Error(
                'No se pudo conectar con la API. Ejecuta "npm run start:local" en la carpeta Proyecto.'
            );
        }
        throw new Error(`No se pudo conectar con el servidor: ${error.message}`);
    }

    let datos;
    try {
        datos = await respuesta.json();
    } catch {
        if (!respuesta.headers.get("content-type")?.includes("application/json")) {
            throw new Error(
                'El servidor respondió con una página web, no con la API. Ejecuta "npm run start:local" y abre MAZE RUSH desde el navegador que se abre.'
            );
        }
        throw new Error("La API devolvió JSON no válido.");
    }

    if (!respuesta.ok) {
        const error = new Error(datos.error || "La solicitud no pudo completarse.");
        error.status = respuesta.status;
        throw error;
    }
    return datos;
}

function guardarTokenSesion(token) {
    tokenSesion = typeof token === "string" ? token : "";
    if (tokenSesion) {
        sessionStorage.setItem(tokenSesionKey, tokenSesion);
    } else {
        sessionStorage.removeItem(tokenSesionKey);
    }
}

function cambiarModoAcceso(modo) {
    const registroActivo = modo === "registro";
    formSesion.hidden = registroActivo;
    formRegistro.hidden = !registroActivo;
    btnModoSesion.setAttribute("aria-pressed", String(!registroActivo));
    btnModoRegistro.setAttribute("aria-pressed", String(registroActivo));
    mensajeAcceso.textContent = "";
}

function mostrarSesion(perfil, mensaje) {
    jugadorActual = perfil.Nombre;
    jugadorIdActual = Number(perfil.ID_Jugador);
    partidaActual = null;
    formSesion.hidden = true;
    formRegistro.hidden = true;
    selectorAcceso.hidden = true;
    panelSesionActiva.hidden = false;
    mensajeSesion.textContent = mensaje;
    mensajeAcceso.textContent = "";
    formSesion.reset();
    formRegistro.reset();

    if (zonaJuego) {
        zonaJuego.hidden = false;
    }

    mostrarPantalla("pantalla-inicio");
    cargarDatosPartidas();
}

function mostrarAcceso(mensaje) {
    guardarTokenSesion("");
    jugadorActual = "";
    jugadorIdActual = null;
    partidaActual = null;
    Object.keys(intentosPorNivel).forEach(nivel => {
        delete intentosPorNivel[nivel];
    });
    panelSesionActiva.hidden = true;
    selectorAcceso.hidden = false;
    zonaJuego.hidden = true;
    cambiarModoAcceso("sesion");
    mensajeAcceso.textContent = mensaje;
    mostrarPantalla("pantalla-jugar");
    cargarHistorial();
}

if (btnModoSesion) {
    btnModoSesion.addEventListener("click", () => cambiarModoAcceso("sesion"));
}

if (btnModoRegistro) {
    btnModoRegistro.addEventListener("click", () => cambiarModoAcceso("registro"));
}

if (formSesion) {
    formSesion.addEventListener("submit", async event => {
        event.preventDefault();
        const boton = formSesion.querySelector('button[type="submit"]');
        boton.disabled = true;
        mensajeAcceso.textContent = "Iniciando sesión...";

        try {
            const perfil = await solicitarApi("/api/sesion", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    usuario: usuarioSesion.value.trim(),
                    contrasena: contrasenaSesion.value
                })
            });
            guardarTokenSesion(perfil.token);
            mostrarSesion(perfil, `Sesión iniciada. Hola, ${perfil.Nombre}.`);
        } catch (error) {
            mensajeAcceso.textContent = error.message;
        } finally {
            boton.disabled = false;
        }
    });
}

if (formRegistro) {
    formRegistro.addEventListener("submit", async event => {
        event.preventDefault();
        const boton = formRegistro.querySelector('button[type="submit"]');
        boton.disabled = true;
        mensajeAcceso.textContent = "Creando cuenta...";

        try {
            const perfil = await solicitarApi("/api/registro", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    usuario: usuarioRegistro.value.trim(),
                    nombre: nombreJugador.value.trim(),
                    contrasena: contrasenaRegistro.value
                })
            });
            guardarTokenSesion(perfil.token);
            const mensaje = perfil.historialVinculado
                ? `Cuenta creada. Se vinculó tu historial anterior, ${perfil.Nombre}.`
                : `Cuenta creada. ¡Bienvenido a MAZE RUSH, ${perfil.Nombre}!`;
            mostrarSesion(perfil, mensaje);
        } catch (error) {
            mensajeAcceso.textContent = error.message;
        } finally {
            boton.disabled = false;
        }
    });
}

if (btnCerrarSesion) {
    btnCerrarSesion.addEventListener("click", async () => {
        btnCerrarSesion.disabled = true;
        try {
            await solicitarApi("/api/cerrar-sesion", { method: "POST" });
            guardarTokenSesion("");
            mostrarAcceso("Sesión cerrada.");
        } catch (error) {
            mensajeSesion.textContent = `No se pudo cerrar la sesión: ${error.message}`;
        } finally {
            btnCerrarSesion.disabled = false;
        }
    });
}

async function cargarSesionActual() {
    if (!tokenSesion) {
        return;
    }

    try {
        const perfil = await solicitarApi("/api/sesion");
        mostrarSesion(perfil, `Sesión activa. Hola, ${perfil.Nombre}.`);
    } catch (error) {
        if (error.status === 401) {
            guardarTokenSesion("");
            return;
        }
        console.error("No se pudo recuperar la sesión:", error);
        mensajeAcceso.textContent = error.message;
    }
}

function guardarEstadoPartida(event) {
    if (
        !iframeJuego ||
        event.source !== iframeJuego.contentWindow ||
        !event.data ||
        event.data.tipo !== "maze-rush-state" ||
        !jugadorIdActual ||
        !zonaJuego ||
        zonaJuego.hidden
    ) {
        return;
    }

    const fondo = String(event.data.fondo || "").toLowerCase();
    const nivelEnFondo = /^nivel([1-5])$/.exec(fondo);
    const nivel = nivelEnFondo ? Number(nivelEnFondo[1]) : null;
    const marcaTiempo = Number(event.data.marcaTiempo) || Date.now();

    if (nivel) {
        if (!partidaActual || partidaActual.nivel !== nivel) {
            const intentos = (intentosPorNivel[nivel] || 0) + 1;
            intentosPorNivel[nivel] = intentos;
            partidaActual = {
                nivel,
                inicio: new Date(marcaTiempo),
                inicioMs: marcaTiempo,
                intentos,
                errores: 0,
                puntuacion: 0,
                guardando: false,
                reintentarDespues: 0
            };
        }

        partidaActual.errores = Math.max(
            partidaActual.errores,
            Math.floor(Number(event.data.errores) || 0)
        );
        partidaActual.puntuacion = Math.max(
            partidaActual.puntuacion,
            Math.floor(Number(event.data.puntos) || 0)
        );
        return;
    }

    const resultadosFondo = {
        ganaste: "ganado",
        juegocompletado: "ganado",
        atrapado: "perdido",
        tiempo: "perdido"
    };
    const resultado = resultadosFondo[fondo];

    if (
        !resultado ||
        !partidaActual ||
        partidaActual.guardando ||
        Date.now() < partidaActual.reintentarDespues
    ) {
        return;
    }

    const finalMs = Math.max(marcaTiempo, partidaActual.inicioMs);
    const datosPartida = {
        Nivel: partidaActual.nivel,
        tiempo_inicio: partidaActual.inicio.toISOString(),
        tiempo_final: new Date(finalMs).toISOString(),
        tiempo_total: Math.round((finalMs - partidaActual.inicioMs) / 1000),
        intentos: partidaActual.intentos,
        errores: Math.max(
            partidaActual.errores,
            Math.floor(Number(event.data.errores) || 0)
        ),
        puntuacion: Math.max(
            partidaActual.puntuacion,
            Math.floor(Number(event.data.puntos) || 0)
        ),
        resultado
    };

    guardarResultadoPartida(partidaActual, datosPartida);
}

window.addEventListener("message", guardarEstadoPartida);

async function guardarResultadoPartida(partida, datosPartida) {
    partida.guardando = true;
    partida.reintentarDespues = Date.now() + 5000;

    try {
        const resultadoGuardado = await solicitarApi("/api/partidas", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(datosPartida)
        });

        mostrarResultados({
            puntos: datosPartida.puntuacion,
            nivel: datosPartida.Nivel,
            tiempo: formatearTiempo(datosPartida.tiempo_total),
            resultado: resultadoGuardado.record
                ? `${datosPartida.resultado} · nuevo récord`
                : datosPartida.resultado
        });
        mensajeSesion.textContent = "Resultado de la partida guardado en SQLite.";

        if (partidaActual === partida) {
            partidaActual = null;
        }

        cargarDatosPartidas();
    } catch (error) {
        console.error("Error al guardar el resultado de Scratch:", error);
        partida.guardando = false;
        if (error.status === 401) {
            mostrarAcceso("Tu sesión expiró. Inicia sesión de nuevo para continuar.");
            return;
        }
        mensajeSesion.textContent =
            `No se pudo guardar el resultado en SQLite: ${error.message}`;
    }
}

function formatearTiempo(segundos) {
    const minutos = Math.floor(segundos / 60);
    const resto = segundos % 60;
    return `${minutos}:${String(resto).padStart(2, "0")}`;
}

function mostrarFilasTabla(idTabla, filas, columnas, mensajeVacio) {
    const cuerpo = document.getElementById(idTabla);
    if (!cuerpo) {
        return;
    }

    cuerpo.replaceChildren();

    if (filas.length === 0) {
        const fila = document.createElement("tr");
        const celda = document.createElement("td");
        celda.colSpan = columnas.length;
        celda.textContent = mensajeVacio;
        fila.appendChild(celda);
        cuerpo.appendChild(fila);
        return;
    }

    filas.forEach((datos, indiceFila) => {
        const fila = document.createElement("tr");
        columnas.forEach(columna => {
            const celda = document.createElement("td");
            celda.textContent = String(columna(datos, indiceFila));
            fila.appendChild(celda);
        });
        cuerpo.appendChild(fila);
    });
}

async function cargarRanking() {
    try {
        const ranking = await solicitarApi("/api/ranking");

        mostrarFilasTabla(
            "tablaRanking",
            ranking,
            [
                (fila, indice) => indice + 1,
                fila => fila.Nombre,
                fila => fila.puntuacion,
                fila => fila.Nivel,
                fila => formatearTiempo(fila.tiempo_total)
            ],
            "Todavía no hay resultados guardados."
        );
    } catch (error) {
        console.error("Error al cargar el ranking:", error);
        mostrarFilasTabla(
            "tablaRanking",
            [],
            [() => "", () => "", () => "", () => "", () => ""],
            `No se pudo cargar el ranking. ${error.message}`
        );
    }
}

async function cargarHistorial() {
    if (!jugadorIdActual) {
        mostrarFilasTabla(
            "tablaHistorial",
            [],
            [() => "", () => "", () => "", () => "", () => ""],
            "Inicia sesión para consultar tu historial."
        );
        return;
    }

    try {
        const historial = await solicitarApi("/api/historial");
        mostrarFilasTabla(
            "tablaHistorial",
            historial,
            [
                fila => fila.Nombre,
                fila => fila.Juego,
                fila => fila.puntuacion,
                fila => fila.resultado,
                fila => new Date(fila.Fecha).toLocaleString("es-MX")
            ],
            "Todavía no hay partidas guardadas."
        );
    } catch (error) {
        console.error("Error al cargar el historial:", error);
        if (error.status === 401) {
            mostrarAcceso("Tu sesión expiró. Inicia sesión de nuevo.");
            return;
        }
        mostrarFilasTabla(
            "tablaHistorial",
            [],
            [() => "", () => "", () => "", () => "", () => ""],
            `No se pudo cargar el historial. ${error.message}`
        );
    }
}

function cargarDatosPartidas() {
    cargarRanking();
    cargarHistorial();
}

// ==================== MOSTRAR RESULTADOS ====================

function mostrarResultados(datos) {

    // Verifica que se reciban datos.
    if (!datos || typeof datos !== "object") {
        return;
    }

    const puntos = document.getElementById("resultadoPuntos");
    const nivel = document.getElementById("resultadoNivel");
    const tiempo = document.getElementById("resultadoTiempo");
    const estado = document.getElementById("resultadoEstado");

    // Actualiza cada resultado.
    if (puntos) {
        puntos.textContent = datos.puntos ?? "--";
    }

    if (nivel) {
        nivel.textContent = datos.nivel ?? "--";
    }

    if (tiempo) {
        tiempo.textContent = datos.tiempo ?? "--";
    }

    if (estado) {
        estado.textContent = datos.resultado ?? "--";
    }

}


// Permite que el videojuego u otro código
// pueda llamar a esta función.
window.mostrarResultados = mostrarResultados;


// ==================== INICIAR LA PÁGINA ====================

window.addEventListener("DOMContentLoaded", () => {

    mostrarPantalla("pantalla-jugar");

    console.log("MAZE RUSH está listo.");
    cargarSesionActual();

});
