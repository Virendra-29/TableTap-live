const express = require("express");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const pool = require("../db");
const cashfree = require("../cashfree");

const router = express.Router();

function sameAmount(a, b) {

    return Number.isFinite(Number(a)) &&
        Number.isFinite(Number(b)) &&
        Math.round(Number(a) * 100) ===
        Math.round(Number(b) * 100);
}

// CAFE OWNER AUTHENTICATION

router.use(async (req, res, next) => {

    if (process.env.CASHFREE_ENV !== "sandbox") {

        return res.status(503).json({
            ok: false,
            error: "Renewal sandbox unavailable."
        });
    }

    try {

        const header = req.headers.authorization || "";

        if (!header.startsWith("Bearer ")) {

            return res.status(401).json({
                ok: false,
                error: "Please login again."
            });
        }

        const token = header.slice(7);

        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET,
            { algorithms: ["HS256"] }
        );

        if (decoded.role !== "cafe" || !decoded.cafeId) {

            return res.status(403).json({
                ok: false,
                error: "Cafe owner access required."
            });
        }

        const result = await pool.query(`
            SELECT *
            FROM cafes
            WHERE cafe_id = $1
            AND username = $2
        `, [decoded.cafeId, decoded.username]);

        if (!result.rows.length) {

            return res.status(401).json({
                ok: false,
                error: "Please login again."
            });
        }

        req.owner = result.rows[0];

        next();

    } catch (error) {

        return res.status(401).json({
            ok: false,
            error: "Please login again."
        });
    }
});

// PAYMENT RESPONSE

function paymentResponse(payment) {

    return {
        ok: true,
        subscriptionPaymentId:
            payment.subscription_payment_id,
        planId: payment.plan_id,
        planName: payment.plan_name,
        billingCycle: payment.billing_cycle,
        amount: Number(payment.amount),
        durationDays: payment.duration_days,
        paymentStatus: payment.payment_status,
        renewalApplied: payment.renewal_applied,
        newExpiryDate: payment.new_expiry_date
    };
}

// AVAILABLE SUBSCRIPTION PLANS

router.get("/plans", async (req, res) => {

    try {

        const result = await pool.query(`
            SELECT *
            FROM subscription_plans
            WHERE is_active = TRUE
            AND price >= 1
            AND (
                (plan_name = 'Basic' AND billing_cycle = 'Monthly')
                OR
                (plan_name = 'Pro' AND billing_cycle = 'Quarterly')
                OR
                (plan_name = 'Premium' AND billing_cycle = 'HalfYearly')
            )
            ORDER BY duration_days
        `);

        const pending = await pool.query(`
            SELECT *
            FROM subscription_payments
            WHERE cafe_id = $1
            AND payment_status = 'Pending'
            AND gateway_environment = 'sandbox'
            ORDER BY id DESC
            LIMIT 1
        `, [req.owner.cafe_id]);

        return res.json({
            ok: true,
            cafe: {
                cafeId: req.owner.cafe_id,
                plan: req.owner.plan,
                status: req.owner.status,
                planStartDate: req.owner.plan_start_date,
                planExpiryDate: req.owner.plan_expiry_date
            },
            canRenew: req.owner.status === "Active",
            plans: result.rows.map(plan => ({
                id: plan.id,
                name: plan.plan_name,
                price: Number(plan.price),
                durationDays: plan.duration_days,
                billingCycle: plan.billing_cycle
            })),
            pending: pending.rows.length
                ? paymentResponse(pending.rows[0])
                : null
        });

    } catch (error) {

        console.error("Renewal plans error:", error.message);

        return res.status(500).json({
            ok: false,
            error: "Plans could not be loaded."
        });
    }
});

// CREATE OR RESUME SUBSCRIPTION PAYMENT

router.post("/checkout", async (req, res) => {

    let db;

    try {

        const cafeId = req.owner.cafe_id;

        const planId = Number(req.body?.planId);

        if (!Number.isInteger(planId) || planId < 1) {

            return res.status(400).json({
                ok: false,
                error: "Invalid subscription plan."
            });
        }

        db = await pool.connect();

        await db.query("BEGIN");

        const cafeResult = await db.query(`
            SELECT *
            FROM cafes
            WHERE cafe_id = $1
            FOR UPDATE
        `, [cafeId]);

        const cafe = cafeResult.rows[0];

        if (!cafe || cafe.status !== "Active") {

            await db.query("ROLLBACK");

            return res.status(403).json({
                ok: false,
                error: "Contact Master Admin."
            });
        }

        const pending = await db.query(`
            SELECT *
            FROM subscription_payments
            WHERE cafe_id = $1
            AND payment_status = 'Pending'
            AND gateway_environment = 'sandbox'
            FOR UPDATE
        `, [cafeId]);

        let payment = pending.rows[0];

        if (payment && payment.plan_id !== planId) {

            await db.query("ROLLBACK");

            return res.status(409).json({
                ...paymentResponse(payment),
                ok: false,
                error: "Complete or check the existing renewal payment first."
            });
        }

        if (!payment) {

            const planResult = await db.query(`
                SELECT *
                FROM subscription_plans
                WHERE id = $1
                AND is_active = TRUE
                AND price >= 1
                AND (
                    (plan_name = 'Basic' AND billing_cycle = 'Monthly')
                    OR
                    (plan_name = 'Pro' AND billing_cycle = 'Quarterly')
                    OR
                    (plan_name = 'Premium' AND billing_cycle = 'HalfYearly')
                )
            `, [planId]);

            const plan = planResult.rows[0];

            if (!plan) {

                await db.query("ROLLBACK");

                return res.status(404).json({
                    ok: false,
                    error: "Plan unavailable."
                });
            }

            const paymentId =
                "SUB_" + crypto.randomUUID();

            const inserted = await db.query(`
                INSERT INTO subscription_payments (
                    subscription_payment_id,
                    cafe_id,
                    plan_id,
                    plan_name,
                    billing_cycle,
                    duration_days,
                    amount,
                    currency,
                    cashfree_order_id,
                    previous_expiry_date,
                    gateway_environment
                )
                VALUES (
                    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
                )
                RETURNING *
            `, [
                paymentId,
                cafeId,
                plan.id,
                plan.plan_name,
                plan.billing_cycle,
                plan.duration_days,
                plan.price,
                "INR",
                paymentId,
                cafe.plan_expiry_date,
                "sandbox"
            ]);

          payment = inserted.rows[0];
}

await db.query(`
    UPDATE subscription_payments
    SET payment_reconcile_after = NOW(),
        updated_at = NOW()
    WHERE id = $1
    AND payment_status = 'Pending'
`, [payment.id]);

await db.query("COMMIT");

        db.release();
        db = null;

        let gatewayOrder;

        try {

            gatewayOrder = await cashfree.getOrder(
                payment.cashfree_order_id
            );

        } catch (error) {

            if (!error.message.includes("HTTP 404")) {
                throw error;
            }

            try {

                gatewayOrder = await cashfree.createOrder({

                    order_id: payment.cashfree_order_id,

                    order_amount: Number(payment.amount),

                    order_currency: "INR",

                    customer_details: {

                        customer_id: "renewal_test_" + cafeId,

                        customer_name: "Test Cafe Owner",

                        customer_phone: "9898989898"
                    },

                    order_note: "TableTap sandbox renewal"

                }, payment.subscription_payment_id.slice(4));

            } catch (creationError) {

                if (!creationError.message.includes("HTTP 409")) {
                    throw creationError;
                }

                gatewayOrder = await cashfree.getOrder(
                    payment.cashfree_order_id
                );
            }
        }

        checkGatewayDetails(payment, gatewayOrder);

        if (gatewayOrder.order_status !== "ACTIVE") {

            return res.json(
                await verifyRenewal(payment)
            );
        }

        if (!gatewayOrder.payment_session_id) {

            throw new Error("Payment session unavailable.");
        }

        return res.json({
            ...paymentResponse(payment),
            paymentSessionId:
                gatewayOrder.payment_session_id
        });

    } catch (error) {

        if (db) {
            await db.query("ROLLBACK").catch(() => {});
        }

        console.error("Renewal checkout error:", error.message);

        return res.status(500).json({
            ok: false,
            error: "Renewal checkout unavailable. Retry the existing payment."
        });

    } finally {

        if (db) db.release();
    }
});

// VERIFY GATEWAY AMOUNT AND ORDER

function checkGatewayDetails(payment, gatewayOrder) {

    if (
        gatewayOrder.order_id !== payment.cashfree_order_id ||
        gatewayOrder.order_currency !== "INR" ||
        !sameAmount(
            gatewayOrder.order_amount,
            payment.amount
        )
    ) {

        throw new Error("Renewal payment mismatch.");
    }
}

// VERIFY AND EXTEND PLAN

async function verifyRenewal(payment, expectedPaymentId = null) {

    if (
        payment.renewal_applied ||
        payment.payment_status !== "Pending"
    ) {

        return paymentResponse(payment);
    }

    let gatewayOrder;

    try {

        gatewayOrder = await cashfree.getOrder(
            payment.cashfree_order_id
        );

    } catch (error) {

        if (error.message.includes("HTTP 404")) {

            return paymentResponse(payment);
        }

        throw error;
    }

    checkGatewayDetails(payment, gatewayOrder);
    if (
    expectedPaymentId !== null &&
    gatewayOrder.order_status !== "PAID"
) {
    return paymentResponse(payment);
}
    if (["EXPIRED", "TERMINATED"].includes(
        gatewayOrder.order_status
    )) {

        const attempts = await cashfree.getPayments(
            payment.cashfree_order_id
        );

        if (
            Array.isArray(attempts) &&
            attempts.every(attempt =>

                ["FAILED", "USER_DROPPED", "CANCELLED"]
                    .includes(attempt.payment_status)

            )
        ) {

            const failed = await pool.query(`
                UPDATE subscription_payments
                SET payment_status = 'Failed',
                    updated_at = NOW()
                WHERE id = $1
                AND payment_status = 'Pending'
                AND renewal_applied = FALSE
                RETURNING *
            `, [payment.id]);

            if (failed.rows.length) {

                return paymentResponse(failed.rows[0]);
            }
        }

        return paymentResponse(payment);
    }

    if (gatewayOrder.order_status !== "PAID") {

        return paymentResponse(payment);
    }

    const payments = await cashfree.getPayments(
        payment.cashfree_order_id
    );

    const success = payments.find(item =>

        item.order_id === payment.cashfree_order_id &&
        item.payment_status === "SUCCESS" &&
(
    expectedPaymentId === null ||
    String(item.cf_payment_id) === expectedPaymentId
) &&
        item.payment_currency === "INR" &&
        sameAmount(
            item.payment_amount,
            payment.amount
        )

    );

    if (!success || !success.cf_payment_id) {

        return paymentResponse(payment);
    }

    const db = await pool.connect();

    try {

        await db.query("BEGIN");

        const cafeResult = await db.query(`
            SELECT *
            FROM cafes
            WHERE cafe_id = $1
            FOR UPDATE
        `, [payment.cafe_id]);

        const cafe = cafeResult.rows[0];

        const paymentResult = await db.query(`
            SELECT *
            FROM subscription_payments
            WHERE id = $1
            AND cafe_id = $2
            FOR UPDATE
        `, [payment.id, payment.cafe_id]);

        const current = paymentResult.rows[0];

        if (!cafe || !current) {

            throw new Error("Renewal record not found.");
        }

        // PREVENT DOUBLE RENEWAL

        if (current.renewal_applied) {

            await db.query("COMMIT");

            return paymentResponse(current);
        }

        if (
            current.payment_status !== "Pending" ||
            current.gateway_environment !== "sandbox" ||
            current.cashfree_order_id !== payment.cashfree_order_id ||
            !sameAmount(current.amount, payment.amount)
        ) {

            throw new Error("Renewal verification mismatch.");
        }

        // EXTEND EXISTING VALIDITY OR START FROM NOW

        const updatedCafe = await db.query(`
            UPDATE cafes
            SET
                plan = $2,

                plan_start_date = CASE
                    WHEN plan_expiry_date > NOW()
                    AND plan_start_date IS NOT NULL
                    THEN plan_start_date
                    ELSE NOW()
                END,

                plan_expiry_date =
                    GREATEST(
                        COALESCE(plan_expiry_date, NOW()),
                        NOW()
                    ) + ($3::int * INTERVAL '24 hours'),

                updated_at = NOW()

            WHERE cafe_id = $1

            RETURNING plan_expiry_date
        `, [
            current.cafe_id,
            current.plan_name,
            current.duration_days
        ]);

        const completed = await db.query(`
            UPDATE subscription_payments
            SET
                payment_status = 'Success',
                cashfree_payment_id = $2,
                previous_expiry_date = $3,
                new_expiry_date = $4,
                renewal_applied = TRUE,
                paid_at = NOW(),
                renewed_at = NOW(),
                updated_at = NOW()
            WHERE id = $1
            RETURNING *
        `, [
            current.id,
            String(success.cf_payment_id),
            cafe.plan_expiry_date,
            updatedCafe.rows[0].plan_expiry_date
        ]);

        await db.query("COMMIT");

        return paymentResponse(completed.rows[0]);

    } catch (error) {

        await db.query("ROLLBACK").catch(() => {});

        throw error;

    } finally {

        db.release();
    }
}

// RENEWAL VERIFICATION API

router.post("/verify", async (req, res) => {

    try {

        const result = await pool.query(`
            SELECT *
            FROM subscription_payments
            WHERE subscription_payment_id = $1
            AND cafe_id = $2
            AND gateway_environment = 'sandbox'
        `, [
            req.body?.subscriptionPaymentId,
            req.owner.cafe_id
        ]);

        const payment = result.rows[0];

        if (!payment) {

            return res.status(404).json({
                ok: false,
                error: "Renewal payment not found."
            });
        }

        return res.json(
            await verifyRenewal(payment)
        );

    } catch (error) {

        console.error("Renewal verify error:", error.message);

        return res.status(500).json({
            ok: false,
            error: "Renewal verification unavailable."
        });
    }
});

router.verifyRenewal = verifyRenewal;

module.exports = router;