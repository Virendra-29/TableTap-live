const media = require("../image-store");
const express = require("express");
const pool = require("../db");

const {
    authenticateToken,
    requireCafe
} = require("../middleware/auth");

const router = express.Router();

router.use(authenticateToken);
router.use(requireCafe);

function fail(message, status = 400) {
    throw Object.assign(new Error(message), {
        httpStatus: status
    });
}

function clean(value, label, max, required = false) {

    if (value == null && !required) return "";

    if (typeof value !== "string") {
        fail(label + " must be text.");
    }

    const v = value.trim();

    if (required && !v) fail(label + " is required.");
    if (v.length > max) fail(label + " is too long.");

    return v;
}

function validId(value) {

    const id = Number(value);

    if (
        !Number.isInteger(id) ||
        id <= 0 ||
        id > 2147483647
    ) {
        fail("Invalid item or category ID.");
    }

    return id;
}

function safeImage(value) {

    const text = clean(value, "Image URL", 2000);

    if (!text) return "";

    let url;

    try {
        url = new URL(text);
    } catch {
        fail("Use a valid image URL.");
    }

    if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
    ) {
        fail("Use a valid HTTP or HTTPS image URL.");
    }

    return text;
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

    return `${get("year")}-${get("month")}-${get("day")}`;
}

function getSubscription(cafe) {

    const now = Date.now();

    const start = cafe.plan_start_date
        ? new Date(cafe.plan_start_date).getTime()
        : NaN;

    const end = cafe.plan_expiry_date
        ? new Date(cafe.plan_expiry_date).getTime()
        : NaN;

    const today = indiaDate(now);

    const startDate = Number.isFinite(start)
        ? indiaDate(start)
        : null;

    const expiryDate = Number.isFinite(end)
        ? indiaDate(end - 1)
        : null;

    let status;
    let remainingDays = null;

    if (!cafe.plan_start_date && !cafe.plan_expiry_date) {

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
            cafe.status === "Active" &&
            status === "Active"
    };
}

function cafeProfile(cafe) {

    return {
        cafeId: cafe.cafe_id,
        cafeName: cafe.cafe_name,
        ownerName: cafe.owner_name,
        phone: cafe.phone,
        email: cafe.email,
        address: cafe.address,
        logoUrl: cafe.logo_url,
        plan: cafe.plan,
        status: cafe.status,
        subscription: getSubscription(cafe)
    };
}

function paymentSettings(cafe) {

    return {
        cashPayment: cafe.cash_payment ? "Yes" : "No",
        onlinePayment: cafe.online_payment ? "Yes" : "No",
        upiId: cafe.upi_id || "",
        upiName: cafe.upi_name || ""
    };
}
function allowedOrderStatuses(order) {

    const current = order.order_status;

    if (["Completed", "Cancelled"].includes(current)) {
        return [current];
    }

    const allowed = ["New"];

    const canProceed =
        order.payment_method === "Cash" ||
        (
            ["Online UPI", "Cashfree"].includes(
                order.payment_method
            ) &&
            order.payment_status === "Paid"
        );

    if (canProceed) {

        allowed.push(
            "Accepted",
            "Preparing",
            "Ready",
            "Completed"
        );
    }

    const canCancel =
        order.payment_status !== "Paid" &&
        (
            order.payment_method !== "Cashfree" ||
            !order.cashfree_order_id
        );

    if (canCancel) {
        allowed.push("Cancelled");
    }

    if (!allowed.includes(current)) {
        allowed.push(current);
    }

    return allowed;
}

function orderView(order) {

    return {
        orderId: order.order_id,
        customer: order.customer_name,
        table: order.table_number,
        date: order.created_at.toLocaleString(
            "en-IN",
            { timeZone: "Asia/Kolkata" }
        ),
        items: order.item_summary || "",
        quantity: Number(order.total_qty),
        total: Number(order.total_amount),
        status: order.order_status,
        allowedStatuses: allowedOrderStatuses(order),
        instructions: order.special_instructions || "",
        paymentMethod: order.payment_method,
        paymentStatus:
            order.payment_method === "Cash" &&
            order.payment_status === "Pending"
                ? "Pay at Counter"
                : order.payment_status,
        paymentVerifiedAt: order.paid_at || ""
    };
}

router.post("/", async (req, res) => {

    try {

        // Cafe ID always comes from verified JWT.
        // Never trust a Cafe ID supplied by frontend.

        const cafeId = req.user.cafeId;

        const { rows } = await pool.query(`
            SELECT * FROM cafes
            WHERE cafe_id = $1
              AND id = $2
              AND username = $3
              AND status = 'Active'
        `, [
            cafeId,
            req.user.id,
            req.user.username
        ]);

        const cafe = rows[0];

        if (!cafe) {
            fail("Cafe account is inactive or session is invalid.", 401);
        }

        const data = req.body || {};

        switch (data.action) {

            // ==================================
            // CAFE PROFILE
            // ==================================

            case "cafeGetProfile":

                return res.json({
                    ok: true,
                    cafe: cafeProfile(cafe)
                });

            case "cafeUpdateProfile": {

    const name = clean(data.cafeName, "Cafe name", 150, true);
    const phone = clean(data.phone, "Phone", 20);
    const address = clean(data.address, "Address", 2000);

    const upload = await media.prepareImage(
        data.logoImageData,
        "logo"
    );

    const updatedCafe = await media.withCafeTransaction(
        req.user,
        async (db, current) => {

            const logo = await media.saveSelection(
                db,
                cafeId,
                null,
                data.logoUrl,
                current.logo_url,
                upload,
                safeImage
            );

            const result = await db.query(`
                UPDATE cafes
                SET cafe_name = $1,
                    phone = $2,
                    address = $3,
                    logo_url = $4,
                    updated_at = NOW()
                WHERE cafe_id = $5
                RETURNING *
            `, [
                name,
                phone,
                address,
                logo,
                cafeId
            ]);

            return result.rows[0];
        }
    );

    return res.json({
        ok: true,
        cafe: cafeProfile(updatedCafe)
    });
}

            // ==================================
            // CATEGORIES
            // ==================================

            case "cafeGetCategories": {

                const result = await pool.query(`
                    SELECT id, name FROM categories
                    WHERE cafe_id = $1
                    ORDER BY name
                `, [cafeId]);

                return res.json({
                    ok: true,
                    categories: result.rows
                });

            }

            case "cafeAddCategory": {

                const name = clean(
                    data.name, "Category", 100, true
                );

                await pool.query(`
                    INSERT INTO categories (cafe_id, name)
                    VALUES ($1, $2)
                `, [cafeId, name]);

                return res.json({
                    ok: true,
                    message: "Category added successfully."
                });

            }

            case "cafeEditCategory": {

                const result = await pool.query(`
                    UPDATE categories
                    SET name = $1
                    WHERE id = $2 AND cafe_id = $3
                `, [
                    clean(data.name, "Category", 100, true),
                    validId(data.id),
                    cafeId
                ]);

                if (!result.rowCount) {
                    fail("Category not found.", 404);
                }

                return res.json({ ok: true });

            }

            case "cafeDeleteCategory": {

                const result = await pool.query(`
                    DELETE FROM categories
                    WHERE id = $1 AND cafe_id = $2
                `, [validId(data.id), cafeId]);

                if (!result.rowCount) {
                    fail("Category not found.", 404);
                }

                return res.json({ ok: true });

            }

            // ==================================
            // MENU MANAGEMENT
            // ==================================

            case "cafeGetMenu": {

                const result = await pool.query(`
                    SELECT
                        id,
                        item_name AS name,
                        category,
                        description,
                        price,
                        available,
                        image_url AS image
                    FROM menu
                    WHERE cafe_id = $1
                    ORDER BY id DESC
                `, [cafeId]);

                return res.json({
                    ok: true,
                    menu: result.rows.map(item => ({
                        ...item,
                        id: String(item.id),
                        price: Number(item.price)
                    }))
                });

            }
            case "cafeSaveMenuItem": {

    const name = clean(
        data.name, "Item name", 150, true
    );

    const category = clean(
        data.category, "Category", 100, true
    );

    const description = clean(
        data.description, "Description", 2000
    );

    const price = Number(data.price);

    if (
        typeof data.price !== "number" ||
        !Number.isFinite(price) ||
        price < 0 ||
        price > 99999999.99
    ) {
        fail("Invalid price.");
    }

    const upload = await media.prepareImage(
        data.imageData,
        "food"
    );

    await media.withCafeTransaction(
        req.user,
        async (db) => {

            let itemId;
            let previous = "";

            if (data.id) {

                itemId = validId(data.id);

                const existing = await db.query(`
                    SELECT image_url
                    FROM menu
                    WHERE id = $1 AND cafe_id = $2
                    FOR UPDATE
                `, [itemId, cafeId]);

                if (!existing.rowCount) {
                    fail("Menu item not found.", 404);
                }

                previous = existing.rows[0].image_url;

            } else {

                const inserted = await db.query(`
                    INSERT INTO menu (
                        cafe_id,
                        item_name,
                        category,
                        price,
                        description,
                        image_url,
                        available
                    )
                    VALUES ($1,$2,$3,$4,$5,'',TRUE)
                    RETURNING id
                `, [
                    cafeId,
                    name,
                    category,
                    price,
                    description
                ]);

                itemId = inserted.rows[0].id;
            }

            const image = await media.saveSelection(
                db,
                cafeId,
                itemId,
                data.image,
                previous,
                upload,
                safeImage
            );

            await db.query(`
                UPDATE menu
                SET item_name = $1,
                    category = $2,
                    price = $3,
                    description = $4,
                    image_url = $5,
                    updated_at = NOW()
                WHERE id = $6 AND cafe_id = $7
            `, [
                name,
                category,
                price,
                description,
                image,
                itemId,
                cafeId
            ]);
        }
    );

    return res.json({ ok: true });
}
         
            case "cafeDeleteMenuItem": {

                const result = await pool.query(`
                    DELETE FROM menu
                    WHERE id = $1 AND cafe_id = $2
                `, [validId(data.id), cafeId]);

                if (!result.rowCount) {
                    fail("Menu item not found.", 404);
                }

                return res.json({ ok: true });

            }

            case "cafeSetMenuAvailability": {

                if (typeof data.available !== "boolean") {
                    fail("Invalid availability.");
                }

                const result = await pool.query(`
                    UPDATE menu
                    SET available = $1,
                        updated_at = NOW()
                    WHERE id = $2 AND cafe_id = $3
                    RETURNING id, available
                `, [
                    data.available,
                    validId(data.id),
                    cafeId
                ]);

                if (!result.rowCount) {
                    fail("Menu item not found.", 404);
                }

                return res.json({
                    ok: true,
                    id: String(result.rows[0].id),
                    available: result.rows[0].available
                });

            }

            // ==================================
            // PAYMENT SETTINGS
            // ==================================

            case "cafeGetPaymentSettings":

                return res.json({
                    ok: true,
                    paymentSettings: paymentSettings(cafe)
                });

            case "cafeUpdatePaymentSettings": {

                if (
                    !["Yes", "No"].includes(data.cashPayment) ||
                    !["Yes", "No"].includes(data.onlinePayment)
                ) {
                    fail("Invalid payment settings.");
                }

                const cash = data.cashPayment === "Yes";
                const online = data.onlinePayment === "Yes";

                const upiId = clean(data.upiId, "UPI ID", 150);
                const upiName = clean(data.upiName, "UPI name", 150);

                if (!cash && !online) {

                    fail("Enable at least one payment method.");

                }

                if (
                    online &&
                    (
                        !/^[a-zA-Z0-9][a-zA-Z0-9._-]*@[a-zA-Z0-9.-]+$/.test(upiId) ||
                        !upiName
                    )
                ) {

                    fail("Enter a valid UPI ID and name.");

                }

                await pool.query(`
                    UPDATE cafes
                    SET cash_payment = $1,
                        online_payment = $2,
                        upi_id = $3,
                        upi_name = $4,
                        updated_at = NOW()
                    WHERE cafe_id = $5
                `, [cash, online, upiId, upiName, cafeId]);

                return res.json({
                    ok: true,
                    message: "Payment settings saved."
                });

            }

            // ==================================
            // GET ORDERS
            // ==================================

        case "cafeGetSalesReport": {
            const { period, date } = data;
            const monthly = period === "monthly";
            const format = monthly ? /^\d{4}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/;
            if ((!monthly && period !== "daily") || typeof date !== "string" ||
                !format.test(date) || date.startsWith("0000")) {
                fail("Choose a valid day or month.");
            }
            const start = monthly ? date + "-01" : date;
            const boundary = new Date(start + "T00:00:00+05:30");
            if (!Number.isFinite(boundary.getTime()) || indiaDate(boundary) !== start) {
                fail("Choose a valid date.");
            }
            const end = new Date(boundary);
            if (monthly) {
                const [y,m] = date.split("-").map(Number);
                end.setTime(boundary.getTime() + new Date(Date.UTC(y,m,0)).getUTCDate()*86400000);
            } else end.setUTCDate(end.getUTCDate()+1);

            const result = await pool.query(`
                SELECT o.order_id, o.created_at, o.table_number, o.total_qty,
                       o.total_amount, o.order_status, o.payment_method, o.payment_status,
                       o.payment_environment,
                       (SELECT string_agg(i.item_name || ' × ' || i.quantity::text,
                                          ', ' ORDER BY i.id)
                        FROM order_items i WHERE i.order_id=o.order_id) AS item_summary
                FROM orders o
                WHERE o.cafe_id=$1 AND o.created_at >= $2 AND o.created_at < $3
                ORDER BY o.created_at DESC, o.order_id DESC
            `, [cafeId, boundary, end]);
            const empty = () => ({
                totalOrders:0, completedOrders:0, cancelledOrders:0, openOrders:0,
                completedSales:0, orderValue:0, openOrderValue:0, cancelledValue:0,
                verifiedUPI:0, pendingUPI:0, cashOrderValue:0, otherPaymentValue:0,
                cashfreePaid:0, cashfreePending:0, sandboxOrders:0
            });
            const summary = empty();
            const days = new Map();
            const zone = "Asia/Kolkata";
            const options = { timeZone:zone };
            const orders = result.rows.map(o => {
                const day = indiaDate(o.created_at);
                if (!days.has(day)) days.set(day, { date:day, ...empty() });
                const paise = Math.round(Number(o.total_amount)*100);
                const status = o.order_status;
                const method = o.payment_method;
                const paid = o.payment_status === "Paid";
                const sandbox = method === "Cashfree" && o.payment_environment === "sandbox";
                for (const s of [summary, days.get(day)]) {
                    s.totalOrders++;
                    if (sandbox) s.sandboxOrders++;
                    if (status === "Cancelled") {
                        s.cancelledOrders++;
                        s.cancelledValue += paise;
                        continue;
                    }
                    s.orderValue += paise;
                    if (status === "Completed") {
                        s.completedOrders++;
                        s.completedSales += paise;
                    } else {
                        s.openOrders++;
                        s.openOrderValue += paise;
                    }
                    if (method === "Cash") s.cashOrderValue += paise;
                    else if (method === "Online UPI" && paid) s.verifiedUPI += paise;
                    else if (method === "Online UPI" && o.payment_status === "Verification Pending") s.pendingUPI += paise;
                    else if (method === "Cashfree" && paid) s.cashfreePaid += paise;
                    else if (method === "Cashfree" && o.payment_status === "Pending") s.cashfreePending += paise;
                    else s.otherPaymentValue += paise;
                }
                return {
                    orderId:o.order_id, date:o.created_at.toLocaleString("en-IN", options),
                    table:o.table_number, items:o.item_summary || "", quantity:Number(o.total_qty),
                    status, paymentMethod:sandbox ? "Cashfree (Test)" : method,
                    paymentStatus:o.payment_status, total:paise/100
                };
            });
            for (const s of [summary,...days.values()]) {
                for (const key of Object.keys(s)) {
                    if (key !== "date" && !key.endsWith("Orders")) s[key] /= 100;
                }
            }
            return res.json({ ok:true, report:{
                cafeId, cafeName:cafe.cafe_name, period, date, timezone:zone,
                generatedAt:new Date().toLocaleString("en-IN", options),
                invalidDateCount:0, summary, orders, days:[...days.values()].reverse()
            }});
        }

            case "cafeGetOrders": {

                const result = await pool.query(`
                    SELECT o.*,
                        (
                            SELECT string_agg(
                                item_name || ' × ' || quantity::text,
                                ', ' ORDER BY id
                            )
                            FROM order_items
                            WHERE order_id = o.order_id
                        ) AS item_summary
                    FROM orders o
                    WHERE o.cafe_id = $1
                    ORDER BY o.created_at DESC
                `, [cafeId]);

                return res.json({
                    ok: true,
                    orders: result.rows.map(orderView)
                });

            }

            case "cafeUpdateOrderStatus": {

    const statuses = [
        "New",
        "Accepted",
        "Preparing",
        "Ready",
        "Completed",
        "Cancelled"
    ];

    if (!statuses.includes(data.status)) {
        fail("Invalid order status.");
    }

    const orderId = clean(
        data.orderId,
        "Order ID",
        50,
        true
    );

    const db = await pool.connect();

    try {

        await db.query("BEGIN");

        const result = await db.query(`
            SELECT *
            FROM orders
            WHERE order_id = $1
            AND cafe_id = $2
            FOR UPDATE
        `, [orderId, cafeId]);

        const order = result.rows[0];

        if (!order) {
            fail("Order not found.", 404);
        }

        const allowed = allowedOrderStatuses(order);

        if (!allowed.includes(data.status)) {

            if (data.status === "Cancelled") {

                fail(
                    "Cancellation unavailable. Check payment or refund status first.",
                    409
                );
            }

            if (
                ["Completed", "Cancelled"].includes(
                    order.order_status
                )
            ) {

                fail(
                    "Order is already closed.",
                    409
                );
            }

            fail(
                "Payment verification pending. Verify payment before accepting or preparing this order.",
                409
            );
        }

        if (data.status !== order.order_status) {

            await db.query(`
                UPDATE orders
                SET order_status = $1,
                    updated_at = NOW()
                WHERE order_id = $2
                AND cafe_id = $3
            `, [
                data.status,
                orderId,
                cafeId
            ]);
        }

        await db.query("COMMIT");

        return res.json({
            ok: true,
            status: data.status,
            allowedStatuses: allowedOrderStatuses({
                ...order,
                order_status: data.status
            })
        });

    } catch (error) {

        await db.query("ROLLBACK").catch(() => {});

        throw error;

    } finally {

        db.release();
    }
}

            // ==================================
            // MANUALLY VERIFY UPI PAYMENT
            // ==================================

            case "cafeVerifyPayment": {

                // Cafe owner must first check actual bank receipt.

                const result = await pool.query(`
                    WITH verified AS (
                        UPDATE orders
                        SET payment_status = 'Paid',
                            paid_at = NOW(),
                            updated_at = NOW()
                        WHERE order_id = $1
                          AND cafe_id = $2
                          AND payment_method = 'Online UPI'
                          AND payment_status = 'Verification Pending'
                          AND order_status <> 'Cancelled'
                          AND cashfree_order_id IS NULL
                          AND total_amount > 0
                        RETURNING order_id, total_amount
                    )
                    INSERT INTO payments (
                        payment_id, order_id, payment_gateway,
                        amount, currency, payment_status,
                        verified_at
                    )
                    SELECT
                        'manual_' || order_id,
                        order_id,
                        'Manual UPI',
                        total_amount,
                        'INR',
                        'Success',
                        NOW()
                    FROM verified
                    RETURNING payment_id
                `, [
                    clean(data.orderId, "Order ID", 50, true),
                    cafeId
                ]);

                if (!result.rowCount) {
                    fail("Payment cannot be verified or is already verified.");
                }

                return res.json({
                    ok: true,
                    message: "Payment manually verified."
                });

            }

            // ==================================
            // PRINT ORDER BILL
            // ==================================

            case "cafeGetOrderBill": {

                const orderId = clean(
                    data.orderId, "Order ID", 50, true
                );

                const result = await pool.query(`
                    SELECT * FROM orders
                    WHERE order_id = $1 AND cafe_id = $2
                    AND order_status <> 'Cancelled'
                `, [orderId, cafeId]);

                if (!result.rowCount) {
                    fail("Order not found.", 404);
                }

                const items = await pool.query(`
                    SELECT item_name AS name,
                           quantity,
                           unit_price,
                           line_total
                    FROM order_items
                    WHERE order_id = $1
                    ORDER BY id
                `, [orderId]);

                return res.json({
                    ok: true,
                    bill: {
                        ...orderView(result.rows[0]),
                        cafe: {
                            name: cafe.cafe_name,
                            address: cafe.address,
                            phone: cafe.phone,
                            logoUrl: cafe.logo_url
                        },
                        items: items.rows.map(item => ({
                            name: item.name,
                            quantity: Number(item.quantity),
                            unitPrice: Number(item.unit_price),
                            amount: Number(item.line_total)
                        })),
                        generatedAt: new Date().toLocaleString(
                            "en-IN",
                            { timeZone: "Asia/Kolkata" }
                        )
                    }
                });

            }

            case "cafeGetImages": {

    const images = await media.getImages(
        cafeId,
        data.refs
    );

    return res.json({
        ok: true,
        images
    });
}

default:

    fail("This feature is not migrated yet.", 501);

        }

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
                message: "This record already exists."
            });

        }

        if (error.code === "23503") {

            return res.status(409).json({
                ok: false,
                message: "Category is in use or does not exist."
            });

        }

        console.error("Cafe API error:", error.message);

        res.status(500).json({
            ok: false,
            message: "Unable to complete request."
        });

    }

});

module.exports = router;
