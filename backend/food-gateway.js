// Food orders only. Never use subscription credentials for live food sales.
function modeFor(id) {
    if (!/^[A-Z0-9]{1,20}$/.test(id)) return null;
    const prefix = 'FOOD_' + id + '_';
    const mode = process.env[prefix + 'MODE'];
    if (mode === 'sandbox' && process.env.FOOD_TEST_DATABASE === 'yes' && process.env.CASHFREE_ENV === 'sandbox' &&
        process.env.CASHFREE_APP_ID && process.env.CASHFREE_SECRET_KEY) return mode;
    if (mode === 'production' && process.env[prefix + 'APP_ID'] &&
        process.env[prefix + 'SECRET_KEY']) return mode;
    return null;
}
function gateway(id, mode) {
    if (!mode || modeFor(id) !== mode) throw Error("Merchant configuration unavailable");
    if (mode === 'sandbox') return require('./cashfree');
    const prefix = 'FOOD_' + id + '_';
    async function send(path, body, key) {
        const response = await fetch('https://api.cashfree.com/pg/orders' + path, {
            method: body ? 'POST' : 'GET', redirect:'error',
            headers: {
                'Content-Type':'application/json', 'x-api-version':'2025-01-01',
                'x-client-id':process.env[prefix+'APP_ID'],
                'x-client-secret':process.env[prefix+'SECRET_KEY'],
                ...(key ? {'x-idempotency-key':key} : {})
            },
            body:body ? JSON.stringify(body) : undefined,
            signal:AbortSignal.timeout(15000)
        });
        if (!response.ok) throw Error('Cashfree HTTP ' + response.status);
        return response.json();
    }
    return {
        createOrder:(data,key)=>send('',data,key),
        getOrder:oid=>send('/'+encodeURIComponent(oid)),
        getPayments:oid=>send('/'+encodeURIComponent(oid)+'/payments')
    };
}
module.exports = {modeFor,gateway};
