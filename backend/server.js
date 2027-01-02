require("dotenv").config();

const http = require("node:http");
const path = require("node:path");
const express = require("express");

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 64) {
    throw new Error("JWT_SECRET is missing or too short.");
}

const pool = require("./db");
const { startReconciliation } = require("./reconciliation");
const app = express();
const PORT = Number(process.env.PORT || 5001);
const onRender = process.env.RENDER === "true" || Boolean(process.env.RENDER_EXTERNAL_HOSTNAME);
const HOST = onRender ? "0.0.0.0" : "127.0.0.1";
const FRONTEND = path.resolve(__dirname, "..");
const revision = (process.env.RENDER_GIT_COMMIT || "").slice(0, 7);

function errorCode(err) {
    return String(err?.code || err?.name || "unknown").slice(0, 60);
}

// Idle PostgreSQL connections can fail outside a query.
if (typeof pool.on === "function") {
    pool.on("error", err => console.error("Idle PostgreSQL client error", errorCode(err)));
}

app.disable("x-powered-by");
app.use((req, res, next) => {
    const started = Date.now();
    const id = (req.get("rndr-id") || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 96);
    const page = ["/", "/admin.html", "/index.html"].includes(req.path);
    const route = page ? req.path : req.path.match(/^\/(?:api\/(?:auth|master|cafe|public|payments|webhooks|renewal)|healthz|db-test|js|css)(?=\/|$)/)?.[0] || "other";
    const log = event => console.log(JSON.stringify({
        event, id, method: req.method, route, ms: Date.now() - started,
        status: res.headersSent ? res.statusCode : undefined
    }));
    // No query strings, customer data, authorization headers or request bodies.
    if (page) log("page-start");
    res.once("close", () => {
        if (!res.writableFinished) log("disconnected");
        else if (page || res.statusCode >= 500 || Date.now() - started >= 3000) log("response");
    });
    next();
});

// Process health is independent of PostgreSQL and payment providers.
app.get("/healthz", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, revision: revision || undefined });
});

app.get("/", (_req, res) => {
    res.json({ ok: true, service: "TableTap Backend API", version: "3.0", status: "Running" });
});

app.get("/db-test", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const result = await pool.query("SELECT current_database() AS database, NOW() AS time");
        res.json({ ok: true, message: "PostgreSQL connected successfully", ...result.rows[0] });
    } catch (err) {
        console.error("Database test failed", errorCode(err));
        res.status(500).json({ ok: false, message: "Database connection failed" });
    }
});

app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});
// Webhook verification needs the original body before parsing JSON.
app.use("/api/webhooks", require("./routes/webhooks"));
app.use("/api/cafe", express.json({ limit: "200kb" }));
app.use(express.json({ limit: "100kb" }));
app.use("/api/auth", require("./routes/auth"));
app.use("/api/master", require("./routes/master"));
app.use("/api/cafe", require("./routes/cafe"));
app.use("/api/public", require("./routes/public"));
app.use("/api/payments", require("./routes/payments"));
app.use("/api/renewal", require("./routes/renewal"));

for (const file of ["admin.html", "index.html"]) {
    app.get("/" + file, (_req, res) => {
        res.set("Cache-Control", "no-store");
        res.sendFile(path.join(FRONTEND, file));
    });
}
for (const dir of ["css", "js"]) {
    app.use("/" + dir, express.static(path.join(FRONTEND, dir), {
        dotfiles: "deny", index: false
    }));
}

app.use("/api", (_req, res) => {
    res.status(404).json({ ok: false, message: "API not found." });
});

app.use((err, req, res, next) => {
    console.error("Server request failed", errorCode(err));
    if (res.headersSent) return next(err);
    const status = Number(err.status || err.statusCode);
    res.status(Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500)
        .json({ ok: false, message: "Server request failed." });
});

// Give the proxy longer to reuse idle connections. Keep header reads bounded.
const server = http.createServer(app);
server.keepAliveTimeout = 65000;
server.headersTimeout = 70000;

server.listen(PORT, HOST, () => {
    console.log("TableTap listening", HOST, PORT, "revision", revision || "local");
    startReconciliation();
});

// Allow in-flight HTTP requests to finish on a deploy or instance stop.
process.once("SIGTERM", () => {
    console.log("SIGTERM received, draining HTTP requests");
    const deadline = setTimeout(() => process.exit(1), 25000);
    deadline.unref();
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
});
