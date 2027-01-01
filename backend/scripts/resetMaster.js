const bcrypt = require("bcryptjs");
const pool = require("../db");

async function resetMaster() {

    try {

        const oldUsername = process.env.OLD_USERNAME?.trim();
        const newUsername = process.env.NEW_USERNAME?.trim();
        const newPassword = process.env.NEW_PASSWORD;

        if (!oldUsername || !newUsername || !newPassword) {
            throw new Error("All fields are required.");
        }

        if (
            newPassword.length < 12 ||
            Buffer.byteLength(newPassword, "utf8") > 72
        ) {
            throw new Error("Password must be 12 characters or longer, max 72 bytes.");
        }

        const passwordHash = await bcrypt.hash(
            newPassword, 12
        );

        const result = await pool.query(
            `UPDATE master_admins
             SET username = $1,
                 password_hash = $2,
                 updated_at = NOW()
             WHERE username = $3
             RETURNING id, username`,
            [newUsername, passwordHash, oldUsername]
        );

        if (!result.rowCount) {
            throw new Error("Master Admin account not found.");
        }

        console.log("Master Admin updated successfully!");
        console.log(result.rows[0]);

    } catch (error) {

        console.error(error.message);
        process.exitCode = 1;

    } finally {

        await pool.end();

    }

}

resetMaster();