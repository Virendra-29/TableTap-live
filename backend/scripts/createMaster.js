require("dotenv").config();

const bcrypt = require("bcryptjs");
const pool = require("../db");

async function createMaster() {

    try {

        const fullName = process.env.MASTER_NAME;
        const username = process.env.MASTER_USERNAME;
        const password = process.env.MASTER_PASSWORD;

        if (!fullName || !username || !password) {
            throw new Error("Master Admin credentials are missing.");
        }

        if (password.length < 12 || Buffer.byteLength(password, "utf8") > 72) {
            throw new Error("Use a password of at least 12 characters and at most 72 bytes.");
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const result = await pool.query(
            `INSERT INTO master_admins (
                full_name,
                username,
                password_hash,
                role,
                status
            )
            VALUES ($1, $2, $3, 'Super Admin', 'Active')
            ON CONFLICT (username) DO NOTHING
            RETURNING id, full_name, username`,
            [fullName.trim(), username.trim(), passwordHash]
        );

        if (result.rowCount === 0) {
            console.log("Master Admin already exists.");
            return;
        }

        console.log("Master Admin created successfully!");
        console.log(result.rows[0]);

    } catch (error) {

        console.error("Error:", error.message);
        process.exitCode = 1;

    } finally {

        await pool.end();

    }
}

createMaster();