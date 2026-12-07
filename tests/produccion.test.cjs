const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");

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

function loadDebtFunctions(ctx) {
  run(sliceBetween("function debtNormalize", "function renderDebts"), ctx);
  run(sliceBetween("function currentAvailable", "function renderSavings"), ctx);
}

test("la aplicación principal conserva su clave de almacenamiento real", () => {
  assert.match(html, /const KEY="balance_personal_v1"/);
});

test("los créditos antiguos se normalizan y mantienen el saldo correcto", () => {
  const ctx = context();
  loadDebtFunctions(ctx);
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
  loadDebtFunctions(ctx);
  vm.runInContext('commitDebtPayment(0,50000,"installment")', ctx);
  assert.equal(ctx.data.debts[0].capital, 500000);
  assert.equal(ctx.data.debts[0].paid, 100000);
  assert.equal(ctx.data.debts[0].remain, 500000);
  assert.equal(ctx.data.debts[0].payments.length, 1);
  assert.equal(ctx.data.movements.length, 1);
  assert.equal(ctx.data.movements[0].type, "expense");
  assert.equal(ctx.data.movements[0].amount, 50000);
});

test("un prepago parcial reduce el saldo, queda identificado y se registra como gasto", () => {
  const ctx = context();
  ctx.data.debts.push({id:"d3",name:"Prepago parcial",capital:300000,agreedTotal:360000,paid:60000,remain:300000,payments:[]});
  loadDebtFunctions(ctx);
  vm.runInContext('commitDebtPayment(0,100000,"prepayment")', ctx);
  assert.equal(ctx.data.debts[0].capital, 300000);
  assert.equal(ctx.data.debts[0].paid, 160000);
  assert.equal(ctx.data.debts[0].remain, 200000);
  assert.equal(ctx.data.debts[0].payments[0].kind, "prepayment");
  assert.equal(ctx.data.movements[0].type, "expense");
  assert.equal(ctx.data.movements[0].amount, 100000);
  assert.match(ctx.data.movements[0].desc, /Prepago/);
});

test("al completar un crédito se archiva y se conservan sus pagos", () => {
  const ctx = context();
  ctx.data.debts.push({id:"d2",name:"Última cuota",capital:100000,agreedTotal:120000,paid:70000,remain:50000,payments:[{date:"2026-11-01",amount:70000}]});
  loadDebtFunctions(ctx);
  vm.runInContext('commitDebtPayment(0,50000,"installment")', ctx);
  assert.equal(ctx.data.debts.length, 0);
  assert.equal(ctx.data.debtArchive.length, 1);
  assert.equal(ctx.data.debtArchive[0].payments.length, 2);
  assert.equal(ctx.data.movements.length, 1);
});

test("un prepago que liquida el crédito lo archiva conservando el historial completo", () => {
  const ctx = context();
  ctx.data.debts.push({id:"d4",name:"Liquidación anticipada",capital:200000,agreedTotal:240000,paid:40000,remain:200000,payments:[{date:"2026-11-07",amount:40000,kind:"installment"}]});
  loadDebtFunctions(ctx);
  vm.runInContext('commitDebtPayment(0,200000,"prepayment")', ctx);
  assert.equal(ctx.data.debts.length, 0);
  assert.equal(ctx.data.debtArchive.length, 1);
  assert.equal(ctx.data.debtArchive[0].remain, 0);
  assert.equal(ctx.data.debtArchive[0].paid, 240000);
  assert.equal(ctx.data.debtArchive[0].payments.length, 2);
  assert.equal(ctx.data.debtArchive[0].payments[1].kind, "settlement");
  assert.match(ctx.data.movements[0].desc, /Liquidación total/);
  assert.equal(ctx.data.movements.filter(m => m.debtId === "d4").length, 1);
  assert.equal(ctx.data.movements[0].amount, 200000);
  assert.equal(ctx.data.movements[0].type, "expense");
});

test("un pago recurrente crea un movimiento, avanza el vencimiento y evita duplicados", () => {
  const ctx = context();
  ctx.data.recurring.push({id:"r1",name:"Internet",type:"expense",amount:12000,cat:"Servicios básicos",freq:"Mensual",date:"2026-12-07",payments:[]});
  run(sliceBetween("function recurringAdvance", "function renderRecurring"), ctx);
  run(sliceBetween("let pendingRecurringAdvance=null;function applyRecurring", "let pendingRecurringDelete"), ctx);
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
  run(sliceBetween("function addSaving", "function withdrawSaving"), ctx);
  run(sliceBetween("function withdrawSaving", "function recurringAdvance"), ctx);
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
  run(sliceBetween("function withdrawSaving", "function recurringAdvance"), ctx);
  vm.runInContext("withdrawSaving(0)", ctx);
  assert.equal(ctx.data.savings[0].current, 1000);
  assert.equal(ctx.data.savingHistory.length, 0);
  assert.match(ctx.lastToast, /Monto no válido/);
});

test("un pago superior al saldo pendiente se rechaza sin modificar el crédito", () => {
  const ctx = context();
  ctx.data.debts.push({id:"d5",name:"Límite de pago",capital:100000,agreedTotal:120000,paid:70000,remain:50000,payments:[]});
  loadDebtFunctions(ctx);
  vm.runInContext('applyDebtPayment(0,60000,"prepayment")', ctx);
  assert.equal(ctx.data.debts[0].paid, 70000);
  assert.equal(ctx.data.debts[0].remain, 50000);
  assert.equal(ctx.data.debts[0].payments.length, 0);
  assert.equal(ctx.data.movements.length, 0);
  assert.match(ctx.lastToast, /supera el saldo pendiente/);
});

test("si no hay dinero disponible suficiente, solicita confirmación antes de registrar el pago", () => {
  const elements = {
    negativeBalanceAmount: {textContent:""},
    negativeBalanceModal: {classList:{add(){elements.open=true;},remove(){elements.open=false;}}}
  };
  const ctx = context({$: id => elements[id], open:false});
  ctx.data.movements.push({type:"income",amount:1000},{type:"expense",amount:900});
  ctx.data.debts.push({id:"d6",name:"Pago con saldo insuficiente",capital:100000,agreedTotal:120000,paid:0,remain:120000,payments:[]});
  loadDebtFunctions(ctx);
  vm.runInContext('applyDebtPayment(0,200,"installment")', ctx);
  assert.equal(ctx.data.debts[0].paid, 0);
  assert.equal(ctx.data.movements.length, 2);
  assert.equal(elements.negativeBalanceAmount.textContent, "$-100");
  assert.equal(elements.open, true);
});



test("el pago final queda identificado como liquidación total y genera un solo gasto", () => {
  const ctx = context();
  ctx.data.debts.push({id:"d7",name:"Cierre de prueba",capital:100000,agreedTotal:120000,paid:20000,remain:100000,payments:[{date:"2026-11-07",amount:20000,kind:"installment"}]});
  loadDebtFunctions(ctx);
  vm.runInContext('commitDebtPayment(0,100000,"prepayment")', ctx);
  assert.equal(ctx.data.debtArchive.length, 1);
  assert.equal(ctx.data.debtArchive[0].payments.at(-1).kind, "settlement");
  assert.equal(ctx.data.movements.length, 1);
  assert.equal(ctx.data.movements[0].amount, 100000);
  assert.match(ctx.data.movements[0].desc, /Liquidación total/);
});


test("los movimientos se clasifican en ingresos, gastos, deudas, recurrentes, compras y ahorros", () => {
  const start = html.indexOf("function movementGroup");
  const end = html.indexOf("function movementRows", start);
  assert.ok(start >= 0 && end > start);
  const ctx = vm.createContext({});
  vm.runInContext(html.slice(start, end), ctx);
  const cases = [
    [{type:"income",cat:"Ventas"},"income"],
    [{type:"expense",cat:"Alimentación"},"expense"],
    [{type:"expense",cat:"Deudas / cuotas",debtId:"d1"},"debts"],
    [{type:"expense",cat:"Servicios básicos",recurringId:"r1"},"recurring"],
    [{type:"expense",cat:"Compras personales"},"purchases"],
    [{_saving:true,type:"saving",cat:"Ahorros"},"savings"]
  ];
  for (const [movement, expected] of cases) {
    assert.equal(vm.runInContext("movementGroup("+JSON.stringify(movement)+")", ctx), expected);
  }
});

test("la pantalla de movimientos incluye búsqueda y los siete filtros solicitados", () => {
  assert.match(html, /id="movementSearch"/);
  for (const filter of ["all","income","expense","debts","savings","recurring","purchases"]) {
    assert.match(html, new RegExp('data-mfilter="'+filter+'"'));
  }
  assert.match(html, /data\.savingHistory\|\|\[\]/);
  assert.match(html, /setupMovementFilters\(\);/);
});


test("el filtro de movimientos ofrece períodos rápidos y rango personalizado", () => {
  assert.match(html, /id="movementPeriod"/);
  for (const value of ["all","month","previous","3","6","12","custom"]) {
    assert.match(html, new RegExp('<option value="'+value+'"'));
  }
  assert.match(html, /id="movementFrom"/);
  assert.match(html, /id="movementTo"/);
});

test("los períodos rápidos calculan correctamente las fechas", () => {
  const start = html.indexOf("function movementDateRange()");
  const end = html.indexOf("function movementRows", start);
  assert.ok(start >= 0 && end > start);
  function getRange(mode) {
    const ctx = vm.createContext({
      dateNow: () => "2026-12-07",
      $: id => ({
        movementPeriod: {value:mode},
        movementFrom: {value:"2026-10-15"},
        movementTo: {value:"2026-12-07"}
      })[id]
    });
    vm.runInContext(html.slice(start,end),ctx);
    return JSON.parse(JSON.stringify(vm.runInContext("movementDateRange()",ctx)));
  }
  assert.deepEqual(getRange("3"), {from:"2026-10-01",to:"2026-12-07"});
  assert.deepEqual(getRange("previous"), {from:"2026-11-01",to:"2026-11-30"});
  assert.deepEqual(getRange("custom"), {from:"2026-10-15",to:"2026-12-07"});
});


test("la actualización conserva los registros existentes y completa campos nuevos sin borrarlos", () => {
  const stored = JSON.stringify({
    movements: [{ id: "mov-antiguo", type: "income", amount: 25000 }],
    debts: [{ id: "deuda-antigua", total: 600000, remain: 500000 }],
    recurring: [{ id: "recurrente-antiguo", name: "Pago mensual" }]
  });
  const ctx = vm.createContext({
    localStorage: { getItem(key) { return key === "balance_personal_v1" ? stored : null; } }
  });
  run('const KEY="balance_personal_v1";', ctx);
  run(sliceBetween("function blank()", "function save()"), ctx);
  const loaded = vm.runInContext("load()", ctx);
  assert.equal(loaded.movements[0].id, "mov-antiguo");
  assert.equal(loaded.movements[0].amount, 25000);
  assert.equal(loaded.debts[0].id, "deuda-antigua");
  assert.equal(loaded.debts[0].remain, 500000);
  assert.equal(loaded.recurring[0].id, "recurrente-antiguo");
  assert.ok(Array.isArray(loaded.savingHistory));
  assert.ok(Array.isArray(loaded.debtArchive));
});
