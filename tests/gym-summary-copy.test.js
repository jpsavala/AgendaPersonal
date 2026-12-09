/*
 * Prueba del botón "Copiar resumen" en Gimnasio (ver js/state.js:
 * buildGymSummaryText, js/gymView.js: botón junto al título) — permite
 * pegar en cualquier chat de Claude (incluido el de otro dispositivo)
 * el registro de pesos/reps/RIR sin que Claude tenga acceso directo a
 * la cuenta. Cubre: arma texto con el peso/reps/RIR de lo ya
 * registrado, incluye bloques ocultos del selector (Bloque 5/6 siguen
 * teniendo su historial, ver migrateGymBlockReorg/migrateGymBlock5Hidden)
 * y copia al portapapeles con un solo click.
 *
 * Cómo correr (requiere Node y Playwright ya instalados):
 *   node tests/gym-summary-copy.test.js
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

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
  const context = await browser.newContext({ viewport: { width: 460, height: 900 } });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto(indexPath);
  await page.waitForTimeout(250);

  // Siembra una serie conocida en el Bloque 7 (SP 1, visible) y otra en
  // el Bloque 6 (oculto del selector, pero con historial real) para
  // confirmar que el resumen cubre ambos.
  await page.evaluate(() => {
    const s = window.Agenda.state;
    const raw = s.getRawData();
    const day1Ex = s.getGymRoutineDay(7, 1)[0];
    raw.gymBlocks[7].weeks = {
      1: { 1: { dayNote: "", exercises: { [day1Ex.id]: { note: "", sets: [{ weight: 100, reps: 8, rir: 2, unit: "total" }] } } } },
    };
    const block6Day1Ex = s.getGymRoutineDay(6, 1)[0];
    raw.gymBlocks[6].weeks = raw.gymBlocks[6].weeks || {};
    raw.gymBlocks[6].weeks[3] = {
      1: { dayNote: "", exercises: { [block6Day1Ex.id]: { note: "", sets: [{ weight: 170, reps: 6, rir: 1, unit: "total" }] } } },
    };
    s.replaceAllData(raw);
  });
  await page.waitForTimeout(150);

  await page.locator('.tab-button[data-tab="gimnasio"]:visible').first().click();
  await page.waitForTimeout(150);
  await page.locator(".gym-copy-summary-btn").click();
  await page.waitForTimeout(150);

  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  check(clipboard.includes("100 lb x 8 @ 2 RIR"), `incluye la serie sembrada en Bloque SP 1 (Bloque 7): "${clipboard.slice(0, 200)}"`);
  check(clipboard.includes("170 lb x 6 @ 1 RIR"), 'incluye la serie sembrada en el Bloque 6 (oculto)');
  check(clipboard.includes("Bloque SP 1"), 'usa el label actual ("Bloque SP 1"), no "Bloque 7"');
  check(clipboard.includes("[cerrado]"), "marca el Bloque 6 como cerrado/oculto en el texto");

  console.log("errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "sin errores de JS");

  await browser.close();
  console.log(fails === 0 ? "\nTODO OK" : `\n${fails} FALLAS`);
  process.exit(fails === 0 ? 0 : 1);
}

main();
