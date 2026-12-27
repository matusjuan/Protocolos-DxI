"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { collection, getDocs, query, where } from "firebase/firestore";
import { RutaProtegida } from "@/components/RutaProtegida";
import { Encabezado } from "@/components/Encabezado";
import { db } from "@/lib/firebase/client";
import { notaAutomatica } from "@/lib/notasAutomaticas";
import { esOsteoarticular } from "@/lib/regionesEspeciales";
import { EQUIPOS, aplicaAEquipo, tieneVariantesPorEquipo, useEquipo } from "@/lib/equipo";
import type { PasoProtocolo, Protocolo, Equipo } from "@/types/database.types";

interface ItemMezcla extends PasoProtocolo {
  _origen: string;
  _noUnir?: boolean;
}

function ArmarCombinado() {
  const [protocolos, setProtocolos] = useState<Protocolo[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [seleccionIds, setSeleccionIds] = useState<string[]>([]);
  const [contraste, setContraste] = useState<Record<string, boolean>>({});
  const [pasosAbiertos, setPasosAbiertos] = useState<Set<number>>(new Set());
  const [condicionesActivas, setCondicionesActivas] = useState<Set<string>>(new Set());
  const [zonasDesactivadas, setZonasDesactivadas] = useState<Set<string>>(new Set());
  const [zonaDinamicaManual, setZonaDinamicaManual] = useState<string | null>(null);
  const [equipo, setEquipo] = useEquipo();
  const [debug, setDebug] = useState(false);
  useEffect(() => {
    setDebug(new URLSearchParams(window.location.search).get("debug") === "1");
  }, []);

  function alternarCondicion(condicion: string) {
    setCondicionesActivas((prev) => {
      const nuevo = new Set(prev);
      if (nuevo.has(condicion)) nuevo.delete(condicion);
      else nuevo.add(condicion);
      return nuevo;
    });
  }

  function alternarZona(zona: string) {
    setZonasDesactivadas((prev) => {
      const nuevo = new Set(prev);
      if (nuevo.has(zona)) nuevo.delete(zona);
      else nuevo.add(zona);
      return nuevo;
    });
  }

  useEffect(() => {
    let activo = true;
    const q = query(collection(db, "protocolos"), where("modalidad", "==", "RM"));
    getDocs(q)
      .then((snap) => {
        if (!activo) return;
        const datos = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }) as Protocolo)
          .sort((a, b) => a.patologia.localeCompare(b.patologia));
        setProtocolos(datos);
        setCargando(false);
      })
      .catch((err) => {
        if (!activo) return;
        setError(err instanceof Error ? err.message : "Error desconocido");
        setCargando(false);
      });
    return () => {
      activo = false;
    };
  }, []);

  const seleccionados = useMemo(
    () => seleccionIds.map((id) => protocolos.find((p) => p.id === id)).filter((p): p is Protocolo => !!p),
    [seleccionIds, protocolos]
  );

  // Si algún estudio elegido se hace en un solo resonador, la técnica combinada
  // se arma para ese resonador. Si dos estudios piden resonadores distintos,
  // no se pueden hacer juntos.
  const soloEquiposElegidos: Equipo[] = Array.from(
    new Set<Equipo>(seleccionados.map((p) => p.soloEquipo).filter((e): e is Equipo => !!e))
  );
  const equipoForzado: Equipo | null =
    soloEquiposElegidos.length === 1 ? soloEquiposElegidos[0] : null;
  const conflictoDeEquipos = soloEquiposElegidos.length > 1;
  const equipoEfectivo: Equipo = equipoForzado ?? equipo;

  const disponibles = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return protocolos
      .filter((p) => !seleccionIds.includes(p.id))
      .filter(
        (p) =>
          !q ||
          p.patologia.toLowerCase().includes(q) ||
          p.region.toLowerCase().includes(q)
      )
      .slice(0, 30);
  }, [protocolos, seleccionIds, busqueda]);

  function agregar(id: string) {
    setSeleccionIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setContraste((prev) => ({ ...prev, [id]: false }));
    setBusqueda("");
  }

  function quitar(id: string) {
    setSeleccionIds((prev) => prev.filter((x) => x !== id));
  }

  function mover(i: number, direccion: -1 | 1) {
    setSeleccionIds((prev) => {
      const j = i + direccion;
      if (j < 0 || j >= prev.length) return prev;
      const copia = [...prev];
      [copia[i], copia[j]] = [copia[j], copia[i]];
      return copia;
    });
  }

  function alternarPaso(i: number) {
    setPasosAbiertos((prev) => {
      const nuevo = new Set(prev);
      if (nuevo.has(i)) nuevo.delete(i);
      else nuevo.add(i);
      return nuevo;
    });
  }

  const itemsFinal: ItemMezcla[] = useMemo(() => {
    const partes = seleccionados.map((p) => {
      // Solo los pasos que aplican al resonador elegido (los que no tienen
      // resonador asignado aplican a los dos).
      const pasosDelEquipo = p.pasos.filter((x) => aplicaAEquipo(x, equipoEfectivo));
      const fija = pasosDelEquipo.filter((x) => !x.soloConContraste);
      const pasosConContraste = pasosDelEquipo.filter((x) => !x.soloSinContraste);
      const antes = pasosConContraste.filter((x) => !x.despuesDeInyeccion);
      const despues = pasosConContraste.filter((x) => x.despuesDeInyeccion);
      // Pasos "Solo si NO hay contraste": normalmente se excluyen cuando el
      // estudio va con contraste. Pero si este estudio tiene su propia
      // dinámica y la "pierde" frente a otro estudio combinado, se quedaría
      // sin ningún "antes" para comparar — ahí se usan estos como reserva.
      const reservaSiPierdeDinamico = pasosDelEquipo.filter(
        (x) => x.soloSinContraste && !x.despuesDeInyeccion
      );
      const on = !!contraste[p.id];
      const noUnir = esOsteoarticular(p.region, p.patologia);
      // La dinámica "real" es la de después de inyectar. Una secuencia "solo sin
      // contraste" nunca cuenta como dinámica, aunque tenga esa casilla guardada.
      const tieneDinamico = pasosDelEquipo.some((x) => x.dinamico && !x.soloSinContraste);
      return { p, fija, antes, despues, reservaSiPierdeDinamico, on, noUnir, tieneDinamico };
    });

    const conOrigen = (lista: PasoProtocolo[], origen: string, noUnir: boolean): ItemMezcla[] =>
      lista.map((x) => ({ ...x, _origen: origen, _noUnir: noUnir }));

    const clave = (titulo: string) => titulo.trim().toLowerCase();

    // Las secuencias Lava se hacen siempre por separado para cada estudio
    // (cada región tiene su propio FOV), así que nunca se unen aunque se llamen igual.
    const esLava = (titulo: string) => /lava/i.test(titulo);

    function deduplicar(lista: ItemMezcla[]): ItemMezcla[] {
      const vistos = new Map<string, ItemMezcla>();
      const resultado: ItemMezcla[] = [];
      lista.forEach((item, idx) => {
        // Los pasos de regiones osteoarticulares/pelvis ósea nunca se unen
        // entre sí, aunque compartan el mismo título: son articulaciones
        // distintas, no la misma toma repetida. Lo mismo para las
        // secuencias dinámicas: aunque dos estudios usen el mismo nombre
        // (ej. "3D Ax Lava dinámico"), tienen que quedar separadas para
        // que el selector de "¿en qué zona se dispara el contraste?"
        // pueda elegir una sin que ya vengan fusionadas.
        const sinUnir = item._noUnir || item.dinamico || esLava(item.titulo);
        const k = sinUnir
          ? `__sin-unir__${idx}__${item._origen}__${clave(item.titulo)}`
          : clave(item.titulo);
        const existente = vistos.get(k);
        if (existente) {
          if (!existente._origen.includes(item._origen)) {
            existente._origen = `${existente._origen} + ${item._origen}`;
          }
        } else {
          const copia = { ...item };
          vistos.set(k, copia);
          resultado.push(copia);
        }
      });
      return resultado;
    }

    const algunaOn = partes.some((x) => x.on);

    const preTotal = deduplicar(
      partes.flatMap((x) =>
        x.on
          ? conOrigen(x.antes, x.p.patologia, x.noUnir)
          : conOrigen(x.fija, x.p.patologia, x.noUnir)
      )
    );

    const postCandidatos = algunaOn
      ? deduplicar(
          [...partes]
            .reverse()
            .filter((x) => x.on)
            .flatMap((x) => conOrigen(x.despues, x.p.patologia, x.noUnir))
        )
      : [];

    // Una secuencia que ya se hace antes de inyectar (para cualquier estudio
    // seleccionado) no debe repetirse después, aunque otro protocolo la tenga
    // cargada como "después de inyección". Se fusiona el origen en el ítem
    // que ya está antes en vez de duplicarlo — salvo en las regiones que
    // nunca se unen (osteoarticular / pelvis ósea) y las dinámicas.
    const preClaves = new Map(
      preTotal
        .filter((item) => !item._noUnir && !item.dinamico && !esLava(item.titulo))
        .map((item) => [clave(item.titulo), item])
    );
    const postTotal: ItemMezcla[] = [];
    for (const item of postCandidatos) {
      if (item._noUnir || item.dinamico || esLava(item.titulo)) {
        postTotal.push(item);
        continue;
      }
      const existente = preClaves.get(clave(item.titulo));
      if (existente) {
        if (!existente._origen.includes(item._origen)) {
          existente._origen = `${existente._origen} + ${item._origen}`;
        }
      } else {
        postTotal.push(item);
      }
    }

    // Las secuencias dinámicas (ej: TRICKS) van enseguida de inyectar,
    // antes que cualquier otra secuencia post-contraste.
    postTotal.sort((a, b) => (a.dinamico ? 0 : 1) - (b.dinamico ? 0 : 1));

    // Si dos o más estudios combinados compiten por la dinámica (cada uno
    // tiene la suya, con contraste), el/los que no quedaron seleccionados
    // en "¿en qué zona se dispara el contraste?" se quedan sin su propia
    // dinámica — que normalmente les servía de referencia "antes". Si ese
    // estudio tiene pasos "Solo si NO hay contraste", se agregan igual como
    // referencia, para que siempre haya un antes/después para comparar.
    const origenesConDinamico = Array.from(
      new Set([...preTotal, ...postTotal].filter((item) => item.dinamico).map((i) => i._origen))
    );
    if (origenesConDinamico.length > 1) {
      const zonaElegida =
        zonaDinamicaManual && origenesConDinamico.includes(zonaDinamicaManual)
          ? zonaDinamicaManual
          : origenesConDinamico[0];
      for (const parte of partes) {
        if (
          parte.on &&
          parte.tieneDinamico &&
          parte.p.patologia !== zonaElegida &&
          origenesConDinamico.includes(parte.p.patologia)
        ) {
          // Se les quita la marca "dinámica" para que el selector de zona no las oculte.
          const reserva = conOrigen(parte.reservaSiPierdeDinamico, parte.p.patologia, parte.noUnir).map(
            (x) => ({ ...x, dinamico: false })
          );
          for (const item of reserva) {
            // La referencia sin contraste del estudio que perdió el dinámico va como
            // fila propia, aunque otro estudio tenga una secuencia con el mismo nombre
            // (ej: "3D Ax Lava (S/C)" de abdomen y de pelvis): se adquieren por separado.
            const yaExiste = preTotal.some(
              (p) => clave(p.titulo) === clave(item.titulo) && p._origen === item._origen
            );
            if (!yaExiste) preTotal.push({ ...item, _noUnir: true });
          }
        }
      }
    }

    return algunaOn
      ? [
          ...preTotal,
          { titulo: "💉 Acá se inyecta el contraste", detalle: "", _origen: "" },
          ...postTotal,
        ]
      : preTotal;
  }, [seleccionados, contraste, zonaDinamicaManual, equipoEfectivo]);

  const condicionesDisponibles = useMemo(
    () =>
      itemsFinal
        .map((p) => p.condicionOpcional)
        .filter((c, idx, arr): c is string => !!c && arr.indexOf(c) === idx),
    [itemsFinal]
  );

  const zonasDisponibles = useMemo(
    () =>
      itemsFinal
        .map((p) => p.zona)
        .filter((z, idx, arr): z is string => !!z && arr.indexOf(z) === idx),
    [itemsFinal]
  );

  // Si más de un estudio combinado tiene su propia secuencia dinámica
  // (ej: Abdomen + Pelvis, cada uno con su TRICKS), el contraste solo se
  // dispara en una zona por vez — el técnico elige cuál, y la del otro
  // estudio se oculta.
  const origenesConDinamico = useMemo(
    () =>
      itemsFinal
        .filter((p) => p.dinamico)
        .map((p) => p._origen)
        .filter((o, idx, arr): o is string => !!o && arr.indexOf(o) === idx),
    [itemsFinal]
  );

  const zonaDinamicaActiva =
    zonaDinamicaManual && origenesConDinamico.includes(zonaDinamicaManual)
      ? zonaDinamicaManual
      : origenesConDinamico[0];

  const itemsVisibles = useMemo(
    () =>
      itemsFinal.filter((p) => {
        if (p.condicionOpcional && !condicionesActivas.has(p.condicionOpcional)) {
          return false;
        }
        if (p.ocultarConCondicion && condicionesActivas.has(p.ocultarConCondicion)) {
          return false;
        }
        if (p.zona && zonasDesactivadas.has(p.zona)) {
          return false;
        }
        if (p.dinamico && origenesConDinamico.length > 1 && p._origen !== zonaDinamicaActiva) {
          return false;
        }
        return true;
      }),
    [itemsFinal, condicionesActivas, zonasDesactivadas, origenesConDinamico, zonaDinamicaActiva]
  );

  return (
    <div className="flex h-screen flex-col bg-bg">
      <Encabezado />
      <main className="flex-1 overflow-y-auto scrollbar-thin">
        <div className="mx-auto max-w-3xl px-6 py-6">
          <Link href="/protocolos" className="mb-4 inline-block text-xs text-ink-faint hover:text-ink">
            ← Volver a Protocolos
          </Link>
          <h1 className="mb-1 text-lg font-semibold text-ink">Armar estudio combinado</h1>
          <p className="mb-1 text-sm text-ink-dim">
            Elegí los estudios que se piden juntos (ej: Cerebro + Cervical), decidí cuáles van
            con contraste, y armamos la técnica combinada.
          </p>
          <p className="mb-6 text-xs font-medium text-rm">
            Esta herramienta es solo para protocolos de Resonancia (RM).
          </p>

          {error && (
            <div className="mb-4 rounded border border-alert-dim bg-alert-dim/10 p-4">
              <p className="text-sm text-alert">Error al cargar protocolos: {error}</p>
            </div>
          )}

          <div className="mb-6">
            <label className="mb-1.5 block text-xs font-medium text-ink-dim">
              Buscar y agregar un estudio
            </label>
            <input
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder="Ej: Cerebro, Cervical, Órbitas…"
              className="w-full rounded border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-rm"
            />
            {busqueda && (
              <div className="mt-2 overflow-hidden rounded border border-border">
                {cargando && (
                  <p className="p-3 font-mono text-xs text-ink-faint">Cargando…</p>
                )}
                {!cargando && disponibles.length === 0 && (
                  <p className="p-3 text-xs text-ink-faint">No se encontraron estudios.</p>
                )}
                {disponibles.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => agregar(p.id)}
                    className="flex w-full items-center justify-between border-b border-border bg-surface px-3 py-2 text-left text-sm last:border-b-0 hover:bg-surface2"
                  >
                    <span className="text-ink">{p.patologia}</span>
                    <span className="text-xs text-ink-faint">{p.region} · + Agregar</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {seleccionados.length > 0 && (
            <div className="mb-6">
              <p className="mb-2 text-[11px] uppercase tracking-wide text-ink-faint">
                Estudios elegidos (en este orden)
              </p>
              <div className="flex flex-col gap-2">
                {seleccionados.map((p, i) => (
                  <div
                    key={p.id}
                    className="flex items-center gap-3 rounded border border-border bg-surface p-3"
                  >
                    <div className="flex flex-col items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => mover(i, -1)}
                        disabled={i === 0}
                        className="text-ink-faint hover:text-ink disabled:opacity-20"
                        aria-label="Subir"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        onClick={() => mover(i, 1)}
                        disabled={i === seleccionados.length - 1}
                        className="text-ink-faint hover:text-ink disabled:opacity-20"
                        aria-label="Bajar"
                      >
                        ▼
                      </button>
                    </div>
                    <span className="flex-1 text-sm font-medium text-ink">{p.patologia}</span>
                    <div className="flex gap-1 rounded border border-border p-0.5">
                      <button
                        onClick={() => setContraste((c) => ({ ...c, [p.id]: false }))}
                        className={`rounded px-2 py-1 text-xs transition-colors ${
                          !contraste[p.id] ? "bg-rm-dim text-ink" : "text-ink-faint hover:text-ink"
                        }`}
                      >
                        Sin contraste
                      </button>
                      <button
                        onClick={() => setContraste((c) => ({ ...c, [p.id]: true }))}
                        className={`rounded px-2 py-1 text-xs transition-colors ${
                          contraste[p.id] ? "bg-tc-dim text-ink" : "text-ink-faint hover:text-ink"
                        }`}
                      >
                        Con contraste
                      </button>
                    </div>
                    <button
                      onClick={() => quitar(p.id)}
                      className="text-xs text-ink-faint hover:text-alert"
                    >
                      Quitar
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {debug && seleccionados.length > 0 && (
            <div className="mb-4 rounded border border-dashed border-tc p-3 font-mono text-[11px] text-ink-dim">
              <p className="mb-2 font-semibold text-tc">DIAGNÓSTICO (solo con ?debug=1)</p>
              <p>equipoEfectivo: {String(equipoEfectivo)}</p>
              <p>origenesConDinamico: {JSON.stringify(origenesConDinamico)}</p>
              <p>zonaDinamicaActiva: {String(zonaDinamicaActiva)} · manual: {String(zonaDinamicaManual)}</p>
              {seleccionados.map((p) => (
                <div key={p.id} className="mt-2">
                  <p className="text-ink">
                    {p.patologia} · contraste: {String(!!contraste[p.id])} · soloEquipo: {String(p.soloEquipo ?? "-")}
                  </p>
                  {p.pasos.map((x, i) => (
                    <p key={i} className="ml-3">
                      {i + 1}. {x.titulo} [
                      {[
                        x.soloSinContraste && "S/C",
                        x.soloConContraste && "C/C",
                        x.despuesDeInyeccion && "POST",
                        x.dinamico && "DIN",
                        x.equipo && `eq:${x.equipo}`,
                        x.condicionOpcional && `opc:${x.condicionOpcional}`,
                        x.ocultarConCondicion && `oculta:${x.ocultarConCondicion}`,
                        x.zona && `zona:${x.zona}`,
                        !aplicaAEquipo(x, equipoEfectivo) && "NO-APLICA-EQUIPO",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      ]
                    </p>
                  ))}
                </div>
              ))}
            </div>
          )}

          {seleccionados.length === 0 && !cargando && (
            <div className="rounded border border-dashed border-border p-8 text-center">
              <p className="text-sm text-ink-dim">
                Buscá arriba y agregá los estudios que se piden juntos para ver la técnica
                combinada.
              </p>
            </div>
          )}

          {seleccionados.length > 0 && (
            <div>
              <p className="mb-2 text-[11px] uppercase tracking-wide text-ink-faint">
                Técnica combinada
              </p>
              {conflictoDeEquipos && (
                <div className="mb-3 rounded-lg border-2 border-alert-dim bg-alert-dim/10 px-5 py-4">
                  <p className="text-lg font-bold text-alert">
                    Estos estudios no se pueden hacer juntos: uno se hace solo en el 1.5T y otro
                    solo en el 3T.
                  </p>
                </div>
              )}
              {equipoForzado && (
                <div className="mb-3 rounded-lg border-2 border-rm bg-rm-dim px-5 py-4">
                  <p className="text-xl font-bold text-ink">
                    Se hace SOLO en el {equipoForzado}
                  </p>
                  <p className="mt-1 text-sm text-ink-dim">
                    Hay un estudio elegido que solo se realiza en ese resonador.
                  </p>
                </div>
              )}
              {!equipoForzado && !conflictoDeEquipos && seleccionados.some((p) => tieneVariantesPorEquipo(p.pasos)) && (
                <div className="mb-3 rounded border border-border bg-surface p-3">
                  <p className="mb-2 text-xs font-medium text-ink-dim">
                    ¿En qué resonador se hace? (algunas secuencias cambian)
                  </p>
                  <div className="flex gap-2">
                    {EQUIPOS.map((e) => (
                      <button
                        key={e}
                        onClick={() => setEquipo(e)}
                        className={`rounded border px-4 py-1.5 text-sm font-semibold transition-colors ${
                          equipo === e
                            ? "border-rm bg-rm-dim text-ink"
                            : "border-border text-ink-faint hover:border-rm-dim hover:text-ink"
                        }`}
                      >
                        {e}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {seleccionados.some(
                (p) => esOsteoarticular(p.region, p.patologia) && contraste[p.id]
              ) && (
                <div className="mb-3 rounded border border-tc-dim bg-tc-dim/10 p-4">
                  <p className="mb-1 text-[11px] uppercase tracking-wide text-tc">Contraste</p>
                  <p className="text-sm font-semibold text-ink">
                    📋 Hablar con residente para ver en qué plano realizar secuencias sin y con
                    contraste.
                  </p>
                </div>
              )}
              {condicionesDisponibles.length > 0 && (
                <div className="mb-3 rounded border border-border bg-surface p-3">
                  <p className="mb-2 text-xs font-medium text-ink-dim">
                    ¿Alguna indicación especial? (tildá las que correspondan)
                  </p>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {condicionesDisponibles.map((condicion) => (
                      <label key={condicion} className="flex items-center gap-2 text-sm text-ink">
                        <input
                          type="checkbox"
                          checked={condicionesActivas.has(condicion)}
                          onChange={() => alternarCondicion(condicion)}
                          className="h-4 w-4 accent-rm"
                        />
                        {condicion}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {zonasDisponibles.length > 1 && (
                <div className="mb-3 rounded border border-border bg-surface p-3">
                  <p className="mb-2 text-xs font-medium text-ink-dim">
                    Zonas incluidas (destildá la que no corresponda)
                  </p>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {zonasDisponibles.map((zona) => (
                      <label key={zona} className="flex items-center gap-2 text-sm text-ink">
                        <input
                          type="checkbox"
                          checked={!zonasDesactivadas.has(zona)}
                          onChange={() => alternarZona(zona)}
                          className="h-4 w-4 accent-rm"
                        />
                        {zona}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {origenesConDinamico.length > 1 && (
                <div className="mb-3 rounded border border-border bg-surface p-3">
                  <p className="mb-2 text-xs font-medium text-ink-dim">
                    ¿En qué zona se dispara el contraste (dinámica)? Depende del paciente.
                  </p>
                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {origenesConDinamico.map((origen) => (
                      <label key={origen} className="flex items-center gap-2 text-sm text-ink">
                        <input
                          type="radio"
                          name="zona-dinamica"
                          checked={zonaDinamicaActiva === origen}
                          onChange={() => setZonaDinamicaManual(origen)}
                          className="h-4 w-4 accent-rm"
                        />
                        {origen}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <ol className="flex flex-col gap-2">
                {itemsVisibles.map((paso, i) => {
                  const esMarcador = paso.titulo.includes("inyecta el contraste");
                  if (esMarcador) {
                    return (
                      <li key={i} className="my-1 flex items-center gap-3 py-1">
                        <span className="h-px flex-1 bg-tc-dim" />
                        <span className="whitespace-nowrap text-xs font-semibold text-tc">
                          {paso.titulo}
                        </span>
                        <span className="h-px flex-1 bg-tc-dim" />
                      </li>
                    );
                  }
                  const abierto = pasosAbiertos.has(i);
                  const tieneContenido = (paso.detalle && paso.detalle.trim().length > 0) || paso.imagen;
                  const nota = paso.notaManual || notaAutomatica(paso.titulo);
                  return (
                    <li key={i} className="overflow-hidden rounded border border-border bg-surface">
                      <button
                        type="button"
                        onClick={() => tieneContenido && alternarPaso(i)}
                        className={`flex w-full items-center gap-3 p-4 text-left ${
                          tieneContenido ? "cursor-pointer hover:bg-surface2" : "cursor-default"
                        }`}
                      >
                        <span className="font-mono text-sm text-ink-faint">
                          {String(i + 1).padStart(2, "0")}
                        </span>
                        <div className="flex-1">
                          <span className="text-sm font-medium text-ink">
                            {paso.titulo}
                            {paso.condicionOpcional && (
                              <span className="ml-2 rounded border border-rm-dim px-1.5 py-0.5 text-[10px] font-normal text-rm">
                                {paso.condicionOpcional}
                              </span>
                            )}
                            <span className="ml-2 rounded border border-border px-1.5 py-0.5 text-[10px] font-normal text-ink-faint">
                              {paso._origen}
                            </span>
                          </span>
                          {nota && (
                            <p className="mt-1 text-xs font-semibold text-tc">📋 {nota}</p>
                          )}
                        </div>
                        {tieneContenido && (
                          <span className="text-xs text-ink-faint">{abierto ? "▲" : "▼"}</span>
                        )}
                      </button>
                      {tieneContenido && abierto && (
                        <div className="border-t border-border bg-bg px-4 py-3 pl-11">
                          {paso.detalle && (
                            <p className="whitespace-pre-line text-sm text-ink-dim">
                              {paso.detalle}
                            </p>
                          )}
                          {paso.imagen && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={paso.imagen}
                              alt=""
                              className={`max-h-72 rounded border border-border object-contain ${
                                paso.detalle ? "mt-3" : ""
                              }`}
                            />
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

export default function ArmarCombinadoPage() {
  return (
    <RutaProtegida>
      <ArmarCombinado />
    </RutaProtegida>
  );
}
