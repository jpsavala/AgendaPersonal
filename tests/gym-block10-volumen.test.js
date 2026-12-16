/*
 * Prueba de "Bloque 7 | Volumen" (PDF subido el 16 dic 2026, mismo día
 * que empieza): 4 semanas, número interno 10 (el "7" es la numeración
 * propia del PDF; el 7 de la app ya es "Bloque SP 1" — ver
 * js/gymRoutines.js/js/state.js: migrateGymBlock10Volumen).
 *
 * Cubre en particular el solape de fechas con el colchón del Bloque 9
 * ("Semana de Regreso", endDate 2026-12-16, el mismo día en que arranca
 * este Bloque 10): antes de esta prueba, findGymBlockForDate se
 * quedaba con el bloque de número más bajo cuyo rango incluyera la
 * fecha, así que si el Bloque 9 ya había agotado su cola (el usuario
 * ya entrenó sus 5 sesiones) el 16 de diciembre quedaba "pegado" a un
 * Bloque 9 ya terminado (resolución null) en vez de pasar al Bloque 10
 * recién creado. Ahora findGymBlockForDate prueba, entre los bloques
 * cuyo rango incluye la fecha, el primero cuya cola NO esté agotada.
 *
 * Cómo correr (requiere Node y Playwright ya instalados):
 *   node tests/gym-block10-volumen.test.js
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

function mockDateInitScript() {
  return `(() => {
    window.__mockISO = "2026-12-16";
    const RealDate = Date;
    class MockDate extends RealDate {
      constructor(...args) { if (args.length === 0) return new RealDate(window.__mockISO + "T09:00:00"); return new RealDate(...args); }
      static now() { return new RealDate(window.__mockISO + "T09:00:00").getTime(); }
    }
    window.Date = MockDate;
  })();`;
}

async function newPage(browser, viewport) {
  const context = await browser.newContext({ viewport: viewport || { width: 460, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(mockDateInitScript());
  return { context, page, errors };
}

async function setToday(page, iso) {
  await page.evaluate((v) => { window.__mockISO = v; }, iso);
}

// ---------- Prueba 1: el Bloque 10 existe con la rutina/metadata del PDF ----------
async function testBlockSeeded(browser) {
  const { context, page, errors } = await newPage(browser);
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  const data = await page.evaluate(() => {
    const s = window.Agenda.state;
    return {
      meta: s.getGymBlockMeta(10),
      dia1: s.getGymRoutineDay(10, 1).map((e) => e.name),
      dia2: s.getGymRoutineDay(10, 2).map((e) => e.name),
      dia3: s.getGymRoutineDay(10, 3).map((e) => e.name),
      dia4: s.getGymRoutineDay(10, 4).map((e) => e.name),
      dia5: s.getGymRoutineDay(10, 5).map((e) => e.name),
      visibleBlocks: s.getVisibleGymBlockNumbers(),
    };
  });

  check(data.meta.label === "Bloque 7 | Volumen", `label es "Bloque 7 | Volumen" (fue "${data.meta.label}")`);
  check(data.meta.weekCount === 4, `weekCount es 4 (fue ${data.meta.weekCount})`);
  check(!data.meta.hidden, "no está oculto (visible en el selector)");
  check(data.visibleBlocks.includes(10), "el selector ofrece el Bloque 10");

  check(data.dia1.length === 7, `Día 1 (Torso) tiene 7 ejercicios (hubo ${data.dia1.length})`);
  check(data.dia1[data.dia1.length - 1] === "Encogimientos (Mancuerna)", "Día 1 termina con Encogimientos");
  check(data.dia2.length === 6, `Día 2 (Empuje) tiene 6 ejercicios (hubo ${data.dia2.length})`);
  check(data.dia3.length === 5, `Día 3 (Glúteo/Femoral) tiene 5 ejercicios (hubo ${data.dia3.length})`);
  check(data.dia3.some((n) => n.includes("Pantorrilla Sentado")), "Día 3 incluye Pantorrilla Sentado con registro (no modo simple)");
  check(data.dia4.length === 7, `Día 4 (Tracción) tiene 7 ejercicios (hubo ${data.dia4.length})`);
  check(data.dia5.length === 8, `Día 5 (Cuádriceps) tiene 8 ejercicios (hubo ${data.dia5.length})`);
  check(data.dia5.includes("Paseo del Granjero (opcional)"), "Día 5 incluye el Paseo del Granjero opcional");

  console.log("Prueba 1 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 1: sin errores de JS");
  await context.close();
}

// ---------- Prueba 2: pantorrilla y abdomen quedan en modo "sets"
// (con peso/reps/RIR), no en modo "simple" como en bloques previos ----------
async function testPantorrillaModeSets(browser) {
  const { context, page, errors } = await newPage(browser);
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  const modes = await page.evaluate(() => {
    const s = window.Agenda.state;
    const dia3 = s.getGymRoutineDay(10, 3);
    const dia5 = s.getGymRoutineDay(10, 5);
    return {
      pantorrillaSentado: dia3.find((e) => e.name.includes("Pantorrilla Sentado")).mode,
      pantorrillaPrensa: dia5.find((e) => e.name.includes("Pantorrilla en Prensa")).mode,
    };
  });
  check(modes.pantorrillaSentado === "sets", `Pantorrilla Sentado es modo "sets" (fue "${modes.pantorrillaSentado}")`);
  check(modes.pantorrillaPrensa === "sets", `Pantorrilla en Prensa es modo "sets" (fue "${modes.pantorrillaPrensa}")`);

  console.log("Prueba 2 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 2: sin errores de JS");
  await context.close();
}

// ---------- Prueba 3: el 16 dic resuelve al Bloque 10 solo cuando el
// Bloque 9 ya agotó su cola (el escenario real: el usuario ya entrenó
// sus 5 sesiones de "Semana de Regreso"); si todavía le faltan, el 16
// dic sigue devolviendo lo que le toque del Bloque 9. ----------
async function testOverlapFallsThroughWhenBlock9Done(browser) {
  const { context, page, errors } = await newPage(browser);
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  const beforeFinishing = await page.evaluate(() => window.Agenda.state.getGymResolution("2026-12-16"));
  check(beforeFinishing && beforeFinishing.blockNumber === 9, `sin marcar nada del Bloque 9, el 16 dic sigue siendo del Bloque 9 (fue bloque ${beforeFinishing && beforeFinishing.blockNumber})`);

  await page.evaluate(() => {
    const s = window.Agenda.state;
    const raw = s.getRawData();
    const b9 = raw.gymBlocks[9];
    b9.resolutions = {
      "2026-12-09": { status: "done", index: 0 },
      "2026-12-10": { status: "done", index: 1 },
      "2026-12-11": { status: "done", index: 2 },
      "2026-12-14": { status: "done", index: 3 },
      "2026-12-15": { status: "done", index: 4 },
    };
    b9.pointer = 5;
    s.replaceAllData(raw);
  });

  const afterFinishing = await page.evaluate(() => window.Agenda.state.getGymResolution("2026-12-16"));
  check(
    afterFinishing && afterFinishing.blockNumber === 10 && afterFinishing.session === "Torso S1",
    `con el Bloque 9 completo, el 16 dic pasa al Bloque 10, "Torso S1" (fue ${JSON.stringify(afterFinishing)})`
  );

  console.log("Prueba 3 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 3: sin errores de JS");
  await context.close();
}

// ---------- Prueba 4: la Diaria del 16 dic muestra el Bloque 10 una
// vez terminado el Bloque 9 ----------
async function testDailyUI(browser) {
  const { context, page, errors } = await newPage(browser);
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  await page.evaluate(() => {
    const s = window.Agenda.state;
    const raw = s.getRawData();
    const b9 = raw.gymBlocks[9];
    b9.resolutions = {
      "2026-12-09": { status: "done", index: 0 },
      "2026-12-10": { status: "done", index: 1 },
      "2026-12-11": { status: "done", index: 2 },
      "2026-12-14": { status: "done", index: 3 },
      "2026-12-15": { status: "done", index: 4 },
    };
    b9.pointer = 5;
    s.replaceAllData(raw);
  });
  await setToday(page, "2026-12-16");
  await page.reload();
  await page.waitForTimeout(250);

  const gymBlock = page.locator(".schedule-block").filter({ has: page.locator(".schedule-label", { hasText: "Gimnasio" }) });
  const text = await gymBlock.textContent();
  check(text.includes("Torso"), `Diaria del 16 dic muestra "Torso" (fue "${text.slice(0, 150)}")`);

  await page.locator('.tab-button[data-tab="gimnasio"]:visible').first().click();
  await page.waitForTimeout(150);
  const hasVolumen = await page.locator("button", { hasText: "Bloque 7 | Volumen" }).count();
  check(hasVolumen > 0, "el selector de Gimnasio ofrece \"Bloque 7 | Volumen\"");

  console.log("Prueba 4 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 4: sin errores de JS");
  await context.close();
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
  await testBlockSeeded(browser);
  await testPantorrillaModeSets(browser);
  await testOverlapFallsThroughWhenBlock9Done(browser);
  await testDailyUI(browser);
  await browser.close();
  console.log(fails === 0 ? "\nTODO OK" : `\n${fails} FALLAS`);
  process.exit(fails === 0 ? 0 : 1);
}

main();
