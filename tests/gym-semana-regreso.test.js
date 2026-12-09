/*
 * Prueba de "Semana de Regreso" (PDF subido el 9 dic 2026, tras el 10K
 * de 59:02): Bloque 9, 9-14 dic, mismo orden de ronda que el Bloque 6
 * (Torso/Empuje/Glúteo-Femoral/Tracción/Cuádriceps), ver
 * js/gymRoutines.js/js/state.js: migrateGymBlock9SemanaRegreso.
 *
 * Cubre en particular la fecha del PDF que NO coincide 1 a 1 con la
 * cola + puntero de siempre: el PDF fecha el sábado 12 como
 * "Tracción (reposición)" y el lunes 14 como "Cuádriceps", pero la cola
 * solo habilita el sábado si hay atraso (ver makeIsValidGymDayForBlock
 * en js/state.js) — si se entrena a tiempo miércoles/jueves/viernes,
 * el sábado se salta solo y Tracción/Cuádriceps caen lunes/martes en
 * vez de sábado/lunes. Mismo resultado final, un día más tarde; esta
 * prueba fija ese comportamiento para que un cambio futuro no lo rompa
 * sin darse cuenta.
 *
 * También cubre el PDF v2 (re-subido el mismo 9 dic, agrega trapecio/
 * antebrazo/abdomen al final de cada día, ver migrateGymBlock9V2 en
 * js/state.js): el merge por id debe conservar cualquier serie ya
 * registrada contra un ejercicio que v1 ya tenía (Curl Martillo en
 * Tracción, que además cambia de 3 a 2 series y de posición en v2),
 * sin desengancharla ni mezclarla con otro ejercicio.
 *
 * Cómo correr (requiere Node y Playwright ya instalados):
 *   node tests/gym-semana-regreso.test.js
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
    window.__mockISO = "2026-12-09";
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

// ---------- Prueba 1: el Bloque 9 existe con la rutina exacta del PDF ----------
async function testBlockSeeded(browser) {
  const { context, page, errors } = await newPage(browser);
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  const data = await page.evaluate(() => {
    const s = window.Agenda.state;
    return {
      blockNumbers: s.getGymBlockNumbers(),
      visible: s.getVisibleGymBlockNumbers(),
      meta9: s.getGymBlockMeta(9),
      day1: s.getGymRoutineDay(9, 1),
      day4: s.getGymRoutineDay(9, 4),
    };
  });

  check(data.blockNumbers.includes(9) && data.visible.includes(9), "Prueba 1: el Bloque 9 existe y es visible en el selector");
  check(data.meta9.label === "Semana de Regreso", 'Prueba 1: se llama "Semana de Regreso"');
  check(data.meta9.weekCount === 1, "Prueba 1: una sola semana");
  check(JSON.stringify(data.meta9.dayNames) === JSON.stringify(["Torso", "Empuje", "Glúteo/Femoral", "Tracción", "Cuádriceps"]), "Prueba 1: 5 días, mismo orden que el Bloque 6");
  check(data.day1.find((e) => e.name.includes("Press de Pecho")).target === "3 x 10, 120 lb", "Prueba 1: Torso con el peso del PDF");
  check(data.day4.find((e) => e.name.includes("Remo con Pecho Apoyado")) !== undefined, 'Prueba 1: Tracción usa "Remo con Pecho Apoyado" (sin remo con barra esta semana)');

  // v2: trapecio/antebrazo/abdomen agregados al final de cada día, y
  // Curl Predicador ahora se muestra antes que Curl Martillo en
  // Tracción (con Martillo bajado a 2 series).
  check(data.day1[data.day1.length - 1].name === "Encogimientos (Mancuerna)", "Prueba 1 (v2): Encogimientos va al final de Torso");
  const day4Names = data.day4.map((e) => e.name);
  check(JSON.stringify(day4Names) === JSON.stringify([
    "Remo con Pecho Apoyado", "Remo Unilateral (Mancuerna)", "Face Pull",
    "Curl Predicador (Barra Z)", "Curl Martillo", "Encogimientos (Mancuerna)", "Curl de Muñeca (palma arriba)",
  ]), `Prueba 1 (v2): orden de Tracción con Predicador antes que Martillo (fue ${JSON.stringify(day4Names)})`);
  check(data.day4.find((e) => e.name === "Curl Martillo").target === "2 x 12-15, 22.5 lb/lado", "Prueba 1 (v2): Curl Martillo baja a 2 series");

  console.log("Prueba 1 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 1: sin errores de JS");
  await context.close();
}

// ---------- Prueba 1b: el merge de v2 conserva lo ya registrado
// contra un ejercicio de v1, aunque v2 lo reordene/achique ----------
async function testV2MergePreservesLoggedData(browser) {
  const { context, page, errors } = await newPage(browser);
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  // Simula una cuenta donde v1 ya corrió y ya hay una serie registrada
  // en Curl Martillo (b9d4e4) antes de que llegara el PDF v2.
  await page.evaluate(() => {
    const s = window.Agenda.state;
    const raw = s.getRawData();
    raw.gymBlock9V2Applied = false;
    const seeds = window.Agenda.gymRoutines.BLOCK_SEEDS;
    raw.gymBlocks[9].routine = {
      4: seeds[9].routine[4].filter((e) => ["b9d4e1", "b9d4e2", "b9d4e3", "b9d4e4", "b9d4e5"].includes(e.id)),
    };
    raw.gymBlocks[9].weeks = {
      1: { 4: { dayNote: "", exercises: { b9d4e4: { note: "", sets: [{ weight: 22.5, unit: "perSide", reps: "15", rir: "3" }] } } } },
    };
    s.replaceAllData(raw);
  });
  await page.waitForTimeout(150);

  const data = await page.evaluate(() => {
    const s = window.Agenda.state;
    return { day4: s.getGymRoutineDay(9, 4), log: s.getGymWeekDay(9, 1, 4) };
  });
  const martillo = data.day4.find((e) => e.id === "b9d4e4");
  check(martillo.name === "Curl Martillo" && martillo.target === "2 x 12-15, 22.5 lb/lado", "Prueba 1b: b9d4e4 sigue siendo Curl Martillo, con el target de v2");
  check(!!data.log.exercises.b9d4e4 && data.log.exercises.b9d4e4.sets[0].weight === 22.5, "Prueba 1b: la serie ya registrada sigue colgada de b9d4e4, intacta");
  check(data.day4.length === 7, "Prueba 1b: los 2 ejercicios nuevos de v2 se agregaron igual");

  console.log("Prueba 1b — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 1b: sin errores de JS");
  await context.close();
}

// ---------- Prueba 2: entrenando a tiempo mié/jue/vie, el sábado se
// salta solo (sin atraso) y Tracción/Cuádriceps caen lunes/martes ----------
async function testOnScheduleSkipsSaturday(browser) {
  const { context, page, errors } = await newPage(browser);
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  async function markDoneToday(iso) {
    await setToday(page, iso);
    return page.evaluate((d) => {
      window.Agenda.state.markGymDone(d);
      return window.Agenda.state.getGymResolution(d);
    }, iso);
  }

  const wed = await markDoneToday("2026-12-09");
  const thu = await markDoneToday("2026-12-10");
  const fri = await markDoneToday("2026-12-11");
  check(wed && wed.session === "Torso" && wed.status === "done", "Prueba 2: miércoles 9 queda Torso/hecho");
  check(thu && thu.session === "Empuje" && thu.status === "done", "Prueba 2: jueves 10 queda Empuje/hecho");
  check(fri && fri.session === "Glúteo/Femoral" && fri.status === "done", "Prueba 2: viernes 11 queda Glúteo/Femoral/hecho");

  await setToday(page, "2026-12-12");
  const sat = await page.evaluate(() => window.Agenda.state.getGymResolution("2026-12-12"));
  check(sat === null, "Prueba 2: sábado 12 no ofrece sesión (sin atraso, se salta solo)");

  const mon = await markDoneToday("2026-12-14");
  check(mon && mon.session === "Tracción" && mon.status === "done", "Prueba 2: lunes 14 le toca Tracción (no Cuádriceps, por el sábado saltado)");

  await setToday(page, "2026-12-15");
  const tue = await page.evaluate(() => window.Agenda.state.getGymResolution("2026-12-15"));
  check(tue && tue.session === "Cuádriceps", "Prueba 2: martes 15 le toca Cuádriceps");

  console.log("Prueba 2 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 2: sin errores de JS");
  await context.close();
}

// ---------- Prueba 3: Diaria/selector de Gimnasio reflejan el Bloque 9 ----------
async function testUI(browser) {
  const { context, page, errors } = await newPage(browser);
  await page.goto(indexPath);
  await page.waitForTimeout(250);

  await page.locator('.tab-button[data-tab="diaria"]:visible').first().click();
  await page.waitForTimeout(150);
  await page.locator(".date-picker").fill("2026-12-09");
  await page.waitForTimeout(100);
  const gymBlock = page.locator(".schedule-block").filter({ has: page.locator(".schedule-label", { hasText: "Gimnasio" }) });
  check((await gymBlock.innerText()).includes("Torso"), 'Prueba 3: Diaria 9 dic muestra "Torso"');

  await page.locator('.tab-button[data-tab="gimnasio"]:visible').first().click();
  await page.waitForTimeout(150);
  const labels = await page.locator(".gym-block-selector .toggle-btn").allInnerTexts();
  check(labels.includes("Semana de Regreso"), 'Prueba 3: el selector ofrece "Semana de Regreso"');

  await page.locator(".gym-block-selector .toggle-btn", { hasText: "Semana de Regreso" }).click();
  await page.waitForTimeout(100);
  const weeks = await page.locator(".gym-week-tabs .toggle-btn").allInnerTexts();
  check(JSON.stringify(weeks) === JSON.stringify(["Semana 1"]), 'Prueba 3: "Semana de Regreso" tiene solo "Semana 1"');

  console.log("Prueba 3 — errores de página:", JSON.stringify(errors));
  check(errors.length === 0, "Prueba 3: sin errores de JS");
  await context.close();
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
  try {
    await testBlockSeeded(browser);
    await testV2MergePreservesLoggedData(browser);
    await testOnScheduleSkipsSaturday(browser);
    await testUI(browser);
  } finally {
    await browser.close();
  }
  console.log(fails === 0 ? "\nTODO OK" : `\n${fails} FALLAS`);
  process.exit(fails === 0 ? 0 : 1);
}

main();
