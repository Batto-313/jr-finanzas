const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("prueba/index.html", "utf8");

function sliceBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, "No se encontró el bloque " + startMarker);
  return html.slice(start, end);
}

function context(extra = {}) {
  const ctx = {
    data: { movements: [], debts: [], debtArchive: [], savings: [], recurring: [], savingHistory: [] },
    dateNow: () => "2026-12-07",
    crypto: { randomUUID: (() => { let n = 0; return () => "id-" + (++n); })() },
    save() {},
    toast(message) { ctx.lastToast = message; },
    requestAmount(title, callback) { callback(ctx.amountToRequest ?? 500); },
    money: n => "$" + Number(n || 0),
    sum: arr => arr.reduce((total, item) => total + Number(item.amount || 0), 0),
    ...extra
  };
  return vm.createContext(ctx);
}

function run(source, ctx) { vm.runInContext(source, ctx); }

test("la página de prueba conserva una clave de almacenamiento distinta a la aplicación real", () => {
  assert.match(html, /const KEY="jr_finanzas_prueba_aislada_v1"/);
  assert.doesNotMatch(html, /const KEY="balance_personal_v1"/);
});

test("los créditos antiguos se normalizan y mantienen el saldo correcto", () => {
  const ctx = context();
  run(sliceBetween("function debtNormalize", "\nfunction renderDebts"), ctx);
  const result = vm.runInContext('debtNormalize({total:600000,remain:500000})', ctx);
  assert.equal(result.capital, 600000);
  assert.equal(result.agreedTotal, 600000);
  assert.equal(result.paid, 100000);
  assert.equal(result.remain, 500000);
  assert.deepEqual(Array.from(result.payments), []);
});

test("un pago de crédito se registra como gasto y actualiza el saldo sin alterar el capital original", () => {
  const ctx = context();
  ctx.data.debts.push({id:"d1",name:"Crédito de prueba",capital:500000,agreedTotal:600000,paid:50000,remain:550000,payment:50000,payments:[]});
  run(sliceBetween("function debtNormalize", "\nfunction renderDebts"), ctx);
  run(sliceBetween("function currentAvailable", "\nfunction renderSavings"), ctx);
  vm.runInContext('commitDebtPayment(0,50000,"installment")', ctx);
  assert.equal(ctx.data.debts[0].capital, 500000);
  assert.equal(ctx.data.debts[0].paid, 100000);
  assert.equal(ctx.data.debts[0].remain, 500000);
  assert.equal(ctx.data.debts[0].payments.length, 1);
  assert.equal(ctx.data.movements.length, 1);
  assert.equal(ctx.data.movements[0].type, "expense");
  assert.equal(ctx.data.movements[0].amount, 50000);
});

test("al completar un crédito se archiva y se conservan sus pagos", () => {
  const ctx = context();
  ctx.data.debts.push({id:"d2",name:"Última cuota",capital:100000,agreedTotal:120000,paid:70000,remain:50000,payments:[{date:"2026-11-01",amount:70000}]});
  run(sliceBetween("function debtNormalize", "\nfunction renderDebts"), ctx);
  run(sliceBetween("function currentAvailable", "\nfunction renderSavings"), ctx);
  vm.runInContext('commitDebtPayment(0,50000,"installment")', ctx);
  assert.equal(ctx.data.debts.length, 0);
  assert.equal(ctx.data.debtArchive.length, 1);
  assert.equal(ctx.data.debtArchive[0].payments.length, 2);
  assert.equal(ctx.data.movements.length, 1);
});

test("un pago recurrente crea un movimiento, avanza el vencimiento y evita duplicados", () => {
  const ctx = context();
  ctx.data.recurring.push({id:"r1",name:"Internet",type:"expense",amount:12000,cat:"Servicios básicos",freq:"Mensual",date:"2026-12-07",payments:[]});
  run(sliceBetween("function recurringAdvance", "\nfunction renderRecurring"), ctx);
  run(sliceBetween("let pendingRecurringAdvance=null;function applyRecurring", "\nlet pendingRecurringDelete"), ctx);
  vm.runInContext("commitRecurringPayment(0)", ctx);
  assert.equal(ctx.data.movements.length, 1);
  assert.equal(ctx.data.movements[0].amount, 12000);
  assert.equal(ctx.data.recurring[0].date, "2027-01-07");
  ctx.data.recurring[0].date = "2026-12-07";
  vm.runInContext("commitRecurringPayment(0)", ctx);
  assert.equal(ctx.data.movements.length, 1);
  assert.equal(ctx.data.recurring[0].payments.length, 1);
});

test("los aportes y retiros actualizan el fondo sin crear ingresos o gastos ficticios", () => {
  const ctx = context();
  ctx.data.savings.push({name:"Emergencia",current:1000});
  run(sliceBetween("function addSaving", "\nfunction withdrawSaving"), ctx);
  run(sliceBetween("function withdrawSaving", "\nfunction recurringAdvance"), ctx);
  vm.runInContext("addSaving(0)", ctx);
  assert.equal(ctx.data.savings[0].current, 1500);
  vm.runInContext("withdrawSaving(0)", ctx);
  assert.equal(ctx.data.savings[0].current, 1000);
  assert.equal(ctx.data.movements.length, 0);
  assert.equal(ctx.data.savingHistory.length, 2);
  assert.equal(ctx.data.savingHistory[0].type, "aporte");
  assert.equal(ctx.data.savingHistory[1].type, "retiro");
});

test("un retiro superior al saldo del fondo se rechaza", () => {
  const ctx = context();
  ctx.data.savings.push({name:"Emergencia",current:1000});
  ctx.amountToRequest = 1500;
  run(sliceBetween("function withdrawSaving", "\nfunction recurringAdvance"), ctx);
  vm.runInContext("withdrawSaving(0)", ctx);
  assert.equal(ctx.data.savings[0].current, 1000);
  assert.equal(ctx.data.savingHistory.length, 0);
  assert.match(ctx.lastToast, /Monto no válido/);
});
