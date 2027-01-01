require("dotenv").config();

const { startReconciliation } =
    require("./reconciliation");

const express = require("express");
const path = require("path");
const pool = require("./db");

// API ROUTES
const renewalRoutes = require("./routes/renewal");
const authRoutes = require("./routes/auth");
const masterRoutes = require("./routes/master");
const cafeRoutes = require("./routes/cafe");
const publicRoutes = require("./routes/public");
const paymentRoutes = require("./routes/payments");
const webhookRoutes = require("./routes/webhooks");

const app = express();

const PORT = Number(process.env.PORT || 5001);
const FRONTEND = path.resolve(__dirname, "..");

// SECURITY

if (!process.env.JWT_SECRET ||
    process.env.JWT_SECRET.length < 64) {

    throw new Error("JWT_SECRET is missing or too short.");
}

app.disable("x-powered-by");
app.use("/api/webhooks", webhookRoutes);
app.use("/api/cafe", express.json({ limit: "200kb" }));

app.use(express.json({ limit: "100kb" }));

app.use("/api", (req, res, next) => {

    res.set("Cache-Control", "no-store");

    next();
});

// REGISTER API ROUTES


app.use("/api/auth", authRoutes);
app.use("/api/master", masterRoutes);
app.use("/api/cafe", cafeRoutes);
app.use("/api/public", publicRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/renewal", renewalRoutes);
// SERVER STATUS

app.get("/", (req, res) => {

    res.json({
        ok: true,
        service: "TableTap Backend API",
        version: "3.0",
        status: "Running"
    });
});

// POSTGRESQL CONNECTION TEST

app.get("/db-test", async (req, res) => {

    try {

        const result = await pool.query(
            "SELECT current_database() AS database, NOW() AS time"
        );

        res.json({
            ok: true,
            message: "PostgreSQL connected successfully",
            ...result.rows[0]
        });

    } catch (error) {

        console.error(error.message);

        res.status(500).json({
            ok: false,
            message: "Database connection failed"
        });
    }
});

// ADMIN PAGE

app.get("/admin.html", (req, res) => {

    res.set("Cache-Control", "no-store");

    res.sendFile(
        path.join(FRONTEND, "admin.html")
    );
});

// CUSTOMER PAGE

app.get("/index.html", (req, res) => {

    res.set("Cache-Control", "no-store");

    res.sendFile(
        path.join(FRONTEND, "index.html")
    );
});

// CSS FILES

app.use("/css", express.static(
    path.join(FRONTEND, "css"),
    {
        dotfiles: "deny",
        index: false
    }
));

// JAVASCRIPT FILES

app.use("/js", express.static(
    path.join(FRONTEND, "js"),
    {
        dotfiles: "deny",
        index: false
    }
));

// API NOT FOUND

app.use("/api", (req, res) => {

    res.status(404).json({
        ok: false,
        message: "API not found."
    });
});

// GLOBAL ERROR HANDLER

app.use((error, req, res, next) => {

    console.error("Server error:", error.message);

    if (res.headersSent) {
        return next(error);
    }

    res.status(error.status || 500).json({
        ok: false,
        message: "Server request failed."
    });
});

// START SERVER

app.listen(PORT, process.env.RENDER === "true" ? "0.0.0.0" : "127.0.0.1", () => {
    startReconciliation();
    console.log("========================================");
    console.log("TableTap Backend Server Running");
    console.log(`Port: ${PORT}`);
    console.log("========================================");

    console.log(
        `Admin: http://127.0.0.1:${PORT}/admin.html`
    );

    console.log(
        `Customer: http://127.0.0.1:${PORT}/index.html?cafe=C001`
    );

    console.log(
        `Database: http://127.0.0.1:${PORT}/db-test`
    );

    console.log("========================================");
});