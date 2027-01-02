const {modeFor} = require("../food-gateway");
const media = require("../image-store");
const express = require("express");
const crypto = require("crypto");
const pool = require("../db");

const router = express.Router();

function paymentOptions(cafe) {
    return {
        cash: cafe.cash_payment === true,

        online:
            cafe.online_payment === true &&
            Boolean(cafe.upi_id?.trim()) &&
            Boolean(cafe.upi_name?.trim()),

        cashfree: cafe.cashfree_enabled === true && Boolean(modeFor(cafe.cafe_id))
    };
}
async function getCafe(db, cafeId, lock = false) {
    const result = await db.query(`
        SELECT *,
            (
                status = 'Active'
                AND plan_start_date <= NOW()
                AND plan_expiry_date > NOW()
            ) AS active_plan
        FROM cafes
        WHERE cafe_id = $1
        ${lock ? "FOR UPDATE" : ""}
    `, [cafeId]);

    return result.rows[0];
}

function reject(code, error) {
    return { ok: false, code, error };
}

// A generic UPI intent is not bank authentication or proof of payment.
// Never copy static QR mode/purpose or accept merchant fields from the buyer.
function upiIntentForOrder(order) {
    if (order.payment_method !== "Online UPI" ||
        order.payment_status !== "Verification Pending" ||
        order.order_status === "Cancelled" ||
        !/^ORD_[a-f0-9]{32}$/i.test(order.order_id)) return null;

    const pa = order.upi_id?.trim();
    const pn = order.upi_name?.trim();
    const amount = Number(order.total_amount);
    if (!pa || !pn || !Number.isFinite(amount) || amount <= 0) return null;

    const params = new URLSearchParams({
        pa, pn, am: amount.toFixed(2), cu: "INR",
        tr: order.order_id.slice(4), tn: "TableTap Order"
    });

    // Optional: only configure a bank-confirmed merchant VPA + MCC pair.
    // Bind the code to both the cafe and the saved payee, including on retries.
    if (/^[A-Z0-9]{1,20}$/.test(order.cafe_id)) {
        const prefix = "FOOD_" + order.cafe_id + "_UPI_";
        const vpa = process.env[prefix + "VPA"]?.trim();
        const mcc = process.env[prefix + "MCC"]?.trim();
        if (vpa?.toLowerCase() === pa.toLowerCase() &&
            mcc && /^[0-9]{4}$/.test(mcc) && mcc !== "0000") {
            params.set("mc", mcc);
        }
    }
    return "upi://pay?" + params.toString().replace(/\+/g, "%20");
}

async function orderResponse(db, order) {

    const result = await db.query(`
        SELECT
            menu_item_id AS id,
            item_name AS name,
            category,
            quantity,
            unit_price AS price
        FROM order_items
        WHERE order_id = $1
        ORDER BY id
    `, [order.order_id]);

    return {
        ok: true,
        orderId: order.order_id,
        total: Number(order.total_amount),
        status: order.order_status,
        foodMode: order.payment_environment,
        paymentMethod: order.payment_method,
        paymentStatus: order.payment_status,
        upiId: order.upi_id,
        upiName: order.upi_name,
        upiIntentUri: upiIntentForOrder(order),
        items: result.rows.map(item => ({
            ...item,
            id: item.id === null ? null : String(item.id),
            price: Number(item.price)
        }))
    };
}

// PUBLIC GET APIs

router.get("/", async (req, res) => {

    try {

        const action = String(req.query.action || "");
        const cafeId = String(req.query.cafeId || "C001");

        if (action === "getCafeDetails") {

            const cafe = await getCafe(pool, cafeId);

            if (!cafe) {
                return res.json(
                    reject("CAFE_NOT_FOUND", "Cafe not found.")
                );
            }

            const payment = paymentOptions(cafe);

            const orderingAvailable =
    cafe.active_plan === true &&
    (
        payment.cash ||
        payment.online ||
        payment.cashfree
    );

            const message = orderingAvailable
                ? ""
                : "Online ordering is temporarily unavailable. Please contact the cafe.";

            return res.json({
                ok: true,
                orderingAvailable,
                orderingMessage: message,
                orderingAvailabilityMessage: message,
                cafe: {
                    cafeId: cafe.cafe_id,
                    cafeName: cafe.cafe_name,
                    phone: cafe.phone,
                    address: cafe.address,
                    logoUrl: cafe.logo_url,
                    status: cafe.status,
                    cashPayment: payment.cash ? "Yes" : "No",
                    onlinePayment: payment.online ? "Yes" : "No",
                    foodMode: payment.cashfree ? modeFor(cafe.cafe_id) : null,
                    cashfreePayment: payment.cashfree ? "Yes" : "No",
                    orderingAvailable,
                    orderingMessage: message,
                    orderingAvailabilityMessage: message
                }
            });
        }

        if (action === "getMenu") {

            const result = await pool.query(`
                SELECT m.*
                FROM menu m
                JOIN cafes c ON c.cafe_id = m.cafe_id
                WHERE m.cafe_id = $1
                AND c.status = 'Active'
                ORDER BY m.id
            `, [cafeId]);

            return res.json(result.rows.map(item => ({
                id: String(item.id),
                name: item.item_name,
                category: item.category,
                description: item.description,
                price: Number(item.price),
                available: item.available,
                image: item.image_url
            })));
        }

        if (action === "getOrderStatus") {

            const result = await pool.query(`
                SELECT order_status, payment_status, payment_method
                FROM orders
                WHERE order_id = $1
                AND cafe_id = $2
            `, [req.query.orderId, cafeId]);

            const order = result.rows[0];

            if (!order) {
                return res.json(
                    reject("ORDER_NOT_FOUND", "Order not found.")
                );
            }

            return res.json({
                ok: true,
                status: order.order_status,
                paymentStatus: order.payment_status,
                paymentMethod: order.payment_method
            });
        }

        if (action === "getCafeImages") {

    const images = await media.getImages(
        cafeId,
        req.query.refs
    );

    return res.json({
        ok: true,
        images
    });
}

        return res.json(
            reject("INVALID_ACTION", "Invalid action.")
        );

    } catch (error) {

        console.error("Public API error:", error.message);

        return res.status(500).json({
            ok: false,
            error: "Server error."
        });
    }
});

// PLACE ORDER

router.post("/", express.text({
    type: "text/plain",
    limit: "100kb"
}), async (req, res) => {

    let db;

    try {

        const data = typeof req.body === "string"
            ? JSON.parse(req.body)
            : req.body;

        if (!data || data.action !== "placeOrder") {
            return res.json(
                reject("INVALID_ORDER", "Invalid request.")
            );
        }

        const cafeId = String(data.cafeId || "");
        const requestId = String(data.requestId || "");
        const customerName = String(data.customerName || "").trim();
        const tableNumber = String(data.tableNumber || "").trim();
        const instructions = String(data.instructions || "").trim();
        const paymentMethod = data.paymentMethod;

        if (
            !cafeId ||
            cafeId.length > 20 ||
            !/^req_[a-f0-9-]{36}$/i.test(requestId) ||
            !customerName ||
            customerName.length > 100 ||
            !tableNumber ||
            tableNumber.length > 12 ||
            instructions.length > 500 ||
            !["Cash", "Online UPI", "Cashfree"].includes(paymentMethod) ||
            !Array.isArray(data.items) ||
            !data.items.length ||
            data.items.length > 100
        ) {
            return res.json(
                reject("INVALID_ORDER", "Invalid order details.")
            );
        }

        const items = data.items.map(item => ({
            id: Number(item.id),
            quantity: Number(item.quantity),
            price: Number(item.price)
        }));

        if (
            items.some(item =>
                !Number.isInteger(item.id) ||
                item.id < 1 ||
                item.id > 2147483647 ||
                !Number.isInteger(item.quantity) ||
                item.quantity < 1 ||
                item.quantity > 99 ||
                !Number.isFinite(item.price) ||
                item.price < 0 ||
                item.price > 99999999.99
            ) ||
            new Set(items.map(item => item.id)).size !== items.length ||
            items.reduce((sum, item) => sum + item.quantity, 0) > 200
        ) {
            return res.json(
                reject("INVALID_ORDER", "Invalid cart items or quantity.")
            );
        }

        items.sort((a, b) => a.id - b.id);

        const fingerprint = crypto
            .createHash("sha256")
            .update(JSON.stringify({
                customerName,
                tableNumber,
                instructions,
                paymentMethod,
                items
            }))
            .digest("hex");

        db = await pool.connect();
        await db.query("BEGIN");

        const cafe = await getCafe(db, cafeId, true);

        if (!cafe) {

            await db.query("ROLLBACK");

            return res.json(
                reject("ORDERING_UNAVAILABLE", "Cafe not found.")
            );
        }

        // Prevent duplicate orders on retry.

        const previous = await db.query(`
            SELECT * FROM orders
            WHERE cafe_id = $1 AND request_id = $2
        `, [cafeId, requestId]);

        if (previous.rows.length) {

            const order = previous.rows[0];

            if (order.request_fingerprint !== fingerprint) {

                await db.query("ROLLBACK");

                return res.json(
                    reject(
                        "REQUEST_CONFLICT",
                        "Order request conflict. Please contact the cafe."
                    )
                );
            }

            const response = await orderResponse(db, order);

            await db.query("COMMIT");

            return res.json(response);
        }

        const payment = paymentOptions(cafe);

        if (
            (paymentMethod === "Cashfree" && data.foodMode !== modeFor(cafeId)) ||
            cafe.active_plan !== true ||
            (paymentMethod === "Cash" && !payment.cash) ||
           (paymentMethod === "Online UPI" && !payment.online) ||
(paymentMethod === "Cashfree" && !payment.cashfree)
        ) {

            await db.query("ROLLBACK");

            return res.json(
                reject(
                    "ORDERING_UNAVAILABLE",
                    "Ordering or selected payment method is unavailable."
                )
            );
        }

        // Read actual prices and availability from PostgreSQL.

        const menuResult = await db.query(`
            SELECT *
            FROM menu
            WHERE cafe_id = $1
            AND id = ANY($2::int[])
            FOR SHARE
        `, [cafeId, items.map(item => item.id)]);

        const menuMap = new Map(
            menuResult.rows.map(item => [item.id, item])
        );

        let totalPaise = 0;
        let totalQty = 0;

        const verifiedItems = [];

        for (const item of items) {

            const menuItem = menuMap.get(item.id);

            if (
                !menuItem ||
                !menuItem.available ||
                Math.round(Number(menuItem.price) * 100) !==
                Math.round(item.price * 100)
            ) {

                await db.query("ROLLBACK");

                return res.json(
                    reject(
                        "MENU_ITEM_UNAVAILABLE",
                        "An item or its price has changed. Remove it and add it again."
                    )
                );
            }

            totalPaise +=
                Math.round(Number(menuItem.price) * 100) *
                item.quantity;

            totalQty += item.quantity;

            verifiedItems.push({
                menuItem,
                quantity: item.quantity
            });
        }

        if (
            totalPaise > 999999999999 ||
            (paymentMethod === "Online UPI" && totalPaise === 0) ||
(paymentMethod === "Cashfree" && totalPaise < 100)
        ) {

            await db.query("ROLLBACK");

            return res.json(
                reject("INVALID_ORDER", "Invalid order amount.")
            );
        }

        const orderId =
            "ORD_" + crypto.randomBytes(16).toString("hex");

        const paymentStatus =
    paymentMethod === "Online UPI"
        ? "Verification Pending"
        : "Pending";

        const orderResult = await db.query(`
            INSERT INTO orders (
                order_id,
                cafe_id,
                request_id,
                customer_name,
                table_number,
                total_qty,
                total_amount,
                order_status,
                special_instructions,
                payment_method,
                payment_status,
                upi_id,
                upi_name,
                request_fingerprint, payment_environment
            )
            VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,
                $9,$10,$11,$12,$13,$14,$15
            )
            RETURNING *
        `, [
            orderId,
            cafeId,
            requestId,
            customerName,
            tableNumber,
            totalQty,
            (totalPaise / 100).toFixed(2),
            "New",
            instructions,
            paymentMethod,
            paymentStatus,
            paymentMethod === "Online UPI" ? cafe.upi_id.trim() : null,
            paymentMethod === "Online UPI" ? cafe.upi_name.trim() : null,
            fingerprint, paymentMethod === "Cashfree" ? modeFor(cafeId) : null
        ]);

        for (const item of verifiedItems) {

            await db.query(`
                INSERT INTO order_items (
                    order_id,
                    menu_item_id,
                    item_name,
                    category,
                    quantity,
                    unit_price
                )
                VALUES ($1,$2,$3,$4,$5,$6)
            `, [
                orderId,
                item.menuItem.id,
                item.menuItem.item_name,
                item.menuItem.category,
                item.quantity,
                item.menuItem.price
            ]);
        }

        const response = await orderResponse(
            db,
            orderResult.rows[0]
        );

        await db.query("COMMIT");

        return res.json(response);

    } catch (error) {

        if (db) {
            await db.query("ROLLBACK").catch(() => {});
        }

        console.error("Place order error:", error.message);

        return res.status(500).json({
            ok: false,
            error: "Order could not be placed. Retry the same request."
        });

    } finally {

        if (db) db.release();
    }
});

module.exports = router;

