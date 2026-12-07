PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS Jugadores (
    ID_Jugador INTEGER PRIMARY KEY AUTOINCREMENT,
    Nombre TEXT NOT NULL
        CHECK (length(trim(Nombre)) BETWEEN 1 AND 50)
);

CREATE TABLE IF NOT EXISTS Cuentas (
    ID_Cuenta INTEGER PRIMARY KEY AUTOINCREMENT,
    ID_Jugador INTEGER NOT NULL UNIQUE,
    Usuario TEXT NOT NULL COLLATE NOCASE UNIQUE
        CHECK (length(trim(Usuario)) BETWEEN 3 AND 30),
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    FOREIGN KEY (ID_Jugador) REFERENCES Jugadores (ID_Jugador)
        ON UPDATE CASCADE
        ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS Sesiones (
    token_hash TEXT PRIMARY KEY,
    ID_Jugador INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (ID_Jugador) REFERENCES Jugadores (ID_Jugador)
        ON UPDATE CASCADE
        ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS Partidas (
    ID_Partida INTEGER PRIMARY KEY AUTOINCREMENT,
    ID_Jugador INTEGER NOT NULL,
    Nivel INTEGER NOT NULL CHECK (Nivel BETWEEN 1 AND 5),
    tiempo_inicio TEXT NOT NULL,
    tiempo_final TEXT NOT NULL,
    tiempo_total INTEGER NOT NULL CHECK (tiempo_total >= 0),
    intentos INTEGER NOT NULL DEFAULT 0 CHECK (intentos >= 0),
    errores INTEGER NOT NULL DEFAULT 0 CHECK (errores >= 0),
    puntuacion INTEGER NOT NULL DEFAULT 0 CHECK (puntuacion >= 0),
    record INTEGER NOT NULL DEFAULT 0 CHECK (record IN (0, 1)),
    resultado TEXT NOT NULL CHECK (length(trim(resultado)) > 0),
    FOREIGN KEY (ID_Jugador) REFERENCES Jugadores (ID_Jugador)
        ON UPDATE CASCADE
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_partidas_jugador_puntuacion
    ON Partidas (ID_Jugador, puntuacion DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_jugadores_nombre_unico
    ON Jugadores (lower(trim(Nombre)));
