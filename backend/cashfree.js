const crypto = require("crypto");

const BASE_URL = "https://sandbox.cashfree.com/pg";

async function cashfreeRequest(endpoint, options = {}) {

    const appId = process.env.CASHFREE_APP_ID;
    const secretKey = process.env.CASHFREE_SECRET_KEY;
    const environment = process.env.CASHFREE_ENV;

    if (environment !== "sandbox") {
        throw new Error("Only Cashfree sandbox mode is allowed currently.");
    }

    if (!appId || !secretKey) {
        throw new Error("Cashfree API keys are missing.");
    }

    const headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "x-client-id": appId,
        "x-client-secret": secretKey,
        "x-api-version":
            process.env.CASHFREE_API_VERSION || "2025-01-01"
    };

    if (options.idempotencyKey) {
        headers["x-idempotency-key"] =
            options.idempotencyKey;
    }

    const response = await fetch(
        BASE_URL + endpoint,
        {
            method: options.method || "GET",
            headers,
            body: options.body
                ? JSON.stringify(options.body)
                : undefined,
            signal: AbortSignal.timeout(15000)
        }
    );

    const result = await response.json();

    if (!response.ok) {

        const code = String(result.code || "");

        throw new Error(
            `Cashfree request failed: HTTP ${response.status}` +
            (/^[a-z0-9_]{1,60}$/i.test(code)
                ? ` (${code})`
                : "")
        );
    }

    return result;
}

// CREATE CASHFREE ORDER

async function createOrder(data, idempotencyKey) {

    return cashfreeRequest("/orders", {
        method: "POST",
        body: data,
        idempotencyKey
    });
}

// GET CASHFREE ORDER STATUS

async function getOrder(orderId) {

    return cashfreeRequest(
        "/orders/" + encodeURIComponent(orderId)
    );
}
async function getPayments(orderId) {

    return cashfreeRequest(
        "/orders/" +
        encodeURIComponent(orderId) +
        "/payments"
    );
}

module.exports = {
    createOrder,
    getOrder,
    getPayments
};

// SANDBOX CONNECTION TEST

if (require.main === module) {

    require("dotenv").config();

    async function testCashfree() {

        try {

            const order = await createOrder({

                order_id:
                    "test_" + crypto.randomUUID(),

                order_amount: 10,

                order_currency: "INR",

                customer_details: {
                    customer_id: "tabletap_test",
                    customer_name: "Test Customer",
                    customer_phone: "9898989898"
                }

            }, crypto.randomUUID());

            console.log({
                ok: true,
                message: "Cashfree connected successfully!",
                orderId: order.order_id,
                amount: order.order_amount,
                status: order.order_status,
                paymentSessionGenerated:
                    Boolean(order.payment_session_id)
            });

        } catch (error) {

            console.error(error.message);
            process.exitCode = 1;
        }
    }

    testCashfree();
}