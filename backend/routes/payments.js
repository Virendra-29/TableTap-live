const express = require("express");
const pool = require("../db");
const {modeFor, gateway} = require("../food-gateway");

const router = express.Router();

function sameAmount(a, b) {

    return Number.isFinite(Number(a)) &&
        Number.isFinite(Number(b)) &&
        Math.round(Number(a) * 100) ===
        Math.round(Number(b) * 100);
}

async function findOrder(cafeId, orderId) {

    const result = await pool.query(`
        SELECT *
        FROM orders
        WHERE cafe_id = $1
        AND order_id = $2
        AND payment_method = 'Cashfree'
    `, [cafeId, orderId]);

    return result.rows[0];
}

function validateGatewayOrder(local, gateway) {

    if (
        gateway.order_id !== local.order_id ||
        gateway.order_currency !== "INR" ||
        !sameAmount(
            gateway.order_amount,
            local.total_amount
        )
    ) {
        throw new Error("Payment details mismatch.");
    }
}

// VERIFY CASHFREE PAYMENT

async function verifyPayment(order, expectedPaymentId = null) {

    if (order.payment_status === "Paid") {
        return true;
    }

    if (
        !order.cashfree_order_id ||
        order.order_status === "Cancelled" ||
        !order.payment_environment ||
        order.payment_environment !== modeFor(order.cafe_id)
    ) {
        return false;
    }

    const cashfree = gateway(order.cafe_id, order.payment_environment);
    let gatewayOrder;

    try {

        gatewayOrder = await cashfree.getOrder(
            order.cashfree_order_id
        );

    } catch (error) {

        if (error.message.includes("HTTP 404")) {
            return false;
        }

        throw error;
    }

    validateGatewayOrder(order, gatewayOrder);

    if (gatewayOrder.order_status !== "PAID") {
        return false;
    }

    const payments = await cashfree.getPayments(
        order.cashfree_order_id
    );

    const payment = payments.find(item =>

        item.payment_status === "SUCCESS" &&
(
    expectedPaymentId === null ||
    String(item.cf_payment_id) === String(expectedPaymentId)
) &&
        item.order_id === order.cashfree_order_id &&
        item.payment_currency === "INR" &&
        sameAmount(
            item.payment_amount,
            order.total_amount
        )

    );

    if (!payment || !payment.cf_payment_id) {
        return false;
    }

    const db = await pool.connect();

    try {

        await db.query("BEGIN");

        const locked = await db.query(`
            SELECT *
            FROM orders
            WHERE order_id = $1
            AND cafe_id = $2
            FOR UPDATE
        `, [order.order_id, order.cafe_id]);

        const current = locked.rows[0];

        if (
            !current ||
            current.payment_method !== "Cashfree" ||
            current.order_status === "Cancelled" ||
            current.payment_environment !== order.payment_environment ||
            current.cashfree_order_id !== order.cashfree_order_id ||
            !sameAmount(
                current.total_amount,
                order.total_amount
            )
        ) {
            throw new Error("Order verification mismatch.");
        }

        if (current.payment_status === "Paid") {

            await db.query("COMMIT");

            return true;
        }

        if (current.payment_status !== "Pending") {
            throw new Error("Payment requires reconciliation.");
        }

        await db.query(`
            INSERT INTO payments (
                payment_id,
                order_id,
                payment_gateway,
                gateway_order_id,
                gateway_payment_id,
                payment_method,
                amount,
                currency,
                payment_status,
                gateway_environment,
                verified_at
            )
            VALUES (
                $1,$2,$3,$4,$5,$6,
                $7,$8,$9,$10,NOW()
            )
        `, [
            "CF_" + String(payment.cf_payment_id),
            order.order_id,
            "Cashfree",
            order.cashfree_order_id,
            String(payment.cf_payment_id),
            String(payment.payment_group || "Cashfree").slice(0, 50),
            order.total_amount,
            "INR",
            "Success",
            current.payment_environment
        ]);

        await db.query(`
            UPDATE orders
            SET payment_status = 'Paid',
                paid_at = NOW(),
                updated_at = NOW()
            WHERE order_id = $1
        `, [order.order_id]);

        await db.query("COMMIT");

        return true;

    } catch (error) {

        await db.query("ROLLBACK").catch(() => {});

        throw error;

    } finally {

        db.release();
    }
}

// CREATE CASHFREE CHECKOUT

router.post("/checkout", async (req, res) => {

    try {

        const { cafeId, orderId, requestId, phone } = req.body || {};
        if (![cafeId,orderId,requestId].every(x=>typeof x==="string") ||
            !/^[A-Z0-9]{1,20}$/.test(cafeId) || !/^ORD_[0-9a-f]{32}$/.test(orderId) ||
            !/^req_[0-9a-f-]{36}$/i.test(requestId)) {
            return res.status(400).json({ok:false,error:"Open the original order on this device."});
        }

        const existing = await findOrder(
            cafeId,
            orderId
        );

        if (!existing || existing.request_id !== requestId) {

            return res.status(404).json({
                ok: false,
                error: "Order not found."
            });
        }

        const mode = modeFor(cafeId);
        // Orders created before this patch were sandbox-only.
        if (!mode || mode !== (existing.payment_environment || "sandbox")) {
            return res.status(409).json({ok:false,error:"Order environment unavailable. Contact the cafe."});
        }
        const cashfree = gateway(cafeId, mode);
        if (existing.payment_status === "Paid") {

            return res.json({
                ok: true,
                mode, paid: true
            });
        }

        if (typeof phone !== "string" || !/^[6-9]\d{9}$/.test(phone)) {
            return res.status(400).json({ok:false,error:"Enter a 10-digit Indian mobile number."});
        }
        const result = await pool.query(`
            UPDATE orders o
            SET cashfree_order_id = o.order_id,
                payment_environment = $3,
                payment_reconcile_after = NOW(),
                updated_at = NOW()
            WHERE o.order_id = $1
            AND o.cafe_id = $2
            AND o.request_id = $4
            AND o.payment_method = 'Cashfree'
            AND o.payment_status = 'Pending'
            AND o.order_status <> 'Cancelled'
            AND o.total_amount >= 1
            AND (
                o.cashfree_order_id IS NULL
                OR o.cashfree_order_id = o.order_id
            )
            AND (
                (o.payment_environment IS NULL AND $3 = 'sandbox')
                OR o.payment_environment = $3
            )
            AND EXISTS (
                SELECT 1
                FROM cafes c
                WHERE c.cafe_id = o.cafe_id
                AND c.cashfree_enabled = TRUE
                AND c.status = 'Active'
                AND c.plan_start_date <= NOW()
                AND c.plan_expiry_date > NOW()
            )
            RETURNING o.*
        `, [orderId, cafeId, mode, requestId]);

        const order = result.rows[0];

        if (!order) {

            return res.status(400).json({
                ok: false,
                error: "Payment unavailable."
            });
        }

        let created = false;
        let gatewayOrder;

        try {

            gatewayOrder = await cashfree.getOrder(
                order.cashfree_order_id
            );

        } catch (error) {

            if (!error.message.includes("HTTP 404")) {
                throw error;
            }

            try {

                gatewayOrder = await cashfree.createOrder({

                    order_id: order.cashfree_order_id,

                    order_amount: Number(order.total_amount),

                    order_currency: "INR",

                    customer_details: {
                        customer_id: order.order_id,
                        customer_phone: phone
                    },
                    order_note: "TableTap food order"
                }, requestId.slice(4));
                created = true;

            } catch (createError) {

                if (!createError.message.includes("HTTP 409")) {
                    throw createError;
                }

                gatewayOrder = await cashfree.getOrder(
                    order.cashfree_order_id
                );
            }
        }

        validateGatewayOrder(order, gatewayOrder);

        if (gatewayOrder.order_status === "PAID") {

            const paid = await verifyPayment(order);

            return res.json({
                ok: true,
                mode, paid,
                verificationPending: !paid
            });
        }

        if (
            gatewayOrder.order_status !== "ACTIVE" ||
            !gatewayOrder.payment_session_id
        ) {

            return res.status(400).json({
                ok: false,
                error: "Checkout is no longer active."
            });
        }

        if (!created) {
            const attempts = await cashfree.getPayments(order.cashfree_order_id);
            if (!Array.isArray(attempts) || attempts.some(p =>
                !["FAILED","USER_DROPPED","CANCELLED","VOID"].includes(p.payment_status))) {
                return res.json({ok:true,mode,paid:false,verificationPending:true});
            }
        }
        return res.json({
            ok: true,
            mode, paid: false,
            paymentSessionId:
                gatewayOrder.payment_session_id
        });

    } catch (error) {

        console.error("Checkout error:", error.message);

        return res.status(500).json({
            ok: false,
            error: "Checkout unavailable. If debited, check status and do not pay again."
        });
    }
});

// PAYMENT STATUS VERIFICATION API

router.post("/verify", async (req, res) => {
    

    try {

        const { cafeId, orderId, requestId } = req.body || {};
        if (![cafeId,orderId,requestId].every(x=>typeof x==="string") ||
            !/^[A-Z0-9]{1,20}$/.test(cafeId) || !/^ORD_[0-9a-f]{32}$/.test(orderId) ||
            !/^req_[0-9a-f-]{36}$/i.test(requestId)) {
            return res.status(400).json({ok:false,error:"Open the original order on this device."});
        }

        const order = await findOrder(
            cafeId,
            orderId
        );

        if (!order || order.request_id !== requestId) {

            return res.status(404).json({
                ok: false,
                error: "Order not found."
            });
        }

        const paid = await verifyPayment(order);

        return res.json({
            ok: true,
            paid,
            paymentStatus: paid
                ? "Paid"
                : order.payment_status
        });

    } catch (error) {

        console.error("Verification error:", error.message);

        return res.status(500).json({
            ok: false,
            error: "Payment verification unavailable."
        });
    }
});

router.verifyPayment = verifyPayment;

module.exports = router;
