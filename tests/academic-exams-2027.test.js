/*
 * Prueba del calendario de EXÁMENES del curso ENFJ (Reforma en materia
 * de Justicia Laboral, 9a Generación) — distinto del calendario de
 * entregas de casos prácticos (ver tests/academic-deadlines-2027.test.js
 * y js/state.js: migrateAcademicDeadlines2027). Mismos módulos, fechas
 * distintas, conviven como eventos separados (migrateAcademicExams2027).
 * No incluye el "Examen final de aptitud" (fecha "por notificar").
 *
 * Cómo correr (requiere Node y Playwright ya instalados):
 *   node tests/academic-exams-2027.test.js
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
  ["2026-12-14", "Módulo 00"],
  ["2027-02-24", "Módulo 01"],
  ["2027-04-09", "Módulo 02"],
  ["2027-05-21", "Módulo 03"],
  ["2027-06-09", "Módulo 04"],
  ["2027-08-11", "Módulo 05"],
  ["2027-09-29", "Módulo 06"],
  ["2027-10-29", "Módulo 07"],
  ["2027-11-29", "Módulo 08"],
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

// ---------- Prueba 1: los 9 exámenes quedan seedeados, sin pisar las
// entregas de casos prácticos ya seedeadas ----------
async function testAllSeeded(browser) {
  const { context, page, errors } = await newPage(browser, "2026-12-13T09:00:00");
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  const events = await page.evaluate(() => window.Agenda.state.getAllEvents());
  const exams = events.filter((e) => e.text.startsWith("Examen"));
  check(exams.length === 9, `hay exactamente 9 exámenes seedeados (hubo ${exams.length})`);

  EXPECTED.forEach(([dateStr, label]) => {
    const match = events.find((e) => e.date === dateStr && e.text.includes("Examen") && e.text.includes(label));
    check(!!match, `${dateStr} tiene un examen con "${label}"`);
  });

  const deliveries = events.filter((e) => e.text.startsWith("Entrega"));
  check(deliveries.length === 7, `las 7 entregas de casos prácticos siguen ahí, sin tocarse (hubo ${deliveries.length})`);

  // El 24 feb (examen) y el 23 feb (entrega) del Módulo 01 conviven
  // como eventos separados, cada uno en su propia fecha.
  const feb23 = events.filter((e) => e.date === "2027-02-23");
  const feb24 = events.filter((e) => e.date === "2027-02-24");
  check(feb23.length === 1 && feb23[0].text.startsWith("Entrega"), "23 feb 2027 sigue siendo solo la entrega del Módulo 01");
  check(feb24.length === 1 && feb24[0].text.startsWith("Examen"), "24 feb 2027 es el examen del Módulo 01, evento separado");

  // No se re-siembran si runMigrations corre de nuevo.
  await page.evaluate(() => {
    const raw = window.Agenda.state.getRawData();
    window.Agenda.state.replaceAllData(raw);
  });
  const examsAfter = (await page.evaluate(() => window.Agenda.state.getAllEvents())).filter((e) => e.text.startsWith("Examen"));
  check(examsAfter.length === 9, `siguen siendo 9 tras un segundo runMigrations (no se duplican, hubo ${examsAfter.length})`);

  console.log("Prueba 1 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 1: sin errores de JS");
  await context.close();
}

// ---------- Prueba 2: la Diaria de mañana (14 dic 2026) ya muestra el
// aviso del Propedéutico ----------
async function testDailyBannerTomorrow(browser) {
  const { context, page, errors } = await newPage(browser, "2026-12-14T09:00:00");
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  const bannerText = await page.locator(".event-banner-item").first().textContent();
  check(bannerText.includes("Módulo 00") && bannerText.includes("Propedéutico"), `Diaria del 14 dic 2026 avisa el examen del Propedéutico (fue "${bannerText}")`);

  console.log("Prueba 2 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 2: sin errores de JS");
  await context.close();
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
  await testAllSeeded(browser);
  await testDailyBannerTomorrow(browser);
  await browser.close();
  console.log(fails === 0 ? "\nTODO OK" : `\n${fails} FALLAS`);
  process.exit(fails === 0 ? 0 : 1);
}

main();
