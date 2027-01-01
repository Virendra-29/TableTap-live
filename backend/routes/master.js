
const express = require("express");
const bcrypt = require("bcryptjs");
const pool = require("../db");

const {
    authenticateToken,
    requireMaster
} = require("../middleware/auth");

const router = express.Router();

const PLANS = ["Trial", "Basic", "Pro", "Premium"];
const STATUSES = ["Active", "Inactive", "Suspended"];

const FIELDS = `
    id, cafe_id, cafe_name, owner_name, username,
    phone, email, address, logo_url, status, plan,
    plan_start_date, plan_expiry_date,
    online_payment, cash_payment,
    cashfree_enabled, created_at
`;

function fail(message, status = 400) {
    throw Object.assign(new Error(message), {
        httpStatus: status
    });
}

function clean(value, label, max, required = false) {

    if (value == null && !required) return null;

    if (typeof value !== "string") {
        fail(label + " must be text.");
    }

    const result = value.trim();

    if (required && !result) {
        fail(label + " is required.");
    }

    if (result.length > max) {
        fail(label + " is too long.");
    }

    return result || null;
}

function checkPassword(password) {

    if (
        typeof password !== "string" ||
        password.length < 12 ||
        !password.trim() ||
        Buffer.byteLength(password, "utf8") > 72
    ) {
        fail("Password must contain at least 12 characters and at most 72 bytes.");
    }
}

function indiaDate(value) {

    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date(value));

    const get = type =>
        parts.find(p => p.type === type).value;

    return get("year") + "-" +
           get("month") + "-" +
           get("day");
}

function validateDate(value) {

    if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        value.startsWith("0000-")
    ) {
        fail("Select valid subscription dates.");
    }

    const date = new Date(value + "T00:00:00Z");

    if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
    ) {
        fail("Invalid subscription date.");
    }

    return value;
}

function getSubscription(row, now = Date.now()) {

    const today = indiaDate(now);

    const start = row.plan_start_date
        ? new Date(row.plan_start_date).getTime()
        : NaN;

    const end = row.plan_expiry_date
        ? new Date(row.plan_expiry_date).getTime()
        : NaN;

    const startDate = Number.isFinite(start)
        ? indiaDate(start)
        : null;

    const expiryDate = Number.isFinite(end)
        ? indiaDate(end - 1)
        : null;

    let status;
    let remainingDays = null;

    if (!row.plan_start_date && !row.plan_expiry_date) {

        status = "Not configured";

    } else if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        end <= start
    ) {

        status = "Invalid dates";

    } else if (now < start) {

        status = "Scheduled";

    } else if (now >= end) {

        status = "Expired";

    } else {

        status = "Active";

        remainingDays = Math.max(
            0,
            Math.round(
                (
                    Date.parse(expiryDate + "T00:00:00Z") -
                    Date.parse(today + "T00:00:00Z")
                ) / 86400000
            )
        );

    }

    return {
        status,
        startDate,
        expiryDate,
        today,
        remainingDays,
        orderingAvailable:
            row.status === "Active" &&
            status === "Active"
    };
}

function publicCafe(row) {

    return {
        id: row.id,
        cafeId: row.cafe_id,
        cafeName: row.cafe_name,
        ownerName: row.owner_name,
        username: row.username,
        phone: row.phone,
        email: row.email,
        address: row.address,
        logoUrl: row.logo_url,
        status: row.status,
        plan: row.plan,
        planStartDate: row.plan_start_date,
        planExpiryDate: row.plan_expiry_date,
        onlinePayment: row.online_payment ? "Yes" : "No",
        cashPayment: row.cash_payment ? "Yes" : "No",
        cashfreeEnabled: row.cashfree_enabled,
        createdAt: row.created_at,
        subscription: getSubscription(row)
    };
}

function handle(handler) {

    return async (req, res) => {

        try {

            await handler(req, res);

        } catch (error) {

            if (error.httpStatus) {
                return res.status(error.httpStatus).json({
                    ok: false,
                    message: error.message
                });
            }

            if (error.code === "23505") {
                return res.status(409).json({
                    ok: false,
                    message: "Username or Cafe ID already exists."
                });
            }

            console.error(error.message);

            res.status(500).json({
                ok: false,
                message: "Unable to complete request."
            });

        }

    };
}

// MASTER ADMIN SECURITY

router.use(authenticateToken);
router.use(requireMaster);

router.use(async (req, res, next) => {

    try {

        const result = await pool.query(
            `SELECT id FROM master_admins
             WHERE id = $1
             AND username = $2
             AND status = 'Active'`,
            [req.user.id, req.user.username]
        );

        if (!result.rowCount) {
            return res.status(401).json({
                ok: false,
                message: "Master Admin session is invalid."
            });
        }

        next();

    } catch (error) {

        res.status(500).json({
            ok: false,
            message: "Unable to verify account."
        });

    }

});

// GET ALL CAFES

router.get("/cafes", handle(async (req, res) => {

    const result = await pool.query(`
        SELECT ${FIELDS}
        FROM cafes
        ORDER BY id DESC
    `);

    res.json({
        ok: true,
        total: result.rowCount,
        cafes: result.rows.map(publicCafe)
    });

}));

// MASTER DASHBOARD STATISTICS

router.get("/dashboard", handle(async (req, res) => {

    const cafes = await pool.query(`
        SELECT status, plan_start_date, plan_expiry_date
        FROM cafes
    `);

    const orders = await pool.query(`
        SELECT
            COUNT(*) AS total_orders,

            COALESCE(
                SUM(total_amount) FILTER (
                    WHERE order_status <> 'Cancelled'
                    AND (created_at AT TIME ZONE 'Asia/Kolkata')::date =
                    (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                ), 0
            ) AS today_revenue

        FROM orders
    `);

    const subscriptions = cafes.rows.map(
        row => getSubscription(row)
    );

    res.json({
        ok: true,
        totalCafes: cafes.rowCount,
        activeCafes: cafes.rows.filter(
            cafe => cafe.status === "Active"
        ).length,
        totalOrders: Number(orders.rows[0].total_orders),
        todayRevenue: Number(orders.rows[0].today_revenue),
        expiredSubscriptions: subscriptions.filter(
            sub => sub.status === "Expired"
        ).length,
        unconfiguredSubscriptions: subscriptions.filter(
            sub => ["Not configured", "Invalid dates"]
                .includes(sub.status)
        ).length
    });

}));

// CREATE NEW CAFE

router.post("/cafes", handle(async (req, res) => {

    const data = req.body || {};

    const cafeName = clean(
        data.cafeName, "Cafe name", 150, true
    );

    const ownerName = clean(
        data.ownerName, "Owner name", 150, true
    );

    const username = clean(
        data.username, "Username", 100, true
    );

    checkPassword(data.password);

    const passwordHash = await bcrypt.hash(
        data.password, 12
    );

    const plan = data.plan || "Trial";

    if (!PLANS.includes(plan)) {
        fail("Invalid subscription plan.");
    }

    let startDate = data.startDate;
    let expiryDate = data.expiryDate;

    if (
        plan === "Trial" &&
        startDate == null &&
        expiryDate == null
    ) {
        startDate = indiaDate(Date.now());

        const expiry = new Date(
            startDate + "T00:00:00Z"
        );

        expiry.setUTCDate(expiry.getUTCDate() + 6);

        expiryDate = expiry.toISOString().slice(0, 10);
    }

    startDate = validateDate(startDate);
    expiryDate = validateDate(expiryDate);

    if (expiryDate < startDate) {
        fail("Expiry cannot be before start date.");
    }

    const logoUrl = clean(data.logoUrl, "Logo URL", 2000);

    if (logoUrl) {

        let url;

        try {
            url = new URL(logoUrl);
        } catch {
            fail("Invalid logo URL.");
        }

        if (
            !["https:", "http:"].includes(url.protocol) ||
            url.username || url.password
        ) {
            fail("Use a valid HTTP or HTTPS logo URL.");
        }
    }

    const result = await pool.query(`
        INSERT INTO cafes (
            id,
            cafe_id,
            cafe_name,
            owner_name,
            username,
            password_hash,
            phone,
            email,
            address,
            logo_url,
            status,
            plan,
            plan_start_date,
            plan_expiry_date
        )

        SELECT
            new_id,

            'C' || LPAD(
                new_id::text,
                GREATEST(3, LENGTH(new_id::text)),
                '0'
            ),

            $1, $2, $3, $4, $5, $6,
            $7, $8, 'Active', $9,

            $10::date::timestamp
                AT TIME ZONE 'Asia/Kolkata',

            ($11::date + 1)::timestamp
                AT TIME ZONE 'Asia/Kolkata'

        FROM (
            SELECT nextval(
                pg_get_serial_sequence('cafes', 'id')
            ) AS new_id
        ) AS generated

        RETURNING ${FIELDS}

    `, [
        cafeName,
        ownerName,
        username,
        passwordHash,
        clean(data.phone, "Phone", 20),
        clean(data.email, "Email", 150),
        clean(data.address, "Address", 2000),
        logoUrl,
        plan,
        startDate,
        expiryDate
    ]);

    res.status(201).json({
        ok: true,
        message: "Cafe created successfully.",
        cafe: publicCafe(result.rows[0])
    });

}));

// UPDATE CAFE ACCOUNT

router.patch("/cafes/:cafeId", handle(async (req, res) => {

    const data = req.body || {};
    const fields = [];
    const values = [];

    function add(field, value) {

        values.push(value);

        fields.push(
            field + " = $" + values.length
        );
    }

    if (data.username !== undefined) {

        add(
            "username",
            clean(data.username, "Username", 100, true)
        );
    }

    if (data.password !== undefined) {

        checkPassword(data.password);

        add(
            "password_hash",
            await bcrypt.hash(data.password, 12)
        );
    }

    if (data.plan !== undefined) {

        if (!PLANS.includes(data.plan)) {
            fail("Invalid plan.");
        }

        add("plan", data.plan);
    }

    if (data.status !== undefined) {

        if (!STATUSES.includes(data.status)) {
            fail("Invalid cafe status.");
        }

        add("status", data.status);
    }

    if (!fields.length) {
        fail("No supported fields supplied.");
    }

    values.push(req.params.cafeId);

    const result = await pool.query(`
        UPDATE cafes

        SET ${fields.join(", ")},
            updated_at = NOW()

        WHERE cafe_id = $${values.length}

        RETURNING ${FIELDS}
    `, values);

    if (!result.rowCount) {
        fail("Cafe not found.", 404);
    }

    res.json({
        ok: true,
        message: "Cafe updated successfully.",
        cafe: publicCafe(result.rows[0])
    });

}));

// SUBSCRIPTION MANAGEMENT

router.patch(
    "/cafes/:cafeId/subscription",

    handle(async (req, res) => {

        const data = req.body || {};

        const startDate = validateDate(data.startDate);
        const expiryDate = validateDate(data.expiryDate);

        if (expiryDate < startDate) {
            fail("Expiry cannot be before start date.");
        }

        const result = await pool.query(`

            UPDATE cafes

            SET plan_start_date =
                $1::date::timestamp
                    AT TIME ZONE 'Asia/Kolkata',

                plan_expiry_date =
                    ($2::date + 1)::timestamp
                    AT TIME ZONE 'Asia/Kolkata',

                updated_at = NOW()

            WHERE cafe_id = $3

            RETURNING ${FIELDS}

        `, [
            startDate,
            expiryDate,
            req.params.cafeId
        ]);

        if (!result.rowCount) {
            fail("Cafe not found.", 404);
        }

        res.json({
            ok: true,
            message: "Subscription dates updated.",
            cafe: publicCafe(result.rows[0])
        });

    })

);
// ==========================================
// MASTER ADMIN - SUBSCRIPTION PAYMENT HISTORY
// ==========================================
function route(handler) {
    return async (req, res, next) => {
        try {
            await handler(req, res, next);
        } catch (error) {
            console.error("Master API Error:", error.message);

            res.status(500).json({
                ok: false,
                message: "Internal server error."
            });
        }
    };
}
router.get("/renewals", route(async (req, res) => {

    const page = Number(req.query.page || 1);

    if (!Number.isInteger(page) || page < 1 || page > 100000) {
        fail("Invalid page number.");
    }

    const limit = 25;
    const offset = (page - 1) * limit;

    const [summary, payments, plans] = await Promise.all([

        pool.query(`
            SELECT
                COUNT(*)::int AS total,

                COUNT(*) FILTER (
                    WHERE payment_status = 'Pending'
                )::int AS pending,

                COALESCE(SUM(amount) FILTER (
                    WHERE payment_status = 'Success'
                    AND renewal_applied = TRUE
                    AND gateway_environment = 'sandbox'
                    AND currency = 'INR'
                ), 0) AS sandbox_collection,

                COALESCE(SUM(amount) FILTER (
                    WHERE payment_status = 'Success'
                    AND renewal_applied = TRUE
                    AND gateway_environment = 'production'
                    AND currency = 'INR'
                ), 0) AS live_collection

            FROM subscription_payments
        `),

        pool.query(`
            SELECT
                p.subscription_payment_id,
                p.cafe_id,
                c.cafe_name,
                p.plan_name,
                p.duration_days,
                p.amount,
                p.payment_status,
                p.gateway_environment,
                p.renewal_applied,
                p.paid_at,
                p.new_expiry_date

            FROM subscription_payments p

            JOIN cafes c
                ON c.cafe_id = p.cafe_id

            ORDER BY p.id DESC

            LIMIT $1 OFFSET $2
        `, [limit, offset]),

        pool.query(`
            SELECT
                id,
                plan_name,
                billing_cycle,
                duration_days,
                price

            FROM subscription_plans

            WHERE is_active = TRUE
            AND (
                (plan_name = 'Basic' AND billing_cycle = 'Monthly')
                OR
                (plan_name = 'Pro' AND billing_cycle = 'Quarterly')
                OR
                (plan_name = 'Premium' AND billing_cycle = 'HalfYearly')
            )

            ORDER BY duration_days
        `)
    ]);

    res.json({
        ok: true,
        summary: summary.rows[0],
        payments: payments.rows,
        plans: plans.rows,
        page,
        totalPages: Math.max(
            1,
            Math.ceil(
                Number(summary.rows[0].total) / limit
            )
        )
    });
}));

// ==========================================
// MASTER ADMIN - UPDATE PLAN PRICE
// ==========================================

router.patch("/renewal-plans/:planId", route(async (req, res) => {

    const planId = Number(req.params.planId);

    const price = String(req.body?.price ?? "");

    if (
        !Number.isInteger(planId) ||
        planId < 1 ||
        !/^\d+(\.\d{1,2})?$/.test(price) ||
        Number(price) < 1 ||
        Number(price) > 9999999999.99
    ) {

        fail("Enter valid plan and price.");
    }

    const result = await pool.query(`
        UPDATE subscription_plans
        SET
            price = $2,
            updated_at = NOW()

        WHERE id = $1
        AND is_active = TRUE
        AND (
            (plan_name = 'Basic' AND billing_cycle = 'Monthly')
            OR
            (plan_name = 'Pro' AND billing_cycle = 'Quarterly')
            OR
            (plan_name = 'Premium' AND billing_cycle = 'HalfYearly')
        )

        RETURNING id, plan_name, price, duration_days
    `, [planId, price]);

    if (!result.rows.length) {

        fail("Plan not found.", 404);
    }

    res.json({
        ok: true,
        message: "Plan price updated successfully.",
        plan: result.rows[0]
    });
}));

module.exports = router;
