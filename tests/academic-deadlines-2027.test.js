/*
 * Prueba de las 7 entregas del curso de la ENFJ (Reforma en materia de
 * Justicia Laboral, 9a Generación) para 2027 (ver captura del
 * calendario que mandó el usuario; falta el Módulo 07 porque no
 * aparecía ahí). Se seedean como eventos de un solo día (ver
 * js/state.js: migrateAcademicDeadlines2027, mismo almacén que usan
 * Diaria/Mensual/Año — no es un sistema nuevo), para que cada una
 * "salga" sola el día que le toca, sin tocar nada del gimnasio.
 *
 * Cómo correr (requiere Node y Playwright ya instalados):
 *   node tests/academic-deadlines-2027.test.js
 */
const { chromium } = require("playwright");
const path = require("path");

const indexPath = "file://" + path.resolve(__dirname, "..", "index.html");

let fails = 0;
function check(cond, msg) {
  if (!cond) {
    fails += 1;
    console.log("FAIL:", msg);
  } else {
    console.log("ok:", msg);
  }
}

const EXPECTED = [
  ["2027-02-23", "Módulo 01"],
  ["2027-04-08", "Módulo 02"],
  ["2027-05-20", "Módulo 03"],
  ["2027-06-08", "Módulo 04"],
  ["2027-08-10", "Módulo 05"],
  ["2027-09-28", "Módulo 06"],
  ["2027-11-26", "Módulo 08"],
];

function mockDateInitScript(iso) {
  return `(() => {
    const FIXED = new Date("${iso}");
    const RealDate = Date;
    class MockDate extends RealDate {
      constructor(...args) { if (args.length === 0) return new RealDate(FIXED.getTime()); return new RealDate(...args); }
      static now() { return FIXED.getTime(); }
    }
    window.Date = MockDate;
  })();`;
}

async function newPage(browser, iso, viewport) {
  const context = await browser.newContext({ viewport: viewport || { width: 460, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (iso) await page.addInitScript(mockDateInitScript(iso));
  return { context, page, errors };
}

// ---------- Prueba 1: las 7 quedan seedeadas, con su fecha exacta ----------
async function testAllSeeded(browser) {
  const { context, page, errors } = await newPage(browser, "2026-12-13T09:00:00");
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  const events = await page.evaluate(() => window.Agenda.state.getAllEvents());
  const in2027 = events.filter((e) => e.date.startsWith("2027") && e.text.startsWith("Entrega"));
  check(in2027.length === 7, `hay exactamente 7 entregas en 2027 (hubo ${in2027.length})`);

  EXPECTED.forEach(([dateStr, label]) => {
    const match = events.find((e) => e.date === dateStr && e.text.includes(label));
    check(!!match, `${dateStr} tiene un evento con "${label}"`);
  });

  // No se re-siembran si runMigrations corre de nuevo (replaceAllData).
  await page.evaluate(() => {
    const raw = window.Agenda.state.getRawData();
    window.Agenda.state.replaceAllData(raw);
  });
  const eventsAfterReload = await page.evaluate(() => window.Agenda.state.getAllEvents());
  const in2027After = eventsAfterReload.filter((e) => e.date.startsWith("2027") && e.text.startsWith("Entrega"));
  check(in2027After.length === 7, `siguen siendo 7 entregas tras un segundo runMigrations (no se duplican, hubo ${in2027After.length})`);

  console.log("Prueba 1 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 1: sin errores de JS");
  await context.close();
}

// ---------- Prueba 2: la Diaria del día exacto muestra el aviso ----------
async function testDailyBanner(browser) {
  const { context, page, errors } = await newPage(browser, "2027-02-23T09:00:00");
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  const bannerText = await page.locator(".event-banner-item").first().textContent();
  check(bannerText.includes("Módulo 01"), `Diaria del 23 feb 2027 muestra el aviso del Módulo 01 (fue "${bannerText}")`);

  console.log("Prueba 2 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 2: sin errores de JS");
  await context.close();
}

// ---------- Prueba 3: la Mensual marca el día con punto y lo lista ----------
async function testMonthlyIndicator(browser) {
  const { context, page, errors } = await newPage(browser, "2027-04-01T09:00:00");
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  await page.locator('.tab-button[data-tab="mensual"]:visible').first().click();
  await page.waitForTimeout(150);

  const dot = page.locator(".calendar-cell", { hasText: "8" }).locator(".calendar-dot");
  check((await dot.count()) > 0, "Mensual de abril 2027 marca el día 8 con punto (hay entrega ese día)");

  await page.locator(".calendar-cell", { hasText: "8" }).first().click();
  await page.waitForTimeout(150);
  const modalText = await page.locator(".modal").textContent();
  check(modalText.includes("Módulo 02"), `el modal del día 8 de abril muestra el Módulo 02 (fue "${modalText.slice(0, 120)}")`);

  console.log("Prueba 3 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 3: sin errores de JS");
  await context.close();
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
  await testAllSeeded(browser);
  await testDailyBanner(browser);
  await testMonthlyIndicator(browser);
  await browser.close();
  console.log(fails === 0 ? "\nTODO OK" : `\n${fails} FALLAS`);
  process.exit(fails === 0 ? 0 : 1);
}

main();
