/*
 * Pestaña "Gimnasio": registro de peso, repeticiones y RIR por serie,
 * independiente de la cola + puntero de siempre (ver js/state.js,
 * sección "Registro de gimnasio" — nunca toca gymStatus/resolutions).
 * Selector de Bloque + sub-pestañas Semana 1-4; cada semana muestra sus
 * 5 días en el orden del bloque, con sus ejercicios y series.
 */
window.Agenda = window.Agenda || {};
(function (ns) {
  const { state, dateUtils } = ns;
  let containerRef = null;
  let currentBlockNumber = null;
  let currentWeek = null;
  let defaultsApplied = false;
  const THREE_HOURS_MS = 3 * 60 * 60 * 1000;
  // positionAt (ver state.getGymUiState) ya aplicado como restauración
  // rica (posición + ejercicio + scroll/colapso) — evita repetir el
  // scroll/resaltado en cada re-render mientras se sigue trabajando en
  // la MISMA posición recordada (ver syncPositionOnMount, solo se llama
  // una vez por cada vez que se entra a la pestaña, no en cada acción).
  let lastHandledPositionAt = null;
  // Ejercicio al que hay que hacer scroll en el próximo render (una
  // sola vez; se limpia apenas se usa, ver el final de render()).
  let pendingScrollExerciseId = null;
  // El resaltado en sí NO se aplica tocando el DOM desde afuera (a
  // diferencia del scroll): si algo redibuja esta pestaña poco después
  // de montarla (p. ej. una sincronización de Firebase que llega
  // después del mount, con datos propios — nunca con el contenido que
  // el usuario tecleó, ver notify()/replaceAllData), ese redibujado
  // reconstruye todas las tarjetas desde cero y un class.add puntual se
  // perdería con la tarjeta vieja. Por eso buildExerciseCard decide la
  // clase de resaltado leyendo estas dos variables en cada construcción
  // (declarativo), así sobrevive a cualquier cantidad de redibujados
  // mientras dure la ventana — y al cabo de highlightUntil, deja de
  // aplicarse sola (la animación CSS además ya termina sola a los 2.5s).
  let highlightExerciseId = null;
  let highlightUntil = 0;
  // Día (o nada) forzado a expandirse en la semana/bloque actuales, por
  // fuera de la regla de "la sesión de hoy abierta por defecto" — se
  // limpia cada vez que se cambia de semana o de bloque (ver
  // setWeek/setBlock), para que esa regla vuelva a decidir sola.
  let dayExpansionOverride = {};
  // Ejercicios desplegados/colapsados a mano con la flechita, por
  // fuera de los valores por defecto (Hecho / terminado antes del
  // recordado, ver isExerciseExpanded) — exerciseId -> boolean. Los ids
  // de ejercicio se repiten entre semanas de un mismo bloque+día (ver
  // js/gymRoutines.js: withIds), así que se limpia cada vez que cambia
  // la semana/bloque visible (igual que dayExpansionOverride) para que
  // no se "filtre" de una semana a otra; también se limpia al volver a
  // entrar a la pestaña (ver syncPositionOnMount), para que "Hecho"
  // vuelva a arrancar colapsado en cada visita aunque se haya
  // desplegado a mano en la visita anterior.
  let exerciseExpandOverride = new Map();
  let editingExercise = null; // { day, id } o null
  let addingExerciseDay = null; // número de día (1-5) o null
  // Snapshot del campo con foco justo antes de este render (ver
  // captureFocus/restoreFocus) — vive solo durante el render en curso
  // (se pisa al principio de cada uno, ver render()), para que
  // isExerciseExpanded pueda consultar "¿esta tarjeta tenía un campo
  // enfocado?" después de que container.innerHTML = "" ya borró el
  // campo real (document.activeElement ya no sirve para esto).
  let renderFocusSnapshot = null;

  // ---------- Guardado con debounce + foco que no se pierde al tipear ----------
  // Peso/reps/RIR/notas se escriben tecla por tecla: guardar (ver
  // js/state.js: updateGymSet/setGymExerciseNote/setGymDayNote, que ya
  // usan persist() y no notify() a propósito) nunca redibuja esta
  // pestaña por sí solo, así que el input nunca pierde el foco por su
  // propia escritura. Lo de acá abajo es la otra mitad del pedido:
  // - No llamar a esas funciones en CADA tecla (para no escribir en
  //   localStorage/disparar la sincronización con Firebase de más):
  //   se junta por campo con un debounce de ~700 ms desde la última
  //   tecla (ver debouncedCommit), y se vuelca de una vez al perder el
  //   foco (ver flushPending, en el onblur de cada campo) para no
  //   perder nada si se cierra la app justo después de escribir.
  // - Si de todos modos algo externo redibuja la pestaña mientras hay
  //   un campo con foco (un cambio remoto de Firebase, ver
  //   js/firebaseSync.js: applyRemote -> state.replaceAllData ->
  //   notify()), restaurar el foco, el cursor y lo que ya se tecleó en
  //   ese mismo campo después del redibujado (ver captureFocus/
  //   restoreFocus, usados solo en refresh(), el único punto de entrada
  //   que puede llegar durante una tecleada real).
  const DEBOUNCE_MS = 700;
  const pendingTimers = new Map(); // key -> id de setTimeout
  const pendingFlush = new Map(); // key -> función que falta ejecutar

  function debouncedCommit(key, commitFn) {
    const existingTimer = pendingTimers.get(key);
    if (existingTimer) clearTimeout(existingTimer);
    pendingFlush.set(key, commitFn);
    pendingTimers.set(
      key,
      setTimeout(() => {
        pendingTimers.delete(key);
        pendingFlush.delete(key);
        commitFn();
      }, DEBOUNCE_MS)
    );
  }

  function flushPending(key) {
    const timer = pendingTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      pendingTimers.delete(key);
    }
    const flush = pendingFlush.get(key);
    if (flush) {
      pendingFlush.delete(key);
      flush();
    }
  }

  // Conecta un <input>/<textarea> ya creado al guardado con debounce:
  // "key" identifica el campo (mismo Map de arriba, y mismo atributo
  // para encontrarlo de nuevo tras un redibujado externo, ver
  // captureFocus/restoreFocus). commitFn no recibe el valor como
  // argumento: lee input.value en el momento en que de verdad se
  // ejecuta (al vencer el debounce o al perder el foco), así que
  // siempre guarda lo último tecleado sin necesidad de rearmarla en
  // cada tecla.
  function wireDebouncedInput(input, key, commitFn) {
    input.dataset.gymFocusKey = key;
    input.addEventListener("input", () => debouncedCommit(key, commitFn));
    input.addEventListener("blur", () => flushPending(key));
  }

  function fieldKey(...parts) {
    return parts.join(":");
  }

  function captureFocus(container) {
    const active = document.activeElement;
    if (!active || !container.contains(active)) return null;
    const key = active.dataset && active.dataset.gymFocusKey;
    if (!key) return null;
    return {
      key,
      value: "value" in active ? active.value : undefined,
      selectionStart: typeof active.selectionStart === "number" ? active.selectionStart : null,
      selectionEnd: typeof active.selectionEnd === "number" ? active.selectionEnd : null,
    };
  }

  function restoreFocus(container, snapshot) {
    if (!snapshot) return;
    const match = container.querySelector(`[data-gym-focus-key="${snapshot.key}"]`);
    if (!match) return;
    // Lo que se estaba tecleando manda sobre lo que haya traído el
    // redibujado (p. ej. un dato remoto distinto): el usuario sigue
    // viendo exactamente lo que ya había escrito, no se le borra nada.
    if (snapshot.value !== undefined && match.value !== snapshot.value) match.value = snapshot.value;
    match.focus({ preventScroll: true });
    if (snapshot.selectionStart !== null && typeof match.setSelectionRange === "function") {
      try {
        match.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd);
      } catch (e) {
        /* algunos tipos de input no soportan selectionRange; no es grave */
      }
    }
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (k === "class") node.className = v;
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (v !== null && v !== undefined) node.setAttribute(k, v);
    });
    children.flat().forEach((c) => {
      if (c === null || c === undefined) return;
      node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return node;
  }

  function todayStr() {
    return dateUtils.toISO(new Date());
  }

  function setBlock(number) {
    currentBlockNumber = number;
    currentWeek = null;
    dayExpansionOverride = {};
    exerciseExpandOverride = new Map();
    render(containerRef);
  }

  function setWeek(week) {
    currentWeek = week;
    dayExpansionOverride = {};
    exerciseExpandOverride = new Map();
    render(containerRef);
  }

  function isDayExpanded(dayNum, todayLocation) {
    if (dayExpansionOverride.hasOwnProperty(dayNum)) return dayExpansionOverride[dayNum];
    return !!(
      todayLocation &&
      todayLocation.blockNumber === currentBlockNumber &&
      todayLocation.week === currentWeek &&
      todayLocation.day === dayNum
    );
  }

  // ¿Había un campo de ESTE ejercicio con foco justo antes de este
  // render? (ver renderFocusSnapshot, capturado al principio de
  // render() antes de borrar el DOM viejo — para cuando se llega acá
  // document.activeElement ya no sirve, el input de antes ya no existe).
  // Si lo había, isExerciseExpanded lo mantiene desplegado sin importar
  // Hecho ni "terminado": un redibujado por otro motivo (p. ej. una
  // sincronización remota) no debe colapsarlo mientras se está
  // escribiendo adentro — ver el pedido original, parte 3.
  function exerciseHasFocusedField(blockNumber, week, day, exercise) {
    if (!renderFocusSnapshot) return false;
    const prefix = fieldKey(blockNumber, week, day, exercise.id) + ":";
    return renderFocusSnapshot.key.startsWith(prefix);
  }

  // Terminados ANTES del ejercicio recordado (ver syncPositionOnMount:
  // positionAt/exerciseId), dentro de la ventana de 3h y el mismo
  // bloque/semana/día — arrancan colapsados con su resumen, el
  // recordado y los siguientes quedan abiertos (ver el pedido original
  // de la tarea anterior). Evaluado en cada construcción (no una sola
  // vez al montar) para que decidir si ESTE ejercicio puntual entra en
  // la regla sea siempre con los datos de ahora.
  function isCompleteBeforeRemembered(blockNumber, week, day, exercise) {
    const uiState = state.getGymUiState();
    if (!uiState || !uiState.exerciseId || !uiState.positionAt) return false;
    if (Date.now() - uiState.positionAt >= THREE_HOURS_MS) return false;
    if (uiState.blockNumber !== blockNumber || uiState.week !== week || uiState.day !== day) return false;
    const exercises = state.getGymRoutineDay(blockNumber, day);
    const rememberedIdx = exercises.findIndex((e) => e.id === uiState.exerciseId);
    const myIdx = exercises.findIndex((e) => e.id === exercise.id);
    if (rememberedIdx === -1 || myIdx === -1 || myIdx >= rememberedIdx) return false;
    return isExerciseComplete(blockNumber, week, day, exercise);
  }

  // Si se desplegó/colapsó a mano con la flechita (ver toggleExercise),
  // eso manda. Si no, por defecto:
  // - con un campo propio enfocado, desplegado siempre (ver arriba).
  // - "Hecho" (casilla nueva, ver el pedido original) colapsa, CON
  //   PRIORIDAD sobre la regla de abajo: uno a medio llenar pero
  //   marcado Hecho igual se colapsa, y uno con series completas pero
  //   SIN marcar Hecho sigue la regla de siempre.
  // - terminado antes del recordado (ver isCompleteBeforeRemembered):
  //   colapsa.
  // - cualquier otro caso: desplegado.
  function isExerciseExpanded(blockNumber, week, day, exercise) {
    if (exerciseExpandOverride.has(exercise.id)) return exerciseExpandOverride.get(exercise.id);
    if (exerciseHasFocusedField(blockNumber, week, day, exercise)) return true;
    const log = state.getGymWeekDay(blockNumber, week, day).exercises[exercise.id];
    if (log && log.done) return false;
    return !isCompleteBeforeRemembered(blockNumber, week, day, exercise);
  }

  function toggleExercise(exerciseId, nextExpanded) {
    exerciseExpandOverride.set(exerciseId, nextExpanded);
    render(containerRef);
  }

  // "Terminado" = tiene todas sus series con datos (peso cuando
  // corresponde + reps) en modo series, o la casilla "Hecho" marcada en
  // modo simple (ahí "Hecho" y "terminado" son el mismo campo, de toda
  // la vida) — ver el pedido original, parte 3. Uno a medio llenar
  // NUNCA se da por terminado solo por esto (pero si además se marca
  // Hecho a mano, igual se colapsa — ver isExerciseExpanded).
  function isExerciseComplete(blockNumber, week, day, exercise) {
    const log = state.getGymWeekDay(blockNumber, week, day).exercises[exercise.id];
    if (!log) return false;
    if (exercise.mode === "simple") return !!log.done;
    if (!log.sets || !log.sets.length) return false;
    return log.sets.every((s) => {
      const hasReps = !!(s.reps && String(s.reps).trim());
      const needsWeight = s.unit !== "bodyweight" && s.unit !== "none";
      const hasWeight = !needsWeight || (s.weight !== null && s.weight !== undefined && s.weight !== "");
      return hasReps && hasWeight;
    });
  }

  function formatSetWeightLabel(set) {
    if (set.unit === "bodyweight") return "Peso corporal";
    if (set.unit === "none" || set.weight === null || set.weight === undefined) return "Sin peso";
    if (set.unit === "perSide") return `${set.weight} lb/lado`;
    if (set.unit === "perSideBar") return `${set.weight} lb/lado + barra${set.barWeight ? ` ${set.barWeight} kg` : ""}`;
    return `${set.weight} lb`;
  }

  // Resumen de una línea para un ejercicio colapsado por "terminado" —
  // ver el pedido original: 'ej. "Hip Thrust: 250 lb x 12 @ 0 RIR, 3
  // series"'.
  function exerciseSummaryLine(blockNumber, week, day, exercise) {
    const log = state.getGymWeekDay(blockNumber, week, day).exercises[exercise.id];
    if (!log) return "";
    if (exercise.mode === "simple") return log.note ? log.note : "Hecho";
    if (!log.sets || !log.sets.length) return "";
    const first = log.sets[0];
    const rir = first.rir ? ` @ ${first.rir} RIR` : "";
    const plural = log.sets.length === 1 ? "serie" : "series";
    return `${formatSetWeightLabel(first)} x ${first.reps || "?"}${rir}, ${log.sets.length} ${plural}`;
  }

  // Se llama una vez cada vez que se ENTRA a la pestaña (ver mount(),
  // nunca desde render() a secas: si no, cada tecla/acción dentro de la
  // misma sesión volvería a disparar el scroll/resaltado). Decide la
  // posición (bloque/semana/día/ejercicio) con la que arranca esta
  // visita:
  // - Si hay una posición guardada (ver state.getGymUiState) de menos
  //   de 3 horas, la restaura (y, si trae un ejercicio, programa el
  //   scroll — el colapso de los terminados de antes y de los
  //   marcados Hecho lo decide isExerciseExpanded en cada construcción,
  //   ya no hace falta precalcularlo acá) — pero el scroll/resaltado
  //   solo la primera vez que se ve ESA posición puntual
  //   (lastHandledPositionAt), para no repetirlo si se vuelve a esta
  //   misma pestaña sin que haya nada nuevo que recordar.
  // - Si no (nada guardado, o pasaron más de 3 horas), refleja la
  //   sesión que le toca a HOY según la cola + puntero — nunca se queda
  //   pegada a una semana vieja por inercia (ver el bug reportado).
  // Siempre arranca sin overrides manuales de ejercicio (ver
  // exerciseExpandOverride): "Hecho" vuelve a colapsar por defecto en
  // cada entrada a la pestaña, aunque la visita anterior lo haya
  // desplegado a mano para editar.
  function syncPositionOnMount() {
    exerciseExpandOverride = new Map();

    const blockNumbers = state.getGymBlockNumbers();
    if (!blockNumbers.length) {
      defaultsApplied = true;
      return;
    }

    const uiState = state.getGymUiState();
    const fresh = !!(
      uiState &&
      uiState.positionAt &&
      Date.now() - uiState.positionAt < THREE_HOURS_MS &&
      blockNumbers.includes(uiState.blockNumber)
    );

    if (fresh && uiState.positionAt !== lastHandledPositionAt) {
      lastHandledPositionAt = uiState.positionAt;
      currentBlockNumber = uiState.blockNumber;
      currentWeek = uiState.week;
      dayExpansionOverride = { [uiState.day]: true };
      pendingScrollExerciseId = uiState.exerciseId || null;
      highlightExerciseId = uiState.exerciseId || null;
      highlightUntil = uiState.exerciseId ? Date.now() + 2500 : 0;
    } else if (!fresh) {
      const todayLocation = state.getGymSessionLocation(todayStr());
      const todayBlock = (todayLocation && todayLocation.blockNumber) || blockNumbers[blockNumbers.length - 1];
      const todayWeek = (todayLocation && todayLocation.blockNumber === todayBlock && todayLocation.week) || 1;
      if (!defaultsApplied || currentBlockNumber !== todayBlock || currentWeek !== todayWeek) {
        currentBlockNumber = todayBlock;
        currentWeek = todayWeek;
        dayExpansionOverride = {};
      }
    }

    defaultsApplied = true;
    if (!blockNumbers.includes(currentBlockNumber)) currentBlockNumber = blockNumbers[blockNumbers.length - 1];
    if (!currentWeek) currentWeek = 1;
  }

  function buildRulesCard(meta) {
    if (!meta.rules && !meta.progression) return null;
    const card = el("div", { class: "card gym-rules-card" }, el("h3", null, "Reglas"));
    if (meta.rules) {
      meta.rules.split("\n").forEach((line) => {
        if (line.trim()) card.appendChild(el("p", { class: "gym-rules-line" }, line));
      });
    }
    if (meta.progression) {
      card.appendChild(el("h4", { class: "pendientes-subtitle" }, "Progresión por semana"));
      meta.progression.split("\n").forEach((line) => {
        if (line.trim()) card.appendChild(el("p", { class: "gym-rules-line" }, line));
      });
    }
    return card;
  }

  function buildSetRow(blockNumber, week, day, exercise, set) {
    const weightInput = el("input", {
      type: "number",
      step: "0.5",
      inputmode: "decimal",
      class: "gym-set-weight",
      placeholder: "Peso",
      value: set.weight === null || set.weight === undefined ? "" : String(set.weight),
      disabled: set.unit === "bodyweight" || set.unit === "none" ? "disabled" : null,
    });
    wireDebouncedInput(weightInput, fieldKey(blockNumber, week, day, exercise.id, set.id, "weight"), () => {
      const val = weightInput.value;
      state.updateGymSet(blockNumber, week, day, exercise.id, set.id, { weight: val === "" ? null : Number(val) });
    });

    const unitSelect = el("select", {
      class: "gym-set-unit",
      onchange: (e) => {
        state.updateGymSet(blockNumber, week, day, exercise.id, set.id, { unit: e.target.value });
        render(containerRef);
      },
    });
    Object.keys(state.GYM_SET_UNITS).forEach((u) => {
      unitSelect.appendChild(el("option", { value: u }, state.GYM_SET_UNITS[u]));
    });
    unitSelect.value = set.unit;

    let barInput = null;
    if (set.unit === "perSideBar") {
      barInput = el("input", {
        type: "number",
        step: "0.5",
        inputmode: "decimal",
        class: "gym-set-bar",
        placeholder: "Barra (kg)",
        value: set.barWeight === null || set.barWeight === undefined ? "" : String(set.barWeight),
      });
      wireDebouncedInput(barInput, fieldKey(blockNumber, week, day, exercise.id, set.id, "barWeight"), () => {
        const val = barInput.value;
        state.updateGymSet(blockNumber, week, day, exercise.id, set.id, { barWeight: val === "" ? null : Number(val) });
      });
    }

    const repsInput = el("input", {
      type: "text",
      inputmode: "numeric",
      class: "gym-set-reps",
      placeholder: "Reps",
      value: set.reps || "",
    });
    wireDebouncedInput(repsInput, fieldKey(blockNumber, week, day, exercise.id, set.id, "reps"), () => {
      state.updateGymSet(blockNumber, week, day, exercise.id, set.id, { reps: repsInput.value });
    });

    const rirInput = el("input", {
      type: "text",
      class: "gym-set-rir",
      placeholder: "RIR",
      value: set.rir || "",
    });
    wireDebouncedInput(rirInput, fieldKey(blockNumber, week, day, exercise.id, set.id, "rir"), () => {
      state.updateGymSet(blockNumber, week, day, exercise.id, set.id, { rir: rirInput.value });
    });

    const noteInput = el("input", {
      type: "text",
      class: "gym-set-note add-input",
      placeholder: "Nota (opcional)",
      value: set.note || "",
    });
    wireDebouncedInput(noteInput, fieldKey(blockNumber, week, day, exercise.id, set.id, "note"), () => {
      state.updateGymSet(blockNumber, week, day, exercise.id, set.id, { note: noteInput.value });
    });

    return el(
      "div",
      { class: "gym-set-row" },
      el("div", { class: "gym-set-fields" }, weightInput, unitSelect, barInput, repsInput, rirInput),
      noteInput,
      el(
        "button",
        {
          class: "btn-remove",
          title: "Quitar serie",
          onclick: () => state.removeGymSet(blockNumber, week, day, exercise.id, set.id),
        },
        "×"
      )
    );
  }

  function buildExerciseEditForm(blockNumber, day, exercise) {
    const nameInput = el("input", { type: "text", class: "add-input", value: exercise.name });
    const targetInput = el("input", { type: "text", class: "add-input", value: exercise.target || "", placeholder: "Objetivo (series x reps, descanso, peso de partida)..." });
    const modeSelect = el("select", { class: "block-select" },
      el("option", { value: "sets" }, "Series (peso/reps/RIR)"),
      el("option", { value: "simple" }, "Simple (hecho + nota)")
    );
    modeSelect.value = exercise.mode;
    const save = () => {
      state.updateGymExercise(blockNumber, day, exercise.id, {
        name: nameInput.value,
        target: targetInput.value,
        mode: modeSelect.value,
      });
      editingExercise = null;
      render(containerRef);
    };
    const cancel = () => {
      editingExercise = null;
      render(containerRef);
    };
    return el(
      "div",
      { class: "gym-exercise-edit" },
      nameInput,
      targetInput,
      modeSelect,
      el(
        "div",
        { class: "add-row-actions" },
        el("button", { class: "btn-primary", onclick: save }, "Guardar"),
        el("button", { class: "btn-secondary", onclick: cancel }, "Cancelar")
      )
    );
  }

  function buildExerciseCard(blockNumber, week, day, exercise) {
    const expanded = isExerciseExpanded(blockNumber, week, day, exercise);
    const log = state.getGymWeekDay(blockNumber, week, day).exercises[exercise.id] || { note: "", sets: [], done: false };
    const prevRef = state.getGymPreviousReference(blockNumber, week, day, exercise.id);
    const doneMark = log.done ? "✓ " : "";

    const head = el(
      "div",
      { class: "gym-exercise-head" },
      el(
        "button",
        { class: "gym-exercise-toggle", onclick: () => toggleExercise(exercise.id, !expanded) },
        `${expanded ? "▾" : "▸"} ${doneMark}${exercise.name}`
      ),
      el(
        "div",
        { class: "gym-exercise-head-actions" },
        el("button", { class: "btn-icon", title: "Subir", onclick: () => state.moveGymExercise(blockNumber, day, exercise.id, -1) }, "↑"),
        el("button", { class: "btn-icon", title: "Bajar", onclick: () => state.moveGymExercise(blockNumber, day, exercise.id, 1) }, "↓"),
        el("button", { class: "btn-remove", title: "Editar", onclick: () => { editingExercise = { day, id: exercise.id }; render(containerRef); } }, "✎"),
        el(
          "button",
          {
            class: "btn-remove",
            title: "Eliminar ejercicio",
            onclick: () => {
              if (confirm(`¿Eliminar "${exercise.name}" de este día? Esto no borra lo ya registrado, pero deja de mostrarlo.`)) {
                state.removeGymExercise(blockNumber, day, exercise.id);
              }
            },
          },
          "×"
        )
      )
    );

    const reference = el(
      "div",
      { class: "gym-exercise-reference" },
      exercise.target ? el("span", { class: "gym-exercise-target" }, exercise.target) : null,
      prevRef ? el("span", { class: "gym-exercise-prev" }, `Semana pasada: ${prevRef}`) : null
    );

    if (editingExercise && editingExercise.day === day && editingExercise.id === exercise.id) {
      return el(
        "div",
        { class: "card gym-exercise-card", "data-gym-exercise-card": exercise.id },
        head,
        reference,
        buildExerciseEditForm(blockNumber, day, exercise)
      );
    }

    if (!expanded) {
      // Colapsado por "Hecho" o por "terminado" (ver
      // isExerciseExpanded): una línea de resumen en vez de dejarlo en
      // blanco, para saber qué se hizo sin tener que volver a abrirlo.
      // "Hecho" muestra resumen aunque falten series por completar (ya
      // no se espera que se agreguen más) — isExerciseComplete solo
      // hace falta para el caso en que se colapsó por "terminado" sin
      // haber marcado Hecho.
      const summary = log.done || isExerciseComplete(blockNumber, week, day, exercise) ? exerciseSummaryLine(blockNumber, week, day, exercise) : "";
      return el(
        "div",
        { class: "card gym-exercise-card collapsed", "data-gym-exercise-card": exercise.id },
        head,
        reference,
        summary ? el("p", { class: "gym-exercise-summary" }, summary) : null
      );
    }

    const body = el("div", { class: "gym-exercise-body" });

    if (exercise.mode === "simple") {
      body.appendChild(
        el(
          "label",
          { class: "check-row gym-exercise-done-row" + (log.done ? " done" : "") },
          el("input", {
            type: "checkbox",
            checked: log.done ? "checked" : null,
            onchange: (e) => state.setGymExerciseDone(blockNumber, week, day, exercise.id, e.target.checked),
          }),
          el("span", null, "Hecho")
        )
      );
      const simpleNoteInput = el("input", {
        type: "text",
        class: "add-input gym-exercise-note-input",
        placeholder: "Nota (opcional)...",
        value: log.note || "",
      });
      wireDebouncedInput(simpleNoteInput, fieldKey(blockNumber, week, day, exercise.id, "note"), () => {
        state.setGymExerciseNote(blockNumber, week, day, exercise.id, simpleNoteInput.value);
      });
      body.appendChild(simpleNoteInput);
    } else {
      log.sets.forEach((set) => {
        body.appendChild(buildSetRow(blockNumber, week, day, exercise, set));
      });
      body.appendChild(
        el(
          "div",
          { class: "gym-set-actions" },
          el("button", { class: "btn-secondary", onclick: () => state.addGymSet(blockNumber, week, day, exercise.id) }, "+ Agregar serie"),
          log.sets.length
            ? el(
                "button",
                { class: "link-btn", onclick: () => state.copyLastGymSet(blockNumber, week, day, exercise.id) },
                "Copiar serie anterior"
              )
            : null
        )
      );
      const setsNoteInput = el("input", {
        type: "text",
        class: "add-input gym-exercise-note-input",
        placeholder: "Nota del ejercicio (opcional)...",
        value: log.note || "",
      });
      wireDebouncedInput(setsNoteInput, fieldKey(blockNumber, week, day, exercise.id, "note"), () => {
        state.setGymExerciseNote(blockNumber, week, day, exercise.id, setsNoteInput.value);
      });
      body.appendChild(setsNoteInput);

      // "Hecho" (ver el pedido original): cierra el ejercicio aunque
      // falten series — a diferencia de "+ Agregar serie"/"Copiar
      // serie anterior" (que siguen disponibles sin límite), esta
      // casilla es la única señal de "ya terminé con esto". Mismo
      // campo `done` que el "Hecho" de los ejercicios "simple" (ver
      // state.setGymExerciseDone), no uno nuevo.
      body.appendChild(
        el(
          "label",
          { class: "check-row gym-exercise-done-row" + (log.done ? " done" : "") },
          el("input", {
            type: "checkbox",
            checked: log.done ? "checked" : null,
            onchange: (e) => state.setGymExerciseDone(blockNumber, week, day, exercise.id, e.target.checked),
          }),
          el("span", null, "Hecho")
        )
      );
    }

    const highlighted = highlightExerciseId === exercise.id && Date.now() < highlightUntil;
    return el(
      "div",
      { class: "card gym-exercise-card" + (highlighted ? " gym-exercise-highlight" : ""), "data-gym-exercise-card": exercise.id },
      head,
      reference,
      body
    );
  }

  function buildAddExerciseForm(blockNumber, day) {
    const nameInput = el("input", { type: "text", class: "add-input", placeholder: "Nombre del ejercicio..." });
    const targetInput = el("input", { type: "text", class: "add-input", placeholder: "Objetivo (opcional)..." });
    const modeSelect = el(
      "select",
      { class: "block-select" },
      el("option", { value: "sets" }, "Series (peso/reps/RIR)"),
      el("option", { value: "simple" }, "Simple (hecho + nota)")
    );
    const commit = () => {
      if (!nameInput.value.trim()) return;
      state.addGymExercise(blockNumber, day, { name: nameInput.value, target: targetInput.value, mode: modeSelect.value });
      addingExerciseDay = null;
      render(containerRef);
    };
    const cancel = () => {
      addingExerciseDay = null;
      render(containerRef);
    };
    return el(
      "div",
      { class: "add-row gym-add-exercise-row" },
      nameInput,
      targetInput,
      el(
        "div",
        { class: "add-row-actions" },
        modeSelect,
        el("button", { class: "btn-primary", onclick: commit }, "Agregar"),
        el("button", { class: "btn-secondary", onclick: cancel }, "Cancelar")
      )
    );
  }

  function buildDayCard(meta, blockNumber, week, day, dayName, todayLocation) {
    const expanded = isDayExpanded(day, todayLocation);
    const isTodaySession = !!(
      todayLocation &&
      todayLocation.blockNumber === blockNumber &&
      todayLocation.week === week &&
      todayLocation.day === day
    );
    const header = el(
      "div",
      {
        class: "gym-day-head",
        onclick: () => {
          const willExpand = !expanded;
          dayExpansionOverride[day] = willExpand;
          // "Si cambio de... día a mano, eso pasa a ser lo recordado"
          // (ver el pedido original, parte 2): solo al abrir un día a
          // mano, no al cerrarlo.
          if (willExpand) state.touchGymPosition(blockNumber, week, day);
          render(containerRef);
        },
      },
      el("h4", null, `${expanded ? "▾" : "▸"} Día ${day} · ${dayName}`),
      isTodaySession ? el("span", { class: "gym-today-badge" }, "Hoy") : null
    );

    const card = el("div", { class: "card gym-day-card" }, header);
    if (!expanded) return card;

    const weekLog = state.getGymWeekDay(blockNumber, week, day);
    const dayNoteInput = el("textarea", {
      class: "block-textarea gym-day-note",
      rows: "2",
      placeholder: "Nota del día (opcional)...",
    });
    dayNoteInput.value = weekLog.dayNote || "";
    wireDebouncedInput(dayNoteInput, fieldKey(blockNumber, week, day, "dayNote"), () => {
      state.setGymDayNote(blockNumber, week, day, dayNoteInput.value);
    });
    card.appendChild(dayNoteInput);

    const exercises = state.getGymRoutineDay(blockNumber, day);
    exercises.forEach((exercise) => {
      card.appendChild(buildExerciseCard(blockNumber, week, day, exercise));
    });

    // Aviso discreto (opcional, ver el pedido original, parte 3): no
    // marca nada solo, solo informa — se recalcula en cada render, así
    // que aparece y desaparece solo a medida que se marcan/desmarcan
    // casillas "Hecho".
    if (exercises.length && exercises.every((ex) => !!weekLog.exercises[ex.id] && !!weekLog.exercises[ex.id].done)) {
      card.appendChild(el("p", { class: "gym-day-all-done" }, "✓ Todos los ejercicios hechos"));
    }

    if (addingExerciseDay === day) {
      card.appendChild(buildAddExerciseForm(blockNumber, day));
    } else {
      card.appendChild(
        el(
          "button",
          { class: "link-btn", onclick: () => { addingExerciseDay = day; render(containerRef); } },
          "+ Agregar ejercicio"
        )
      );
    }

    return card;
  }

  function render(container) {
    if (!container) return;
    // Capturado ANTES de borrar el DOM viejo (ver exerciseHasFocusedField
    // más arriba): se usa mientras se construyen las tarjetas de acá
    // abajo, y se restaura al final — así CUALQUIER llamada a render()
    // (no solo refresh(), también setBlock/setWeek/toggleExercise/los
    // onclick de los botones) conserva el foco y evita colapsar un
    // ejercicio que se estaba editando.
    renderFocusSnapshot = captureFocus(container);
    container.innerHTML = "";

    const blockNumbers = state.getGymBlockNumbers();
    if (!blockNumbers.length) {
      container.appendChild(el("p", { class: "muted" }, "Todavía no hay bloques de gimnasio cargados."));
      renderFocusSnapshot = null;
      return;
    }

    // La posición (bloque/semana/día/ejercicio) ya la decidió
    // syncPositionOnMount (ver mount()) o una acción puntual (setBlock/
    // setWeek/toggleExercise/openSession) — acá solo queda la red de
    // seguridad de siempre por si algo dejó un valor fuera de rango.
    if (!blockNumbers.includes(currentBlockNumber)) currentBlockNumber = blockNumbers[blockNumbers.length - 1];
    if (!currentWeek) currentWeek = 1;

    const today = todayStr();
    const todayLocation = state.getGymSessionLocation(today);

    const meta = state.getGymBlockMeta(currentBlockNumber);
    // Si el bloque tiene menos semanas que las que se recordaban de
    // otro bloque (ver weekCount/getGymBlockMeta), no se queda en una
    // pestaña que ya no existe.
    if (currentWeek > meta.weekCount) currentWeek = meta.weekCount;

    const copyBtn = el(
      "button",
      {
        class: "btn-secondary gym-copy-summary-btn",
        onclick: async () => {
          const text = state.buildGymSummaryText();
          try {
            await navigator.clipboard.writeText(text);
            copyBtn.textContent = "¡Copiado!";
            setTimeout(() => { copyBtn.textContent = "Copiar resumen"; }, 1500);
          } catch (err) {
            alert("No se pudo copiar el resumen. Copialo a mano desde acá:\n\n" + text);
          }
        },
      },
      "Copiar resumen"
    );

    const header = el(
      "div",
      { class: "view-header gym-header" },
      el("div", { class: "gym-header-title" }, el("h2", null, "Gimnasio"), copyBtn),
      el(
        "div",
        { class: "toggle-group gym-block-selector" },
        state.getVisibleGymBlockNumbers().map((n) =>
          el(
            "button",
            { class: "toggle-btn" + (n === currentBlockNumber ? " active" : ""), onclick: () => setBlock(n) },
            (state.getGymBlockMeta(n) || {}).label || `Bloque ${n}`
          )
        )
      )
    );

    // Solo tantas pestañas "Semana N" como el bloque realmente tenga
    // (ver meta.weekCount): los bloques de una sola ronda (Bloque SP 1,
    // S2) no muestran semanas 2-4 que nunca se van a usar.
    const weekNumbers = Array.from({ length: meta.weekCount }, (_, i) => i + 1);
    const weekTabs = el(
      "div",
      { class: "toggle-group gym-week-tabs" },
      weekNumbers.map((w) =>
        el("button", { class: "toggle-btn" + (w === currentWeek ? " active" : ""), onclick: () => setWeek(w) }, `Semana ${w}`)
      )
    );

    const rulesCard = buildRulesCard(meta);

    const daysWrap = el("div", { class: "gym-days-wrap" });
    meta.dayNames.forEach((dayName, i) => {
      daysWrap.appendChild(buildDayCard(meta, currentBlockNumber, currentWeek, i + 1, dayName, todayLocation));
    });

    // Espacio al final para que el FAB "+" (fijo, abajo a la derecha)
    // no quede encima de la casilla "Hecho" del último ejercicio — ver
    // css: .fab-bottom-spacer (ya usado igual en la Semanal; en mobile
    // no hace falta, la barra inferior + el FAB levantado dejan margen
    // de sobra).
    const bottomSpacer = el("div", { class: "fab-bottom-spacer" });

    container.append(header, weekTabs, rulesCard, daysWrap, bottomSpacer);

    restoreFocus(container, renderFocusSnapshot);
    renderFocusSnapshot = null;

    // Scroll (una sola vez) al ejercicio recordado (ver
    // syncPositionOnMount) — el resaltado en sí ya lo decide
    // buildExerciseCard en cada construcción (ver highlightExerciseId/
    // highlightUntil), así que acá solo falta llevar la vista hasta ahí.
    if (pendingScrollExerciseId) {
      const exerciseId = pendingScrollExerciseId;
      pendingScrollExerciseId = null;
      requestAnimationFrame(() => {
        const card = container.querySelector(`[data-gym-exercise-card="${exerciseId}"]`);
        if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
  }

  ns.gymView = {
    mount(container) {
      containerRef = container;
      syncPositionOnMount();
      render(container);
    },
    // Único punto por el que puede llegar un redibujado MIENTRAS se
    // está tecleando (ver state.onChange en js/app.js): un cambio
    // remoto de Firebase que trae datos nuevos (state.replaceAllData,
    // que sí llama a notify()), o cualquier otra mutación en otra
    // parte de la app que dispare notify() mientras esta pestaña está
    // activa. Las propias teclas de esta pestaña ya no pasan por acá
    // (ver wireDebouncedInput/persist() en js/state.js); el foco, el
    // cursor y lo ya tecleado del campo activo se conservan dentro de
    // render() mismo (ver renderFocusSnapshot), no hace falta repetirlo
    // acá.
    refresh() {
      if (!containerRef) return;
      render(containerRef);
    },
    // Abre directamente una sesión puntual (ver js/app.js:
    // openGymSession, llamado desde "Registrar" en Diaria/Semanal) —
    // tiene prioridad sobre lo recordado: deja la posición elegida acá
    // como la nueva recordada (ver state.touchGymPosition) y marca ese
    // mismo instante como ya "atendido" (lastHandledPositionAt), para
    // que el mount() que sigue (switchTab hacia Gimnasio, ver
    // js/app.js) no la vuelva a pisar con syncPositionOnMount.
    openSession({ blockNumber, week, day }) {
      currentBlockNumber = blockNumber;
      currentWeek = week;
      defaultsApplied = true;
      dayExpansionOverride = { [day]: true };
      exerciseExpandOverride = new Map();
      pendingScrollExerciseId = null;
      highlightExerciseId = null;
      state.touchGymPosition(blockNumber, week, day);
      const uiState = state.getGymUiState();
      lastHandledPositionAt = uiState && uiState.positionAt;
      if (containerRef) render(containerRef);
    },
  };
})(window.Agenda);
