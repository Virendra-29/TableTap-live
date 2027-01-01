// Offline tests of the actual route module. No real credentials, DB or HTTP calls.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const id='ORD_'+'a'.repeat(32),rid='req_'+require('node:crypto').randomUUID();
const row={order_id:id,cafe_id:'C001',request_id:rid,order_status:'New',payment_status:'Pending',payment_method:'Cashfree',payment_environment:'sandbox',total_amount:'150.00'};
let mode='sandbox',remote=null,attempts=[],receipts=0,created=0;
const api={
 getOrder:async()=>{if(!remote)throw Error('HTTP 404');return remote},
 createOrder:async(d,key)=>{assert.equal(key,rid.slice(4));assert.equal(d.order_amount,150);created++;return remote={...d,order_status:'ACTIVE',payment_session_id:'test'}},
 getPayments:async()=>attempts
};
const db={query:async(q,args)=>{
 if(q.includes('UPDATE orders o')){assert.equal(args[3],rid);row.cashfree_order_id=id}
 if(q.includes('INSERT INTO payments')){assert.equal(args[9],mode);assert.equal(args[4],'123');receipts++}
 if(q.includes("SET payment_status = 'Paid'"))row.payment_status='Paid';
 return {rows:[{...row}]}
},connect:async()=>db,release(){}};
const router={post(path,fn){this[path]=fn}};
const imports={express:{Router:()=>router},'../db':db,'../food-gateway':{modeFor:()=>mode,gateway:()=>api}};
vm.runInNewContext(fs.readFileSync(__dirname+'/backend/routes/payments.js','utf8'),{require:k=>imports[k],module:{},console});
async function post(path,patch={}){
 let status=200;
 return router[path]({body:{orderId:id,cafeId:'C001',requestId:rid,phone:'9898989898',...patch}},
 {status(n){status=n;return this},json(x){return {...x,status}}})
}
(async()=>{
 assert.equal(typeof router.verifyPayment,'function');
 for(const path of ['/checkout','/verify'])assert.equal((await post(path,{requestId:'req_'+require('node:crypto').randomUUID()})).status,404);
 assert.equal((await post('/checkout',{phone:'123'})).status,400);
 mode='production';assert.equal((await post('/checkout')).status,409);
 mode='sandbox';
 assert.equal((await post('/checkout')).paymentSessionId,'test');
 assert.equal((await post('/checkout')).mode,'sandbox');assert.equal(created,1);
 attempts=[{payment_status:'PENDING'}];
 assert.equal((await post('/checkout')).verificationPending,true);
 remote.order_status='PAID';
 const success={order_id:id,payment_currency:'INR',payment_amount:150,cf_payment_id:'123',payment_status:'SUCCESS'};
 for(const patch of [{payment_amount:5},{order_id:'wrong'},{payment_currency:'USD'},{payment_status:'FAILED'}]){
  attempts=[{...success,...patch}];assert.equal(await router.verifyPayment(row),false);
 }
 attempts=[success];assert.equal(await router.verifyPayment(row,'wrong'),false);
 assert.equal(await router.verifyPayment({...row,order_status:'Cancelled'}),false);
 assert.equal(receipts,0);assert.equal((await post('/verify')).paid,true);
 assert.equal((await post('/verify')).paid,true);assert.equal(receipts,1);
 mode='production';row.payment_environment=mode;row.payment_status='Pending';remote.order_status='ACTIVE';attempts=[];
 assert.equal((await post('/checkout')).mode,'production');
 remote.order_status='PAID';attempts=[success];
 assert.equal(await router.verifyPayment(row,'123'),true);assert.equal(receipts,2);
 console.log('Offline payment route tests passed.');
})();
