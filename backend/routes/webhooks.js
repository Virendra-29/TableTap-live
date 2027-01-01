const express = require("express");
const crypto = require("crypto");
const pool = require("../db");

const payments = require("./payments");
const renewal = require("./renewal");

const router = express.Router();

function sameAmount(a, b) {
    return a != null &&
        b != null &&
        Number.isFinite(Number(a)) &&
        Number.isFinite(Number(b)) &&
        Math.round(Number(a) * 100) ===
        Math.round(Number(b) * 100);
}

// VERIFY CASHFREE SIGNATURE

function verifySignature(req) {

    const secret = process.env.CASHFREE_SECRET_KEY;

    const timestamp = req.get("x-webhook-timestamp");
    const signature = req.get("x-webhook-signature");

    if (
        !secret ||
        !timestamp ||
        !/^\d{10,16}$/.test(timestamp) ||
        !signature ||
        !/^[A-Za-z0-9+/]{43}=$/.test(signature) ||
        !Buffer.isBuffer(req.body)
    ) {
        return false;
    }

    const expected = crypto
        .createHmac("sha256", secret)
        .update(timestamp)
        .update(req.body)
        .digest("base64");

    return crypto.timingSafeEqual(
        Buffer.from(expected, "ascii"),
        Buffer.from(signature, "ascii")
    );
}

// CASHFREE WEBHOOK

router.post(
    "/cashfree",
    express.raw({
        type: "application/json",
        limit: "100kb",
        inflate: false
    }),

    async (req, res) => {

        res.set("Cache-Control", "no-store");

        if (
            process.env.CASHFREE_ENV !== "sandbox" ||
            !process.env.CASHFREE_SECRET_KEY
        ) {
            return res.sendStatus(503);
        }

        // Reject fake or unsigned notifications

        if (!verifySignature(req)) {
            return res.sendStatus(401);
        }

        let event;

        try {
            event = JSON.parse(req.body.toString("utf8"));
        } catch {
            return res.sendStatus(400);
        }

        if (!event || typeof event.type !== "string") {
            return res.sendStatus(400);
        }

        // Only process successful payments

        if (event.type !== "PAYMENT_SUCCESS_WEBHOOK") {
            return res.sendStatus(200);
        }

        const gatewayOrder = event.data?.order;
        const gatewayPayment = event.data?.payment;

        const orderId = gatewayOrder?.order_id;
        const rawPaymentId = gatewayPayment?.cf_payment_id;

        if (
            typeof orderId !== "string" ||
            !orderId ||
            orderId.length > 150 ||
            gatewayPayment?.payment_status !== "SUCCESS" ||
            (
                typeof rawPaymentId !== "string" &&
                !Number.isSafeInteger(rawPaymentId)
            )
        ) {
            return res.sendStatus(400);
        }

        const paymentId = String(rawPaymentId);

        if (!/^\d{1,30}$/.test(paymentId)) {
            return res.sendStatus(400);
        }

        const isRenewal =
            /^SUB_[a-f0-9-]{36}$/i.test(orderId);

        const isOrder =
            /^ORD_[a-f0-9]{32}$/i.test(orderId);

        // Ignore orders unrelated to TableTap

        if (!isRenewal && !isOrder) {
            return res.sendStatus(200);
        }

        try {

            // SUBSCRIPTION RENEWAL

            if (isRenewal) {

                const result = await pool.query(`
                    SELECT *
                    FROM subscription_payments
                    WHERE cashfree_order_id = $1
                    AND gateway_environment = 'sandbox'
                `, [orderId]);

                if (result.rows.length !== 1) {

                    console.warn(
                        "Renewal webhook record unavailable:",
                        orderId
                    );

                    return res.sendStatus(503);
                }

                const payment = result.rows[0];

                if (
                    gatewayOrder.order_currency !== "INR" ||
                    gatewayPayment.payment_currency !== "INR" ||
                    !sameAmount(gatewayOrder.order_amount, payment.amount) ||
                    !sameAmount(gatewayPayment.payment_amount, payment.amount)
                ) {
                    return res.sendStatus(400);
                }

                const verified = await renewal.verifyRenewal(
                    payment,
                    paymentId
                );

                if (
                    verified.paymentStatus !== "Success" ||
                    !verified.renewalApplied
                ) {
                    return res.sendStatus(503);
                }

                const recorded = await pool.query(`
                    SELECT id
                    FROM subscription_payments
                    WHERE id = $1
                    AND cashfree_payment_id = $2
                    AND payment_status = 'Success'
                    AND renewal_applied = TRUE
                    AND gateway_environment = 'sandbox'
                `, [payment.id, paymentId]);

                if (!recorded.rowCount) {

                    console.warn(
                        "Renewal requires reconciliation:",
                        orderId
                    );

                    return res.sendStatus(409);
                }

                console.log(
                    "Renewal webhook verified:",
                    orderId
                );

                return res.sendStatus(200);
            }

            // CUSTOMER ORDER PAYMENT

            const result = await pool.query(`
                SELECT *
                FROM orders
                WHERE cashfree_order_id = $1
                AND payment_method = 'Cashfree'
                AND payment_environment = 'sandbox'
            `, [orderId]);

            if (result.rows.length !== 1) {

                console.warn(
                    "Order webhook record unavailable:",
                    orderId
                );

                return res.sendStatus(503);
            }

            const order = result.rows[0];

            if (
                gatewayOrder.order_currency !== "INR" ||
                gatewayPayment.payment_currency !== "INR" ||
                !sameAmount(gatewayOrder.order_amount, order.total_amount) ||
                !sameAmount(gatewayPayment.payment_amount, order.total_amount)
            ) {
                return res.sendStatus(400);
            }

            const paid = await payments.verifyPayment(
                order,
                paymentId
            );

            if (!paid) {
                return res.sendStatus(503);
            }

            const recorded = await pool.query(`
                SELECT payment_id
                FROM payments
                WHERE order_id = $1
                AND gateway_order_id = $2
                AND gateway_payment_id = $3
                AND payment_gateway = 'Cashfree'
                AND payment_status = 'Success'
                AND gateway_environment = 'sandbox'
            `, [
                order.order_id,
                orderId,
                paymentId
            ]);

            if (!recorded.rowCount) {

                console.warn(
                    "Order payment requires reconciliation:",
                    orderId
                );

                return res.sendStatus(409);
            }

            console.log(
                "Order webhook verified:",
                orderId
            );

            return res.sendStatus(200);

        } catch (error) {

            console.error(
                "Cashfree webhook error:",
                error.message
            );

            return res.sendStatus(503);
        }
    }
);

module.exports = router;