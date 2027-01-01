const pool = require("./db");

const payments = require("./routes/payments");
const renewal = require("./routes/renewal");

let timer = null;
let running = false;

const JOBS = [
    {
        type: "Order",
        table: "orders",
        key: "order_id",
        condition: `
            payment_status = 'Pending'
            AND payment_method = 'Cashfree'
            AND payment_environment = 'sandbox'
            AND cashfree_order_id IS NOT NULL
        `
    },
    {
        type: "Renewal",
        table: "subscription_payments",
        key: "id",
        condition: `
            payment_status = 'Pending'
            AND gateway_environment = 'sandbox'
            AND cashfree_order_id IS NOT NULL
        `
    }
];

// SELECT NEXT PENDING PAYMENT

async function claimPayment(job) {

    const result = await pool.query(`

        WITH candidate AS (

            SELECT ${job.key}
            FROM ${job.table}

            WHERE ${job.condition}

            AND payment_reconcile_after <= NOW()

            AND (
                payment_reconcile_lease_until IS NULL
                OR payment_reconcile_lease_until <= NOW()
            )

            ORDER BY payment_reconcile_after, ${job.key}

            LIMIT 1

            FOR UPDATE SKIP LOCKED
        )

        UPDATE ${job.table} AS target

        SET
            payment_reconcile_lease_until =
                NOW() + INTERVAL '5 minutes',

            payment_reconcile_attempts =
                target.payment_reconcile_attempts + 1

        FROM candidate

        WHERE target.${job.key} = candidate.${job.key}

        RETURNING target.*

    `);

    return result.rows[0];
}

// CONTROL PAYMENT RECHECK FREQUENCY

function nextDelay(payment) {

    const lastActivity = new Date(
        payment.updated_at || payment.created_at
    ).getTime();

    const age = Math.max(
        0,
        Date.now() - lastActivity
    );

    if (age < 10 * 60 * 1000) {
        return 60;
    }

    if (age < 60 * 60 * 1000) {
        return 300;
    }

    if (age < 24 * 60 * 60 * 1000) {
        return 1800;
    }

    if (age < 7 * 24 * 60 * 60 * 1000) {
        return 21600;
    }

    return 86400;
}

// SAVE RECONCILIATION RESULT

async function finishCheck(
    job,
    payment,
    result,
    delay
) {

    await pool.query(`

        UPDATE ${job.table}

        SET
            payment_reconcile_after =
                NOW() + ($2::int * INTERVAL '1 second'),

            payment_reconcile_lease_until = NULL,

            payment_reconcile_last_checked = NOW(),

            payment_reconcile_last_result = $3

        WHERE ${job.key} = $1

        AND payment_reconcile_attempts = $4

    `, [
        payment[job.key],
        delay,
        result,
        payment.payment_reconcile_attempts
    ]);
}

// PROCESS INDIVIDUAL PAYMENT

async function processPayment(job, payment) {

    try {

        let result;

        if (job.type === "Order") {

            const paid =
                await payments.verifyPayment(payment);

            result = paid
                ? "Verified"
                : "Pending";

        } else {

            const verified =
                await renewal.verifyRenewal(payment);

            if (
                verified.paymentStatus === "Success" &&
                verified.renewalApplied
            ) {

                result = "Verified";

            } else if (
                verified.paymentStatus !== "Pending"
            ) {

                result = "Closed";

            } else {

                result = "Pending";
            }
        }

        await finishCheck(
            job,
            payment,
            result,
            nextDelay(payment)
        );

        if (result === "Verified") {

            console.log(
                `${job.type} payment reconciled:`,
                payment.cashfree_order_id
            );
        }

    } catch (error) {

        console.error(
            `${job.type} reconciliation error:`,
            error.message
        );

        await finishCheck(
            job,
            payment,
            "Error",
            Math.max(120, nextDelay(payment))
        );
    }
}

// PROCESS SMALL BATCH

async function processBatch(job) {

    for (let i = 0; i < 2; i++) {

        const payment = await claimPayment(job);

        if (!payment) break;

        await processPayment(job, payment);
    }
}

// BACKGROUND RECONCILIATION

async function runReconciliation() {

    if (
        running ||
        process.env.CASHFREE_ENV !== "sandbox"
    ) {
        return;
    }

    running = true;

    try {

        const results = await Promise.allSettled(
            JOBS.map(processBatch)
        );

        for (const result of results) {

            if (result.status === "rejected") {

                console.error(
                    "Reconciliation worker error:",
                    result.reason?.message
                );
            }
        }

    } finally {

        running = false;
    }
}

// START AUTOMATIC RECONCILIATION

function startReconciliation() {

    if (
        timer ||
        process.env.CASHFREE_ENV !== "sandbox" ||
        !process.env.CASHFREE_APP_ID ||
        !process.env.CASHFREE_SECRET_KEY
    ) {
        return;
    }

    timer = setInterval(
        runReconciliation,
        30000
    );

    console.log(
        "Automatic payment reconciliation started."
    );

    void runReconciliation();
}

module.exports = {
    startReconciliation
};