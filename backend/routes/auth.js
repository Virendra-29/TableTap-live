const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const pool = require("../db");

const router = express.Router();

// Generate Login Token
function generateToken(payload) {
    return jwt.sign(
        payload,
        process.env.JWT_SECRET,
        {
            algorithm: "HS256",
            expiresIn: process.env.JWT_EXPIRES_IN || "6h"
        }
    );
}

// MASTER ADMIN LOGIN
router.post("/master/login", async (req, res) => {

    try {

        const { username, password } = req.body;

        if (
            typeof username !== "string" ||
            typeof password !== "string" ||
            !username.trim() ||
            !password
        ) {
            return res.status(400).json({
                ok: false,
                message: "Username and password are required."
            });
        }

        const result = await pool.query(
            `SELECT * FROM master_admins
             WHERE username = $1
             AND status = 'Active'`,
            [username.trim()]
        );

        const admin = result.rows[0];

        if (!admin || !(await bcrypt.compare(
            password, admin.password_hash
        ))) {
            return res.status(401).json({
                ok: false,
                message: "Invalid username or password."
            });
        }

        const token = generateToken({
            id: admin.id,
            role: "master",
            username: admin.username
        });

        await pool.query(
            `UPDATE master_admins
             SET last_login = NOW()
             WHERE id = $1`,
            [admin.id]
        );

        res.json({
            ok: true,
            message: "Login successful",
            token,
            role: "master",
            admin: {
                id: admin.id,
                name: admin.full_name,
                username: admin.username
            }
        });

    } catch (error) {

        console.error("Master login error:", error.message);

        res.status(500).json({
            ok: false,
            message: "Server error."
        });

    }

});

// CAFE OWNER LOGIN
router.post("/cafe/login", async (req, res) => {

    try {

        const { username, password } = req.body;

        if (
            typeof username !== "string" ||
            typeof password !== "string" ||
            !username.trim() ||
            !password
        ) {
            return res.status(400).json({
                ok: false,
                message: "Username and password are required."
            });
        }

        const result = await pool.query(
            `SELECT * FROM cafes
             WHERE username = $1
             AND status = 'Active'`,
            [username.trim()]
        );

        const cafe = result.rows[0];

        if (!cafe || !(await bcrypt.compare(
            password, cafe.password_hash
        ))) {
            return res.status(401).json({
                ok: false,
                message: "Invalid username or password."
            });
        }

        const token = generateToken({
            id: cafe.id,
            cafeId: cafe.cafe_id,
            role: "cafe",
            username: cafe.username
        });

        res.json({
            ok: true,
            message: "Login successful",
            token,
            role: "cafe",
            cafe: {
                cafeId: cafe.cafe_id,
                cafeName: cafe.cafe_name,
                ownerName: cafe.owner_name,
                plan: cafe.plan,
                planExpiryDate: cafe.plan_expiry_date
            }
        });

    } catch (error) {

        console.error("Cafe login error:", error.message);

        res.status(500).json({
            ok: false,
            message: "Server error."
        });

    }

});

module.exports = router;