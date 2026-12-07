const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("index.html", "utf8");

function extractFunction(name) {
  const start = html.indexOf("function " + name + "(");
  if (start < 0) throw new Error("No se encontró la función " + name);
  const end = html.indexOf("\nfunction ", start + 10);
  return html.slice(start, end < 0 ? html.indexOf("</script>", start) : end);
}

function context(extra = {}) {
  return vm.createContext({
    data: { movements: [], debts: [], savings: [], recurring: [], savingHistory: [] },
    dateNow: () => "2026-12-06",
    recurringAdvance: (date) => date,
    crypto: { randomUUID: (() => { let n = 0; return () => "test-id-" + (++n); })() },
    prompt: () => "500",
    requestAmount(title, defaultValue, callback) { callback(Number(defaultValue) || 500); },
    save() {},
    toast(message) { this.lastToast = message; },
    ...extra
  });
}

function loadFunction(name, ctx) {
  vm.runInContext(extractFunction(name), ctx);
}

test("recurrencia mensual conserva el último día válido del mes", () => {
  const ctx = context();
  loadFunction("recurringAdvance", ctx);
  assert.equal(vm.runInContext('recurringAdvance("2026-01-31","Mensual")', ctx), "2026-02-28");
  assert.equal(vm.runInContext('recurringAdvance("2024-01-31","Mensual")', ctx), "2024-02-29");
  assert.equal(vm.runInContext('recurringAdvance("2026-12-31","Mensual")', ctx), "2027-01-31");
});

test("recurrencia semanal, quincenal y anual avanza el período correcto", () => {
  const ctx = context();
  loadFunction("recurringAdvance", ctx);
  assert.equal(vm.runInContext('recurringAdvance("2026-12-01","Semanal")', ctx), "2026-12-08");
  assert.equal(vm.runInContext('recurringAdvance("2026-12-01","Quincenal")', ctx), "2026-12-16");
  assert.equal(vm.runInContext('recurringAdvance("2024-02-29","Anual")', ctx), "2025-02-28");
});

test("deudas antiguas se normalizan sin perder el saldo calculado", () => {
  const ctx = context();
  loadFunction("debtNormalize", ctx);
  const result = vm.runInContext('debtNormalize({total:1000,remain:700})', ctx);
  assert.equal(result.capital, 1000);
  assert.equal(result.agreedTotal, 1000);
  assert.equal(result.paid, 300);
  assert.equal(result.remain, 700);
  assert.deepEqual(Array.from(result.payments), []);
});

test("pagar un recurrente registra un movimiento y avanza la fecha; no duplica el mismo período", () => {
  const ctx = context({ recurringAdvance: (date) => date === "2026-12-01" ? "2027-01-01" : "2027-02-01" });
  ctx.data.recurring.push({id:"r1",name:"Internet",type:"expense",amount:12000,cat:"Servicios básicos",freq:"Mensual",date:"2026-12-01",payments:[]});
  loadFunction("applyRecurring", ctx);
  vm.runInContext("applyRecurring(0)", ctx);
  assert.equal(ctx.data.movements.length, 1);
  assert.equal(ctx.data.movements[0].amount, 12000);
  assert.equal(ctx.data.recurring[0].date, "2027-01-01");
  ctx.data.recurring[0].date = "2026-12-01";
  vm.runInContext("applyRecurring(0)", ctx);
  assert.equal(ctx.data.movements.length, 1);
  assert.equal(ctx.data.recurring[0].payments.length, 1);
});

test("pago de crédito registra el gasto completo y reduce el saldo del plan", () => {
  const ctx = context();
  ctx.data.debts.push({id:"d1",name:"Crédito",agreedTotal:3000,paid:1000,remain:2000,payment:500,payments:[]});
  loadFunction("debtNormalize", ctx);
  loadFunction("payDebt", ctx);
  vm.runInContext("payDebt(0)", ctx);
  assert.equal(ctx.data.debts[0].paid, 1500);
  assert.equal(ctx.data.debts[0].remain, 1500);
  assert.equal(ctx.data.movements.length, 1);
  assert.equal(ctx.data.movements[0].amount, 500);
  assert.equal(ctx.data.movements[0].type, "expense");
});

test("aporte y retiro de un fondo no crean ingresos ficticios", () => {
  const ctx = context();
  ctx.data.savings.push({name:"Emergencia",current:1000});
  loadFunction("addSaving", ctx);
  loadFunction("withdrawSaving", ctx);
  vm.runInContext("addSaving(0)", ctx);
  assert.equal(ctx.data.savings[0].current, 1500);
  vm.runInContext("withdrawSaving(0)", ctx);
  assert.equal(ctx.data.savings[0].current, 1000);
  assert.equal(ctx.data.movements.length, 0);
  assert.equal(ctx.data.savingHistory.length, 2);
  assert.equal(ctx.data.savingHistory[1].type, "retiro");
});

test("la edición de un ingreso con ahorro asociado está protegida", () => {
  assert.match(html, /function editMove\(id\)\{let m=data\.movements\.find\(x=>x\.id===id\);if\(m\?\.savedAmount>0\)return toast\(/);
  assert.match(html, /balance_personal_v1/);
});


test("el crédito muestra un control desplegable de historial con fecha y monto", () => {
  const start = html.indexOf("function renderDebts()");
  const end = html.indexOf('$("debtForm").onsubmit', start);
  assert.ok(start >= 0 && end > start, "Debe existir la función que dibuja los créditos");
  const renderer = html.slice(start, end);
  assert.match(renderer, /<details class="saving-history">/);
  assert.match(renderer, /<summary>Ver historial de pagos \(' \+ history\.length \+ '\)<\/summary>/);
  assert.match(renderer, /p\.date\|\|"Fecha no registrada"/);
  assert.match(renderer, /money\(p\.amount\)/);
  assert.match(renderer, /Todavía no hay pagos registrados/);
});
