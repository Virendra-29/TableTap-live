require("dotenv").config();

const { Pool } = require("pg");

const databaseUrl = process.env.DATABASE_URL;

if (process.env.RENDER === "true" && !databaseUrl) {
    throw new Error("DATABASE_URL is missing on Render.");
}

const pool = new Pool(
    databaseUrl
        ? {
            // ONLINE DATABASE - NEON
            connectionString: databaseUrl,
            enableChannelBinding: true,
            max: 10,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 15000
        }
        : {
            // LOCAL DATABASE
            host: process.env.DB_HOST,
            port: Number(process.env.DB_PORT || 5432),
            database: process.env.DB_NAME,
            user: process.env.DB_USER,
            password: process.env.DB_PASSWORD
        }
);

pool.on("error", (error) => {
    console.error("Database connection error:", error.message);
});

module.exports = pool;